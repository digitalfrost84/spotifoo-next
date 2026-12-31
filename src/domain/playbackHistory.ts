import type { PlaylistSummary, Track } from './types';
import { playlistHistoryKey } from './playlistHistory';

export const MAX_PLAYBACK_HISTORY = 128;

export interface PlaybackHistoryEntry {
  /** Stable playlist key (uppercased GUID when available, else `id:<index>`). */
  readonly playlistKey: string;
  /** Last known 0-based playlist index (fallback if playlist has no GUID). */
  readonly playlistId: number;
  /** Last known 0-based track index inside that playlist. */
  readonly trackIndex: number;
  /** Stable track identifier (`path` / `Track.id`) for relocation if tracks shift. */
  readonly trackId: string;
}

export interface PlaybackHistoryState {
  readonly entries: readonly PlaybackHistoryEntry[];
  /** Index of the active entry inside `entries`, or `-1` when empty. */
  readonly cursor: number;
  /**
   * Pending target initiated by Back/Forward navigation so the host's resulting
   * `playback:trackChanged` event preserves the forward stack instead of truncating it.
   */
  readonly pendingNavigation: PlaybackHistoryEntry | null;
  /**
   * True when Back fell back to host `bridge.prev()` at `cursor <= 0` (e.g. cold boot).
   * When the host switches to that earlier track, it is prepended at index `0` so
   * pressing Forward returns to the track we started from.
   */
  readonly pendingFallbackBack: boolean;
}

export interface ResolvedPlaybackHistoryTarget {
  readonly playlistId: number;
  readonly trackIndex: number;
  readonly entry: PlaybackHistoryEntry;
}

export interface PlaybackHistoryStepResult {
  readonly state: PlaybackHistoryState;
  readonly target: ResolvedPlaybackHistoryTarget | null;
  /** True only when stepping Back (`-1`) with no earlier entry in history. */
  readonly fallbackPrev: boolean;
}

export function createPlaybackHistoryState(): PlaybackHistoryState {
  return {
    entries: [],
    cursor: -1,
    pendingNavigation: null,
    pendingFallbackBack: false,
  };
}

export function buildPlaybackHistoryEntry(
  playlist: Pick<PlaylistSummary, 'id' | 'guid'> | null | undefined,
  playlistId: number,
  trackIndex: number,
  trackId: string,
): PlaybackHistoryEntry {
  const playlistKey = playlist ? playlistHistoryKey(playlist) : `id:${playlistId}`;
  return {
    playlistKey,
    playlistId,
    trackIndex,
    trackId,
  };
}

function samePlaybackHistoryEntry(
  a: PlaybackHistoryEntry | null | undefined,
  b: PlaybackHistoryEntry | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (a.playlistKey !== b.playlistKey) return false;
  if (a.trackId && b.trackId) {
    return a.trackId === b.trackId && a.trackIndex === b.trackIndex;
  }
  return a.trackIndex === b.trackIndex;
}

function samePlaybackTrackIdentity(
  a: PlaybackHistoryEntry | null | undefined,
  b: PlaybackHistoryEntry | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (a.playlistKey !== b.playlistKey) return false;
  if (a.trackId && b.trackId) return a.trackId === b.trackId;
  return a.trackIndex === b.trackIndex;
}

/**
 * Record a currently playing track into browser-style playback history.
 * - Matches `pendingNavigation` without truncating the forward stack.
 * - Ignores stale intermediate history entries arriving while a newer `pendingNavigation` is in flight.
 * - Prepends at index `0` when `pendingFallbackBack` triggered a cold-boot `bridge.prev()`.
 * - Otherwise truncates any forward entries past `cursor` and appends `entry`.
 */
export function recordPlaybackHistoryEntry(
  state: PlaybackHistoryState,
  entry: PlaybackHistoryEntry,
): PlaybackHistoryState {
  if (state.pendingNavigation) {
    if (samePlaybackTrackIdentity(state.pendingNavigation, entry)) {
      const updatedEntries =
        state.cursor >= 0 && state.cursor < state.entries.length
          ? state.entries.map((item, idx) => (idx === state.cursor ? entry : item))
          : state.entries;
      return {
        entries: updatedEntries,
        cursor: state.cursor,
        pendingNavigation: null,
        pendingFallbackBack: false,
      };
    }
    // Rapid double-Back/Forward: ignore stale intermediate confirmation from an earlier step.
    if (state.entries.some((item) => samePlaybackTrackIdentity(item, entry))) {
      return state;
    }
  }

  if (state.pendingFallbackBack) {
    if (state.entries.length === 0) {
      return {
        entries: [entry],
        cursor: 0,
        pendingNavigation: null,
        pendingFallbackBack: false,
      };
    }
    if (samePlaybackTrackIdentity(state.entries[0], entry)) {
      return {
        ...state,
        pendingFallbackBack: false,
      };
    }
    const nextEntries = [entry, ...state.entries];
    if (nextEntries.length > MAX_PLAYBACK_HISTORY) {
      nextEntries.length = MAX_PLAYBACK_HISTORY;
    }
    return {
      entries: nextEntries,
      cursor: 0,
      pendingNavigation: null,
      pendingFallbackBack: false,
    };
  }

  if (
    state.cursor >= 0 &&
    state.cursor < state.entries.length &&
    samePlaybackHistoryEntry(state.entries[state.cursor], entry)
  ) {
    return state;
  }

  const base = state.cursor >= 0 ? state.entries.slice(0, state.cursor + 1) : [];
  base.push(entry);
  if (base.length > MAX_PLAYBACK_HISTORY) {
    base.splice(0, base.length - MAX_PLAYBACK_HISTORY);
  }
  return {
    entries: base,
    cursor: base.length - 1,
    pendingNavigation: null,
    pendingFallbackBack: false,
  };
}

