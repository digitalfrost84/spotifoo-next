import { describe, expect, it } from 'vitest';
import { MockBridge } from '../src/bridge/mockBridge';
import { buildDisplayRows, filterTracks } from '../src/domain/grouping';
import {
  EMPTY_SELECTION,
  applyRemoveToTracks,
  applyReorderToTracks,
  buildNavigableRows,
  computeApplySortPermutation,
  computeQueueMoveOrder,
  computeReorderPermutation,
  computeStepMovePermutation,
  computeViewSortOrder,
  extractContiguousBlockMove,
  findNavTypeAheadMatch,
  isValidPermutation,
  navigateNavItems,
  nextSortState,
  parseClipboardPaths,
  pruneSelection,
  resolveEscapeAction,
  resolveGroupHeaderContextMenuSelection,
  selectAllNavItems,
  selectNavItemAt,
  selectNavRangeTo,
  sortTracksForView,
  toggleNavItemAt,
} from '../src/domain/playlistOps';
import type { Track } from '../src/domain/types';
import { computeScrollTopForRow } from '../src/domain/virtualList';

function makeTrack(i: number): Track {
  return {
    id: `t:${i}`,
    playlistIndex: i,
    path: `/music/t-${i}.flac`,
    title: `Track ${i}`,
    artist: 'Artist',
    albumArtist: 'Artist',
    album: 'Album',
    trackNumber: i + 1,
    discNumber: 1,
    date: '2024',
    genre: 'Electronic',
    duration: 200,
    bitrate: 900,
    codec: 'FLAC',
    rating: 4,
    playCount: 1,
  };
}

describe('selection & keyboard navigation domain', () => {
  const tracks = Array.from({ length: 10 }, (_, i) => makeTrack(i));
  const nav = buildNavigableRows(buildDisplayRows(tracks, false, new Set()));

  it('supports arrow, page, home, end navigation and shift range extension', () => {
    let sel = navigateNavItems(EMPTY_SELECTION, nav, 'down', 4, false);
    expect(sel.focusPos).toBe(0);
    expect([...sel.selected]).toEqual([0]);

    sel = navigateNavItems(sel, nav, 'down', 4, true);
    sel = navigateNavItems(sel, nav, 'down', 4, true);
    expect(sel.focusPos).toBe(2);
    expect(sel.anchorPos).toBe(0);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([0, 1, 2]);

    sel = navigateNavItems(sel, nav, 'pageDown', 4, false);
    expect(sel.focusPos).toBe(6);
    expect([...sel.selected]).toEqual([6]);

    sel = navigateNavItems(sel, nav, 'end', 4, true);
    expect(sel.focusPos).toBe(9);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([6, 7, 8, 9]);

    sel = navigateNavItems(sel, nav, 'home', 4, false);
    expect(sel.focusPos).toBe(0);
    expect([...sel.selected]).toEqual([0]);

    sel = navigateNavItems(sel, nav, 'pageUp', 4, false);
    expect(sel.focusPos).toBe(0);
  });

  it('supports ctrl-toggle, shift-click range, and select-all', () => {
    let sel = selectNavItemAt(nav, 2);
    sel = toggleNavItemAt(sel, nav, 5);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([2, 5]);

    sel = toggleNavItemAt(sel, nav, 2);
    expect([...sel.selected]).toEqual([5]);

    // Ctrl-toggling index 2 updates anchorPos to 2, so Shift-click at 8 selects 2..8
    sel = selectNavRangeTo(sel, nav, 8);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8]);

    sel = selectAllNavItems(nav, sel.focusPos);
    expect(sel.selected.size).toBe(nav.length);
  });
});

