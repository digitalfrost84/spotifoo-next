import { describe, expect, it } from 'vitest';
import { buildDisplayRows } from '../src/domain/grouping';
import { computeMetrics } from '../src/domain/scale';
import { hasActiveSearchFilter } from '../src/domain/search';
import type { Track } from '../src/domain/types';
import {
  ZERO_ANCHOR,
  cancelPendingRestore,
  captureViewportAnchor,
  captureVisibleTrackViewportOffset,
  completePendingRestore,
  computeRevealScrollTop,
  createInitialViewPositionState,
  createPixelAnchor,
  createUnhydratedViewPositionState,
  discardViewOverlay,
  engageScrollFloor,
  enterViewOverlay,
  evaluatePendingRestore,
  exitViewOverlay,
  getActiveOverlayStack,
  hasOverlay,
  hydrateViewPosition,
  ratchetScrollFloor,
  recordUserScroll,
  requestLayoutPreserve,
  resolveViewportAnchor,
  switchPlaylistView,
  type ViewportAnchor,
} from '../src/domain/viewPosition';
import {
  MAX_PERSISTED_PLAYLISTS,
  VIEW_POSITION_STORAGE_KEY_V2,
  loadPersistedViewPositions,
  parsePersistedViewPositions,
  playlistStorageKey,
  savePersistedViewPositions,
} from '../src/domain/viewPositionStorage';
import { buildVirtualIndex } from '../src/domain/virtualList';

function makeAlbumPlaylist(albums: number, tracksPerAlbum: number): Track[] {
  const tracks: Track[] = [];
  let idx = 0;
  for (let a = 0; a < albums; a++) {
    for (let t = 0; t < tracksPerAlbum; t++) {
      tracks.push({
        id: `t-${a}-${t}`,
        playlistIndex: idx,
        path: `/music/artist-${a}/album-${a}/track-${t}.flac`,
        title: `Track ${a}-${t}`,
        artist: `Artist ${a}`,
        albumArtist: `Artist ${a}`,
        album: `Album ${a}`,
        trackNumber: t + 1,
        discNumber: 1,
        date: String(1990 + (a % 30)),
        genre: 'Electronic',
        duration: 210,
        bitrate: 900,
        codec: 'FLAC',
        rating: 0,
        playCount: 0,
      });
      idx++;
    }
  }
  return tracks;
}

const NORMAL_METRICS = computeMetrics(1.0, 1.0, 'normal');
const COMPACT_METRICS = computeMetrics(1.0, 1.0, 'compact');
const ZOOMED_METRICS = computeMetrics(1.35, 1.2, 'comfortable');

describe('hasActiveSearchFilter', () => {
  it('matches parseSearchQuery semantics for empty, whitespace, and incomplete prefixes', () => {
    expect(hasActiveSearchFilter('')).toBe(false);
    expect(hasActiveSearchFilter('    ')).toBe(false);
    expect(hasActiveSearchFilter('-')).toBe(false);
    expect(hasActiveSearchFilter('artist:')).toBe(false);
    expect(hasActiveSearchFilter('artist:   ')).toBe(false);
    expect(hasActiveSearchFilter('artist:b')).toBe(true);
    expect(hasActiveSearchFilter('teardrop')).toBe(true);
    expect(hasActiveSearchFilter('-live')).toBe(true);
  });
});