export function markPendingFallbackBack(state: PlaybackHistoryState): PlaybackHistoryState {
  if (state.pendingFallbackBack && state.pendingNavigation === null) return state;
  return {
    ...state,
    pendingNavigation: null,
    pendingFallbackBack: true,
  };
}

export function clearPendingPlaybackNavigation(state: PlaybackHistoryState): PlaybackHistoryState {
  if (state.pendingNavigation === null && !state.pendingFallbackBack) return state;
  return {
    ...state,
    pendingNavigation: null,
    pendingFallbackBack: false,
  };
}

/**
 * Resolve a recorded history entry against live playlists (and active playlist tracks when loaded).
 * Returns `null` if the target playlist or track no longer exists.
 */
function resolvePlaybackHistoryTarget(
  entry: PlaybackHistoryEntry,
  playlists: readonly PlaylistSummary[],
  activePlaylistId: number,
  activeTracks: readonly Pick<Track, 'id'>[],
): ResolvedPlaybackHistoryTarget | null {
  let playlist = playlists.find((p) => playlistHistoryKey(p) === entry.playlistKey) ?? null;
  if (!playlist && entry.playlistKey.startsWith('id:')) {
    playlist = playlists.find((p) => p.id === entry.playlistId) ?? null;
  }
  if (!playlist || playlist.trackCount <= 0) return null;

  let resolvedIndex = entry.trackIndex;
  if (playlist.id === activePlaylistId && activeTracks.length > 0) {
    const atStored = activeTracks[entry.trackIndex];
    if (entry.trackId && atStored?.id === entry.trackId) {
      resolvedIndex = entry.trackIndex;
    } else if (entry.trackId) {
      const relocated = activeTracks.findIndex((t) => t.id === entry.trackId);
      if (relocated >= 0) {
        resolvedIndex = relocated;
      } else {
        // Track was deleted from the loaded active playlist: never fall back to a stale
        // numeric index that now points at an unrelated track (which would play the wrong
        // song and cause recordPlaybackHistoryEntry to truncate the forward stack).
        return null;
      }
    } else if (entry.trackIndex < 0 || entry.trackIndex >= activeTracks.length) {
      return null;
    }
  } else if (entry.trackIndex < 0 || entry.trackIndex >= playlist.trackCount) {
    return null;
  }

  return {
    playlistId: playlist.id,
    trackIndex: resolvedIndex,
    entry: {
      playlistKey: playlistHistoryKey(playlist),
      playlistId: playlist.id,
      trackIndex: resolvedIndex,
      trackId: entry.trackId,
    },
  };
}

/**
 * Step Back (`-1`) or Forward (`+1`) through playback history, skipping any entries
 * whose playlist or track was removed.
 * - Forward (`+1`) with no valid forward entry is a strict no-op (browser behavior).
 * - Back (`-1`) with no valid earlier entry returns `fallbackPrev: true` so the caller
 *   can fall back to foobar2000's native previous-track command on cold boot.
 */
export function stepPlaybackHistory(
  state: PlaybackHistoryState,
  direction: -1 | 1,
  playlists: readonly PlaylistSummary[],
  activePlaylistId: number,
  activeTracks: readonly Pick<Track, 'id'>[],
): PlaybackHistoryStepResult {
  if (state.entries.length === 0 || state.cursor < 0) {
    return {
      state,
      target: null,
      fallbackPrev: direction === -1,
    };
  }

  for (let idx = state.cursor + direction; idx >= 0 && idx < state.entries.length; idx += direction) {
    const candidate = state.entries[idx]!;
    const resolved = resolvePlaybackHistoryTarget(
      candidate,
      playlists,
      activePlaylistId,
      activeTracks,
    );
    if (resolved) {
      return {
        state: {
          entries: state.entries,
          cursor: idx,
          pendingNavigation: resolved.entry,
          pendingFallbackBack: false,
        },
        target: resolved,
        fallbackPrev: false,
      };
    }
  }

  return {
    state,
    target: null,
    fallbackPrev: direction === -1,
  };
}