describe('multi-track reorder invariants', () => {
  it('always produces a valid bijection without corrupting indices', () => {
    // Non-contiguous multi-select dragged to middle
    const plan = computeReorderPermutation(6, [1, 4], 3);
    expect(plan.changed).toBe(true);
    expect(isValidPermutation(plan.order, 6)).toBe(true);
    expect(plan.order).toEqual([0, 2, 1, 4, 3, 5]);
    expect(plan.newSelectedIndices).toEqual([2, 3]);

    // Move to very start
    const toStart = computeReorderPermutation(5, [2, 4], 0);
    expect(toStart.order).toEqual([2, 4, 0, 1, 3]);
    expect(toStart.newSelectedIndices).toEqual([0, 1]);

    // Move to very end
    const toEnd = computeReorderPermutation(5, [0, 2], 5);
    expect(toEnd.order).toEqual([1, 3, 4, 0, 2]);
    expect(toEnd.newSelectedIndices).toEqual([3, 4]);

    // No-op drop in same slot
    const noop = computeReorderPermutation(5, [1, 2], 1);
    expect(noop.changed).toBe(false);
    expect(noop.order).toEqual([0, 1, 2, 3, 4]);
  });

  it('supports step moves up/down on contiguous and non-contiguous selections', () => {
    const up = computeStepMovePermutation(5, [1, 3], -1);
    expect(up.changed).toBe(true);
    expect(isValidPermutation(up.order, 5)).toBe(true);
    expect(up.order).toEqual([1, 0, 3, 2, 4]);
    expect(up.newSelectedIndices).toEqual([0, 2]);

    const pinnedTop = computeStepMovePermutation(5, [0, 1], -1);
    expect(pinnedTop.changed).toBe(false);

    const down = computeStepMovePermutation(5, [1, 2], 1);
    expect(down.changed).toBe(true);
    expect(down.order).toEqual([0, 3, 1, 2, 4]);
    expect(down.newSelectedIndices).toEqual([2, 3]);

    const pinnedBottom = computeStepMovePermutation(5, [3, 4], 1);
    expect(pinnedBottom.changed).toBe(false);
  });

  it('re-indexes playlistIndex and remaps playingTrackIndex on apply', () => {
    const tracks = Array.from({ length: 5 }, (_, i) => makeTrack(i));
    const plan = computeReorderPermutation(5, [1, 3], 5);
    const applied = applyReorderToTracks(tracks, plan.order, 3);
    expect(applied.applied).toBe(true);
    expect(applied.tracks.map((t) => t.id)).toEqual(['t:0', 't:2', 't:4', 't:1', 't:3']);
    expect(applied.tracks.map((t) => t.playlistIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(applied.nextPlayingTrackIndex).toBe(4);

    // Rejects invalid permutation cleanly
    const bad = applyReorderToTracks(tracks, [0, 0, 1, 2, 3], 1);
    expect(bad.applied).toBe(false);
  });
});

describe('virtual list auto-scroll helper', () => {
  it('computes minimal scrollTop when row is above, below, or inside viewport', () => {
    expect(computeScrollTopForRow(100, 35, 100, 300)).toBeNull();
    expect(computeScrollTopForRow(200, 35, 100, 300)).toBeNull();
    expect(computeScrollTopForRow(40, 35, 100, 300)).toBe(40);
    expect(computeScrollTopForRow(410, 35, 100, 300)).toBe(145);
  });
});

describe('MockBridge queue & multi-track reorder', () => {
  it('queues multiple tracks, plays queued tracks on next(), and reorders without index drift', async () => {
    const bridge = new MockBridge();
    let latestQueueCount = 0;
    let latestTracks: Track[] = [];
    const init = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, nextTracks) => {
        latestTracks = nextTracks;
      },
      onQueueChange: (q) => {
        latestQueueCount = q.count;
      },
    });
    latestTracks = init.tracks;
    const orig0 = init.tracks[0]!.id;
    const orig1 = init.tracks[1]!.id;
    const orig2 = init.tracks[2]!.id;
    const orig3 = init.tracks[3]!.id;

    // Queue tracks 2 and 3
    const qRes = await bridge.addToQueue(0, [2, 3]);
    expect(qRes.ok).toBe(true);
    expect(latestQueueCount).toBe(2);

    // Move tracks [1, 2] up by 1 -> [1, 2, 0, 3, ...]
    const plan = computeStepMovePermutation(latestTracks.length, [1, 2], -1);
    const rRes = await bridge.reorderTracks(0, plan.order);
    expect(rRes.ok).toBe(true);
    expect(latestTracks.slice(0, 4).map((t) => t.id)).toEqual([orig1, orig2, orig0, orig3]);
    expect(latestTracks.slice(0, 4).map((t) => t.playlistIndex)).toEqual([0, 1, 2, 3]);

    // Next should consume first queued track (orig2, now at playlistIndex 1)
    let currentTrackId: string | null = null;
    await bridge.init({
      onPlaybackChange: (pb) => {
        currentTrackId = pb.currentTrack?.id ?? null;
      },
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
      onQueueChange: (q) => {
        latestQueueCount = q.count;
      },
    });
    await bridge.next();
    expect(currentTrackId).toBe(orig2);
    expect(latestQueueCount).toBe(1);

    const clearRes = await bridge.clearQueue();
    expect(clearRes.ok).toBe(true);
    expect(latestQueueCount).toBe(0);

    bridge.dispose();
  });

  it('removes tracks with Delete semantics, supports Ctrl+Z undo and Ctrl+Y redo, and remaps playing index', async () => {
    const tracks = Array.from({ length: 5 }, (_, i) => makeTrack(i));
    const rem = applyRemoveToTracks(tracks, [1, 3, 99, -1], 4);
    expect(rem.changed).toBe(true);
    expect(rem.removedCount).toBe(2);
    expect(rem.tracks.map((t) => t.id)).toEqual(['t:0', 't:2', 't:4']);
    expect(rem.tracks.map((t) => t.playlistIndex)).toEqual([0, 1, 2]);
    expect(rem.nextPlayingTrackIndex).toBe(2);
    expect(rem.nextFocusPlaylistIndex).toBe(1);

    const bridge = new MockBridge();
    let latestTracks: Track[] = [];
    const init = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, nextTracks) => {
        latestTracks = nextTracks;
      },
    });
    latestTracks = init.tracks;
    const initialCount = latestTracks.length;
    const removedId = latestTracks[1]!.id;

    const delRes = await bridge.removeTracks(0, [1]);
    expect(delRes.ok).toBe(true);
    expect(latestTracks).toHaveLength(initialCount - 1);
    expect(latestTracks.some((t) => t.id === removedId)).toBe(false);

    const undoRes = await bridge.undoPlaylist(0);
    expect(undoRes.ok).toBe(true);
    expect(latestTracks).toHaveLength(initialCount);
    expect(latestTracks[1]!.id).toBe(removedId);

    const redoRes = await bridge.redoPlaylist(0);
    expect(redoRes.ok).toBe(true);
    expect(latestTracks).toHaveLength(initialCount - 1);
    expect(latestTracks.some((t) => t.id === removedId)).toBe(false);

    bridge.dispose();
  });

  it('extracts compact contiguous block moves from permutations and rejects non-contiguous ones', () => {
    // Single track up by 1: [0, 1, 2, 4, 3, 5] -> move [4] by -1 (or [3] by +1, tie prefers up)
    expect(extractContiguousBlockMove([0, 1, 2, 4, 3, 5])).toEqual({ indices: [4], delta: -1 });
    // Single track down by 3: [0, 2, 3, 4, 1, 5] -> smaller block is [1] moving +3
    expect(extractContiguousBlockMove([0, 2, 3, 4, 1, 5])).toEqual({ indices: [1], delta: 3 });
    // Single track up by 3: [0, 4, 1, 2, 3, 5] -> smaller block is [4] moving -3
    expect(extractContiguousBlockMove([0, 4, 1, 2, 3, 5])).toEqual({ indices: [4], delta: -3 });
    // Contiguous 2-track block dragged up by 4
    const dragUp = computeReorderPermutation(10, [6, 7], 2);
    expect(extractContiguousBlockMove(dragUp.order)).toEqual({ indices: [6, 7], delta: -4 });
    // Contiguous 2-track block dragged down by 3
    const dragDown = computeReorderPermutation(10, [1, 2], 6);
    expect(extractContiguousBlockMove(dragDown.order)).toEqual({ indices: [1, 2], delta: 3 });
    // Identity & non-contiguous multi-item moves return null
    expect(extractContiguousBlockMove([0, 1, 2, 3])).toBeNull();
    const discontiguous = computeStepMovePermutation(8, [2, 5], -1);
    expect(extractContiguousBlockMove(discontiguous.order)).toBeNull();
    expect(extractContiguousBlockMove([3, 1, 2, 0])).toBeNull();
  });
});