describe('ViewportAnchor capture & semantic resolution', () => {
  const tracks = makeAlbumPlaylist(40, 5); // 200 tracks, 40 albums
  const groupedRows = buildDisplayRows(tracks, true, new Set());
  const groupedIndex = buildVirtualIndex(groupedRows, NORMAL_METRICS);
  const flatRows = buildDisplayRows(tracks, false, new Set());
  const flatIndex = buildVirtualIndex(flatRows, NORMAL_METRICS);

  it('restores exact pixel scrollTop when layout is unchanged', () => {
    const targetTop = 2413;
    const anchor = captureViewportAnchor(groupedRows, groupedIndex, NORMAL_METRICS, targetTop);
    const resolved = resolveViewportAnchor(anchor, groupedRows, groupedIndex, NORMAL_METRICS, 600);
    expect(resolved.matched).toBe(true);
    expect(resolved.scrollTop).toBe(targetTop);
  });

  it('keeps the same track at the top when toggling group headers OFF and back ON', () => {
    // Pick a track row mid-playlist (album 20, track 2 -> playlistIndex 102)
    const rowIdx = groupedRows.findIndex((r) => r.kind === 'track' && r.track.id === 't-20-2');
    expect(rowIdx).toBeGreaterThan(0);
    const initialTop = groupedIndex.offsets[rowIdx]! + 7;
    const anchor = captureViewportAnchor(groupedRows, groupedIndex, NORMAL_METRICS, initialTop);
    expect(anchor.rowKind).toBe('track');
    expect(anchor.trackId).toBe('t-20-2');

    // Grouping OFF -> flat rows
    const resolvedFlat = resolveViewportAnchor(anchor, flatRows, flatIndex, NORMAL_METRICS, 600);
    expect(resolvedFlat.matched).toBe(true);
    const flatRowIdx = flatRows.findIndex((r) => r.kind === 'track' && r.track.id === 't-20-2');
    expect(resolvedFlat.scrollTop).toBe(flatIndex.offsets[flatRowIdx]! + 7);

    // Grouping back ON -> exact original pixel
    const reAnchored = captureViewportAnchor(flatRows, flatIndex, NORMAL_METRICS, resolvedFlat.scrollTop);
    const resolvedBack = resolveViewportAnchor(reAnchored, groupedRows, groupedIndex, NORMAL_METRICS, 600);
    expect(resolvedBack.matched).toBe(true);
    expect(resolvedBack.scrollTop).toBe(initialTop);
  });

  it('keeps an anchored album group header in view even when grouping is turned OFF', () => {
    const groupRowIdx = groupedRows.findIndex((r) => r.kind === 'group' && r.album === 'Album 18');
    expect(groupRowIdx).toBeGreaterThan(0);
    const anchor = captureViewportAnchor(
      groupedRows,
      groupedIndex,
      NORMAL_METRICS,
      groupedIndex.offsets[groupRowIdx]! + 10,
    );
    expect(anchor.rowKind).toBe('group');

    const resolvedFlat = resolveViewportAnchor(anchor, flatRows, flatIndex, NORMAL_METRICS, 600);
    expect(resolvedFlat.matched).toBe(true);
    expect(resolvedFlat.matchedKind).toBe('track');
    const firstTrackIdx = flatRows.findIndex((r) => r.kind === 'track' && r.track.id === 't-18-0');
    expect(resolvedFlat.scrollTop).toBe(flatIndex.offsets[firstTrackIdx]!);
  });

  it('flags clamped resolution near playlist bottom so lossless layout round-trip can preserve origin', () => {
    // Near the bottom of grouped playlist, flat maxScroll is smaller than the track's flat offset
    const nearBottomTop = Math.max(0, groupedIndex.totalHeight - 650);
    const anchor = captureViewportAnchor(groupedRows, groupedIndex, NORMAL_METRICS, nearBottomTop);
    const resolvedFlat = resolveViewportAnchor(anchor, flatRows, flatIndex, NORMAL_METRICS, 600);
    expect(resolvedFlat.matched).toBe(true);
    expect(resolvedFlat.clamped).toBe(true);
    // Re-resolving the original lossless anchor back on grouped rows restores exact nearBottomTop
    const resolvedBack = resolveViewportAnchor(anchor, groupedRows, groupedIndex, NORMAL_METRICS, 600);
    expect(resolvedBack.scrollTop).toBe(nearBottomTop);
    expect(resolvedBack.clamped).toBe(false);
  });

  it('falls back to enclosing album header when all groups are collapsed', () => {
    const rowIdx = groupedRows.findIndex((r) => r.kind === 'track' && r.track.id === 't-15-3');
    const anchor = captureViewportAnchor(
      groupedRows,
      groupedIndex,
      NORMAL_METRICS,
      groupedIndex.offsets[rowIdx]!,
    );

    const allKeys = new Set(
      groupedRows.filter((r) => r.kind === 'group').map((r) => r.key),
    );
    const collapsedRows = buildDisplayRows(tracks, true, allKeys);
    const collapsedIndex = buildVirtualIndex(collapsedRows, NORMAL_METRICS);

    const resolved = resolveViewportAnchor(anchor, collapsedRows, collapsedIndex, NORMAL_METRICS, 600);
    expect(resolved.matched).toBe(true);
    const album15Idx = collapsedRows.findIndex((r) => r.kind === 'group' && r.album === 'Album 15');
    expect(resolved.scrollTop).toBe(collapsedIndex.offsets[album15Idx]!);
  });

  it('preserves track and proportional sub-row offset across zoom & density changes', () => {
    const rowIdx = groupedRows.findIndex((r) => r.kind === 'track' && r.track.id === 't-22-1');
    const halfOffset = Math.floor(NORMAL_METRICS.trackRowPx / 2);
    const anchor = captureViewportAnchor(
      groupedRows,
      groupedIndex,
      NORMAL_METRICS,
      groupedIndex.offsets[rowIdx]! + halfOffset,
    );

    const zoomedIndex = buildVirtualIndex(groupedRows, ZOOMED_METRICS);
    const resolved = resolveViewportAnchor(anchor, groupedRows, zoomedIndex, ZOOMED_METRICS, 600);
    expect(resolved.matched).toBe(true);
    const expectedTop =
      zoomedIndex.offsets[rowIdx]! + Math.round(anchor.offsetRatio * ZOOMED_METRICS.trackRowPx);
    expect(resolved.scrollTop).toBe(expectedTop);
  });

  it('tracks the exact same song when earlier tracks are deleted while searching', () => {
    const rowIdx = groupedRows.findIndex((r) => r.kind === 'track' && r.track.id === 't-25-2');
    const anchor = captureViewportAnchor(
      groupedRows,
      groupedIndex,
      NORMAL_METRICS,
      groupedIndex.offsets[rowIdx]! + 4,
    );

    // Delete first 10 tracks (2 albums) and re-index playlistIndex
    const remaining = tracks.slice(10).map((t, i) => ({ ...t, playlistIndex: i }));
    const remRows = buildDisplayRows(remaining, true, new Set());
    const remIndex = buildVirtualIndex(remRows, NORMAL_METRICS);

    const resolved = resolveViewportAnchor(anchor, remRows, remIndex, NORMAL_METRICS, 600);
    expect(resolved.matched).toBe(true);
    const newRowIdx = remRows.findIndex((r) => r.kind === 'track' && r.track.id === 't-25-2');
    expect(resolved.scrollTop).toBe(remIndex.offsets[newRowIdx]! + 4);
  });

  it('disambiguates duplicate track IDs using closest playlistIndex', () => {
    const dupes: Track[] = [
      ...tracks.slice(0, 30),
      { ...tracks[5]!, playlistIndex: 30 },
      ...tracks.slice(30, 60).map((t, i) => ({ ...t, playlistIndex: 31 + i })),
    ];
    const rows = buildDisplayRows(dupes, false, new Set());
    const idx = buildVirtualIndex(rows, COMPACT_METRICS);
    const anchor = captureViewportAnchor(rows, idx, COMPACT_METRICS, idx.offsets[30]!);
    expect(anchor.playlistIndex).toBe(30);

    const resolved = resolveViewportAnchor(anchor, rows, idx, COMPACT_METRICS, 400);
    expect(resolved.matched).toBe(true);
    expect(resolved.scrollTop).toBe(idx.offsets[30]!);
  });
});

