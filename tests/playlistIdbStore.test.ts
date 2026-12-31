import { describe, expect, it } from 'vitest';
import { decodeTracksFromIdb, encodeTracksForIdb } from '../src/bridge/playlistIdbStore';
import { tracksSnapshotsEqual } from '../src/bridge/sdkTrackMapper';
import type { Track } from '../src/domain/types';

function makeTrack(overrides: Partial<Track> & { playlistIndex: number }): Track {
  const idx = overrides.playlistIndex;
  const path = overrides.path ?? `Z:\\Musik\\Artist\\Album\\${String(idx + 1).padStart(2, '0')} Track.flac`;
  const subsong = overrides.subsong ?? 0;
  const id = overrides.id ?? (subsong > 0 ? `${path}|subsong:${subsong}` : path);
  return {
    id,
    path,
    subsong,
    title: `Track ${idx + 1}`,
    artist: 'Opeth',
    albumArtist: 'Opeth',
    album: 'Blackwater Park',
    trackNumber: idx + 1,
    discNumber: 1,
    date: '2001',
    genre: 'Progressive Metal',
    duration: 412.5,
    bitrate: 1024,
    codec: 'FLAC',
    rating: 4,
    playCount: 7,
    ...overrides,
  };
}

describe('playlistIdbStore compact columnar codec', () => {
  it('round-trips standard, subsong, sparse/dense optional fields, and custom IDs losslessly', () => {
    const tracks: Track[] = [
      makeTrack({
        playlistIndex: 0,
        sampleRate: 96000,
        bitDepth: 24,
        label: 'Music For Nations',
        catalogNumber: 'MFN 264',
        media: 'Vinyl',
        releaseCountry: 'UK',
        originalDate: '2001',
        dynamicRange: 'DR11',
        replaygainAlbumGain: '-6.84 dB',
        replaygainAlbumPeak: '0.988553',
        comment: 'Needledrop',
        rawDisc: 'A',
        discSubtitle: 'Side A',
        rawTrack: 'A1',
        mbReleaseGroupId: 'rg-1',
        mbAlbumId: 'alb-1',
        directory: '2001 Vinyl',
        artworkUrl: 'blob:test-0',
      }),
      makeTrack({
        playlistIndex: 1,
        path: 'Z:\\Musik\\Artist\\Cue\\album.flac',
        subsong: 2,
        rating: 0,
        playCount: 0,
        rawDisc: '1',
        rawTrack: '02',
      }),
      makeTrack({
        playlistIndex: 2,
        id: 'mock:custom-id-2',
        path: 'relative-file.mp3',
        title: 'Title with \0 null byte',
        codec: 'MP3',
        bitrate: 320,
        rawDisc: '1',
        rawTrack: '03',
      }),
      makeTrack({
        playlistIndex: 3,
        path: '/mnt/music/Album/04.flac',
        artist: 'Katatonia',
        albumArtist: 'Katatonia',
        album: 'The Great Cold Distance',
        rawDisc: '1',
        rawTrack: '04',
      }),
    ];

    const packed = encodeTracksForIdb(tracks);
    // Repeated album directory prefix is deduplicated in `dirs`
    expect(packed.dirs.length).toBeLessThanOrEqual(tracks.length);
    // Standard tracks omit customId; only 1 track has a custom ID -> sparse column
    expect(packed.customId).toBeDefined();
    expect(Array.isArray(packed.titles)).toBe(true); // fallback for \0
    expect(typeof packed.fileNames).toBe('string'); // \0-joined single string

    const decoded = decodeTracksFromIdb(packed);
    expect(decoded).not.toBeNull();
    expect(decoded).toHaveLength(tracks.length);
    expect(tracksSnapshotsEqual(tracks, decoded!)).toBe(true);
    expect(decoded![0]?.artworkUrl).toBe('blob:test-0');
    expect(decoded![0]?.directory).toBe('2001 Vinyl');
    expect(decoded![1]?.id).toBe('Z:\\Musik\\Artist\\Cue\\album.flac|subsong:2');
    expect(decoded![1]?.subsong).toBe(2);
    expect(decoded![2]?.id).toBe('mock:custom-id-2');
    expect(decoded![2]?.title).toBe('Title with \0 null byte');
    expect(decoded![3]?.path).toBe('/mnt/music/Album/04.flac');
  });

  it('handles empty playlists and rejects malformed packed tables gracefully', () => {
    const empty = encodeTracksForIdb([]);
    expect(decodeTracksFromIdb(empty)).toEqual([]);

    const valid = encodeTracksForIdb([makeTrack({ playlistIndex: 0 })]);
    expect(decodeTracksFromIdb({ ...valid, n: 2 })).toBeNull();
    expect(decodeTracksFromIdb({ ...valid, fileNames: 'a\0b' })).toBeNull();
  });
});
