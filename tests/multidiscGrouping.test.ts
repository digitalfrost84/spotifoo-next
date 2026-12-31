import { describe, expect, it } from 'vitest';
import {
  buildDisplayRows,
  resolveAlbumGroupSiblingPaths,
  stripAlbumDiscSuffix,
} from '../src/domain/grouping';
import { buildNavigableRows } from '../src/domain/playlistOps';
import { computeMetrics } from '../src/domain/scale';
import type { Track } from '../src/domain/types';
import { buildVirtualIndex } from '../src/domain/virtualList';

function makeTrack(overrides: Partial<Track> & { playlistIndex: number }): Track {
  const idx = overrides.playlistIndex;
  return {
    id: overrides.id ?? `track:${idx}`,
    path: overrides.path ?? `Z:\\Musik\\Artist\\Album\\${String(idx + 1).padStart(2, '0')} Track.flac`,
    title: overrides.title ?? `Track ${idx + 1}`,
    artist: overrides.artist ?? 'Artist',
    albumArtist: overrides.albumArtist ?? 'Artist',
    album: overrides.album ?? 'Album',
    trackNumber: overrides.trackNumber ?? idx + 1,
    discNumber: overrides.discNumber ?? 1,
    date: overrides.date ?? '2012',
    genre: overrides.genre ?? 'Rock',
    duration: overrides.duration ?? 200,
    bitrate: overrides.bitrate ?? 1000,
    codec: overrides.codec ?? 'FLAC',
    rating: overrides.rating ?? 0,
    playCount: overrides.playCount ?? 0,
    ...overrides,
  };
}