describe('ViewPositionState state machine transitions', () => {
  const tracks = makeAlbumPlaylist(30, 4);
  const rows = buildDisplayRows(tracks, true, new Set());
  const index = buildVirtualIndex(rows, NORMAL_METRICS);
  const anchorAt = (px: number) => captureViewportAnchor(rows, index, NORMAL_METRICS, px);

  it('restores exact pre-search position after scrolling and 0-hit queries', () => {
    let st = createInitialViewPositionState('pl-0', new Map());
    const origin = anchorAt(1850);
    st = recordUserScroll(st, origin);

    // Enter filter overlay
    const entered = enterViewOverlay(st, 'filter');
    expect(entered.entered).toBe(true);
    st = entered.state;
    expect(hasOverlay(st, 'filter')).toBe(true);

    // User scrolls inside search results & refines query (idempotent)
    st = recordUserScroll(st, anchorAt(420));
    expect(enterViewOverlay(st, 'filter').entered).toBe(false);
    // Baseline must NEVER be polluted by search scroll
    expect(st.baselineByPlaylist.get('pl-0')?.scrollTop).toBe(1850);

    // Exit filter overlay -> pendingRestore targets exact origin
    const exited = exitViewOverlay(st, 'filter');
    expect(exited.exited).toBe(true);
    st = exited.state;
    expect(st.pendingRestore?.reason).toBe('overlay-exit');
    expect(st.pendingRestore?.anchor.scrollTop).toBe(1850);
    expect(st.pendingRestore?.anchor.trackId).toBe(origin.trackId);

    st = completePendingRestore(st, origin, true);
    expect(st.pendingRestore).toBeNull();
    expect(st.currentAnchor.scrollTop).toBe(1850);
  });

  it('handles nested LIFO (sort -> scroll -> filter -> clear filter -> unsort)', () => {
    let st = createInitialViewPositionState('pl-0', new Map());
    const base = anchorAt(2100);
    const sortedSpot = anchorAt(700);
    const filteredSpot = anchorAt(120);

    st = recordUserScroll(st, base);
    st = enterViewOverlay(st, 'sort').state;
    st = recordUserScroll(st, sortedSpot);
    st = enterViewOverlay(st, 'filter').state;
    st = recordUserScroll(st, filteredSpot);

    expect(getActiveOverlayStack(st).map((e) => e.kind)).toEqual(['sort', 'filter']);
    expect(st.baselineByPlaylist.get('pl-0')?.scrollTop).toBe(2100);

    // Exit filter -> returns to sortedSpot
    st = exitViewOverlay(st, 'filter').state;
    expect(st.pendingRestore?.anchor.scrollTop).toBe(700);
    st = completePendingRestore(st, sortedSpot, true);

    // Exit sort -> returns to original baseline
    st = exitViewOverlay(st, 'sort').state;
    expect(st.pendingRestore?.anchor.scrollTop).toBe(2100);
    st = completePendingRestore(st, base, true);
    expect(getActiveOverlayStack(st)).toHaveLength(0);
  });

  it('handles non-LIFO out-of-order exit (filter -> sort -> clear filter -> unsort) via anchor inheritance', () => {
    let st = createInitialViewPositionState('pl-0', new Map());
    const base = anchorAt(2400);
    st = recordUserScroll(st, base);

    st = enterViewOverlay(st, 'filter').state;
    st = recordUserScroll(st, anchorAt(300));
    st = enterViewOverlay(st, 'sort').state;
    st = recordUserScroll(st, anchorAt(900));

    // Exit filter while sort is still active
    st = exitViewOverlay(st, 'filter').state;
    expect(getActiveOverlayStack(st).map((e) => e.kind)).toEqual(['sort']);
    expect(getActiveOverlayStack(st)[0]?.returnAnchor.scrollTop).toBe(2400);

    // Now exit sort -> must return to original baseline 2400 (NOT 300!)
    st = exitViewOverlay(st, 'sort').state;
    expect(st.pendingRestore?.anchor.scrollTop).toBe(2400);
  });

  it('preserves baseline on playlist switch while filtered, and preserves sort overlay across switch', () => {
    let st = createInitialViewPositionState('pl-0', new Map());
    st = recordUserScroll(st, anchorAt(1600));
    st = enterViewOverlay(st, 'filter').state;
    st = recordUserScroll(st, ZERO_ANCHOR);

    // Switch pl-0 -> pl-1 -> pl-0 while filtered
    st = switchPlaylistView(st, 'pl-1');
    expect(st.pendingRestore?.playlistKey).toBe('pl-1');
    st = completePendingRestore(st, ZERO_ANCHOR, true);
    st = recordUserScroll(st, anchorAt(500));

    st = switchPlaylistView(st, 'pl-0');
    expect(st.pendingRestore?.playlistKey).toBe('pl-0');
    expect(st.pendingRestore?.anchor.scrollTop).toBe(1600);
    st = completePendingRestore(st, anchorAt(1600), true);

    // Now sort playlist pl-0, scroll to 880, switch pl-0 -> pl-1 -> pl-0, then unsort
    st = enterViewOverlay(st, 'sort').state;
    st = recordUserScroll(st, anchorAt(880));
    st = switchPlaylistView(st, 'pl-1');
    st = completePendingRestore(st, anchorAt(500), true);
    st = switchPlaylistView(st, 'pl-0');
    expect(st.pendingRestore?.anchor.scrollTop).toBe(880);
    st = completePendingRestore(st, anchorAt(880), true);

    st = exitViewOverlay(st, 'sort').state;
    expect(st.pendingRestore?.anchor.scrollTop).toBe(1600);
  });

  it('abandons sort overlay without jumping back on manual mutation (discardViewOverlay)', () => {
    let st = createInitialViewPositionState('pl-0', new Map());
    st = recordUserScroll(st, anchorAt(2000));
    st = enterViewOverlay(st, 'sort').state;
    st = recordUserScroll(st, anchorAt(650));

    st = discardViewOverlay(st, 'sort');
    expect(getActiveOverlayStack(st)).toHaveLength(0);
    expect(st.pendingRestore).toBeNull();
    expect(st.baselineByPlaylist.get('pl-0')?.scrollTop).toBe(650);
  });

  it('cancels pending restore immediately on manual user scroll and preserves origin on rapid re-enter', () => {
    let st = createInitialViewPositionState('pl-0', new Map());
    st = recordUserScroll(st, anchorAt(1900));
    st = enterViewOverlay(st, 'filter').state;
    st = exitViewOverlay(st, 'filter').state;
    expect(st.pendingRestore?.anchor.scrollTop).toBe(1900);

    // Rapid re-enter BEFORE layout restore completes still captures 1900!
    st = enterViewOverlay(st, 'filter').state;
    st = exitViewOverlay(st, 'filter').state;
    expect(st.pendingRestore?.anchor.scrollTop).toBe(1900);

    // Manual wheel cancels pending restore immediately
    st = cancelPendingRestore(st);
    expect(st.pendingRestore).toBeNull();

    // Layout preserve keeps currentAnchor
    st = recordUserScroll(st, anchorAt(1100));
    st = requestLayoutPreserve(st);
    expect(st.pendingRestore?.reason).toBe('layout-preserve');
    expect(st.pendingRestore?.anchor.scrollTop).toBe(1100);
    expect(st.baselineByPlaylist.get('pl-0')?.scrollTop).toBe(1100);
  });
});

