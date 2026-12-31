import { describe, expect, it } from 'vitest';
import {
  filterPlaylistsByQuery,
  filterTracksByQuery,
  hasActivePlaylistSearchFilter,
  matchesSearchQuery,
  parsePlaylistSearchQuery,
  parseSearchQuery,
} from '../src/domain/search';
import type { PlaylistSummary, Track } from '../src/domain/types';

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  return {
    playlistIndex: 0,
    path: `/music/${overrides.id}.flac`,
    artist: 'Unknown',
    albumArtist: overrides.albumArtist ?? overrides.artist ?? 'Unknown',
    album: 'Unknown Album',
    trackNumber: 1,
    discNumber: 1,
    date: '2000',
    genre: 'Electronic',
    duration: 240,
    bitrate: 900,
    codec: 'FLAC',
    rating: 4,
    playCount: 5,
    ...overrides,
  };
}

const SAMPLE_TRACKS: Track[] = [
  makeTrack({
    id: '1',
    artist: 'Boards of Canada',
    album: 'Music Has the Right to Children',
    title: 'Roygbiv',
    date: '1998',
    genre: 'Electronic / IDM',
  }),
  makeTrack({
    id: '2',
    artist: 'Boards of Canada',
    album: 'Music Has the Right to Children',
    title: 'Wildlife Analysis',
    date: '1998',
    genre: 'Electronic / IDM',
  }),
  makeTrack({
    id: '3',
    artist: 'Massive Attack',
    album: 'Mezzanine',
    title: 'Angel',
    date: '1998',
    genre: 'Trip-Hop',
  }),
  makeTrack({
    id: '4',
    artist: 'Massive Attack',
    album: 'Mezzanine',
    title: 'Teardrop',
    date: '1998',
    genre: 'Trip-Hop',
  }),
  makeTrack({
    id: '5',
    artist: 'Pink Floyd',
    album: 'Wish You Were Here',
    title: 'Shine On You Crazy Diamond (Pts. 1-5)',
    date: '1975',
    genre: 'Progressive Rock',
  }),
  makeTrack({
    id: '6',
    artist: 'Miles Davis',
    album: 'Kind of Blue',
    title: 'So What',
    date: '1959-08-17',
    genre: 'Modal Jazz',
    codec: 'ALAC',
  }),
];

