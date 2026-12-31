import { describe, expect, it } from 'vitest';
import {
  mapSdkTrack,
  PLAYLIST_TRACK_FIELDS,
  PLAYLIST_TRACK_FORMATS,
  PLAYLIST_TRACK_PACKED_FORMATS,
  tracksSnapshotsEqual,
} from '../src/bridge/sdkTrackMapper';
import { buildDisplayRows } from '../src/domain/grouping';
import {
  detectReleaseMedium,
  formatHiResBadge,
  formatReleaseLabelCatalog,
  formatReplayGainPeak,
  formatSignedDb,
  normalizeDynamicRange,
  parseReplayGainDb,
  parseReplayGainPeak,
  resolveAlbumReplayGain,
  resolveOriginalYear,
} from '../src/domain/releaseInfo';
import { DEFAULT_SETTINGS, parseSettings } from '../src/domain/settings';
import type { Track } from '../src/domain/types';

function makeTrack(index: number, overrides: Partial<Track> = {}): Track {
  return {
    id: `t:${index}`,
    playlistIndex: index,
    path: `M:\\Music\\Artist\\Album\\${String(index + 1).padStart(2, '0')}.flac`,
    title: `Track ${index + 1}`,
    artist: 'Opeth',
    albumArtist: 'Opeth',
    album: 'Morningrise',
    trackNumber: index + 1,
    discNumber: 1,
    date: '1996',
    genre: 'Progressive Metal',
    duration: 300,
    bitrate: 950,
    codec: 'FLAC',
    rating: 0,
    playCount: 0,
    ...overrides,
  };
}