describe('Cold-start hydration, DOM read-back, and semantic v2 persistence', () => {
  const tracks = makeAlbumPlaylist(40, 5);
  const rows = buildDisplayRows(tracks, true, new Set());
  const index = buildVirtualIndex(rows, NORMAL_METRICS);
  const anchorAt = (px: number) => captureViewportAnchor(rows, index, NORMAL_METRICS, px);

  function createMemoryStorage(initial: Record<string, string> = {}) {
    const store = new Map<string, string>(Object.entries(initial));
    return {
      store,
      getItem(key: string) {
        return store.has(key) ? store.get(key)! : null;
      },
      setItem(key: string, value: string) {
        store.set(key, value);
      },
    };
  }

  it('fences all mutations while unhydrated so frame-1 empty mount can never wipe saved positions', () => {
    const guid0 = playlistStorageKey(0, '{11111111-2222-3333-4444-555555555555}');
    const saved = new Map<string, ViewportAnchor>([[guid0, anchorAt(2200)]]);
    let st = createUnhydratedViewPositionState(saved);

    expect(st.phase).toBe('unhydrated');
    expect(st.pendingRestore).toBeNull();

    // Any pre-init scroll / complete / overlay call is a strict no-op
    st = recordUserScroll(st, ZERO_ANCHOR);
    st = completePendingRestore(st, ZERO_ANCHOR, true);
    expect(st.baselineByPlaylist.get(guid0)?.scrollTop).toBe(2200);

    // Once bridge hydrates, pendingRestore is scheduled for the exact saved anchor
    st = hydrateViewPosition(st, guid0);
    expect(st.phase).toBe('ready');
    expect(st.pendingRestore?.reason).toBe('hydration');
    expect(st.pendingRestore?.playlistKey).toBe(guid0);
    expect(st.pendingRestore?.anchor.scrollTop).toBe(2200);
    expect(st.pendingRestore?.anchor.trackId).toBe(saved.get(guid0)?.trackId);
  });

  it('evaluatePendingRestore rejects zero-height WebView2, unlaid-out DOM, read-back mismatch, and clamped partial loads', () => {
    const deepAnchor = anchorAt(3600);
    const exactResolved = { scrollTop: 3600, matched: true, matchedKind: 'track' as const, clamped: false };
    const clampedPartial = { scrollTop: 1200, matched: true, matchedKind: 'track' as const, clamped: true };
    const unmatchedPartial = { scrollTop: 1200, matched: false, matchedKind: null, clamped: true };

    // 1. WebView2 cold-start 0x0 viewport -> NEVER satisfied
    expect(
      evaluatePendingRestore({
        anchor: deepAnchor,
        resolved: exactResolved,
        maxScroll: 5000,
        tracksComplete: true,
        domViewportHeight: 0,
        domScrollHeight: 5600,
        actualDomScrollTop: 0,
      }).satisfied,
    ).toBe(false);

    // 2. Virtual canvas not laid out in DOM yet (scrollHeight <= viewportHeight) -> NEVER satisfied
    expect(
      evaluatePendingRestore({
        anchor: deepAnchor,
        resolved: exactResolved,
        maxScroll: 5000,
        tracksComplete: true,
        domViewportHeight: 600,
        domScrollHeight: 600,
        actualDomScrollTop: 0,
      }).satisfied,
    ).toBe(false);

    // 3. DOM silently ignored scrollTop assignment -> NEVER satisfied
    expect(
      evaluatePendingRestore({
        anchor: deepAnchor,
        resolved: exactResolved,
        maxScroll: 5000,
        tracksComplete: true,
        domViewportHeight: 600,
        domScrollHeight: 5600,
        actualDomScrollTop: 0,
      }).satisfied,
    ).toBe(false);

    // 4. Progressive partial load where target track is not yet loaded or clamped -> NEVER satisfied
    expect(
      evaluatePendingRestore({
        anchor: deepAnchor,
        resolved: unmatchedPartial,
        maxScroll: 1200,
        tracksComplete: false,
        domViewportHeight: 600,
        domScrollHeight: 1800,
        actualDomScrollTop: 1200,
      }).satisfied,
    ).toBe(false);
    expect(
      evaluatePendingRestore({
        anchor: deepAnchor,
        resolved: clampedPartial,
        maxScroll: 1200,
        tracksComplete: false,
        domViewportHeight: 600,
        domScrollHeight: 1800,
        actualDomScrollTop: 1200,
      }).satisfied,
    ).toBe(false);

    // 5. Progressive partial load where target IS already matched and unclamped -> satisfied immediately
    expect(
      evaluatePendingRestore({
        anchor: deepAnchor,
        resolved: exactResolved,
        maxScroll: 5000,
        tracksComplete: false,
        domViewportHeight: 600,
        domScrollHeight: 5600,
        actualDomScrollTop: 3600,
      }).satisfied,
    ).toBe(true);

    // 6. Complete load with verified DOM read-back -> satisfied even if clamped to shorter list
    expect(
      evaluatePendingRestore({
        anchor: deepAnchor,
        resolved: unmatchedPartial,
        maxScroll: 1200,
        tracksComplete: true,
        domViewportHeight: 600,
        domScrollHeight: 1800,
        actualDomScrollTop: 1200,
      }).satisfied,
    ).toBe(true);
  });

  it('persists semantic anchors across restart + zoom/grouping changes and survives hostile/corrupt storage', () => {
    const storage = createMemoryStorage();
    const guid = playlistStorageKey(0, '{cccc0000-1111-2222-3333-444444444444}');
    const origin = anchorAt(2413);
    expect(origin.rowKind).not.toBeNull();

    // Save semantic v2 anchor
    let st = createInitialViewPositionState(guid, new Map());
    st = recordUserScroll(st, origin);
    const written = savePersistedViewPositions(storage, st.baselineByPlaylist);
    expect(written).not.toBeNull();
    expect(storage.store.has(VIEW_POSITION_STORAGE_KEY_V2)).toBe(true);

    // Simulate cold restart with different zoom & flat grouping
    const reloaded = loadPersistedViewPositions(storage);
    const restoredAnchor = reloaded.get(guid);
    expect(restoredAnchor).toBeDefined();
    expect(restoredAnchor?.trackId).toBe(origin.trackId);
    expect(restoredAnchor?.scrollTop).toBe(2413);

    const flatRows = buildDisplayRows(tracks, false, new Set());
    const flatZoomedIndex = buildVirtualIndex(flatRows, ZOOMED_METRICS);
    const resolved = resolveViewportAnchor(
      restoredAnchor!,
      flatRows,
      flatZoomedIndex,
      ZOOMED_METRICS,
      600,
    );
    expect(resolved.matched).toBe(true);

    // Scrolling back to top (0) clears the persisted entry cleanly
    st = recordUserScroll(st, anchorAt(0));
    savePersistedViewPositions(storage, st.baselineByPlaylist);
    expect(loadPersistedViewPositions(storage).size).toBe(0);

    // Hostile / corrupt payloads never throw and ignore invalid keys/values
    const corrupt = createMemoryStorage({
      [VIEW_POSITION_STORAGE_KEY_V2]: '{broken-json',
    });
    expect(loadPersistedViewPositions(corrupt).size).toBe(0);

    const hostile = parsePersistedViewPositions({
      schemaVersion: 2,
      entries: {
        __proto__: { scrollTop: 999 },
        constructor: { scrollTop: 999 },
        '{VALID-GUID}': { scrollTop: Number.NaN, rowKind: 'track', trackId: 'x' },
        '{OK-GUID}': { scrollTop: 420.4, rowKind: 'weird' },
      },
    });
    expect(hostile.size).toBe(1);
    expect(hostile.get('{OK-GUID}')?.scrollTop).toBe(420);
    expect(hostile.get('{OK-GUID}')?.rowKind).toBeNull();

    // Steady-State LRU bound: > MAX_PERSISTED_PLAYLISTS keeps only the newest 200 entries
    const many = new Map<string, ViewportAnchor>();
    for (let i = 0; i < MAX_PERSISTED_PLAYLISTS + 35; i++) {
      many.set(`{PL-${i}}`, createPixelAnchor(100 + i));
    }
    const boundedStorage = createMemoryStorage();
    savePersistedViewPositions(boundedStorage, many);
    const boundedLoaded = loadPersistedViewPositions(boundedStorage);
    expect(boundedLoaded.size).toBe(MAX_PERSISTED_PLAYLISTS);
    expect(boundedLoaded.has('{PL-0}')).toBe(false);
    expect(boundedLoaded.has(`{PL-${MAX_PERSISTED_PLAYLISTS + 34}}`)).toBe(true);
  });
});