describe('multi-disc & vinyl-side grouping', () => {
  it('merges a 4-disc vinyl release under 1 album header with 4 honest Disc dividers', () => {
    const dir = 'Z:\\Musik\\Cliff Martinez\\2012 - Drive - Invada INV106LP Vinyl';
    const tracks = [
      makeTrack({ playlistIndex: 0, albumArtist: 'Cliff Martinez', album: 'Drive (OST)', discNumber: 1, rawDisc: '1', catalogNumber: 'INV106LP', path: `${dir}\\01 Nightcall.flac` }),
      makeTrack({ playlistIndex: 1, albumArtist: 'Cliff Martinez', album: 'Drive (OST)', discNumber: 1, rawDisc: '1', catalogNumber: 'INV106LP', path: `${dir}\\02 Under Your Spell.flac` }),
      makeTrack({ playlistIndex: 2, albumArtist: 'Cliff Martinez', album: 'Drive (OST)', discNumber: 2, rawDisc: '2', catalogNumber: 'INV106LP', path: `${dir}\\05 Tick Of The Clock.flac` }),
      makeTrack({ playlistIndex: 3, albumArtist: 'Cliff Martinez', album: 'Drive (OST)', discNumber: 3, rawDisc: '3', catalogNumber: 'INV106LP', path: `${dir}\\11 Where Is The Deluxe.flac` }),
      makeTrack({ playlistIndex: 4, albumArtist: 'Cliff Martinez', album: 'Drive (OST)', discNumber: 4, rawDisc: '4', catalogNumber: 'INV106LP', path: `${dir}\\15 Wrong Floor.flac` }),
    ];

    const rows = buildDisplayRows(tracks, true, new Set());
    const groups = rows.filter((r) => r.kind === 'group');
    const discs = rows.filter((r) => r.kind === 'disc');

    expect(groups).toHaveLength(1);
    expect(groups[0]?.album).toBe('Drive (OST)');
    expect(groups[0]?.trackCount).toBe(5);
    expect(discs.map((d) => d.label)).toEqual(['Disc 1', 'Disc 2', 'Disc 3', 'Disc 4']);
  });

  it('merges sibling CD1/CD2 folders and preserves DISCSUBTITLE labels', () => {
    const tracks = [
      makeTrack({
        playlistIndex: 0,
        albumArtist: 'The Smashing Pumpkins',
        album: 'Mellon Collie and the Infinite Sadness',
        discNumber: 1,
        rawDisc: '1',
        discSubtitle: 'Dawn to Dusk',
        path: 'Z:\\Musik\\HDTracks\\SP\\2012 - Mellon Collie CD1\\01.flac',
      }),
      makeTrack({
        playlistIndex: 1,
        albumArtist: 'The Smashing Pumpkins',
        album: 'Mellon Collie and the Infinite Sadness',
        discNumber: 2,
        rawDisc: '2',
        discSubtitle: 'Twilight to Starlight',
        path: 'Z:\\Musik\\HDTracks\\SP\\2012 - Mellon Collie CD2\\01.flac',
      }),
    ];

    const rows = buildDisplayRows(tracks, true, new Set());
    const groups = rows.filter((r) => r.kind === 'group');
    const discs = rows.filter((r) => r.kind === 'disc');

    expect(groups).toHaveLength(1);
    expect(discs.map((d) => `${d.label} · ${d.subtitle}`)).toEqual([
      'Disc 1 · Dawn to Dusk',
      'Disc 2 · Twilight to Starlight',
    ]);
  });

  it('partitions albums with explicit alpha DISCNUMBER or A1/B1 side prefixes into Side A/B dividers', () => {
    const tracks = [
      makeTrack({ playlistIndex: 0, album: 'Night Is the New Day', discNumber: 0, rawTrack: 'A1', path: 'Z:\\Musik\\Katatonia\\NITND\\A1. Forsaker.flac' }),
      makeTrack({ playlistIndex: 1, album: 'Night Is the New Day', discNumber: 0, rawTrack: 'A2', path: 'Z:\\Musik\\Katatonia\\NITND\\A2. The Longest Year.flac' }),
      makeTrack({ playlistIndex: 2, album: 'Night Is the New Day', discNumber: 0, rawTrack: 'B1', path: 'Z:\\Musik\\Katatonia\\NITND\\B1. Idle Blood.flac' }),
    ];

    const rows = buildDisplayRows(tracks, true, new Set());
    expect(rows.filter((r) => r.kind === 'group')).toHaveLength(1);
    expect(rows.filter((r) => r.kind === 'disc').map((d) => d.label)).toEqual(['Side A', 'Side B']);
  });

  it('merges explicit CD1/CD2 album suffixes in the same release and emits 0 dividers for single-disc albums', () => {
    const tracks = [
      makeTrack({ playlistIndex: 0, album: "Live (Collector's Ed., CD1)", discNumber: 0, date: '1992', path: "Z:\\Musik\\ACDC\\Live (Collector's Ed., CD1)\\01.flac" }),
      makeTrack({ playlistIndex: 1, album: "Live (Collector's Ed., CD2)", discNumber: 0, date: '1992', path: "Z:\\Musik\\ACDC\\Live (Collector's Ed., CD2)\\01.flac" }),
      makeTrack({ playlistIndex: 2, album: 'Back in Black', discNumber: 1, date: '1980', path: 'Z:\\Musik\\ACDC\\Back in Black\\01.flac' }),
      makeTrack({ playlistIndex: 3, album: 'Back in Black', discNumber: 1, date: '1980', path: 'Z:\\Musik\\ACDC\\Back in Black\\02.flac' }),
    ];

    const rows = buildDisplayRows(tracks, true, new Set());
    const groups = rows.filter((r) => r.kind === 'group');
    const discs = rows.filter((r) => r.kind === 'disc');

    expect(groups.map((g) => g.album)).toEqual(["Live (Collector's Ed.)", 'Back in Black']);
    expect(discs.map((d) => d.label)).toEqual(['Disc 1', 'Disc 2']);
  });

  it('NEVER merges distinct works (Part I/II, Vol. III/IV) or distinct pressings (different catno/folder)', () => {
    expect(stripAlbumDiscSuffix('Keeper of the Seven Keys, Part I').discToken).toBeNull();
    expect(stripAlbumDiscSuffix('Die Stereo Hörtest CD Vol. III').discToken).toBeNull();
    expect(stripAlbumDiscSuffix('FLOPPY DISK OVERDRIVE').discToken).toBeNull();

    const tracks = [
      makeTrack({ playlistIndex: 0, albumArtist: 'Helloween', album: 'Keeper of the Seven Keys, Part I', date: '1987', catalogNumber: 'N 0057', path: 'Z:\\Musik\\Helloween\\1987\\01.flac' }),
      makeTrack({ playlistIndex: 1, albumArtist: 'Helloween', album: 'Keeper of the Seven Keys, Part II', date: '1988', catalogNumber: 'N 0117-1', path: 'Z:\\Musik\\Helloween\\1988\\01.flac' }),
      makeTrack({ playlistIndex: 2, albumArtist: 'Opeth', album: 'Blackwater Park', date: '2001', catalogNumber: 'MFN 264', path: 'Z:\\Musik\\Opeth\\2001 CD\\01.flac' }),
      makeTrack({ playlistIndex: 3, albumArtist: 'Opeth', album: 'Blackwater Park', date: '2010', catalogNumber: 'MOVLP084', path: 'Z:\\Musik\\Opeth\\2010 Vinyl\\01.flac' }),
    ];

    const rows = buildDisplayRows(tracks, true, new Set());
    expect(rows.filter((r) => r.kind === 'group')).toHaveLength(4);
    expect(rows.filter((r) => r.kind === 'disc')).toHaveLength(0);
  });

  it('hides disc dividers on album collapse, skips them in keyboard nav, and keeps virtual heights exact', () => {
    const tracks = [
      makeTrack({ playlistIndex: 0, album: 'Double Album', discNumber: 1, path: 'Z:\\Musik\\A\\Double\\01.flac' }),
      makeTrack({ playlistIndex: 1, album: 'Double Album', discNumber: 1, path: 'Z:\\Musik\\A\\Double\\02.flac' }),
      makeTrack({ playlistIndex: 2, album: 'Double Album', discNumber: 2, path: 'Z:\\Musik\\A\\Double\\03.flac' }),
    ];

    const expanded = buildDisplayRows(tracks, true, new Set());
    expect(expanded.map((r) => r.kind)).toEqual(['group', 'disc', 'track', 'track', 'disc', 'track']);

    const navExpanded = buildNavigableRows(expanded);
    expect(navExpanded.map((n) => n.primaryPlaylistIndex)).toEqual([0, 1, 2]);

    const metrics = computeMetrics(1, 1, 'normal');
    const vIdx = buildVirtualIndex(expanded, metrics);
    expect(vIdx.totalHeight).toBe(
      metrics.groupHeaderPx + 2 * metrics.discDividerPx + 3 * metrics.trackRowPx,
    );

    const groupKey = expanded[0]!.kind === 'group' ? expanded[0]!.key : '';
    const collapsed = buildDisplayRows(tracks, true, new Set([groupKey]));
    expect(collapsed.map((r) => r.kind)).toEqual(['group']);
    expect(collapsed[0]?.kind === 'group' && collapsed[0].collapsed).toBe(true);
    expect(buildNavigableRows(collapsed)).toHaveLength(1);

    // Unrelated/stale collapsed keys reuse cached base rows cleanly
    const staleCollapsed = buildDisplayRows(tracks, true, new Set(['g:999:stale']));
    expect(staleCollapsed).toBe(expanded);
    expect(expanded[0]?.kind === 'group' && expanded[0].collapsed).toBe(false);
  });

  it('resolves bounded album-group sibling cover paths (zero overhead on single-disc header, Disc 1 first for Disc 6, isolated from adjacent editions)', () => {
    const tracks = [
      // Standard single-disc single-folder album
      makeTrack({ playlistIndex: 0, album: 'Single Disc', discNumber: 1, path: 'Z:\\Musik\\A\\Single\\01.flac' }),
      makeTrack({ playlistIndex: 1, album: 'Single Disc', discNumber: 1, path: 'Z:\\Musik\\A\\Single\\02.flac' }),
      // 6-disc box set across Disc 1..Disc 6 subfolders
      makeTrack({ playlistIndex: 2, albumArtist: 'Gamma Ray', album: 'Ultimate Collection', catalogNumber: 'NOBOX001', discNumber: 1, path: 'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 1\\01.flac' }),
      makeTrack({ playlistIndex: 3, albumArtist: 'Gamma Ray', album: 'Ultimate Collection', catalogNumber: 'NOBOX001', discNumber: 1, path: 'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 1\\02.flac' }),
      makeTrack({ playlistIndex: 4, albumArtist: 'Gamma Ray', album: 'Ultimate Collection', catalogNumber: 'NOBOX001', discNumber: 2, path: 'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 2\\01.flac' }),
      makeTrack({ playlistIndex: 5, albumArtist: 'Gamma Ray', album: 'Ultimate Collection', catalogNumber: 'NOBOX001', discNumber: 6, path: 'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 6\\01.flac' }),
      makeTrack({ playlistIndex: 6, albumArtist: 'Gamma Ray', album: 'Ultimate Collection', catalogNumber: 'NOBOX001', discNumber: 6, path: 'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 6\\02.flac' }),
      // Distinct adjacent pressing (must NEVER leak into Ultimate Collection!)
      makeTrack({ playlistIndex: 7, albumArtist: 'Gamma Ray', album: 'Ultimate Collection', catalogNumber: 'REISSUE99', discNumber: 1, path: 'Z:\\Musik\\Gamma Ray\\Ultimate Collection (Reissue)\\01.flac' }),
    ];

    // Standard single-disc header: 0 extra probes
    expect(resolveAlbumGroupSiblingPaths(tracks, 0)).toEqual([]);
    // Standard single-disc Track 2: only firstTrackPath
    expect(resolveAlbumGroupSiblingPaths(tracks, 1)).toEqual(['Z:\\Musik\\A\\Single\\01.flac']);
    // Disc 6 Track 02: Disc 1 Track 01 (Album Header!) comes first, followed by Disc 2, never the adjacent Reissue!
    expect(resolveAlbumGroupSiblingPaths(tracks, 6)).toEqual([
      'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 1\\01.flac',
      'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 2\\01.flac',
    ]);
    // Album Header on multi-disc release: checks distinct disc folders (Disc 2, Disc 6) if Disc 1 lacks art
    expect(resolveAlbumGroupSiblingPaths(tracks, 2)).toEqual([
      'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 2\\01.flac',
      'Z:\\Musik\\Gamma Ray\\Ultimate Collection\\Disc 6\\01.flac',
    ]);
  });
});