describe('releaseInfo domain logic', () => {
  it('never misclassifies CD (LP) as vinyl while detecting real vinyl releases across tags/paths/comments/catno', () => {
    expect(detectReleaseMedium({ media: 'CD (LP)', album: 'Warp Riders' })).toBeUndefined();
    expect(detectReleaseMedium({ media: 'CD', album: 'Album (Vinyl Bonus)' })).toBeUndefined();
    expect(detectReleaseMedium({ media: '12" Vinyl' })).toBe('vinyl');
    expect(detectReleaseMedium({ media: 'Vinyl LP, Album' })).toBe('vinyl');
    expect(detectReleaseMedium({ media: 'Hybrid SACD' })).toBe('sacd');
    expect(detectReleaseMedium({ media: 'WEB-DL' })).toBe('web');

    // Untagged media fallback: folder / title / comment / LP catalog suffix
    expect(
      detectReleaseMedium({
        path: 'M:\\Music to import\\Porcupine Tree - We Lost The Skyline (2008) [24-bit 96kHZ vinyl rip]\\01.flac',
      }),
    ).toBe('vinyl');
    expect(
      detectReleaseMedium({
        comment: 'rip by WPW\nRega P5 turntable (glass platter)',
      }),
    ).toBe('vinyl');
    expect(
      detectReleaseMedium({
        catalogNumber: 'Bobv098lp',
      }),
    ).toBe('vinyl');
    expect(
      detectReleaseMedium({
        path: 'M:\\Tauschordner\\Michael Jackson - Thriller [2022 MFSL SACD 24-88.2]\\01.flac',
      }),
    ).toBe('sacd');
  });

  it('formats hi-res badges only above standard 16-bit / 48 kHz', () => {
    expect(formatHiResBadge(16, 44100)).toBeUndefined();
    expect(formatHiResBadge(16, 48000)).toBeUndefined();
    expect(formatHiResBadge(undefined, 44100)).toBeUndefined();
    expect(formatHiResBadge(24, 96000)).toBe('24/96');
    expect(formatHiResBadge(24, 88200)).toBe('24/88.2');
    expect(formatHiResBadge(24, 192000)).toBe('24/192');
    expect(formatHiResBadge(24, 48000)).toBe('24/48');
    expect(formatHiResBadge(24, 44100)).toBe('24/44.1');
  });

  it('normalizes originalYear (rejecting 0000 / equal years) and dynamicRange cleanly', () => {
    expect(resolveOriginalYear('0000', '1986')).toBeUndefined();
    expect(resolveOriginalYear('1976-03', '1976')).toBeUndefined();
    expect(resolveOriginalYear('1976-03', '2006')).toBe('1976');
    expect(normalizeDynamicRange('14')).toBe('DR14');
    expect(normalizeDynamicRange('DR10')).toBe('DR10');
    expect(normalizeDynamicRange('0')).toBeUndefined();
    expect(normalizeDynamicRange('abc')).toBeUndefined();
  });

  it('parses, formats, and aggregates album ReplayGain honestly across uniform, positive, zero, mixed, partial, and corrupt tags', () => {
    expect(parseReplayGainDb('-7.42 dB')).toBe(-7.42);
    expect(parseReplayGainDb('+1.23 dB')).toBe(1.23);
    expect(parseReplayGainDb('\u22127,42 db')).toBe(-7.42);
    expect(parseReplayGainDb('-0.00 dB')).toBe(0);
    expect(parseReplayGainDb('+0.00 dB')).toBe(0);
    expect(parseReplayGainDb('-7.4')).toBe(-7.4);
    expect(parseReplayGainDb('?')).toBeUndefined();
    expect(parseReplayGainDb('')).toBeUndefined();
    expect(parseReplayGainDb('-99.9 dB')).toBeUndefined();
    expect(parseReplayGainDb('abc')).toBeUndefined();

    expect(parseReplayGainPeak('0.988553')).toBeCloseTo(0.988553, 6);
    expect(parseReplayGainPeak('1,042180')).toBeCloseTo(1.04218, 6);
    expect(parseReplayGainPeak('0.000000')).toBeUndefined();
    expect(parseReplayGainPeak('-0.5')).toBeUndefined();
    expect(parseReplayGainPeak('12.5')).toBeUndefined();

    // Symmetric rounding & zero canonicalization (never `−0.0 dB`)
    expect(formatSignedDb(-9.15, 1)).toBe('\u22129.2 dB');
    expect(formatSignedDb(1.45, 1)).toBe('+1.5 dB');
    expect(formatSignedDb(-0.04, 1)).toBe('0.0 dB');
    expect(formatSignedDb(-0.001, 2)).toBe('0.00 dB');
    expect(formatReplayGainPeak(0.988553)).toBe('0.989');

    // Uniform complete album
    const uniform = [
      makeTrack(0, { replaygainAlbumGain: '-6.84 dB', replaygainAlbumPeak: '0.988553' }),
      makeTrack(1, { replaygainAlbumGain: '-6.84 dB', replaygainAlbumPeak: '0.988553' }),
    ];
    expect(resolveAlbumReplayGain(uniform, 0, 2)).toEqual({
      badgeLabel: 'RG \u22126.8 dB',
      minGainDb: -6.84,
      maxGainDb: -6.84,
      maxPeak: 0.988553,
      taggedCount: 2,
      totalCount: 2,
      isMixed: false,
      isPartial: false,
    });

    // Multi-disc album with distinct per-disc album gains -> honest range + max peak
    const mixed = [
      makeTrack(0, { discNumber: 1, replaygainAlbumGain: '-7.42 dB', replaygainAlbumPeak: '0.971000' }),
      makeTrack(1, { discNumber: 2, replaygainAlbumGain: '-8.10 dB', replaygainAlbumPeak: '1.012400' }),
    ];
    expect(resolveAlbumReplayGain(mixed, 0, 2)).toEqual({
      badgeLabel: 'RG \u22128.1\u2026\u22127.4 dB',
      minGainDb: -8.1,
      maxGainDb: -7.42,
      maxPeak: 1.0124,
      taggedCount: 2,
      totalCount: 2,
      isMixed: true,
      isPartial: false,
    });

    // Partial coverage (2 of 3 tracks tagged) -> shows honest `· 2/3` coverage cue
    const partial = [
      makeTrack(0, { replaygainAlbumGain: '+1.45 dB', replaygainAlbumPeak: '0.891251' }),
      makeTrack(1, { replaygainAlbumGain: '+1.45 dB', replaygainAlbumPeak: '0.891251' }),
      makeTrack(2, {}),
    ];
    expect(resolveAlbumReplayGain(partial, 0, 3)).toEqual({
      badgeLabel: 'RG +1.5 dB \u00b7 2/3',
      minGainDb: 1.45,
      maxGainDb: 1.45,
      maxPeak: 0.891251,
      taggedCount: 2,
      totalCount: 3,
      isMixed: false,
      isPartial: true,
    });

    // Untagged album -> omitted cleanly
    expect(resolveAlbumReplayGain([makeTrack(0), makeTrack(1)], 0, 2)).toBeUndefined();
  });

  it('formats compact Label · Catalog · Country strings without duplicating country', () => {
    expect(
      formatReleaseLabelCatalog({
        label: 'Back on Black',
        catalogNumber: 'Bobv098lp',
        country: 'GB',
      }),
    ).toBe('Back on Black · Bobv098lp · GB');
    expect(
      formatReleaseLabelCatalog({
        label: 'EMI US',
        catalogNumber: 'ST-12274',
        country: 'US',
      }),
    ).toBe('EMI US · ST-12274');
  });

  it('splits consecutive editions with identical album titles into separate headers while keeping CD1/CD2 subfolders intact', () => {
    const tracks: Track[] = [
      makeTrack(0, {
        albumArtist: 'Led Zeppelin',
        album: 'Presence',
        date: '2006',
        originalDate: '1976-03',
        path: 'M:\\Music\\Led Zeppelin\\1976 - Presence - 2006 Classic Records RTH 3001-45 12_ Vinyl\\01.flac',
        label: 'Classic Records',
        catalogNumber: 'RTH 3001-45',
        media: '12" Vinyl',
        dynamicRange: '14',
        bitDepth: 24,
        sampleRate: 96000,
      }),
      makeTrack(1, {
        albumArtist: 'Led Zeppelin',
        album: 'Presence',
        date: '2006',
        originalDate: '1976-03',
        path: 'M:\\Music\\Led Zeppelin\\1976 - Presence - 2006 Classic Records RTH 3001-45 12_ Vinyl\\02.flac',
        label: 'Classic Records',
        catalogNumber: 'RTH 3001-45',
        media: '12" Vinyl',
        dynamicRange: '14',
        bitDepth: 24,
        sampleRate: 96000,
      }),
      makeTrack(2, {
        albumArtist: 'Led Zeppelin',
        album: 'Presence',
        date: '1976',
        path: 'M:\\Music to import\\Led Zeppelin - Presence [1976] (2015 Deluxe edition) WEB FLAC 24-96\\01.flac',
        dynamicRange: '10',
        bitDepth: 24,
        sampleRate: 96000,
      }),
    ];

    const rows = buildDisplayRows(tracks, true, new Set());
    const groups = rows.filter((r) => r.kind === 'group');
    expect(groups).toHaveLength(2);
    expect(groups[0]?.releaseInfo).toEqual({
      medium: 'vinyl',
      hiResLabel: '24/96',
      label: 'Classic Records',
      catalogNumber: 'RTH 3001-45',
      dynamicRange: 'DR14',
      originalYear: '1976',
    });
    expect(groups[1]?.releaseInfo).toEqual({
      hiResLabel: '24/96',
      dynamicRange: 'DR10',
    });
  });

  it('maps release tags and sampleRate/bitDepth in sdkTrackMapper and persists showReleaseInfo setting', () => {
    expect(PLAYLIST_TRACK_FIELDS).toContain('sampleRate');
    expect(PLAYLIST_TRACK_FORMATS).toHaveProperty('catalogNumber');
    expect(PLAYLIST_TRACK_FORMATS).toHaveProperty('label');
    expect(PLAYLIST_TRACK_FORMATS).toHaveProperty('media');

    const mapped = mapSdkTrack(
      {
        handle: 'M:\\Opeth\\01.flac',
        absolutePath: 'M:\\Opeth\\01.flac',
        title: 'Advent',
        artist: 'Opeth',
        albumArtist: 'Opeth',
        album: 'Morningrise',
        sampleRate: 96000,
        formats: {
          bitDepth: '24',
          label: 'Back on Black',
          catalogNumber: 'Bobv098lp',
          media: '12" Vinyl',
          releaseCountry: 'GB',
          originalDate: '1996',
          dynamicRange: '12',
          comment: 'Rip by WPW.',
          replaygainAlbumGain: '-6.84 dB',
          replaygainAlbumPeak: '0.988553',
        },
      },
      0,
    );
    expect(mapped.sampleRate).toBe(96000);
    expect(mapped.bitDepth).toBe(24);
    expect(mapped.label).toBe('Back on Black');
    expect(mapped.catalogNumber).toBe('Bobv098lp');
    expect(mapped.media).toBe('12" Vinyl');
    expect(mapped.releaseCountry).toBe('GB');
    expect(mapped.originalDate).toBe('1996');
    expect(mapped.dynamicRange).toBe('12');
    expect(mapped.replaygainAlbumGain).toBe('-6.84 dB');
    expect(mapped.replaygainAlbumPeak).toBe('0.988553');
    expect(mapped.comment).toBe('Rip by WPW.');

    expect(PLAYLIST_TRACK_FORMATS).toHaveProperty('replaygainAlbumGain', '[%replaygain_album_gain%]');
    expect(PLAYLIST_TRACK_FORMATS).toHaveProperty('replaygainAlbumPeak', '[%replaygain_album_peak%]');

    // Packed `_p` format without redundant `handle` produces identical Track fields
    expect(PLAYLIST_TRACK_FIELDS).not.toContain('handle');
    expect(PLAYLIST_TRACK_PACKED_FORMATS._p).toContain('$char(31)');
    const mappedPacked = mapSdkTrack(
      {
        absolutePath: 'M:\\Opeth\\01.flac',
        subsong: 0,
        title: 'Advent',
        artist: 'Opeth',
        albumArtist: 'Opeth',
        album: 'Morningrise',
        sampleRate: 96000,
        formats: {
          _p: [
            '0',
            '',
            '',
            '',
            '',
            '24',
            'Back on Black',
            'Bobv098lp',
            '12" Vinyl',
            'GB',
            '1996',
            '12',
            'Rip by WPW.',
            '',
            '',
            '',
            '-6.84 dB',
            '0.988553',
          ].join('\x1f'),
        },
      },
      0,
    );
    expect(mappedPacked).toEqual(mapped);

    // Surgical metadb:changed detection picks up newly written ReplayGain tags
    expect(tracksSnapshotsEqual([mapped], [mappedPacked])).toBe(true);
    expect(
      tracksSnapshotsEqual([mapped], [{ ...mappedPacked, replaygainAlbumGain: '-7.10 dB' }]),
    ).toBe(false);
    expect(
      tracksSnapshotsEqual([mapped], [{ ...mappedPacked, replaygainAlbumPeak: '1.002000' }]),
    ).toBe(false);

    // Subsong handle derivation matches foo_ui_webview2 TrackIdentityOf (`path|subsong:N`)
    const mappedSubsong = mapSdkTrack(
      {
        absolutePath: 'M:\\Opeth\\cue.flac',
        subsong: 3,
        title: 'Track 3',
        formats: { _p: '4\x1f5' },
      },
      2,
    );
    expect(mappedSubsong.id).toBe('M:\\Opeth\\cue.flac|subsong:3');
    expect(mappedSubsong.playCount).toBe(4);
    expect(mappedSubsong.rating).toBe(5);

    expect(DEFAULT_SETTINGS.showReleaseInfo).toBe(true);
    expect(parseSettings({ showReleaseInfo: false }).showReleaseInfo).toBe(false);
    expect(parseSettings({}).showReleaseInfo).toBe(true);
  });
});
