import { describe, expect, it } from 'vitest';
import {
  evaluateMockLibraryQuery,
  splitSortByClause,
  suggestPlaylistNameFromQuery,
} from '../src/domain/libraryQuery';
import type { Track } from '../src/domain/types';

function makeTrack(overrides: Partial<Track> & { id: string }): Track {
  return {
    playlistIndex: 0,
    path: `/music/${overrides.id}.flac`,
    title: 'Untitled',
    artist: 'Artist',
    albumArtist: 'Artist',
    album: 'Album',
    trackNumber: 1,
    discNumber: 1,
    date: '2020',
    genre: 'Rock',
    duration: 200,
    bitrate: 900,
    codec: 'FLAC',
    rating: 0,
    playCount: 0,
    ...overrides,
  };
}

describe('foobar2000 library query parser & evaluator', () => {
  it('splits trailing SORT [DESCENDING] BY clauses without touching quoted phrases', () => {
    expect(splitSortByClause('%rating% IS 4 OR %rating% IS 5 SORT BY %artist%')).toEqual({
      filterQuery: '%rating% IS 4 OR %rating% IS 5',
      inlineSort: '%artist%',
    });
    expect(
      splitSortByClause('%genre% HAS rock SORT DESCENDING BY %date% | %album%'),
    ).toEqual({
      filterQuery: '%genre% HAS rock',
      inlineSort: '%date% | %album%',
    });
    expect(splitSortByClause('%title% IS "SORT BY LOVE"')).toEqual({
      filterQuery: '%title% IS "SORT BY LOVE"',
      inlineSort: '',
    });
  });

  it('evaluates RATING IS 4 OR RATING IS 5 OR RATING IS 3 and compound boolean queries', () => {
    const tracks: Track[] = [
      makeTrack({ id: 'a', rating: 5, genre: 'Alternative Rock', date: '2008', codec: 'FLAC', playCount: 12 }),
      makeTrack({ id: 'b', rating: 4, genre: 'Jazz', date: '1975', codec: 'FLAC', playCount: 3 }),
      makeTrack({ id: 'c', rating: 3, genre: 'Electronic', date: '2016', codec: 'MP3', playCount: 8 }),
      makeTrack({ id: 'd', rating: 2, genre: 'Rock', date: '2022', codec: 'FLAC', playCount: 1 }),
      makeTrack({ id: 'e', rating: 0, genre: 'Metal', date: '2021', codec: 'OPUS', playCount: 0 }),
    ];

    expect(
      evaluateMockLibraryQuery(tracks, 'RATING IS 4 OR RATING IS 5 OR RATING IS 3').map((t) => t.id),
    ).toEqual(['a', 'b', 'c']);

    expect(
      evaluateMockLibraryQuery(tracks, '"$meta(rating)" IS 4 OR "$meta(rating)" IS 5').map((t) => t.id),
    ).toEqual(['a', 'b']);

    expect(
      evaluateMockLibraryQuery(tracks, '"$meta(rating)" MISSING').map((t) => t.id),
    ).toEqual(['e']);

    expect(
      evaluateMockLibraryQuery(tracks, '%rating% IS 4 OR %rating% IS 5').map((t) => t.id),
    ).toEqual(['a', 'b']);

    expect(
      evaluateMockLibraryQuery(tracks, '%genre% HAS rock AND %date% GREATER 2010').map((t) => t.id),
    ).toEqual(['d']);

    expect(
      evaluateMockLibraryQuery(tracks, '%rating% MISSING').map((t) => t.id),
    ).toEqual(['e']);

    expect(
      evaluateMockLibraryQuery(tracks, '%play_count% GREATER 5 AND NOT %codec% IS MP3').map((t) => t.id),
    ).toEqual(['a']);
  });

  it('suggests concise default playlist names from queries', () => {
    expect(suggestPlaylistNameFromQuery('"$meta(rating)" IS 4 OR "$meta(rating)" IS 5')).toBe(
      'rating IS 4 OR rating IS 5',
    );
    expect(suggestPlaylistNameFromQuery('%rating% IS 4 OR %rating% IS 5')).toBe(
      'rating IS 4 OR rating IS 5',
    );
    expect(suggestPlaylistNameFromQuery('')).toBe('Neue Autoplaylist');
  });
});
