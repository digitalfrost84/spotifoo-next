import { describe, expect, it } from 'vitest';
import {
  isCanonicalDefaultPlaylistName,
  normalizeDefaultPlaylistKey,
  normalizePinnedPlaylistKeys,
  partitionPinnedPlaylists,
  reconcileDefaultPlaylistKeyOnRemove,
  removePlaylistFromPinnedKeys,
  resolveDefaultPlaylistKey,
  togglePinnedPlaylistKey,
} from '../src/domain/playlistRoles';
import { parseSettings } from '../src/domain/settings';
import type { PlaylistSummary } from '../src/domain/types';

function makePlaylist(id: number, name: string, guid?: string): PlaylistSummary {
  return {
    id,
    guid,
    name,
    trackCount: 10,
    isActive: id === 0,
    isPlaying: false,
  };
}

describe('playlistRoles (default highlight & pinned playlists)', () => {
  it('auto-detects canonical Default playlist case-insensitively when no override is set', () => {
    const playlists = [
      makePlaylist(0, 'New Playlist', 'g-0'),
      makePlaylist(1, 'Default', 'g-default'),
      makePlaylist(2, 'Rock', 'g-2'),
    ];
    expect(isCanonicalDefaultPlaylistName('Default')).toBe(true);
    expect(isCanonicalDefaultPlaylistName('  default  ')).toBe(true);
    expect(isCanonicalDefaultPlaylistName('Default (2)')).toBe(false);
    expect(resolveDefaultPlaylistKey(playlists, null)).toBe('G-DEFAULT');
  });

  it('honors explicit default-playlist override and explicit disable ("")', () => {
    const playlists = [
      makePlaylist(0, 'Default', 'g-default'),
      makePlaylist(1, 'Incoming', 'g-incoming'),
    ];
    expect(resolveDefaultPlaylistKey(playlists, 'G-INCOMING')).toBe('G-INCOMING');
    expect(resolveDefaultPlaylistKey(playlists, '')).toBeNull();
    // Stale deleted override falls back gracefully to canonical Default
    expect(resolveDefaultPlaylistKey(playlists, 'G-DELETED')).toBe('G-DEFAULT');
  });

  it('partitions pinned playlists to top while preserving order inside both groups', () => {
    const playlists = [
      makePlaylist(0, 'Alpha', 'g-a'),
      makePlaylist(1, 'Default', 'g-d'),
      makePlaylist(2, 'Beta', 'g-b'),
      makePlaylist(3, 'Gamma', 'g-g'),
    ];
    const part = partitionPinnedPlaylists(playlists, ['G-G', 'G-D']);
    expect(part.pinned.map((p) => p.name)).toEqual(['Default', 'Gamma']);
    expect(part.rest.map((p) => p.name)).toEqual(['Alpha', 'Beta']);
    expect(part.ordered.map((p) => p.name)).toEqual(['Default', 'Gamma', 'Alpha', 'Beta']);
  });

  it('toggles, deduplicates, and persists pinned/default settings cleanly', () => {
    let pins = togglePinnedPlaylistKey([], 'guid:g-d');
    expect(pins).toEqual(['guid:g-d']);
    pins = togglePinnedPlaylistKey(pins, 'guid:g-a');
    expect(pins).toEqual(['guid:g-d', 'guid:g-a']);
    pins = togglePinnedPlaylistKey(pins, 'guid:g-d');
    expect(pins).toEqual(['guid:g-a']);

    expect(normalizePinnedPlaylistKeys([' guid:a ', '', 'guid:a', 42, 'guid:b'])).toEqual([
      'guid:a',
      'guid:b',
    ]);
    expect(normalizeDefaultPlaylistKey(undefined)).toBeNull();
    expect(normalizeDefaultPlaylistKey('')).toBe('');
    expect(normalizeDefaultPlaylistKey(' guid:x ')).toBe('guid:x');

    const parsed = parseSettings({
      pinnedPlaylistKeys: ['guid:g-d', 'guid:g-d'],
      defaultPlaylistKey: 'guid:g-d',
    });
    expect(parsed.pinnedPlaylistKeys).toEqual(['guid:g-d']);
    expect(parsed.defaultPlaylistKey).toBe('guid:g-d');
  });

  it('reconciles pinned and default keys on playlist removal without orphans or legacy index jumps', () => {
    // GUID-backed playlists: removes dead key, preserves unaffected GUIDs
    const removedGuid = makePlaylist(1, 'Pinned', 'g-pin');
    expect(removePlaylistFromPinnedKeys(['G-PIN', 'G-OTHER'], removedGuid, true)).toEqual([
      'G-OTHER',
    ]);
    expect(reconcileDefaultPlaylistKeyOnRemove('G-PIN', removedGuid, true)).toBeNull();
    expect(reconcileDefaultPlaylistKeyOnRemove('G-OTHER', removedGuid, true)).toBe('G-OTHER');
    // Preserves explicit disable ("") and auto-detect (null)
    expect(reconcileDefaultPlaylistKeyOnRemove('', removedGuid, true)).toBe('');
    expect(reconcileDefaultPlaylistKeyOnRemove(null, removedGuid, true)).toBeNull();

    // Legacy index-only keys (foobar2000 0-based shift): drops removed index, shifts > removed down by 1
    const removedLegacy = makePlaylist(1, 'Temp');
    expect(removePlaylistFromPinnedKeys(['id:0', 'id:1', 'id:2', 'id:4'], removedLegacy, true)).toEqual([
      'id:0',
      'id:1',
      'id:3',
    ]);
    expect(reconcileDefaultPlaylistKeyOnRemove('id:2', removedLegacy, true)).toBe('id:1');
    expect(reconcileDefaultPlaylistKeyOnRemove('id:1', removedLegacy, true)).toBeNull();
    expect(reconcileDefaultPlaylistKeyOnRemove('id:0', removedLegacy, true)).toBe('id:0');

    // Monotonic-ID hosts (MockBridge, shiftLegacyIndices=false): never shifts remaining indices
    expect(removePlaylistFromPinnedKeys(['id:1', 'id:2'], removedLegacy, false)).toEqual(['id:2']);
    expect(reconcileDefaultPlaylistKeyOnRemove('id:2', removedLegacy, false)).toBe('id:2');
  });
});