describe('power-user search parser & matcher', () => {
  it('matches plain text terms case-insensitively with AND semantics', () => {
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'MASSIVE teardrop')).toHaveLength(1);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'trip-hop')).toHaveLength(2);
    expect(filterTracksByQuery(SAMPLE_TRACKS, '   ')).toHaveLength(SAMPLE_TRACKS.length);
  });

  it('supports artist:, album:, title:, year: field filters', () => {
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'artist:massive').map((t) => t.id)).toEqual(['3', '4']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'album:blue').map((t) => t.id)).toEqual(['6']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'title:roygbiv').map((t) => t.id)).toEqual(['1']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'year:1998').map((t) => t.id)).toEqual(['1', '2', '3', '4']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'year:1959').map((t) => t.id)).toEqual(['6']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'year:1970-1980').map((t) => t.id)).toEqual(['5']);
  });

  it('supports quoted phrases and field-qualified quoted phrases', () => {
    expect(filterTracksByQuery(SAMPLE_TRACKS, '"boards of canada"').map((t) => t.id)).toEqual(['1', '2']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'title:"shine on"').map((t) => t.id)).toEqual(['5']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'album:"kind of blue"').map((t) => t.id)).toEqual(['6']);
    // Unclosed quote while typing does not throw and matches gracefully
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'artist:"massive att').map((t) => t.id)).toEqual(['3', '4']);
  });

  it('supports -negation for plain text, quoted phrases, and field filters', () => {
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'year:1998 -artist:massive').map((t) => t.id)).toEqual(['1', '2']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'artist:"boards of canada" -roygbiv').map((t) => t.id)).toEqual(['2']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, '-"kind of blue" -year:1998').map((t) => t.id)).toEqual(['5']);
    expect(filterTracksByQuery(SAMPLE_TRACKS, '-title:"so what" artist:miles')).toHaveLength(0);
  });

  it('ignores incomplete field prefixes and lone dashes gracefully while typing', () => {
    const parsed = parseSearchQuery('artist: - year:1998');
    expect(parsed.terms).toHaveLength(1);
    expect(parsed.terms[0]).toMatchObject({ field: 'year', value: '1998', negated: false });
    expect(matchesSearchQuery(SAMPLE_TRACKS[0]!, parsed)).toBe(true);
  });

  it('keeps internal hyphens as part of tokens rather than negation', () => {
    const parsed = parseSearchQuery('trip-hop -angel');
    expect(parsed.terms).toHaveLength(2);
    expect(parsed.terms[0]).toMatchObject({ field: 'any', value: 'trip-hop', negated: false });
    expect(parsed.terms[1]).toMatchObject({ field: 'any', value: 'angel', negated: true });
    expect(filterTracksByQuery(SAMPLE_TRACKS, 'trip-hop -angel').map((t) => t.id)).toEqual(['4']);
  });

  it('matches incremental narrowing, broadening, year ranges, and release tags identically to matchesSearchQuery', () => {
    const tracks: Track[] = [
      ...SAMPLE_TRACKS,
      makeTrack({
        id: '7',
        artist: 'Led Zeppelin',
        album: 'Led Zeppelin IV',
        title: 'Black Dog',
        date: '2014',
        originalDate: '1971',
        label: 'Atlantic',
        catalogNumber: 'R1-535341',
        media: 'Vinyl',
      }),
    ];
    const sequence = [
      'm',
      'me',
      'mez',
      'mezz',
      'mezz -angel',
      'me',
      'year:1970-1980',
      'year:1971-1975',
      'year:1971-1975 -artist:pink',
      'vinyl atlantic',
      'r1-535341',
      '-year:1990-2005',
      '-year:1970-2005',
      '',
    ];
    for (const q of sequence) {
      const parsed = parseSearchQuery(q);
      const expected =
        parsed.terms.length === 0
          ? tracks
          : tracks.filter((t) => matchesSearchQuery(t, parsed));
      expect(filterTracksByQuery(tracks, q).map((t) => t.id)).toEqual(expected.map((t) => t.id));
    }
  });
});

describe('sidebar playlist search parser & matcher', () => {
  const SAMPLE_PLAYLISTS: PlaylistSummary[] = [
    { id: 0, name: 'Library (SpotiFoo Demo)', trackCount: 31, isActive: true, isPlaying: true },
    { id: 1, name: 'Late Night Listening', trackCount: 21, isActive: false, isPlaying: false },
    { id: 2, name: '5-Sterne Favoriten', trackCount: 18, isActive: false, isPlaying: false },
    { id: 3, name: 'Perf-Test (2.500 Tracks)', trackCount: 2500, isActive: false, isPlaying: false },
    { id: 4, name: 'Café & Hörbücher: 2024', trackCount: 12, isActive: false, isPlaying: false },
  ];

  it('returns all playlists for empty or whitespace-only queries', () => {
    expect(hasActivePlaylistSearchFilter('')).toBe(false);
    expect(hasActivePlaylistSearchFilter('   ')).toBe(false);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, '')).toBe(SAMPLE_PLAYLISTS);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, '   ')).toBe(SAMPLE_PLAYLISTS);
  });

  it('matches case-insensitively and diacritic-insensitively with multi-term AND', () => {
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, 'LATE listening').map((p) => p.id)).toEqual([1]);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, 'cafe horbucher').map((p) => p.id)).toEqual([4]);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, 'Café').map((p) => p.id)).toEqual([4]);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, '5-sterne').map((p) => p.id)).toEqual([2]);
  });

  it('supports quoted phrases, negation, and literal colons in playlist names', () => {
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, '"late night"').map((p) => p.id)).toEqual([1]);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, '-perf -demo').map((p) => p.id)).toEqual([1, 2, 4]);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, 'horbucher: 2024').map((p) => p.id)).toEqual([4]);
    // Unclosed quote & lone dash degrade gracefully while typing
    expect(parsePlaylistSearchQuery('- "late ni').terms).toHaveLength(1);
    expect(filterPlaylistsByQuery(SAMPLE_PLAYLISTS, '"late ni').map((p) => p.id)).toEqual([1]);
  });
});
