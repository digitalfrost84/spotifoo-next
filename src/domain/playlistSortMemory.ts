import type { PlaylistSortState, PlaylistSummary } from './types';
import { playlistStorageKey } from './viewPositionStorage';

/**
 * Resolves the canonical playlist identity key (`playlistStorageKey(id, guid)`) for a
 * positional playlist index, so per-playlist UI state follows the playlist itself
 * instead of its current position in the host's playlist list.
 */
export function resolvePlaylistKey(playlists: readonly PlaylistSummary[], playlistId: number): string {
  const pl = playlists.find((p) => p.id === playlistId);
  return playlistStorageKey(playlistId, pl?.guid);
}

/**
 * Per-playlist non-destructive view-sort state, keyed by canonical playlist GUID.
 *
 * Keying by GUID (not by positional index) keeps a view sort attached to its playlist
 * when an earlier playlist is closed and indices shift; `prune()` drops entries of
 * playlists that no longer exist.
 */
export class PlaylistSortMemory {
  private readonly entries = new Map<string, PlaylistSortState>();

  get size(): number {
    return this.entries.size;
  }

  get(key: string): PlaylistSortState | undefined {
    return this.entries.get(key);
  }

  set(key: string, sortState: PlaylistSortState): void {
    this.entries.set(key, sortState);
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  /** Removes entries whose playlist is not in `playlists`. Returns the number removed. */
  prune(playlists: readonly PlaylistSummary[]): number {
    if (this.entries.size === 0) return 0;
    const live = new Set(playlists.map((p) => playlistStorageKey(p.id, p.guid)));
    let removed = 0;
    for (const key of Array.from(this.entries.keys())) {
      if (!live.has(key)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}