describe('layered Escape unwind priority', () => {
  it('steps back strictly one layer per press from overlays down to selection and filter', () => {
    const base = {
      dragActive: false,
      settingsOpen: false,
      searchInputFocused: false,
      hasSearchQuery: false,
      lyricsOpen: false,
      hasSelection: false,
    };

    expect(resolveEscapeAction({ ...base, dragActive: true, settingsOpen: true, lyricsOpen: true })).toBe('cancel-drag');
    expect(resolveEscapeAction({ ...base, shortcutsOpen: true, settingsOpen: true })).toBe('close-shortcuts');
    expect(resolveEscapeAction({ ...base, settingsOpen: true, lyricsOpen: true, hasSelection: true })).toBe('close-settings');
    expect(resolveEscapeAction({ ...base, sidebarMenuOpen: true, lyricsOpen: true })).toBe('close-sidebar-menu');
    expect(resolveEscapeAction({ ...base, searchInputFocused: true, hasSearchQuery: true, lyricsOpen: true })).toBe('clear-search');
    expect(resolveEscapeAction({ ...base, searchInputFocused: true, hasSearchQuery: false, lyricsOpen: true })).toBe('blur-search');
    expect(resolveEscapeAction({ ...base, lyricsOpen: true, hasSelection: true, hasSearchQuery: true })).toBe('clear-search');
    expect(resolveEscapeAction({ ...base, queueOpen: true, hasSelection: true, hasSearchQuery: true })).toBe('clear-search');
    expect(resolveEscapeAction({ ...base, hasSelection: true, hasSearchQuery: true })).toBe('clear-search');
    expect(resolveEscapeAction({ ...base, lyricsOpen: true, hasPlaylistSearchQuery: true, hasSelection: true })).toBe('clear-playlist-search');
    expect(resolveEscapeAction({ ...base, lyricsOpen: true, hasSelection: true })).toBe('close-lyrics');
    expect(resolveEscapeAction({ ...base, queueOpen: true, hasSelection: true })).toBe('close-queue');
    expect(resolveEscapeAction({ ...base, hasSelection: true })).toBe('clear-selection');
    expect(resolveEscapeAction({ ...base, lyricsOpen: true })).toBe('close-lyrics');
    expect(resolveEscapeAction({ ...base, queueOpen: true })).toBe('close-queue');
    expect(resolveEscapeAction(base)).toBe('none');
  });
});

