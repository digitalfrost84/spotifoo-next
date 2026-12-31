import { describe, expect, it } from 'vitest';
import { BoundedPlaylistTrackCache } from '../src/bridge/playlistTrackCache';
import { tracksSnapshotsEqual } from '../src/bridge/sdkTrackMapper';
import { computeVirtualWindow, buildVirtualIndex, quantizeVirtualWindow } from '../src/domain/virtualList';
import { computeMetrics } from '../src/domain/scale';
import type { DisplayRow, Track } from '../src/domain/types';

function makeTracks(count: number, prefix = 't'): Track[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}:${i}`,
    playlistIndex: i,
    path: `Z:\\Music\\${prefix}\\${i}.flac`,
    title: `Track ${i}`,
    artist: 'Artist',
    albumArtist: 'Artist',
    album: 'Album',
    trackNumber: i + 1,
    discNumber: 1,
    date: '2025',
    genre: 'Rock',
    duration: 180,
    bitrate: 900,
    codec: 'FLAC',
    rating: 0,
    playCount: 0,
  }));
}

describe('BoundedPlaylistTrackCache (writer fencing, LRU bounds, SoR probe)', () => {
  it('fences slow stale fetches that started before an invalidation', () => {
    let t = 100;
    const cache = new BoundedPlaylistTrackCache({ now: () => t });

    const slowToken = cache.beginFetch(0);
    t += 50;
    // Playlist mutates while slowToken is in flight
    cache.invalidatePlaylist(0);
    t += 50;

    const committed = cache.commitFetch(slowToken, {
      playlistGuid: '{AAA}',
      contentVersion: 'v1',
      total: 5,
      tracks: makeTracks(5, 'stale'),
    });
    expect(committed).toBe(false);
    expect(cache.get(0)).toBeUndefined();
  });

  it('rejects out-of-order older fetch after a newer fetch already committed', () => {
    let t = 100;
    const cache = new BoundedPlaylistTrackCache({ now: () => t });

    const older = cache.beginFetch(0);
    t += 10;
    const newer = cache.beginFetch(0);
    t += 10;

    expect(
      cache.commitFetch(newer, {
        playlistGuid: '{AAA}',
        contentVersion: 'v2',
        total: 3,
        tracks: makeTracks(3, 'fresh'),
      }),
    ).toBe(true);

    expect(
      cache.commitFetch(older, {
        playlistGuid: '{AAA}',
        contentVersion: 'v1',
        total: 3,
        tracks: makeTracks(3, 'old'),
      }),
    ).toBe(false);

    expect(cache.get(0)?.contentVersion).toBe('v2');
  });

  it('never caches incomplete payloads or playlists above hard ceiling', () => {
    const cache = new BoundedPlaylistTrackCache({
      maxPlaylists: 4,
      maxTotalTracks: 1_000,
      hardMaxSinglePlaylistTracks: 1_500,
    });
    const tok1 = cache.beginFetch(0);
    // Incomplete: tracks.length (4) !== total (10)
    expect(
      cache.commitFetch(tok1, {
        playlistGuid: '{A}',
        contentVersion: 'v1',
        total: 10,
        tracks: makeTracks(4),
      }),
    ).toBe(false);

    // Oversized single playlist (> hard ceiling)
    const tok2 = cache.beginFetch(1);
    expect(
      cache.commitFetch(tok2, {
        playlistGuid: '{B}',
        contentVersion: 'v1',
        total: 1_600,
        tracks: makeTracks(1_600),
      }),
    ).toBe(false);

    expect(cache.playlistCount).toBe(0);
  });

  it('enforces dual LRU bounds (maxPlaylists and maxTotalTracks)', () => {
    let t = 1;
    const cache = new BoundedPlaylistTrackCache({
      maxPlaylists: 3,
      maxTotalTracks: 1_000,
      hardMaxSinglePlaylistTracks: 2_000,
      now: () => ++t,
    });

    for (const plId of [0, 1, 2]) {
      const tok = cache.beginFetch(plId);
      expect(
        cache.commitFetch(tok, {
          playlistGuid: `{P${plId}}`,
          contentVersion: 'v1',
          total: 400,
          tracks: makeTracks(400, `p${plId}`),
        }),
      ).toBe(true);
    }

    // Adding 3rd playlist (3 × 400 = 1200 > 1000) evicts oldest (pl 0)
    expect(cache.get(0)).toBeUndefined();
    expect(cache.get(1)).toBeDefined();
    expect(cache.get(2)).toBeDefined();
    expect(cache.cachedTrackCount).toBe(800);
  });

  it('requires matching non-null contentVersion, total, and playlistGuid on probe', () => {
    const cache = new BoundedPlaylistTrackCache();
    const tok = cache.beginFetch(0);
    cache.commitFetch(tok, {
      playlistGuid: '{GUID-1}',
      contentVersion: 'v42',
      total: 10,
      tracks: makeTracks(10),
    });
    const entry = cache.get(0)!;

    expect(cache.matchesProbe(entry, { playlistGuid: '{GUID-1}', contentVersion: 'v42', total: 10 })).toBe(true);
    expect(cache.matchesProbe(entry, { playlistGuid: '{GUID-1}', contentVersion: 'v43', total: 10 })).toBe(false);
    expect(cache.matchesProbe(entry, { playlistGuid: '{GUID-1}', contentVersion: null, total: 10 })).toBe(false);
    expect(cache.matchesProbe(entry, { playlistGuid: '{GUID-1}', contentVersion: 'v42', total: 11 })).toBe(false);
    expect(cache.matchesProbe(entry, { playlistGuid: '{GUID-2}', contentVersion: 'v42', total: 10 })).toBe(false);
  });

  it('fences patchCachedTracks by expectedEpoch and preserves LRU order without disturbing peek()', () => {
    let t = 10;
    const cache = new BoundedPlaylistTrackCache({ maxPlaylists: 2, now: () => ++t });
    const tok0 = cache.beginFetch(0);
    cache.commitFetch(tok0, { playlistGuid: '{P0}', contentVersion: 'v1', total: 2, tracks: makeTracks(2, 'p0') });
    const tok1 = cache.beginFetch(1);
    cache.commitFetch(tok1, { playlistGuid: '{P1}', contentVersion: 'v1', total: 2, tracks: makeTracks(2, 'p1') });

    const peeked0 = cache.peek(0)!;
    const staleEpoch = peeked0.epoch - 1;
    const updated0 = peeked0.tracks.map((tr, i) => (i === 0 ? { ...tr, artist: '' } : tr));

    // Stale expectedEpoch must be rejected
    expect(cache.patchCachedTracks(0, updated0, staleEpoch)).toBe(false);
    expect(cache.peek(0)?.tracks[0]?.artist).toBe('Artist');

    // Matching expectedEpoch commits and bumps epoch
    expect(cache.patchCachedTracks(0, updated0, peeked0.epoch)).toBe(true);
    expect(cache.peek(0)?.tracks[0]?.artist).toBe('');
    expect(cache.peek(0)!.epoch).toBeGreaterThan(peeked0.epoch);

    // Second patch with the now-stale previous epoch must be rejected
    expect(cache.patchCachedTracks(0, makeTracks(2, 'old'), peeked0.epoch)).toBe(false);
  });

  it('commits in-place structural mutations with updated contentVersion, total, and epoch fencing', () => {
    let t = 10;
    const cache = new BoundedPlaylistTrackCache({ maxPlaylists: 3, now: () => ++t });
    const tok0 = cache.beginFetch(0);
    cache.commitFetch(tok0, {
      playlistGuid: '{P0}',
      contentVersion: 'v1',
      total: 4,
      tracks: makeTracks(4, 'p0'),
    });

    const staleFetch = cache.beginFetch(0);
    const before = cache.peek(0)!;
    const nextTracks = makeTracks(3, 'p0-after');

    // Empty contentVersion or wrong epoch fails closed
    expect(
      cache.commitMutation(0, { tracks: nextTracks, contentVersion: '', expectedEpoch: before.epoch }),
    ).toBe(false);
    expect(
      cache.commitMutation(0, { tracks: nextTracks, contentVersion: 'v2', expectedEpoch: before.epoch - 1 }),
    ).toBe(false);

    // Valid mutation updates tracks, total, contentVersion, and cachedTrackCount atomically
    expect(
      cache.commitMutation(0, { tracks: nextTracks, contentVersion: 'v2', expectedEpoch: before.epoch }),
    ).toBe(true);
    expect(cache.peek(0)?.contentVersion).toBe('v2');
    expect(cache.peek(0)?.total).toBe(3);
    expect(cache.cachedTrackCount).toBe(3);

    // Older in-flight fetch started before mutation is now fenced
    expect(
      cache.commitFetch(staleFetch, {
        playlistGuid: '{P0}',
        contentVersion: 'v1',
        total: 4,
        tracks: makeTracks(4, 'stale'),
      }),
    ).toBe(false);
    expect(cache.peek(0)?.contentVersion).toBe('v2');
  });
});

describe('quantizeVirtualWindow', () => {
  it('always covers the raw virtual window while snapping outward to quantum boundaries', () => {
    const tracks = makeTracks(500);
    const rows: DisplayRow[] = tracks.map((track, i) => ({
      kind: 'track',
      key: `t:${i}`,
      track,
      groupKey: 'flat',
      stripeIndex: i,
    }));
    const metrics = computeMetrics(1, 1, 'comfortable');
    const vIdx = buildVirtualIndex(rows, metrics);

    for (let scrollTop = 0; scrollTop <= vIdx.totalHeight; scrollTop += 173) {
      const raw = computeVirtualWindow(vIdx, scrollTop, 600, 14);
      const q = quantizeVirtualWindow(raw, rows.length, 8);
      expect(q.startIndex).toBeLessThanOrEqual(raw.startIndex);
      expect(q.endIndex).toBeGreaterThanOrEqual(raw.endIndex);
      expect(q.startIndex % 8).toBe(0);
      expect(q.endIndex <= rows.length).toBe(true);
    }
  });
});

describe('Playlist snapshot comparison and fetch currency', () => {
  it('reports a fetch token stale once a metadb patch bumps the playlist epoch', () => {
    let t = 100;
    const cache = new BoundedPlaylistTrackCache({ now: () => t });
    const first = cache.beginFetch(0);
    expect(cache.commitFetch(first, { playlistGuid: '{A}', contentVersion: 'v1', total: 3, tracks: makeTracks(3) })).toBe(true);
    t += 10;
    const reconcile = cache.beginFetch(0);
    expect(cache.isFetchCurrent(reconcile)).toBe(true);
    const entry = cache.peek(0)!;
    expect(cache.patchCachedTracks(0, makeTracks(3, 'patched'), entry.epoch)).toBe(true);
    expect(cache.isFetchCurrent(reconcile)).toBe(false);
    expect(cache.isFetchCurrent(cache.beginFetch(0))).toBe(true);
  });

  it('treats genre, codec, bitrate, path, subsong and MusicBrainz edits as snapshot changes', () => {
    const base = makeTracks(2);
    expect(tracksSnapshotsEqual(base, makeTracks(2))).toBe(true);
    const edits: Array<Partial<Track>> = [
      { genre: 'Jazz' },
      { codec: 'MP3' },
      { bitrate: 320 },
      { path: 'Z:\\Music\\moved\\0.flac' },
      { subsong: 2 },
      { mbReleaseGroupId: 'b1a9c0e9-d987-4042-ae91-78d6a3267d69' },
      { mbAlbumId: 'f5093c06-23e3-404f-aeaa-40f72885ee3a' },
      { comment: 'Vinyl rip' },
    ];
    for (const edit of edits) {
      const next = makeTracks(2);
      next[0] = { ...next[0]!, ...edit };
      expect(tracksSnapshotsEqual(base, next)).toBe(false);
    }
  });
});