describe('Dynamic scroll-floor cushion (zero-shift bottom contraction & no white void)', () => {
  it('engages floor on localized bottom collapse while preventing white-void stranding on large contractions', () => {
    // At bottom of a 10,000px list (viewport 600 -> scrollTop 9400), collapsing an album shrinks height to 9650
    // (250px of real content still visible in viewport -> floor holds 10,000 so pointer stays steady)
    const floor = engageScrollFloor(0, 9650, 9400, 600, 28);
    expect(floor).toBe(10000);
    // Collapsing further while 50px of real content still sits in viewport (9450 >= 9400 + 28) stays capped safely
    expect(engageScrollFloor(floor, 9450, 9400, 600, 28)).toBe(10000);
    // Large contraction below scrollTop (e.g. Undo shrinking 2.5M px -> 1.33M px, or 9300 < 9400 + 28):
    // MUST return 0 so Chromium clamps straight back to real content instead of stranding in white void!
    expect(engageScrollFloor(floor, 9300, 9400, 600, 28)).toBe(0);
    expect(engageScrollFloor(0, 1_333_278, 2_492_400, 587, 28)).toBe(0);
    // Re-expanding back to 10,000 clears floor cleanly
    expect(engageScrollFloor(floor, 10000, 9400, 600, 28)).toBe(0);
    // Never engages at scrollTop 0 or empty content
    expect(engageScrollFloor(0, 200, 0, 600, 28)).toBe(0);
    expect(engageScrollFloor(0, 0, 9400, 600, 28)).toBe(0);
  });

  it('ratchets floor down monotonically on scroll up and always clears at scrollTop 0 or full coverage', () => {
    let floor = engageScrollFloor(0, 9650, 9400, 600, 28);
    expect(floor).toBe(10000);
    // Scroll up 200px -> floor shrinks to 9800 (no visual jump)
    floor = ratchetScrollFloor(floor, 9650, 9200, 600, 28);
    expect(floor).toBe(9800);
    // Scroll up past real maxScroll (9050) -> floor clears to 0
    floor = ratchetScrollFloor(floor, 9650, 9000, 600, 28);
    expect(floor).toBe(0);
    // Short list (contentH < viewport): scrolling back to scrollTop 0 ALWAYS clears floor to 0
    const shortFloor = engageScrollFloor(0, 200, 100, 600, 28);
    expect(shortFloor).toBe(700);
    expect(ratchetScrollFloor(shortFloor, 200, 0, 600, 28)).toBe(0);
  });
});