describe('queue reorder & removal', () => {
  it('computes valid queue move permutations and rejects no-ops / out-of-range moves', () => {
    expect(computeQueueMoveOrder(4, 2, 1)).toEqual([0, 2, 1, 3]);
    expect(computeQueueMoveOrder(4, 1, 2)).toEqual([0, 2, 1, 3]);
    expect(computeQueueMoveOrder(4, 3, 0)).toEqual([3, 0, 1, 2]);
    expect(computeQueueMoveOrder(4, 1, 1)).toBeNull();
    expect(computeQueueMoveOrder(4, -1, 0)).toBeNull();
    expect(computeQueueMoveOrder(4, 0, 4)).toBeNull();
    expect(computeQueueMoveOrder(1, 0, 0)).toBeNull();
  });

  it('reorders and removes individual queue entries in MockBridge', async () => {
    const bridge = new MockBridge();
    let latestQueue = (
      await bridge.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: () => {},
        onQueueChange: (q) => {
          latestQueue = q;
        },
      })
    ).queue;

    await bridge.addToQueue(0, [0, 1, 2]);
    expect(latestQueue.count).toBe(3);
    const initialIds = latestQueue.items.map((e) => e.id);

    const moveRes = await bridge.moveQueueItem(2, 1);
    expect(moveRes.ok).toBe(true);
    expect(latestQueue.items.map((e) => e.id)).toEqual([
      initialIds[0],
      initialIds[2],
      initialIds[1],
    ]);

    const removeRes = await bridge.removeFromQueue(1);
    expect(removeRes.ok).toBe(true);
    expect(latestQueue.count).toBe(2);
    expect(latestQueue.items.map((e) => e.id)).toEqual([initialIds[0], initialIds[1]]);

    bridge.dispose();
  });
});

