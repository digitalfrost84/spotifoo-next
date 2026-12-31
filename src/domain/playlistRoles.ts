import type { PlaylistSummary } from './types';
import { playlistStorageKey } from './viewPositionStorage';

const MAX_PINNED_PLAYLISTS = 64;

/** True when a playlist uses foobar2000's canonical out-of-the-box Default name. */
export function isCanonicalDefaultPlaylistName(name: string): boolean {
  return name.trim().toLowerCase() === 'default';
}

/** Sanitizes an untrusted persisted pinned-key list (deduplicated, bounded). */
export function normalizePinnedPlaylistKeys(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const clean = entry.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_PINNED_PLAYLISTS) break;
  }
  return out;
}

/**
 * Sanitizes an untrusted persisted default-playlist key:
 * - `null`: auto-detect canonical `"Default"` playlist
 * - `""`: explicitly disabled (no default playlist highlighted)
 * - non-empty string: explicit playlist storage key (`guid:...` or `id:...`)
 */
export function normalizeDefaultPlaylistKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim();
  return clean;
}

/**
 * Resolves which playlist (by stable storage key) currently carries the Default role.
 * Returns `null` if explicitly disabled or if no matching playlist exists.
 */
export function resolveDefaultPlaylistKey(
  playlists: readonly PlaylistSummary[],
  defaultPlaylistKey: string | null,
): string | null {
  if (defaultPlaylistKey === '') return null;
  if (defaultPlaylistKey) {
    const match = playlists.find((pl) => playlistStorageKey(pl.id, pl.guid) === defaultPlaylistKey);
    if (match) return defaultPlaylistKey;
  }
  const canonical = playlists.find((pl) => isCanonicalDefaultPlaylistName(pl.name));
  return canonical ? playlistStorageKey(canonical.id, canonical.guid) : null;
}

/** Toggles a playlist key in the pinned set, returning a new normalized array. */
export function togglePinnedPlaylistKey(
  pinnedKeys: readonly string[],
  key: string,
): string[] {
  const clean = key.trim();
  if (!clean) return normalizePinnedPlaylistKeys(pinnedKeys);
  const current = normalizePinnedPlaylistKeys(pinnedKeys);
  if (current.includes(clean)) {
    return current.filter((k) => k !== clean);
  }
  return [...current, clean].slice(0, MAX_PINNED_PLAYLISTS);
}

export interface PartitionedPlaylists {
  readonly pinned: PlaylistSummary[];
  readonly rest: PlaylistSummary[];
  readonly ordered: PlaylistSummary[];
}

/**
 * Partitions playlists into explicitly pinned items (top) and the remaining list,
 * preserving foobar2000's order inside each group without silently rearranging unpinned items.
 */
export function partitionPinnedPlaylists(
  playlists: readonly PlaylistSummary[],
  pinnedKeys: readonly string[],
): PartitionedPlaylists {
  if (pinnedKeys.length === 0) {
    const rest = [...playlists];
    return { pinned: [], rest, ordered: rest };
  }
  const pinnedSet = new Set(pinnedKeys);
  const pinned: PlaylistSummary[] = [];
  const rest: PlaylistSummary[] = [];
  for (const pl of playlists) {
    const key = playlistStorageKey(pl.id, pl.guid);
    if (pinnedSet.has(key)) {
      pinned.push(pl);
    } else {
      rest.push(pl);
    }
  }
  return {
    pinned,
    rest,
    ordered: pinned.length > 0 ? [...pinned, ...rest] : rest,
  };
}

/**
 * Reconciles `pinnedPlaylistKeys` after a playlist is removed:
 * - Drops the removed playlist's key (and legacy `id:<removed.id>` when shifting).
 * - Shifts legacy index-only keys (`id:<n>` where `n > removed.id`) down by 1
 *   when `shiftLegacyIndices` is true (hosts like foobar2000 where IDs are 0-based
 *   array indices; false for monotonic-ID hosts like MockBridge).
 * - GUID-backed keys are unaffected by index shifts.
 */
export function removePlaylistFromPinnedKeys(
  pinnedKeys: readonly string[],
  removed: Pick<PlaylistSummary, 'id' | 'guid'>,
  shiftLegacyIndices: boolean,
): string[] {
  if (pinnedKeys.length === 0) return [];
  const removedKey = playlistStorageKey(removed.id, removed.guid);
  const legacyRemovedKey = `id:${removed.id}`;
  const out: string[] = [];
  for (const raw of pinnedKeys) {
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
 * Reconciles `defaultPlaylistKey` after a playlist is removed:
 * - Preserves `null` (auto-detect) and `""` (explicitly disabled).
 * - Clears to `null` if the removed playlist was the explicit default.
 * - Shifts legacy index-only keys (`id:<n>` where `n > removed.id`) down by 1
 *   when `shiftLegacyIndices` is true.
 */
export function reconcileDefaultPlaylistKeyOnRemove(
  defaultPlaylistKey: string | null,
  removed: Pick<PlaylistSummary, 'id' | 'guid'>,
  shiftLegacyIndices: boolean,
): string | null {
  if (defaultPlaylistKey === null || defaultPlaylistKey === '') {
    return defaultPlaylistKey;
  }
  const removedKey = playlistStorageKey(removed.id, removed.guid);
  const legacyRemovedKey = `id:${removed.id}`;
  if (defaultPlaylistKey === removedKey || (shiftLegacyIndices && defaultPlaylistKey === legacyRemovedKey)) {
    return null;
  }
  if (shiftLegacyIndices && defaultPlaylistKey.startsWith('id:')) {
    const parsed = Number.parseInt(defaultPlaylistKey.slice(3), 10);
    if (Number.isInteger(parsed) && parsed > removed.id) {
      return `id:${parsed - 1}`;
    }
  }
  return defaultPlaylistKey;
}
