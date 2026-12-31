import { describe, expect, it } from 'vitest';
import {
  MAX_PLAYBACK_HISTORY,
  buildPlaybackHistoryEntry,
  clearPendingPlaybackNavigation,
  createPlaybackHistoryState,
  markPendingFallbackBack,
  recordPlaybackHistoryEntry,
  stepPlaybackHistory,
} from '../src/domain/playbackHistory';
import type { PlaylistSummary } from '../src/domain/types';

function makePl(id: number, trackCount = 20, guid?: string): PlaylistSummary {
  return {
    id,
    ...(guid ? { guid } : {}),
    name: `PL ${id}`,
    trackCount,
    isActive: id === 0,
    isPlaying: id === 0,
  };
}

describe('playbackHistory (browser-style Back / Forward)', () => {
  it('records tracks and navigates Back / Forward without truncating forward stack on host confirmation', () => {
    const pl0 = makePl(0, 10, '{PL-0}');
    const playlists = [pl0];
    const tracks = Array.from({ length: 10 }, (_, i) => ({ id: `t-${i}` }));

    let state = createPlaybackHistoryState();
    const a = buildPlaybackHistoryEntry(pl0, 0, 1, 't-1');
    const b = buildPlaybackHistoryEntry(pl0, 0, 2, 't-2');
    const c = buildPlaybackHistoryEntry(pl0, 0, 5, 't-5');

    state = recordPlaybackHistoryEntry(state, a);
    state = recordPlaybackHistoryEntry(state, b);
    state = recordPlaybackHistoryEntry(state, c);
    // Duplicate emission of current track is a no-op
    expect(recordPlaybackHistoryEntry(state, c)).toBe(state);
    expect(state.cursor).toBe(2);

    // Forward at head does nothing (browser semantics)
    const noopFwd = stepPlaybackHistory(state, 1, playlists, 0, tracks);
    expect(noopFwd.target).toBeNull();
    expect(noopFwd.fallbackPrev).toBe(false);
    expect(noopFwd.state).toBe(state);

    // Back: C -> B
    const back1 = stepPlaybackHistory(state, -1, playlists, 0, tracks);
    expect(back1.target?.trackIndex).toBe(2);
    expect(back1.fallbackPrev).toBe(false);
    // Host confirms B: forward entry C must remain intact
    state = recordPlaybackHistoryEntry(back1.state, b);
    expect(state.cursor).toBe(1);
    expect(state.entries).toHaveLength(3);
    expect(state.pendingNavigation).toBeNull();

    // Back: B -> A
    const back2 = stepPlaybackHistory(state, -1, playlists, 0, tracks);
    expect(back2.target?.trackIndex).toBe(1);
    state = recordPlaybackHistoryEntry(back2.state, a);
    expect(state.cursor).toBe(0);

    // Forward: A -> B -> C
    const fwd1 = stepPlaybackHistory(state, 1, playlists, 0, tracks);
    expect(fwd1.target?.trackIndex).toBe(2);
    state = recordPlaybackHistoryEntry(fwd1.state, b);
    expect(state.cursor).toBe(1);

    const fwd2 = stepPlaybackHistory(state, 1, playlists, 0, tracks);
    expect(fwd2.target?.trackIndex).toBe(5);
    state = recordPlaybackHistoryEntry(fwd2.state, c);
    expect(state.cursor).toBe(2);

    // Forward past C is a no-op
    const fwd3 = stepPlaybackHistory(state, 1, playlists, 0, tracks);
    expect(fwd3.target).toBeNull();
    expect(fwd3.fallbackPrev).toBe(false);
  });

  it('truncates forward history when a brand-new track plays after going Back', () => {
    const pl0 = makePl(0, 10, '{PL-0}');
    const playlists = [pl0];
    const tracks = Array.from({ length: 10 }, (_, i) => ({ id: `t-${i}` }));

    let state = createPlaybackHistoryState();
    const a = buildPlaybackHistoryEntry(pl0, 0, 0, 't-0');
    const b = buildPlaybackHistoryEntry(pl0, 0, 1, 't-1');
    const c = buildPlaybackHistoryEntry(pl0, 0, 2, 't-2');
    const d = buildPlaybackHistoryEntry(pl0, 0, 7, 't-7');

    state = recordPlaybackHistoryEntry(state, a);
    state = recordPlaybackHistoryEntry(state, b);
    state = recordPlaybackHistoryEntry(state, c);

    const back = stepPlaybackHistory(state, -1, playlists, 0, tracks);
    state = recordPlaybackHistoryEntry(back.state, b);
    expect(state.cursor).toBe(1);

    // User plays D -> C is dropped from forward stack
    state = recordPlaybackHistoryEntry(state, d);
    expect(state.entries.map((e) => e.trackId)).toEqual(['t-0', 't-1', 't-7']);
    expect(state.cursor).toBe(2);

    const fwd = stepPlaybackHistory(state, 1, playlists, 0, tracks);
    expect(fwd.target).toBeNull();
  });

  it('supports cold-boot Back fallback and prepends the previous track so Forward returns', () => {
    const pl0 = makePl(0, 10, '{PL-0}');
    const playlists = [pl0];
    const tracks = Array.from({ length: 10 }, (_, i) => ({ id: `t-${i}` }));

    let state = createPlaybackHistoryState();
    const t5 = buildPlaybackHistoryEntry(pl0, 0, 5, 't-5');
    const t4 = buildPlaybackHistoryEntry(pl0, 0, 4, 't-4');
    state = recordPlaybackHistoryEntry(state, t5);

    // Cold boot: no prior entry -> fallbackPrev: true
    const back = stepPlaybackHistory(state, -1, playlists, 0, tracks);
    expect(back.target).toBeNull();
    expect(back.fallbackPrev).toBe(true);

    state = markPendingFallbackBack(back.state);
    // Host plays t-4 via bridge.prev()
    state = recordPlaybackHistoryEntry(state, t4);
    expect(state.entries.map((e) => e.trackId)).toEqual(['t-4', 't-5']);
    expect(state.cursor).toBe(0);

    // Now Forward returns straight to t-5
    const fwd = stepPlaybackHistory(state, 1, playlists, 0, tracks);
    expect(fwd.target?.trackIndex).toBe(5);
  });

  it('ignores stale intermediate confirmation during rapid double-Back', () => {
    const pl0 = makePl(0, 10, '{PL-0}');
    const playlists = [pl0];
    const tracks = Array.from({ length: 10 }, (_, i) => ({ id: `t-${i}` }));

    let state = createPlaybackHistoryState();
    const a = buildPlaybackHistoryEntry(pl0, 0, 1, 't-1');
    const b = buildPlaybackHistoryEntry(pl0, 0, 2, 't-2');
    const c = buildPlaybackHistoryEntry(pl0, 0, 3, 't-3');
    state = recordPlaybackHistoryEntry(state, a);
    state = recordPlaybackHistoryEntry(state, b);
    state = recordPlaybackHistoryEntry(state, c);

    // Rapid Back twice before host confirms B
    const step1 = stepPlaybackHistory(state, -1, playlists, 0, tracks);
    const step2 = stepPlaybackHistory(step1.state, -1, playlists, 0, tracks);
    expect(step2.target?.trackIndex).toBe(1);

    // Stale B confirmation arrives first -> must not truncate C or move cursor
    const afterStaleB = recordPlaybackHistoryEntry(step2.state, b);
    expect(afterStaleB.cursor).toBe(0);
    expect(afterStaleB.entries).toHaveLength(3);
    expect(afterStaleB.pendingNavigation?.trackId).toBe('t-1');

    // Final A confirmation clears pendingNavigation
    const afterA = recordPlaybackHistoryEntry(afterStaleB, a);
    expect(afterA.cursor).toBe(0);
    expect(afterA.pendingNavigation).toBeNull();
    expect(afterA.entries).toHaveLength(3);
  });

  it('resolves cross-playlist GUID shifts, relocates reordered tracks, and skips deleted playlists', () => {
    const plA = makePl(0, 10, '{GUID-A}');
    const plDeleted = makePl(1, 10, '{GUID-DEL}');
    const plB = makePl(2, 10, '{GUID-B}');

    let state = createPlaybackHistoryState();
    state = recordPlaybackHistoryEntry(state, buildPlaybackHistoryEntry(plA, 0, 3, 'a-3'));
    state = recordPlaybackHistoryEntry(state, buildPlaybackHistoryEntry(plDeleted, 1, 2, 'del-2'));
    state = recordPlaybackHistoryEntry(state, buildPlaybackHistoryEntry(plB, 2, 4, 'b-4'));

    // Later: plDeleted was removed and plA shifted to id 1 (same GUID), while active tracks were reordered
    const plAShifted = makePl(1, 10, '{GUID-A}');
    const plBShifted = makePl(0, 10, '{GUID-B}');
    const activeTracks = [
      { id: 'other-0' },
      { id: 'other-1' },
      { id: 'a-3' }, // shifted from index 3 -> 2
    ];

    const back = stepPlaybackHistory(state, -1, [plBShifted, plAShifted], 1, activeTracks);
    expect(back.target).not.toBeNull();
    expect(back.target?.playlistId).toBe(1);
    expect(back.target?.trackIndex).toBe(2);
    expect(back.state.cursor).toBe(0);
  });

  it('caps history length at MAX_PLAYBACK_HISTORY and clears pending nav cleanly', () => {
    const pl0 = makePl(0, 300, '{PL-0}');
    let state = createPlaybackHistoryState();
    for (let i = 0; i < MAX_PLAYBACK_HISTORY + 25; i++) {
      state = recordPlaybackHistoryEntry(state, buildPlaybackHistoryEntry(pl0, 0, i, `t-${i}`));
    }
    expect(state.entries).toHaveLength(MAX_PLAYBACK_HISTORY);
    expect(state.cursor).toBe(MAX_PLAYBACK_HISTORY - 1);
    expect(state.entries[state.cursor]?.trackId).toBe(`t-${MAX_PLAYBACK_HISTORY + 24}`);

    const marked = markPendingFallbackBack(state);
    expect(marked.pendingFallbackBack).toBe(true);
    const cleared = clearPendingPlaybackNavigation(marked);
    expect(cleared.pendingFallbackBack).toBe(false);
    expect(cleared.pendingNavigation).toBeNull();
  });

  it('skips deleted tracks instead of falling back to stale numeric trackIndex (no wrong song / forward-stack truncation)', () => {
    const pl0 = makePl(0, 10, '{PL-0}');
    const playlists = [pl0];

    let state = createPlaybackHistoryState();
    state = recordPlaybackHistoryEntry(state, buildPlaybackHistoryEntry(pl0, 0, 0, 't-0'));
    state = recordPlaybackHistoryEntry(state, buildPlaybackHistoryEntry(pl0, 0, 2, 't-deleted'));
    state = recordPlaybackHistoryEntry(state, buildPlaybackHistoryEntry(pl0, 0, 4, 't-4'));

    // t-deleted was removed; another track now sits at index 2
    const activeTracks = [
      { id: 't-0' },
      { id: 't-1' },
      { id: 't-unrelated-at-2' },
      { id: 't-4' },
    ];

    const back = stepPlaybackHistory(state, -1, playlists, 0, activeTracks);
    expect(back.target).not.toBeNull();
    expect(back.target?.entry.trackId).toBe('t-0');
    expect(back.target?.trackIndex).toBe(0);
    expect(back.state.cursor).toBe(0);
  });
});
