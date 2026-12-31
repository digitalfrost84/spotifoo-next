import type { PlaylistSummary } from './types';
import { playlistStorageKey } from './viewPositionStorage';

export const MAX_PLAYLIST_HISTORY = 128;

export type PlaylistIdentity = Pick<PlaylistSummary, 'id' | 'guid'>;

/** Stable key matching `viewPositionStorage.ts` (uppercased GUID when present, else `id:<index>`). */
export function playlistHistoryKey(pl: PlaylistIdentity): string {
  return playlistStorageKey(pl.id, pl.guid);
}

/**
 * Record `active` as the most recently active playlist (top/end of MRU stack).
 * Deduplicates prior occurrences and bounds stack length. Returns the same
 * array reference when `active` is already the top entry.
 */
export function recordActivePlaylist(
  history: readonly string[],
  active: PlaylistIdentity | null | undefined,
): readonly string[] {
  if (!active) return history;
  const key = playlistHistoryKey(active);
  if (history.length > 0 && history[history.length - 1] === key) {
    return history;
  }
  const next = history.filter((k) => k !== key);
  next.push(key);
  if (next.length > MAX_PLAYLIST_HISTORY) {
    next.splice(0, next.length - MAX_PLAYLIST_HISTORY);
  }
  return next;
}

/**
 * Remove keys that no longer exist in `playlists`. Preserves relative MRU order.
 */
export function prunePlaylistHistory(
  history: readonly string[],
  playlists: readonly PlaylistIdentity[],
): readonly string[] {
  if (history.length === 0) return history;
  const valid = new Set(playlists.map((p) => playlistHistoryKey(p)));
  const next = history.filter((k) => valid.has(k));
  return next.length === history.length ? history : next;
}

/**
 * Update MRU history after removing a playlist.
 * - Drops `removedKey` (and `id:<removedId>` when shifting legacy index keys).
 * - Shifts legacy index-only keys (`id:<n>` where `n > removedId`) down by 1
 *   when `shiftLegacyIndices` is true (hosts like foobar2000 where IDs are 0-based
 *   array indices; false for monotonic-ID hosts like MockBridge).
 * - GUID-backed keys are unaffected by index shifts.
 */
export function removePlaylistFromHistory(
  history: readonly string[],
  removed: PlaylistIdentity,
  shiftLegacyIndices: boolean,
): readonly string[] {
  if (history.length === 0) return history;
  const removedKey = playlistHistoryKey(removed);
  const legacyRemovedKey = `id:${removed.id}`;
  const out: string[] = [];
  for (const raw of history) {
    if (raw === removedKey || (shiftLegacyIndices && raw === legacyRemovedKey)) {
      continue;
    }
    let mapped = raw;
    if (shiftLegacyIndices && raw.startsWith('id:')) {
      const parsed = Number.parseInt(raw.slice(3), 10);
      if (Number.isInteger(parsed) && parsed > removed.id) {
        mapped = `id:${parsed - 1}`;
      }
    }
    if (!out.includes(mapped)) {
      out.push(mapped);
    }
  }
  return out;
}

/**
 * Resolve the MRU return target when closing `closingPlaylistId`.
 * Walks `history` from most recent to oldest and returns the first still-existing
 * playlist whose `id !== closingPlaylistId`. Returns `null` when no prior playlist
 * exists in `history` (e.g. cold boot before switching), letting the caller decide
 * whether to apply neighbor fallback.
 */
export function resolvePlaylistCloseMruTarget<T extends PlaylistIdentity>(
  history: readonly string[],
  playlists: readonly T[],
  closingPlaylistId: number,
): T | null {
  if (playlists.length <= 1) return null;
  const remainingByKey = new Map<string, T>();
  for (const p of playlists) {
    if (p.id === closingPlaylistId) continue;
    remainingByKey.set(playlistHistoryKey(p), p);
  }
  for (let i = history.length - 1; i >= 0; i--) {
    const candidate = remainingByKey.get(history[i]!);
    if (candidate) return candidate;
  }
  return null;
}

/**
 * Resolve which remaining playlist should become active when `closingPlaylistId`
 * (the currently active playlist) is closed:
 * 1. Most recently active remaining playlist from `history` (MRU return).
 * 2. Neighbor fallback (`Math.min(closingIdx, remaining.length - 1)`) if no prior
 *    playlist exists in `history`.
 * 3. `null` if no remaining playlist exists.
 */
export function resolvePlaylistCloseTarget<T extends PlaylistIdentity>(
  history: readonly string[],
  playlists: readonly T[],
  closingPlaylistId: number,
): T | null {
  const closingIdx = playlists.findIndex((p) => p.id === closingPlaylistId);
  if (closingIdx < 0 || playlists.length <= 1) return null;

  const mru = resolvePlaylistCloseMruTarget(history, playlists, closingPlaylistId);
  if (mru) return mru;

  const remaining = playlists.filter((p) => p.id !== closingPlaylistId);
  if (remaining.length === 0) return null;
  return remaining[Math.min(closingIdx, remaining.length - 1)] ?? null;
}