describe('column sorting, type-ahead, clipboard parsing & playlist lifecycle', () => {
  it('projects non-destructive view sorts while preserving host playlistIndex and exact WYSIWYG apply parity', () => {
    const tracks: Track[] = [
      { ...makeTrack(0), title: 'Zeta', duration: 300 },
      { ...makeTrack(1), title: 'Alpha', duration: 120 },
      { ...makeTrack(2), title: 'Beta', duration: 240 },
    ];
    const asc = sortTracksForView(tracks, { column: 'title', direction: 'asc' });
    expect(asc.map((t) => t.title)).toEqual(['Alpha', 'Beta', 'Zeta']);
    // Non-destructive: host playlistIndex and Track object identity stay untouched
    expect(asc.map((t) => t.playlistIndex)).toEqual([1, 2, 0]);
    expect(asc[0]).toBe(tracks[1]);

    const desc = sortTracksForView(tracks, { column: 'duration', direction: 'desc' });
    expect(desc.map((t) => t.duration)).toEqual([300, 240, 120]);
    expect(desc.map((t) => t.playlistIndex)).toEqual([0, 2, 1]);

    // Explicit Save-to-Playlist permutation is a bijection matching the exact view order
    const apply = computeApplySortPermutation(tracks, { column: 'title', direction: 'asc' });
    expect(apply.changed).toBe(true);
    expect(isValidPermutation(apply.order, tracks.length)).toBe(true);
    const committed = applyReorderToTracks(tracks, apply.order, 0);
    expect(committed.applied).toBe(true);
    expect(committed.tracks.map((t) => t.id)).toEqual(asc.map((t) => t.id));
    expect(committed.nextPlayingTrackIndex).toBe(2);

    // Applying again on already-sorted playlist reports changed=false (no redundant undo entry)
    const noop = computeApplySortPermutation(committed.tracks, { column: 'title', direction: 'asc' });
    expect(noop.changed).toBe(false);
  });

  it('never interleaves duplicate album copies or distinct pressings under artist or trackNumber sort', () => {
    const tracks: Track[] = [
      // Copy 0 of Blackwater Park (Fidelia3)
      { ...makeTrack(0), id: 'f3-01', path: 'Z:\\Music\\Opeth\\BWP_F3\\01.flac', artist: 'Opeth', albumArtist: 'Opeth', album: 'Blackwater Park (Fidelia3)', date: '2001', trackNumber: 1, title: 'The Leper Affinity' },
      { ...makeTrack(1), id: 'f3-02', path: 'Z:\\Music\\Opeth\\BWP_F3\\02.flac', artist: 'Opeth', albumArtist: 'Opeth', album: 'Blackwater Park (Fidelia3)', date: '2001', trackNumber: 2, title: 'Bleak' },
      // Copy 1 (exact duplicate files in the same folder!)
      { ...makeTrack(2), id: 'f3-01', path: 'Z:\\Music\\Opeth\\BWP_F3\\01.flac', artist: 'Opeth', albumArtist: 'Opeth', album: 'Blackwater Park (Fidelia3)', date: '2001', trackNumber: 1, title: 'The Leper Affinity' },
      { ...makeTrack(3), id: 'f3-02', path: 'Z:\\Music\\Opeth\\BWP_F3\\02.flac', artist: 'Opeth', albumArtist: 'Opeth', album: 'Blackwater Park (Fidelia3)', date: '2001', trackNumber: 2, title: 'Bleak' },
      // Distinct pressing in a different folder with identical album tag
      { ...makeTrack(4), id: 'cd-01', path: 'Z:\\Music\\Opeth\\BWP_CD\\01.flac', artist: 'Opeth', albumArtist: 'Opeth', album: 'Blackwater Park (Fidelia3)', date: '2001', trackNumber: 1, title: 'The Leper Affinity' },
      { ...makeTrack(5), id: 'cd-02', path: 'Z:\\Music\\Opeth\\BWP_CD\\02.flac', artist: 'Opeth', albumArtist: 'Opeth', album: 'Blackwater Park (Fidelia3)', date: '2001', trackNumber: 2, title: 'Bleak' },
    ];

    for (const col of ['artist', 'trackNumber'] as const) {
      for (const dir of ['asc', 'desc'] as const) {
        const sorted = sortTracksForView(tracks, { column: col, direction: dir });
        const trackNums = sorted.map((t) => t.trackNumber);
        // Each copy/pressing stays contiguous: [1,2, 1,2, 1,2] or [2,1, 2,1, 2,1], NEVER [1,1,1, 2,2,2]!
        expect(
          [
            [1, 2, 1, 2, 1, 2],
            [2, 1, 2, 1, 2, 1],
          ],
          `${col}:${dir} interleaved duplicate albums: ${trackNums.join(',')}`,
        ).toContainEqual(trackNums);
      }
    }
  });

  it('commutes cleanly with search filtering: sort(filter(T)) === filter(sort(T)) across all columns', () => {
    const tracks: Track[] = [
      { ...makeTrack(0), id: 'dup', artist: 'Opeth', album: 'Still Life', title: 'The Moor', date: '1999', rating: 5, playCount: 12, duration: 686, codec: 'FLAC', bitrate: 1050, trackNumber: 1 },
      { ...makeTrack(1), id: 'pt1', artist: 'Porcupine Tree', album: 'In Absentia', title: 'Blackest Eyes', date: '2002', rating: 5, playCount: 20, duration: 263, codec: 'FLAC', bitrate: 980, trackNumber: 1 },
      { ...makeTrack(2), id: 'dup', artist: 'Opeth', album: 'Still Life', title: 'The Moor', date: '1999', rating: 5, playCount: 12, duration: 686, codec: 'FLAC', bitrate: 1050, trackNumber: 1 },
      { ...makeTrack(3), id: 'op2', artist: 'Opeth', album: 'Blackwater Park', title: 'Bleak', date: '2001', rating: 4, playCount: 14, duration: 555, codec: 'FLAC', bitrate: 1718, trackNumber: 2 },
      { ...makeTrack(4), id: 'ga1', artist: 'The Gaslight Anthem', album: "The '59 Sound", title: 'Great Expectations', date: '2008', rating: 5, playCount: 30, duration: 185, codec: 'MP3', bitrate: 320, trackNumber: 1 },
    ];
    for (const column of ['trackNumber', 'title', 'artist', 'rating', 'playCount', 'codec', 'duration'] as const) {
      for (const direction of ['asc', 'desc'] as const) {
        const sortState = { column, direction };
        const sortThenFilter = filterTracks(sortTracksForView(tracks, sortState), 'artist:opeth');
        const filterThenSort = sortTracksForView(filterTracks(tracks, 'artist:opeth'), sortState);
        expect(filterThenSort.map((t) => t.playlistIndex)).toEqual(
          sortThenFilter.map((t) => t.playlistIndex),
        );
      }
    }
  });

  it('matches type-ahead prefixes with wrap-around and substring fallback', () => {
    const tracks: Track[] = [
      { ...makeTrack(0), title: 'Angel', artist: 'Massive Attack' },
      { ...makeTrack(1), title: 'Teardrop', artist: 'Massive Attack' },
      { ...makeTrack(2), title: 'Roygbiv', artist: 'Boards of Canada' },
    ];
    const items = buildNavigableRows(buildDisplayRows(tracks, false, new Set()));
    expect(findNavTypeAheadMatch(items, 'r', 0)).toBe(2);
    expect(findNavTypeAheadMatch(items, 'tea', 2)).toBe(1);
    expect(findNavTypeAheadMatch(items, 'board', 0)).toBe(2);
    expect(findNavTypeAheadMatch(items, 'drop', 0)).toBe(1);
    expect(findNavTypeAheadMatch(items, 'zzz', 0)).toBeNull();
  });

  it('parses Windows paths, UNC paths, and URLs from clipboard text while ignoring prose', () => {
    const raw = [
      '"D:\\Music\\Album\\01.flac"',
      '\\\\nas\\music\\track.opus',
      'https://stream.example.org/radio.mp3',
      'not a path at all',
    ].join('\r\n');
    expect(parseClipboardPaths(raw)).toEqual([
      'D:\\Music\\Album\\01.flac',
      '\\\\nas\\music\\track.opus',
      'https://stream.example.org/radio.mp3',
    ]);
  });

  it('supports MockBridge create/rename/duplicate/clear/remove playlist and copy/paste tracks', async () => {
    const bridge = new MockBridge();
    let summariesCount = 0;
    let activeTracks: Track[] = [];
    const init = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: (pls) => {
        summariesCount = pls.length;
      },
      onActivePlaylistTracksChange: (_id, next) => {
        activeTracks = next;
      },
    });
    const origCount = init.playlists.length;

    // Copy 2 tracks from playlist 0
    const copyRes = await bridge.copyTracksToClipboard(init.tracks.slice(0, 2));
    expect(copyRes.ok).toBe(true);

    // Create new playlist and paste
    const createRes = await bridge.createPlaylist('Test Mix');
    expect(createRes.ok).toBe(true);
    expect(summariesCount).toBe(origCount + 1);
    expect(activeTracks).toHaveLength(0);

    const newId = origCount; // nextPlaylistId starts at 4
    const pasteRes = await bridge.pasteFromClipboard(newId);
    expect(pasteRes.ok).toBe(true);
    expect(activeTracks).toHaveLength(2);

    expect((await bridge.renamePlaylist(newId, 'Late Night Mix')).ok).toBe(true);
    expect((await bridge.duplicatePlaylist(newId)).ok).toBe(true);
    expect(summariesCount).toBe(origCount + 2);

    expect((await bridge.clearPlaylist(newId)).ok).toBe(true);
    expect(activeTracks).toHaveLength(0);
    expect((await bridge.undoPlaylist(newId)).ok).toBe(true);
    expect(activeTracks).toHaveLength(2);

    expect((await bridge.removePlaylist(newId)).ok).toBe(true);
    expect(summariesCount).toBe(origCount + 1);

    bridge.dispose();
  });

  it('cycles tri-state column sorting (unsorted -> asc -> desc -> unsorted) and returns identity on null', () => {
    const s1 = nextSortState(null, 'artist');
    expect(s1).toEqual({ column: 'artist', direction: 'asc' });
    const s2 = nextSortState(s1, 'artist');
    expect(s2).toEqual({ column: 'artist', direction: 'desc' });
    const s3 = nextSortState(s2, 'artist');
    expect(s3).toBeNull();
    // Switching columns starts fresh at asc
    expect(nextSortState(s2, 'title')).toEqual({ column: 'title', direction: 'asc' });

    const original: Track[] = [
      { ...makeTrack(0), id: 'a', title: 'Zeta' },
      { ...makeTrack(1), id: 'b', title: 'Alpha' },
      { ...makeTrack(2), id: 'a', title: 'Zeta (Live)' }, // duplicate ID
      { ...makeTrack(3), id: 'c', title: 'Beta' },
    ];

    const titleAsc = sortTracksForView(original, { column: 'title', direction: 'asc' });
    const titleDesc = sortTracksForView(original, { column: 'title', direction: 'desc' });
    const restored = sortTracksForView(original, s3);

    expect(isValidPermutation(computeViewSortOrder(original, 'title', 'asc'), original.length)).toBe(true);
    expect(titleAsc.map((t) => t.title)).toEqual(['Alpha', 'Beta', 'Zeta', 'Zeta (Live)']);
    expect(titleDesc.map((t) => t.title)).toEqual(['Zeta (Live)', 'Zeta', 'Beta', 'Alpha']);
    // Returning to null returns the exact original reference without touching host tracks
    expect(restored).toBe(original);
  });

  it('retains collapsed album trackIndices on header rows and preserves selection via validPlaylistIndices', () => {
    const albumTracks: Track[] = [
      { ...makeTrack(0), album: 'Album A', albumArtist: 'Artist A' },
      { ...makeTrack(1), album: 'Album A', albumArtist: 'Artist A' },
      { ...makeTrack(2), album: 'Album B', albumArtist: 'Artist B' },
    ];
    const expanded = buildDisplayRows(albumTracks, true, new Set());
    const groupA = expanded.find((r) => r.kind === 'group' && r.album === 'Album A');
    expect(groupA && groupA.kind === 'group' ? groupA.trackIndices : []).toEqual([0, 1]);

    // Collapse Album A -> header still carries trackIndices [0, 1]
    const collapsed = buildDisplayRows(albumTracks, true, new Set([groupA!.key]));
    const collapsedA = collapsed.find((r) => r.kind === 'group' && r.album === 'Album A');
    expect(collapsedA && collapsedA.kind === 'group' ? collapsedA.trackIndices : []).toEqual([0, 1]);

    // pruneSelection with validPlaylistIndices preserves selection of collapsed album tracks
    const sel = { selected: new Set([0, 1]), focusPos: 0, anchorPos: 0 };
    const pruned = pruneSelection(sel, [2], [0, 1, 2]);
    expect(Array.from(pruned.selected)).toEqual([0, 1]);

    // Tracks removed from validPlaylistIndices are still pruned cleanly
    const prunedRemoved = pruneSelection(sel, [2], [2]);
    expect(prunedRemoved.selected.size).toBe(0);
  });

  it('supports unified End/Home/Arrow/Page/Shift/Ctrl+A/type-ahead across all-collapsed and mixed views', () => {
    const tracks: Track[] = [
      { ...makeTrack(0), albumArtist: 'AC/DC', artist: 'AC/DC', album: 'Back in Black', title: 'Hells Bells' },
      { ...makeTrack(1), albumArtist: 'AC/DC', artist: 'AC/DC', album: 'Back in Black', title: 'Shoot to Thrill' },
      { ...makeTrack(2), albumArtist: 'Boards of Canada', artist: 'Boards of Canada', album: 'Geogaddi', title: 'Music Is Math' },
      { ...makeTrack(3), albumArtist: 'Boards of Canada', artist: 'Boards of Canada', album: 'Geogaddi', title: 'Gyroscope' },
      { ...makeTrack(4), albumArtist: 'Zero 7', artist: 'Zero 7', album: 'Simple Things', title: 'I Have Seen' },
      { ...makeTrack(5), albumArtist: 'Zero 7', artist: 'Zero 7', album: 'Simple Things', title: 'Polaris' },
    ];

    const expandedRows = buildDisplayRows(tracks, true, new Set());
    const groupKeys = expandedRows.filter((r) => r.kind === 'group').map((r) => r.key);
    expect(groupKeys).toHaveLength(3);

    // 1) All collapsed: End, Home, ArrowDown, Shift+End, Ctrl+A, type-ahead
    const allCollapsedRows = buildDisplayRows(tracks, true, new Set(groupKeys));
    const navAll = buildNavigableRows(allCollapsedRows);
    expect(navAll).toHaveLength(3);
    expect(navAll.every((n) => n.kind === 'collapsed-group')).toBe(true);

    let sel = navigateNavItems(EMPTY_SELECTION, navAll, 'end', 5, false);
    expect(sel.focusPos).toBe(2);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([4, 5]);

    sel = navigateNavItems(sel, navAll, 'home', 5, false);
    expect(sel.focusPos).toBe(0);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([0, 1]);

    sel = navigateNavItems(sel, navAll, 'down', 5, false);
    expect(sel.focusPos).toBe(1);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([2, 3]);

    // Shift+End from album 1 selects albums 1 + 2 (tracks 2, 3, 4, 5)
    sel = navigateNavItems(sel, navAll, 'end', 5, true);
    expect(sel.focusPos).toBe(2);
    expect(sel.anchorPos).toBe(1);
    expect([...sel.selected].sort((a, b) => a - b)).toEqual([2, 3, 4, 5]);

    // Ctrl+A in all-collapsed view selects ALL 6 tracks
    const allSel = selectAllNavItems(navAll, sel.focusPos);
    expect([...allSel.selected].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(allSel.focusPos).toBe(2);

    // Toggle & range selection across collapsed albums
    const toggled = toggleNavItemAt(selectNavItemAt(navAll, 0), navAll, 2);
    expect([...toggled.selected].sort((a, b) => a - b)).toEqual([0, 1, 4, 5]);
    const ranged = selectNavRangeTo(selectNavItemAt(navAll, 0), navAll, 2);
    expect([...ranged.selected].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);

    // Type-ahead matches collapsed albumArtist and album title
    expect(findNavTypeAheadMatch(navAll, 'zero', 0)).toBe(2);
    expect(findNavTypeAheadMatch(navAll, 'geogaddi', 0)).toBe(1);
    expect(findNavTypeAheadMatch(navAll, 'ac', 2)).toBe(0);

    // 2) Mixed collapsed: first album expanded, bottom two albums collapsed
    const mixedRows = buildDisplayRows(tracks, true, new Set(groupKeys.slice(1)));
    const navMixed = buildNavigableRows(mixedRows);
    expect(navMixed.map((n) => n.kind)).toEqual([
      'track',
      'track',
      'collapsed-group',
      'collapsed-group',
    ]);

    // End in mixed view MUST reach the bottom collapsed album (index 3 -> tracks 4,5), not track 1!
    const mixedEnd = navigateNavItems(EMPTY_SELECTION, navMixed, 'end', 5, false);
    expect(mixedEnd.focusPos).toBe(3);
    expect([...mixedEnd.selected].sort((a, b) => a - b)).toEqual([4, 5]);

    // Ctrl+A in mixed view selects all 6 tracks across expanded + collapsed groups
    const mixedAll = selectAllNavItems(navMixed, 0);
    expect([...mixedAll.selected].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('resolves album header right-click selection identically to selecting all album tracks while preserving multi-album selections', () => {
    const mkAlb = (i: number, album: string): Track => ({
      ...makeTrack(i),
      album,
      path: `/music/${album}/${i}.flac`,
    });
    const tracks = [
      mkAlb(0, 'Album A'),
      mkAlb(1, 'Album A'),
      mkAlb(2, 'Album A'),
      mkAlb(3, 'Album B'),
      mkAlb(4, 'Album B'),
    ];
    const expandedRows = buildDisplayRows(tracks, true, new Set());
    const navExpanded = buildNavigableRows(expandedRows);
    const groupA = [0, 1, 2];
    const groupB = [3, 4];

    // 1. Empty selection -> selects entire Album A and targets [0, 1, 2]
    const fromEmpty = resolveGroupHeaderContextMenuSelection(
      EMPTY_SELECTION,
      groupA,
      tracks.length,
      navExpanded,
      undefined,
      0,
    );
    expect(fromEmpty.targetIndices).toEqual([0, 1, 2]);
    expect(fromEmpty.nextSelection).not.toBeNull();
    expect([...fromEmpty.nextSelection!.selected].sort((a, b) => a - b)).toEqual([0, 1, 2]);
    expect(fromEmpty.nextSelection!.focusPos).toBe(0);

    // 2. Partial album selection (only track 1 selected) -> expands to full Album A
    const fromPartial = resolveGroupHeaderContextMenuSelection(
      selectNavItemAt(navExpanded, 1),
      groupA,
      tracks.length,
      navExpanded,
      undefined,
      0,
    );
    expect(fromPartial.targetIndices).toEqual([0, 1, 2]);
    expect(fromPartial.nextSelection).not.toBeNull();
    expect([...fromPartial.nextSelection!.selected].sort((a, b) => a - b)).toEqual([0, 1, 2]);

    // 3. Another album selected -> switches selection to clicked Album A
    const fromOther = resolveGroupHeaderContextMenuSelection(
      { selected: new Set(groupB), focusPos: 3, anchorPos: 3 },
      groupA,
      tracks.length,
      navExpanded,
      undefined,
      0,
    );
    expect(fromOther.targetIndices).toEqual([0, 1, 2]);
    expect(fromOther.nextSelection).not.toBeNull();
    expect([...fromOther.nextSelection!.selected].sort((a, b) => a - b)).toEqual([0, 1, 2]);

    // 4. Full album already selected -> preserves selection as-is (no redundant update)
    const fromAlreadyAlbum = resolveGroupHeaderContextMenuSelection(
      { selected: new Set(groupA), focusPos: 0, anchorPos: 0 },
      groupA,
      tracks.length,
      navExpanded,
      undefined,
      0,
    );
    expect(fromAlreadyAlbum.targetIndices).toEqual([0, 1, 2]);
    expect(fromAlreadyAlbum.nextSelection).toBeNull();

    // 5. Multi-album selection (Album A + Album B) -> preserves both albums on right-click
    const fromMultiAlbum = resolveGroupHeaderContextMenuSelection(
      { selected: new Set([0, 1, 2, 3, 4]), focusPos: 0, anchorPos: 0 },
      groupA,
      tracks.length,
      navExpanded,
      undefined,
      0,
    );
    expect(fromMultiAlbum.targetIndices).toEqual([0, 1, 2, 3, 4]);
    expect(fromMultiAlbum.nextSelection).toBeNull();

    // 6. Collapsed album header -> focuses collapsed group item and targets all its tracks
    const groupKeys = expandedRows.filter((r) => r.kind === 'group').map((r) => r.key);
    const collapsedRows = buildDisplayRows(tracks, true, new Set(groupKeys));
    const navCollapsed = buildNavigableRows(collapsedRows);
    const fromCollapsed = resolveGroupHeaderContextMenuSelection(
      EMPTY_SELECTION,
      groupB,
      tracks.length,
      navCollapsed,
      1,
      null,
    );
    expect(fromCollapsed.targetIndices).toEqual([3, 4]);
    expect(fromCollapsed.nextSelection).not.toBeNull();
    expect(fromCollapsed.nextSelection!.focusPos).toBe(1);
    expect([...fromCollapsed.nextSelection!.selected].sort((a, b) => a - b)).toEqual([3, 4]);
  });
});
