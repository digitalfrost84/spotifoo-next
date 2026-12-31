import { describe, expect, it } from 'vitest';
import {
  COLUMN_WIDTH_BOUNDS,
  clampColumnEm,
  computeAutoFitEm,
  hasCustomColumnWidths,
  normalizeColumnWidthsEm,
  sampleTracksForAutoFit,
} from '../src/domain/columnWidths';
import type { Track } from '../src/domain/types';

function makeTrack(i: number): Track {
  return {
    id: `t-${i}`,
    playlistIndex: i,
    title: `Track ${i}`,
    artist: `Artist ${i}`,
    albumArtist: `Artist ${i}`,
    album: `Album ${i}`,
    date: '2024',
    genre: 'Rock',
    discNumber: 1,
    trackNumber: i + 1,
    duration: 200,
    rating: 0,
    playCount: i,
    codec: 'FLAC',
    bitrate: 900,
    path: `C:\\Music\\${i}.flac`,
  };
}

describe('columnWidths domain model', () => {
  it('clamps column widths into safe em bounds and normalizes untrusted payloads', () => {
    expect(clampColumnEm('artist', 1)).toBe(COLUMN_WIDTH_BOUNDS.artist.minEm);
    expect(clampColumnEm('artist', 999)).toBe(COLUMN_WIDTH_BOUNDS.artist.maxEm);
    expect(clampColumnEm('plays', Number.NaN)).toBe(COLUMN_WIDTH_BOUNDS.plays.defaultEm);

    expect(normalizeColumnWidthsEm(null)).toEqual({});
    expect(normalizeColumnWidthsEm({ artist: 18.234, codec: 2, unknown: 10, plays: -5 })).toEqual({
      artist: 18.23,
      codec: COLUMN_WIDTH_BOUNDS.codec.minEm,
    });
    expect(hasCustomColumnWidths({})).toBe(false);
    expect(hasCustomColumnWidths({ artist: 15 })).toBe(true);
  });

  it('bounds auto-fit track sampling to O(1) even on 50,000-track playlists', () => {
    const big = Array.from({ length: 50_000 }, (_, i) => makeTrack(i));
    const sampled = sampleTracksForAutoFit(big, 250);
    expect(sampled).toHaveLength(250);
    expect(sampled[0]!.playlistIndex).toBe(0);
    expect(sampled[sampled.length - 1]!.playlistIndex).toBeGreaterThan(49_000);
  });

  it('converts measured pixel width to zoom-independent em units cleanly', () => {
    // 180px at 12px root = 15em + 1.4em padding = 16.4em
    expect(computeAutoFitEm('artist', 180, 12)).toBe(16.4);
    // Same visual ratio at 24px root (200% zoom) -> 360px / 24px = 15em + 1.4em = 16.4em
    expect(computeAutoFitEm('artist', 360, 24)).toBe(16.4);
  });
});