describe('Viewport focus anchoring on Alben <-> Offen <-> Liste transitions', () => {
  const tracks = makeAlbumPlaylist(60, 12); // 720 tracks, 60 albums
  const allKeys = new Set(
    buildDisplayRows(tracks, true, new Set())
      .filter((r) => r.kind === 'group')
      .map((r) => r.key),
  );
  const collapsedRows = buildDisplayRows(tracks, true, allKeys);
  const collapsedIdx = buildVirtualIndex(collapsedRows, NORMAL_METRICS);
  const expandedRows = buildDisplayRows(tracks, true, new Set());
  const expandedIdx = buildVirtualIndex(expandedRows, NORMAL_METRICS);
  const flatRows = buildDisplayRows(tracks, false, new Set());
  const flatIdx = buildVirtualIndex(flatRows, NORMAL_METRICS);
  const viewportH = 500;

  it('ignores a clipped top-edge sliver in Alben and keeps the viewport-center album pinned when switching to Offen and back', () => {
    // Scroll so album 20 is 75% clipped off the top (only 14px sliver peeking in)
    const clippedTop = collapsedIdx.offsets[20]! + (NORMAL_METRICS.groupHeaderPx - 14);
    const anchor = captureViewportAnchor(collapsedRows, collapsedIdx, NORMAL_METRICS, clippedTop, {
      viewportHeight: viewportH,
      focusedDisplayIndex: null,
    });

    // Must anchor to an album in the middle of the viewport (NOT clipped album 20!)
    expect(anchor.rowKind).toBe('group');
    expect(anchor.groupKey).not.toBe(collapsedRows[20]!.kind === 'group' ? collapsedRows[20]!.key : '');
    expect(anchor.viewportOffsetPx).toBeGreaterThan(100);

    // Unchanged layout restores exact scrollTop (0 px drift)
    const sameLayout = resolveViewportAnchor(anchor, collapsedRows, collapsedIdx, NORMAL_METRICS, viewportH);
    expect(sameLayout.matched).toBe(true);
    expect(sameLayout.scrollTop).toBe(clippedTop);

    // Switching Alben -> Offen keeps the exact anchored mid-screen album at the SAME screen Y
    const expanded = resolveViewportAnchor(anchor, expandedRows, expandedIdx, NORMAL_METRICS, viewportH);
    expect(expanded.matched).toBe(true);
    const expRowIdx = expandedRows.findIndex(
      (r) => r.kind === 'group' && r.key === anchor.groupKey,
    );
    expect(expRowIdx).toBeGreaterThan(0);
    const visualYAfterExpand = expandedIdx.offsets[expRowIdx]! - expanded.scrollTop;
    expect(visualYAfterExpand).toBe(anchor.viewportOffsetPx);

    // Round-trip Offen -> Alben returns to the exact original scrollTop (0 px drift)
    const back = resolveViewportAnchor(anchor, collapsedRows, collapsedIdx, NORMAL_METRICS, viewportH);
    expect(back.scrollTop).toBe(clippedTop);

    // Switching Offen -> Liste keeps the same album's first track at the SAME screen Y
    const flat = resolveViewportAnchor(anchor, flatRows, flatIdx, NORMAL_METRICS, viewportH);
    expect(flat.matched).toBe(true);
    const flatRowIdx = flatRows.findIndex(
      (r) => r.kind === 'track' && r.track.path === anchor.firstTrackPath,
    );
    expect(flatRowIdx).toBeGreaterThan(0);
    expect(flatIdx.offsets[flatRowIdx]! - flat.scrollTop).toBe(anchor.viewportOffsetPx);
  });

  it('prefers an in-viewport focused row over viewport center, but ignores off-screen selection', () => {
    const scrollTop = collapsedIdx.offsets[20]! + 15;

    // Off-screen focus (album 5) must NOT hijack the anchor back to album 5
    const offScreenAnchor = captureViewportAnchor(
      collapsedRows,
      collapsedIdx,
      NORMAL_METRICS,
      scrollTop,
      { viewportHeight: viewportH, focusedDisplayIndex: 5 },
    );
    expect(offScreenAnchor.groupKey).not.toBe(
      collapsedRows[5]!.kind === 'group' ? collapsedRows[5]!.key : '',
    );

    // In-viewport focus (album 22, visibly near top-third) MUST win over viewport center
    const inViewAnchor = captureViewportAnchor(
      collapsedRows,
      collapsedIdx,
      NORMAL_METRICS,
      scrollTop,
      { viewportHeight: viewportH, focusedDisplayIndex: 22 },
    );
    const expectedKey22 = collapsedRows[22]!.kind === 'group' ? collapsedRows[22]!.key : '';
    expect(inViewAnchor.groupKey).toBe(expectedKey22);
    expect(inViewAnchor.viewportOffsetPx).toBe(collapsedIdx.offsets[22]! - scrollTop);

    // Expanding keeps album 22 at its exact visual screen Y
    const expanded = resolveViewportAnchor(
      inViewAnchor,
      expandedRows,
      expandedIdx,
      NORMAL_METRICS,
      viewportH,
    );
    const expRowIdx = expandedRows.findIndex(
      (r) => r.kind === 'group' && r.key === expectedKey22,
    );
    expect(expandedIdx.offsets[expRowIdx]! - expanded.scrollTop).toBe(inViewAnchor.viewportOffsetPx);
  });

  it('persists and restores viewportOffsetPx cleanly in v2 storage', () => {
    const scrollTop = collapsedIdx.offsets[25]! + 20;
    const anchor = captureViewportAnchor(collapsedRows, collapsedIdx, NORMAL_METRICS, scrollTop, {
      viewportHeight: viewportH,
      focusedDisplayIndex: null,
    });
    expect(anchor.viewportOffsetPx).toBeGreaterThan(0);

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    savePersistedViewPositions(storage, new Map([['{GUID-LOCUS}', anchor]]));
    const reloaded = loadPersistedViewPositions(storage).get('{GUID-LOCUS}');
    expect(reloaded).toBeDefined();
    expect(reloaded!.viewportOffsetPx).toBe(anchor.viewportOffsetPx);
    const resolved = resolveViewportAnchor(
      reloaded!,
      collapsedRows,
      collapsedIdx,
      NORMAL_METRICS,
      viewportH,
    );
    expect(resolved.scrollTop).toBe(scrollTop);
    expect(reloaded!.playlistIndex).toBe(anchor.playlistIndex);
  });

  it('disambiguates duplicate track paths / CUE containers on Alben -> Liste via group playlistIndex', () => {
    // Album 30's first track shares the exact same file path as Album 2's first track
    // (real CUE image / duplicate playlist entry scenario).
    const dupTracks = makeAlbumPlaylist(40, 8).map((t, idx) =>
      idx === 30 * 8 ? { ...t, path: '/music/album-2/track-0.flac' } : t,
    );
    const dupKeys = new Set(
      buildDisplayRows(dupTracks, true, new Set())
        .filter((r) => r.kind === 'group')
        .map((r) => r.key),
    );
    const dupCollapsed = buildDisplayRows(dupTracks, true, dupKeys);
    const dupCollapsedIdx = buildVirtualIndex(dupCollapsed, NORMAL_METRICS);
    const dupFlat = buildDisplayRows(dupTracks, false, new Set());
    const dupFlatIdx = buildVirtualIndex(dupFlat, NORMAL_METRICS);

    // Put Album 30 at the focal center in Alben
    const scrollTop = Math.max(0, dupCollapsedIdx.offsets[30]! - Math.round(viewportH * 0.45));
    const anchor = captureViewportAnchor(dupCollapsed, dupCollapsedIdx, NORMAL_METRICS, scrollTop, {
      viewportHeight: viewportH,
      focusedDisplayIndex: 30,
    });
    expect(anchor.rowKind).toBe('group');
    expect(anchor.playlistIndex).toBe(30 * 8);

    // Alben -> Liste MUST land on Track 240 (Album 30), NOT Track 16 (Album 2)!
    const resolvedFlat = resolveViewportAnchor(anchor, dupFlat, dupFlatIdx, NORMAL_METRICS, viewportH);
    expect(resolvedFlat.matched).toBe(true);
    const expectedRowTop = dupFlatIdx.offsets[30 * 8]!;
    expect(expectedRowTop - resolvedFlat.scrollTop).toBe(anchor.viewportOffsetPx);
  });

  it('commits a played/selected track on search clear via discardViewOverlay without losing sort baseline', () => {
    const guid = '{FILTER-COMMIT-GUID}';
    const preSearch = createPixelAnchor(2200);
    const playedTarget = createPixelAnchor(540);

    // 1. Unsorted: search -> commit track -> discard filter -> record jump -> becomes new baseline
    let st = createInitialViewPositionState(guid, new Map());
    st = recordUserScroll(st, preSearch);
    st = enterViewOverlay(st, 'filter').state;
    st = discardViewOverlay(st, 'filter');
    expect(st.pendingRestore).toBeNull();
    st = recordUserScroll(st, playedTarget);
    expect(st.baselineByPlaylist.get(guid)?.scrollTop).toBe(playedTarget.scrollTop);
    expect(getActiveOverlayStack(st)).toHaveLength(0);

    // Subsequent peek-and-abort search restores playedTarget (not stale preSearch)
    st = enterViewOverlay(st, 'filter').state;
    st = exitViewOverlay(st, 'filter').state;
    expect(st.pendingRestore?.anchor.scrollTop).toBe(playedTarget.scrollTop);

    // 2. Sorted -> search -> commit track -> discard filter -> record jump -> unsort still restores preSearch
    let stSorted = createInitialViewPositionState(guid, new Map());
    stSorted = recordUserScroll(stSorted, preSearch);
    stSorted = enterViewOverlay(stSorted, 'sort').state;
    stSorted = enterViewOverlay(stSorted, 'filter').state;
    stSorted = discardViewOverlay(stSorted, 'filter');
    stSorted = recordUserScroll(stSorted, playedTarget);
    expect(getActiveOverlayStack(stSorted).map((e) => e.kind)).toEqual(['sort']);
    expect(stSorted.baselineByPlaylist.get(guid)?.scrollTop).toBe(preSearch.scrollTop);
    stSorted = exitViewOverlay(stSorted, 'sort').state;
    expect(stSorted.pendingRestore?.anchor.scrollTop).toBe(preSearch.scrollTop);
  });
});

