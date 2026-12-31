import { describe, expect, it } from 'vitest';
import {
  MAX_PLAYLIST_HISTORY,
  playlistHistoryKey,
  prunePlaylistHistory,
  recordActivePlaylist,
  removePlaylistFromHistory,
  resolvePlaylistCloseMruTarget,
  resolvePlaylistCloseTarget,
  type PlaylistIdentity,
} from '../src/domain/playlistHistory';

const makePl = (id: number, guid?: string): PlaylistIdentity => ({
  id,
  ...(guid ? { guid } : {}),
});

describe('playlistHistory MRU stack & close-target resolution', () => {
  it('returns to the previously active playlist instead of the bottom neighbor after create + close', () => {
    const playlists = [
      makePl(0, '{AAAA-0000}'),
      makePl(1, '{AAAA-0001}'),
      makePl(2, '{AAAA-0002}'),
      makePl(3, '{AAAA-0003}'),
      makePl(4, '{AAAA-0004}'), // newly created at bottom
    ];
    let history: readonly string[] = [];
    history = recordActivePlaylist(history, playlists[0]);
    history = recordActivePlaylist(history, playlists[4]);

    const target = resolvePlaylistCloseTarget(history, playlists, 4);
    expect(target?.id).toBe(0);
    expect(target?.guid).toBe('{AAAA-0000}');
  });

  it('unwinds multi-step MRU chains across sequential closes and skips deleted playlists', () => {
    const p0 = makePl(0, '{G-0}');
    const p1 = makePl(1, '{G-1}');
    const p2 = makePl(2, '{G-2}');
    const p3 = makePl(3, '{G-3}');
    const p4 = makePl(4, '{G-4}');

    let history: readonly string[] = [];
    history = recordActivePlaylist(history, p0);
    history = recordActivePlaylist(history, p2);
    history = recordActivePlaylist(history, p1);
    history = recordActivePlaylist(history, p4);

    // Inactive p1 is closed from sidebar context menu -> pruned
    history = removePlaylistFromHistory(history, p1, true);
    const afterP1Removed = [p0, { ...p2, id: 1 }, { ...p3, id: 2 }, { ...p4, id: 3 }];

    // Closing active p4 (now id 3) must skip deleted p1 and return to p2 (now id 1)
    const firstReturn = resolvePlaylistCloseTarget(history, afterP1Removed, 3);
    expect(firstReturn?.guid).toBe('{G-2}');
    expect(firstReturn?.id).toBe(1);

    // Closing active p2 must then return to p0
    history = removePlaylistFromHistory(history, { ...p4, id: 3 }, true);
    const afterP4Removed = [p0, { ...p2, id: 1 }, { ...p3, id: 2 }];
    const secondReturn = resolvePlaylistCloseTarget(history, afterP4Removed, 1);
    expect(secondReturn?.guid).toBe('{G-0}');
    expect(secondReturn?.id).toBe(0);
  });

  it('deduplicates revisited playlists by moving them to the top (MRU) and is idempotent on repeat', () => {
    const p0 = makePl(0, '{G-0}');
    const p1 = makePl(1, '{G-1}');
    const p2 = makePl(2, '{G-2}');

    let history: readonly string[] = [];
    history = recordActivePlaylist(history, p0);
    history = recordActivePlaylist(history, p1);
    history = recordActivePlaylist(history, p2);
    history = recordActivePlaylist(history, p0);

    // Repeat recording current active returns exact same reference
    const sameRef = recordActivePlaylist(history, p0);
    expect(sameRef).toBe(history);
    expect(history).toEqual(['{G-1}', '{G-2}', '{G-0}']);

    // Closing p0 returns to p2 (most recently visited before returning to p0)
    expect(resolvePlaylistCloseTarget(history, [p0, p1, p2], 0)?.guid).toBe('{G-2}');
  });

  it('falls back to neighbor index when no prior MRU entry exists (cold boot)', () => {
    const playlists = [makePl(0, '{G-0}'), makePl(1, '{G-1}'), makePl(2, '{G-2}')];
    const history = recordActivePlaylist([], playlists[2]);

    expect(resolvePlaylistCloseMruTarget(history, playlists, 2)).toBeNull();
    expect(resolvePlaylistCloseTarget(history, playlists, 2)?.id).toBe(1);

    const historyFirst = recordActivePlaylist([], playlists[0]);
    expect(resolvePlaylistCloseTarget(historyFirst, playlists, 0)?.id).toBe(1);
  });

  it('handles legacy hosts without GUIDs by shifting index keys on remove when shiftLegacyIndices=true', () => {
    let history: readonly string[] = [];
    history = recordActivePlaylist(history, makePl(0));
    history = recordActivePlaylist(history, makePl(3));
    history = recordActivePlaylist(history, makePl(4));

    // Close inactive index 1 -> id:3 becomes id:2, id:4 becomes id:3
    history = removePlaylistFromHistory(history, makePl(1), true);
    expect(history).toEqual(['id:0', 'id:2', 'id:3']);

    const remaining = [makePl(0), makePl(1), makePl(2), makePl(3)];
    expect(resolvePlaylistCloseTarget(history, remaining, 3)?.id).toBe(2);
  });

  it('prunes externally removed playlists while preserving order and bounds stack size', () => {
    let history: readonly string[] = [];
    for (let i = 0; i < MAX_PLAYLIST_HISTORY + 20; i++) {
      history = recordActivePlaylist(history, makePl(i, `{G-${i}}`));
    }
    expect(history.length).toBe(MAX_PLAYLIST_HISTORY);
    expect(history[history.length - 1]).toBe(`{G-${MAX_PLAYLIST_HISTORY + 19}}`);

    const survivorA = makePl(0, `{G-${MAX_PLAYLIST_HISTORY}}`);
    const survivorB = makePl(1, `{G-${MAX_PLAYLIST_HISTORY + 19}}`);
    const pruned = prunePlaylistHistory(history, [survivorA, survivorB]);
    expect(pruned).toEqual([playlistHistoryKey(survivorA), playlistHistoryKey(survivorB)]);
  });
});