describe('Zero-jump search-exit visual offset preservation', () => {
  const fullTracks = makeAlbumPlaylist(80, 10); // 800 tracks across 80 albums
  const fullRows = buildDisplayRows(fullTracks, true, new Set());
  const fullIndex = buildVirtualIndex(fullRows, NORMAL_METRICS);

  // Simulated filtered subset containing albums 5, 42, 60 (30 tracks)
  const filteredTracks = fullTracks.filter(
    (t) => t.album === 'Album 5' || t.album === 'Album 42' || t.album === 'Album 60',
  );
  const filteredRows = buildDisplayRows(filteredTracks, true, new Set());
  const filteredIndex = buildVirtualIndex(filteredRows, NORMAL_METRICS);
  const viewportH = 540;

  it('keeps a visible track pinned at 0 px vertical drift when exiting search from any viewport position', () => {
    // Track 8 of Album 42 (playlistIndex 428) sits near the lower third (~75%) in filtered results
    const targetPlIdx = 428;
    const fRowIdx = filteredRows.findIndex(
      (r) => r.kind === 'track' && r.track.playlistIndex === targetPlIdx,
    );
    expect(fRowIdx).toBeGreaterThan(0);

    for (const desiredFraction of [0.12, 0.48, 0.76]) {
      const fRowTop = filteredIndex.offsets[fRowIdx]!;
      const fScroll = Math.max(0, Math.round(fRowTop - viewportH * desiredFraction));
      const visualOffsetBefore = fRowTop - fScroll;

      const captured = captureVisibleTrackViewportOffset(
        filteredRows,
        filteredIndex,
        NORMAL_METRICS,
        fScroll,
        viewportH,
        targetPlIdx,
      );
      expect(captured).toBe(visualOffsetBefore);

      // Reveal same track in the full 800-track unfiltered playlist
      const fullRowIdx = fullRows.findIndex(
        (r) => r.kind === 'track' && r.track.playlistIndex === targetPlIdx,
      );
      const fullRowTop = fullIndex.offsets[fullRowIdx]!;
      const nextScroll = computeRevealScrollTop(
        fullRowTop,
        NORMAL_METRICS.trackRowPx,
        viewportH,
        fullIndex.totalHeight,
        captured,
      );

      // Exact 0 px vertical shift in the window!
      expect(fullRowTop - nextScroll).toBe(visualOffsetBefore);
    }
  });

  it('falls back to 35% centering when the committed track was scrolled out of the filtered viewport', () => {
    const targetPlIdx = 428;
    const captured = captureVisibleTrackViewportOffset(
      filteredRows,
      filteredIndex,
      NORMAL_METRICS,
      0, // scrolled to top -> Album 42 track 8 is below viewport
      240,
      targetPlIdx,
    );
    expect(captured).toBeNull();

    const fullRowIdx = fullRows.findIndex(
      (r) => r.kind === 'track' && r.track.playlistIndex === targetPlIdx,
    );
    const fullRowTop = fullIndex.offsets[fullRowIdx]!;
    const nextScroll = computeRevealScrollTop(
      fullRowTop,
      NORMAL_METRICS.trackRowPx,
      viewportH,
      fullIndex.totalHeight,
      captured,
    );
    expect(nextScroll).toBe(Math.round(fullRowTop - viewportH * 0.35));
  });

  it('clamps cleanly to [0, maxScroll] at the very top or bottom of the full playlist', () => {
    // Track #0 of the whole playlist cannot sit 400 px below the top edge -> clamps to scrollTop 0
    const firstRowIdx = fullRows.findIndex((r) => r.kind === 'track' && r.track.playlistIndex === 0);
    const topScroll = computeRevealScrollTop(
      fullIndex.offsets[firstRowIdx]!,
      NORMAL_METRICS.trackRowPx,
      viewportH,
      fullIndex.totalHeight,
      400,
    );
    expect(topScroll).toBe(0);

    // Last track of the whole playlist cannot sit 20 px from top -> clamps to maxScroll
    const lastRowIdx = fullRows.findIndex((r) => r.kind === 'track' && r.track.playlistIndex === 799);
    const bottomScroll = computeRevealScrollTop(
      fullIndex.offsets[lastRowIdx]!,
      NORMAL_METRICS.trackRowPx,
      viewportH,
      fullIndex.totalHeight,
      20,
    );
    expect(bottomScroll).toBe(Math.max(0, fullIndex.totalHeight - viewportH));
  });

  it('clamps active scroll-floor cushion on dynamic viewport shrink (no white-void below all tracks)', () => {
    // At viewportH=600, contentH=1000, scrollTop=950 -> engaged tailFloor=1550 (<= 1000+600-24=1576)
    const engaged = engageScrollFloor(0, 1000, 950, 600, 24);
    expect(engaged).toBe(1550);

    // Window shrinks viewportH: 600 -> 400 (maxSafeFloor = 1000+400-24 = 1376)
    const clamped = ratchetScrollFloor(engaged, 1000, 950, 400, 24);
    expect(clamped).toBeLessThanOrEqual(1000 + 400 - 24);
    expect(clamped).toBe(1350);
    // Remaining maxScroll = 1350 - 400 = 950 (0 px visual jump, >= 24px real content visible)
    expect(clamped - 400).toBe(950);

    // Extreme scroll near bottom where scrollTop + minVisible > contentH -> clears floor completely
    expect(ratchetScrollFloor(engaged, 1000, 985, 400, 24)).toBe(0);
  });
});
