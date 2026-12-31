import { memo } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ARTWORK_THUMB_BUCKET } from '../bridge/artworkCache';
import type { PlayerBridge } from '../bridge/types';
import type { ColumnWidthsEm, ResizableColumn } from '../domain/columnWidths';
import {
  computeCursorFollowScrollTop,
  evaluateCursorFollow,
} from '../domain/cursorFollow';
import { formatDurationSummary } from '../domain/format';
import { tooltipProps } from '../domain/tooltipPolicy';
import {
  buildDisplayRows,
  extractGroupKeys,
  resolveViewDepth,
  resolveViewMode,
  transitionViewDepth,
  transitionViewMode,
  type ViewDepthMode,
  type ViewMode,
} from '../domain/grouping';
import {
  EMPTY_SELECTION,
  computeStepMovePermutation,
  findNavTypeAheadMatch,
  getSortedSelectedIndices,
  navigateNavItems,
  pruneSelection,
  resolveGroupHeaderContextMenuSelection,
  selectAllNavItems,
  selectNavItemAt,
  selectNavRangeTo,
  toggleNavItemAt,
  type NavDirection,
  type NavigableRowItem,
  type SelectionState,
} from '../domain/playlistOps';
import { hasActiveSearchFilter } from '../domain/search';
import { isTextEntryTarget, matchesKeyCombo, matchesShortcut } from '../domain/shortcuts';
import type {
  AlbumGroupHeaderRow,
  DiscDividerRow,
  DisplayRow,
  LayoutMetrics,
  PlaylistSortState,
  Settings,
  SortColumn,
  Track,
} from '../domain/types';
import {
  ZERO_ANCHOR,
  cancelPendingRestore,
  captureViewportAnchor,
  captureVisibleTrackViewportOffset,
  completePendingRestore,
  computeRevealScrollTop,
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
  type ViewPositionState,
  type ViewportAnchor,
} from '../domain/viewPosition';
import {
  loadPersistedViewPositions,
  savePersistedViewPositions,
} from '../domain/viewPositionStorage';
import {
  buildVirtualIndex,
  computeScrollTopForRow,
  computeVirtualWindow,
  quantizeVirtualWindow,
  type VirtualIndex,
} from '../domain/virtualList';
import { handleMenuKeyDown, handleRadiogroupKeyDown } from './apgKeyboard';
import {
  CloseIcon,
  CollapseAllIcon,
  ExpandAllIcon,
  TargetIcon,
} from './Icons';
import { useI18n } from './I18nContext';
import {
  AlbumGroupRowView,
  DiscDividerRowView,
  TrackRowView,
  getDerivedRowsIndex,
  getTotalDuration,
} from './PlaylistRowViews';
import { PlaylistSelectionMenu } from './PlaylistSelectionMenu';
import { useColumnResize } from './useColumnResize';
import { useTrackDragReorder } from './useTrackDragReorder';

interface PlaylistViewProps {
  bridge: PlayerBridge;
  playlistName: string;
  playlistId: number;
  playlistKey: string;
  playlistHydrated: boolean;
  tracksComplete: boolean;
  flushViewPositionRef?: { current: (() => void) | null };
  tracks: readonly Track[];
  totalTracksCount: number;
  searchQuery: string;
  modalOpen: boolean;
  sortState: PlaylistSortState | null;
  isSortedView: boolean;
  canApplySort: boolean;
  isApplyingSort: boolean;
  sortDiscardEvent: { tick: number; playlistKey: string };
  playingPlaylistId: number | null;
  playingTrackIndex: number | null;
  isPlayingAudio: boolean;
  cursorFollowsPlayback: boolean;
  trackChangeSeq: number;
  metrics: LayoutMetrics;
  settings: Settings;
  onSetGroupHeaders: (enabled: boolean) => void;
  onUpdateColumnWidths: (widths: ColumnWidthsEm) => void;
  onClearSearch: () => void;
  onPlayTrack: (playlistIndex: number) => void;
  onRateTrack: (track: Track, rating: number) => void;
  onAddToQueue: (playlistIndices: number[]) => void;
  onReorderTracks: (order: number[]) => Promise<{ ok: boolean }> | void;
  onRemoveTracks: (playlistIndices: number[]) => void;
  onSortColumn: (column: SortColumn) => void;
  onClearSort: () => void;
  onApplySortToPlaylist: () => void;
  onShowProperties: (playlistIndices: number[]) => void;
  onCopyTracks: (tracks: readonly Track[]) => void;
  onPasteClipboard: () => void;
  onUndoPlaylist: () => void;
  onRedoPlaylist: () => void;
  clearSelectionTick: number;
  jumpToPlayingTick: number;
  onJumpToPlaying: () => void;
  canEscapeClearSelection?: boolean;
  onHasSelectionChange: (hasSelection: boolean) => void;
  onSelectionMenuOpenChange?: (open: boolean) => void;
  onColMenuOpenChange?: (open: boolean) => void;
  onReorderDragChange?: (active: boolean) => void;
}

const VIRTUAL_OVERSCAN = 8;
const VIRTUAL_QUANTUM = 8;

/**
 * Resolves fallback track handles for sorted `playlistIndices` in O(K) when
 * unfiltered (`tracks[idx].playlistIndex === idx`), falling back to a single
 * scan only when `tracks` is a filtered subset.
 */
function collectHandlesForIndices(
  tracks: readonly Track[],
  indices: readonly number[],
): string[] {
  if (indices.length === 0) return [];
  const direct = new Array<string>(indices.length);
  let allDirect = true;
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    const t = tracks[idx];
    if (!t || t.playlistIndex !== idx) {
      allDirect = false;
      break;
    }
    direct[i] = t.id || t.path;
  }
  if (allDirect) return direct;
  const indexSet = new Set(indices);
  const filtered: string[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i]!;
    if (indexSet.has(t.playlistIndex)) {
      filtered.push(t.id || t.path);
    }
  }
  return filtered;
}

function PlaylistViewInner({
  bridge,
  playlistName,
  playlistId,
  playlistKey,
  playlistHydrated,
  tracksComplete,
  flushViewPositionRef,
  tracks,
  totalTracksCount,
  searchQuery,
  modalOpen,
  sortState,
  isSortedView,
  canApplySort,
  isApplyingSort,
  sortDiscardEvent,
  playingPlaylistId,
  playingTrackIndex,
  isPlayingAudio,
  cursorFollowsPlayback,
  trackChangeSeq,
  metrics,
  settings,
  onSetGroupHeaders,
  onUpdateColumnWidths,
  onClearSearch,
  onPlayTrack,
  onRateTrack,
  onAddToQueue,
  onReorderTracks,
  onRemoveTracks,
  onSortColumn,
  onClearSort,
  onApplySortToPlaylist,
  onShowProperties,
  onCopyTracks,
  onPasteClipboard,
  onUndoPlaylist,
  onRedoPlaylist,
  clearSelectionTick,
  jumpToPlayingTick,
  onJumpToPlaying,
  canEscapeClearSelection = true,
  onHasSelectionChange,
  onSelectionMenuOpenChange,
  onColMenuOpenChange,
  onReorderDragChange,
}: PlaylistViewProps) {
  const { t, plural, formatNumber } = useI18n();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const scrollTopRef = useRef(0);
  const tailFloorRef = useRef(0);
  const bypassFloorOnceRef = useRef(false);
  const singleGroupToggleRef = useRef(false);
  const prevRenderEnvRef = useRef<{
    playlistKey: string;
    searchKey: string;
    sortKey: string;
    showGroupHeaders: boolean;
    metricsKey: string;
    totalHeight: number;
    viewportH: number;
  } | null>(null);
  const lastSortKeyRef = useRef<{ playlistKey: string; sortKey: string }>({
    playlistKey: '',
    sortKey: '',
  });
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onlineScrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isScrollingRef = useRef(false);
  const [measuredViewportH, setMeasuredViewportH] = useState(0);
  const viewportH = measuredViewportH > 0 ? measuredViewportH : 600;
  const [windowRange, setWindowRange] = useState<{ startIndex: number; endIndex: number }>({
    startIndex: 0,
    endIndex: 64,
  });
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);

  const pendingReorderSelectionRef = useRef<number[] | null>(null);
  const pendingRemoveFocusPosRef = useRef<number | null>(null);
  const pendingFocusGroupKeyRef = useRef<string | null>(null);
  const pendingFocusPlaylistIndexRef = useRef<number | null>(null);
  const skipPruneForNavRef = useRef<readonly NavigableRowItem[] | null>(null);
  const pendingPostCommitEnsureRef = useRef<{ pos: number; edgeDir?: NavDirection } | null>(null);
  const pendingJumpTargetRef = useRef<{
    playlistId: number;
    trackIndex: number;
    focusScroller?: boolean;
    selectTrack?: boolean;
    preserveViewportOffsetPx?: number | null;
  } | null>(null);
  const filterPlayedTrackRef = useRef<{ playlistId: number; trackIndex: number } | null>(null);
  const filterSelectedTrackRef = useRef<{ playlistId: number; trackIndex: number } | null>(null);
  const filterContextMenuTrackRef = useRef<{ playlistId: number; trackIndex: number } | null>(null);
  const filterEntryPlayingRef = useRef<{ playlistId: number; trackIndex: number | null } | null>(
    null,
  );
  const lastFilterTrackChangeSeqRef = useRef(trackChangeSeq);

  // Promote native context-menu "Play" to a played commitment when host advances
  // trackChangeSeq onto the right-clicked filtered track.
  useEffect(() => {
    if (trackChangeSeq === lastFilterTrackChangeSeqRef.current) return;
    lastFilterTrackChangeSeqRef.current = trackChangeSeq;
    if (!isFilteredRef.current) return;
    const ctxTarget = filterContextMenuTrackRef.current;
    if (
      ctxTarget &&
      ctxTarget.playlistId === playlistId &&
      playingPlaylistId === playlistId &&
      playingTrackIndex === ctxTarget.trackIndex
    ) {
      filterPlayedTrackRef.current = ctxTarget;
    }
  }, [trackChangeSeq, playlistId, playingPlaylistId, playingTrackIndex]);
  const lastHandledJumpTickRef = useRef(jumpToPlayingTick);
  const lastConsumedTrackChangeSeqRef = useRef(trackChangeSeq);
  // Set strictly on user-initiated cursor/selection transitions that actually commit a new
  // SelectionState, keyed by owning playlistId so no-op empty-list navigation or playlist
  // switches can never echo Cursor-follows-playback back to host or wipe another playlist's focus.
  const pendingUserCursorSyncRef = useRef<number | null>(null);
  const markUserCursorChange = useCallback(() => {
    pendingUserCursorSyncRef.current = playlistIdRef.current;
  }, []);
  const commitUserSelection = useCallback(
    (updater: SelectionState | ((prev: SelectionState) => SelectionState)) => {
      setSelection((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (Object.is(next, prev)) {
          return prev;
        }
        pendingUserCursorSyncRef.current = playlistIdRef.current;
        return next;
      });
    },
    [],
  );
  const typeAheadRef = useRef<{ buffer: string; lastAt: number }>({ buffer: '', lastAt: 0 });
  const isDraggingActiveRef = useRef(false);
  const lastPersistedSnapshotRef = useRef<string | null>(null);
  const viewPosRef = useRef<ViewPositionState>(
    createUnhydratedViewPositionState(
      loadPersistedViewPositions(typeof window !== 'undefined' ? window.localStorage : null),
    ),
  );
  const programmaticScrollTargetRef = useRef<
    | { kind: 'instant'; targetTop: number }
    | { kind: 'smooth'; targetTop: number; prevTop: number; startedAt: number }
    | null
  >(null);
  const scrollPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSortDiscardTickRef = useRef(sortDiscardEvent.tick);
  const lastLayoutKeyRef = useRef<string | null>(null);
  const lastCollapsedGroupsRef = useRef<Set<string>>(collapsedGroups);

  const flushScrollPersist = useCallback(() => {
    if (scrollPersistTimerRef.current !== null) {
      clearTimeout(scrollPersistTimerRef.current);
      scrollPersistTimerRef.current = null;
    }
    if (viewPosRef.current.phase !== 'ready') return;
    const written = savePersistedViewPositions(
      typeof window !== 'undefined' ? window.localStorage : null,
      viewPosRef.current.baselineByPlaylist,
      lastPersistedSnapshotRef.current,
    );
    if (written !== null) {
      lastPersistedSnapshotRef.current = written;
    }
  }, []);

  const scheduleScrollPersist = useCallback(() => {
    if (viewPosRef.current.phase !== 'ready') return;
    if (scrollPersistTimerRef.current !== null) clearTimeout(scrollPersistTimerRef.current);
    scrollPersistTimerRef.current = setTimeout(() => {
      scrollPersistTimerRef.current = null;
      flushScrollPersist();
    }, 250);
  }, [flushScrollPersist]);

  // Expose synchronous flush to App (e.g. before native window close IPC)
  useEffect(() => {
    if (!flushViewPositionRef) return;
    flushViewPositionRef.current = flushScrollPersist;
    return () => {
      if (flushViewPositionRef.current === flushScrollPersist) {
        flushViewPositionRef.current = null;
      }
    };
  }, [flushViewPositionRef, flushScrollPersist]);

  // Flush synchronously on pagehide / beforeunload / visibility hidden / unmount so
  // closing foobar2000 right after scrolling never drops a pending debounced write.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushScrollPersist();
      }
    };
    window.addEventListener('pagehide', flushScrollPersist);
    window.addEventListener('beforeunload', flushScrollPersist);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushScrollPersist);
      window.removeEventListener('beforeunload', flushScrollPersist);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (scrollIdleTimerRef.current !== null) clearTimeout(scrollIdleTimerRef.current);
      if (onlineScrollIdleTimerRef.current !== null) clearTimeout(onlineScrollIdleTimerRef.current);
      flushScrollPersist();
    };
  }, [flushScrollPersist]);

  const displayRows = useMemo(
    () => buildDisplayRows(tracks, settings.showGroupHeaders, collapsedGroups),
    [tracks, settings.showGroupHeaders, collapsedGroups],
  );

  const virtualIndex = useMemo(
    () => buildVirtualIndex(displayRows, metrics),
    [displayRows, metrics],
  );

  const isFiltered = useMemo(() => hasActiveSearchFilter(searchQuery), [searchQuery]);
  const searchKey = searchQuery.trim();
  const sortKey = sortState ? `${sortState.column}:${sortState.direction}` : '';
  const isFilteredRef = useRef(isFiltered);
  isFilteredRef.current = isFiltered;
  const playlistIdRef = useRef(playlistId);
  playlistIdRef.current = playlistId;
  const playingPlaylistIdRef = useRef(playingPlaylistId);
  playingPlaylistIdRef.current = playingPlaylistId;
  const playingTrackIndexRef = useRef(playingTrackIndex);
  playingTrackIndexRef.current = playingTrackIndex;

  const virtualIndexRef = useRef(virtualIndex);
  virtualIndexRef.current = virtualIndex;
  const displayRowsRef = useRef(displayRows);
  displayRowsRef.current = displayRows;
  const viewportHRef = useRef(viewportH);
  viewportHRef.current = viewportH;
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;
  const focusedDisplayIdxRef = useRef<number | null>(null);
  const losslessOriginRef = useRef<{
    layoutSignature: string;
    anchor: ViewportAnchor;
  } | null>(null);
  const lastSemanticSelectionRef = useRef<{
    navItems: readonly NavigableRowItem[];
    focusPlaylistIndex: number | null;
    anchorPlaylistIndex: number | null;
  } | null>(null);
  const prevLayoutSnapshotRef = useRef<{
    playlistKey: string;
    isFiltered: boolean;
    layoutSignature: string;
    displayRows: readonly DisplayRow[];
    virtualIndex: VirtualIndex;
    metrics: LayoutMetrics;
    viewportH: number;
    focusedDisplayIdx: number | null;
  } | null>(null);

  const updateQuantizedWindow = useCallback((top: number) => {
    const idx = virtualIndexRef.current;
    const count = displayRowsRef.current.length;
    const raw = computeVirtualWindow(idx, top, viewportHRef.current, VIRTUAL_OVERSCAN);
    const q = quantizeVirtualWindow(raw, count, VIRTUAL_QUANTUM);
    setWindowRange((prev) =>
      prev.startIndex === q.startIndex && prev.endIndex === q.endIndex
        ? prev
        : { startIndex: q.startIndex, endIndex: q.endIndex },
    );
  }, []);

  // Clear selection when App's layered Escape dispatcher steps back
  useEffect(() => {
    if (clearSelectionTick > 0) {
      commitUserSelection(EMPTY_SELECTION);
    }
  }, [clearSelectionTick, commitUserSelection]);

  // Report selection presence to App for single-source Escape priority
  useEffect(() => {
    onHasSelectionChange(selection.selected.size > 0);
  }, [selection.selected.size, onHasSelectionChange]);

  // Measure viewport height & scrollbar gutter via ResizeObserver (keep exact 0 -> H
  // transition so cold-start WebView2 hidden->visible ALWAYS re-runs layout restoration,
  // and mirror the scroller's scrollbar width onto .sf-col-head so column headers stay
  // flush with data cells on classic/thin Windows scrollbars).
  const syncColHeadScrollbarGutter = useCallback(() => {
    const el = scrollerRef.current;
    const host = colHeadRef.current?.parentElement;
    if (!el || !host) return;
    const sbW = Math.max(0, Math.round(el.offsetWidth - el.clientWidth));
    const next = `${sbW}px`;
    if (host.style.getPropertyValue('--playlist-scrollbar-px') !== next) {
      host.style.setProperty('--playlist-scrollbar-px', next);
    }
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => {
      const h = Math.round(el.clientHeight);
      setMeasuredViewportH((prev) => (prev === h ? prev : h));
      syncColHeadScrollbarGutter();
    };
    update();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncColHeadScrollbarGutter]);

  useLayoutEffect(() => {
    syncColHeadScrollbarGutter();
  }, [syncColHeadScrollbarGutter, metrics.uiScale, displayRows.length]);

  // Single authoritative synchronous layout pass for cold-start hydration, playlist
  // switches, view overlays (search filter & column sort), in-place layout transforms
  // (grouping, collapse, zoom), and virtual window synchronization.
  useLayoutEffect(() => {
    if (!playlistHydrated) {
      const curTop = scrollerRef.current ? scrollerRef.current.scrollTop : scrollTopRef.current;
      scrollTopRef.current = curTop;
      updateQuantizedWindow(curTop);
      return;
    }

    let switchedPlaylist = false;
    if (viewPosRef.current.phase !== 'ready') {
      switchedPlaylist = true;
      pendingUserCursorSyncRef.current = null;
      viewPosRef.current = hydrateViewPosition(viewPosRef.current, playlistKey);
      lastLayoutKeyRef.current = null;
    } else if (playlistKey !== viewPosRef.current.activePlaylistKey) {
      flushScrollPersist();
      switchedPlaylist = true;
      pendingUserCursorSyncRef.current = null;
      programmaticScrollTargetRef.current = null;
      losslessOriginRef.current = null;
      viewPosRef.current = switchPlaylistView(viewPosRef.current, playlistKey);
      lastLayoutKeyRef.current = null;
      setCollapsedGroups((prev) => (prev.size === 0 ? prev : new Set()));
      setSelection((prev) =>
        prev.selected.size === 0 && prev.focusPos === null ? prev : EMPTY_SELECTION,
      );
      pendingReorderSelectionRef.current = null;
      pendingRemoveFocusPosRef.current = null;
      pendingFocusGroupKeyRef.current = null;
      pendingFocusPlaylistIndexRef.current = null;
      pendingPostCommitEnsureRef.current = null;
      pendingJumpTargetRef.current = null;
      filterPlayedTrackRef.current = null;
      filterSelectedTrackRef.current = null;
      filterContextMenuTrackRef.current = null;
      filterEntryPlayingRef.current = null;
    }

    if (sortDiscardEvent.tick !== lastSortDiscardTickRef.current) {
      lastSortDiscardTickRef.current = sortDiscardEvent.tick;
      viewPosRef.current = discardViewOverlay(
        viewPosRef.current,
        'sort',
        sortDiscardEvent.playlistKey,
      );
      scheduleScrollPersist();
    }

    let resetScrollToTop = false;
    if (isSortedView && !hasOverlay(viewPosRef.current, 'sort')) {
      const res = enterViewOverlay(viewPosRef.current, 'sort');
      viewPosRef.current = res.state;
      if (res.entered) resetScrollToTop = true;
    } else if (
      isSortedView &&
      hasOverlay(viewPosRef.current, 'sort') &&
      !switchedPlaylist &&
      lastSortKeyRef.current.playlistKey === playlistKey &&
      lastSortKeyRef.current.sortKey !== '' &&
      lastSortKeyRef.current.sortKey !== sortKey
    ) {
      // Switching sort direction (asc -> desc) or sort column on the same playlist
      // jumps cleanly to the top of the new ordering while keeping baseline intact.
      viewPosRef.current = recordUserScroll(viewPosRef.current, ZERO_ANCHOR);
      resetScrollToTop = true;
    } else if (!isSortedView && hasOverlay(viewPosRef.current, 'sort')) {
      const res = exitViewOverlay(viewPosRef.current, 'sort');
      viewPosRef.current = res.state;
    }
    lastSortKeyRef.current = { playlistKey, sortKey };

    if (isFiltered && !hasOverlay(viewPosRef.current, 'filter')) {
      filterPlayedTrackRef.current = null;
      filterSelectedTrackRef.current = null;
      filterContextMenuTrackRef.current = null;
      filterEntryPlayingRef.current = {
        playlistId,
        trackIndex: playingPlaylistIdRef.current === playlistId ? playingTrackIndexRef.current : null,
      };
      lastFilterTrackChangeSeqRef.current = trackChangeSeq;
      const res = enterViewOverlay(viewPosRef.current, 'filter');
      viewPosRef.current = res.state;
      if (res.entered) resetScrollToTop = true;
    } else if (isFiltered && hasOverlay(viewPosRef.current, 'filter')) {
      // If query refinement removed a previously clicked track from filtered results,
      // drop the stale selection commitment so aborting search restores baseline.
      const selTarget = filterSelectedTrackRef.current;
      if (
        selTarget &&
        selTarget.playlistId === playlistId &&
        !tracks.some((t) => t.playlistIndex === selTarget.trackIndex)
      ) {
        filterSelectedTrackRef.current = null;
      }
    } else if (!isFiltered && hasOverlay(viewPosRef.current, 'filter')) {
      const playedInFilter = filterPlayedTrackRef.current;
      const selectedInFilter = filterSelectedTrackRef.current;
      const entryPlaying = filterEntryPlayingRef.current;
      filterPlayedTrackRef.current = null;
      filterSelectedTrackRef.current = null;
      filterContextMenuTrackRef.current = null;
      filterEntryPlayingRef.current = null;

      const filteredSnap = prevLayoutSnapshotRef.current;
      const filteredScrollTop = scrollerRef.current
        ? scrollerRef.current.scrollTop
        : scrollTopRef.current;
      const getVisibleFilteredOffset = (targetTrackIndex: number): number | null => {
        if (!filteredSnap || !filteredSnap.isFiltered || filteredSnap.playlistKey !== playlistKey) {
          return null;
        }
        return captureVisibleTrackViewportOffset(
          filteredSnap.displayRows,
          filteredSnap.virtualIndex,
          filteredSnap.metrics,
          filteredScrollTop,
          filteredSnap.viewportH,
          targetTrackIndex,
        );
      };

      // If the user explicitly played a track (directly or via native context menu)
      // or clicked/selected a track still matching the filter (even if a preceding Esc
      // cleared selection before clearing search), reveal that committed track at its
      // exact pre-clear visual Y position (0 px jump when visible; 35% fallback if off-screen).
      // Likewise, if the track that was already playing before search is visibly displayed
      // in the search results, keep it pinned at its exact visual Y position on exit.
      let committedTrackIndex: number | null = null;
      let commitSelectTrack = true;
      let preservedOffsetPx: number | null = null;
      if (playedInFilter && playedInFilter.playlistId === playlistId) {
        committedTrackIndex = playedInFilter.trackIndex;
        preservedOffsetPx = getVisibleFilteredOffset(committedTrackIndex);
      } else if (selectedInFilter && selectedInFilter.playlistId === playlistId) {
        committedTrackIndex = selectedInFilter.trackIndex;
        preservedOffsetPx = getVisibleFilteredOffset(committedTrackIndex);
      } else if (
        entryPlaying &&
        entryPlaying.playlistId === playlistId &&
        entryPlaying.trackIndex !== null &&
        playingPlaylistIdRef.current === playlistId &&
        playingTrackIndexRef.current === entryPlaying.trackIndex
      ) {
        const visiblePlayingOffset = getVisibleFilteredOffset(entryPlaying.trackIndex);
        if (visiblePlayingOffset !== null) {
          committedTrackIndex = entryPlaying.trackIndex;
          commitSelectTrack = false;
          preservedOffsetPx = visiblePlayingOffset;
        }
      }

      if (committedTrackIndex !== null) {
        viewPosRef.current = discardViewOverlay(viewPosRef.current, 'filter');
        if (pendingJumpTargetRef.current === null) {
          pendingJumpTargetRef.current = {
            playlistId,
            trackIndex: committedTrackIndex,
            focusScroller: false,
            selectTrack: commitSelectTrack,
            preserveViewportOffsetPx: preservedOffsetPx,
          };
        }
      } else {
        const res = exitViewOverlay(viewPosRef.current, 'filter');
        viewPosRef.current = res.state;
      }
    }

    const layoutKey = `${settings.showGroupHeaders ? 1 : 0}:${metrics.trackRowPx}:${metrics.groupHeaderPx}`;
    const layoutSignature = `${layoutKey}:${collapsedGroups.size}`;
    const wasSingleGroupToggle = singleGroupToggleRef.current;
    singleGroupToggleRef.current = false;
    const layoutChanged =
      lastLayoutKeyRef.current !== null &&
      (layoutKey !== lastLayoutKeyRef.current || collapsedGroups !== lastCollapsedGroupsRef.current);
    lastLayoutKeyRef.current = layoutKey;
    lastCollapsedGroupsRef.current = collapsedGroups;

    // Single-album collapse/expand only hides/shows tracks *below* the clicked album header
    // while `tailFloorRef` prevents bottom clamping -> 0 px movement under the user's pointer.
    // Bulk layout transforms (Alben <-> Offen <-> Liste, zoom, density) ALWAYS anchor to the
    // immediately preceding visual frame's Locus of Attention, EXCEPT on an immediate exact
    // round-trip (A -> B -> A with no intervening user interaction) returning to A's signature.
    if (layoutChanged && !switchedPlaylist && !resetScrollToTop && !wasSingleGroupToggle) {
      const snap = prevLayoutSnapshotRef.current;
      const losslessOrigin = losslessOriginRef.current;
      if (losslessOrigin && losslessOrigin.layoutSignature === layoutSignature) {
        viewPosRef.current = requestLayoutPreserve(viewPosRef.current, losslessOrigin.anchor);
      } else {
        losslessOriginRef.current = null;
        if (
          snap &&
          snap.playlistKey === playlistKey &&
          snap.displayRows.length > 0 &&
          snap.viewportH > 0
        ) {
          const locusAnchor = captureViewportAnchor(
            snap.displayRows,
            snap.virtualIndex,
            snap.metrics,
            scrollTopRef.current,
            {
              viewportHeight: snap.viewportH,
              focusedDisplayIndex: snap.focusedDisplayIdx,
            },
          );
          viewPosRef.current = requestLayoutPreserve(viewPosRef.current, locusAnchor);
        } else {
          viewPosRef.current = requestLayoutPreserve(viewPosRef.current);
        }
      }
    }

    const scroller = scrollerRef.current;

    // Resolve any deferred jump-to-playing request (e.g. after expanding its collapsed
    // album or clearing a blocking search filter) before pendingRestore so explicit
    // jump always wins cleanly without bouncing back to the pre-search position.
    const jumpTarget = pendingJumpTargetRef.current;
    if (jumpTarget && jumpTarget.playlistId === playlistId && scroller) {
      const targetRowIdx = displayRows.findIndex(
        (r) => r.kind === 'track' && r.track.playlistIndex === jumpTarget.trackIndex,
      );
      if (targetRowIdx >= 0) {
        if (scroller.clientHeight <= 0) {
          // Hold jumpTarget until ResizeObserver delivers real container geometry.
          return;
        }
        pendingJumpTargetRef.current = null;
        tailFloorRef.current = 0;
        if (canvasRef.current) {
          canvasRef.current.style.height = `${virtualIndex.totalHeight}px`;
        }
        const liveViewportH = scroller.clientHeight;
        const rowTop = virtualIndex.offsets[targetRowIdx] ?? 0;
        const targetScrollTop = computeRevealScrollTop(
          rowTop,
          metrics.trackRowPx,
          liveViewportH,
          virtualIndex.totalHeight,
          jumpTarget.preserveViewportOffsetPx,
        );
        const prevDomTop = scroller.scrollTop;
        scroller.scrollTop = targetScrollTop;
        const appliedTop = scroller.scrollTop;
        programmaticScrollTargetRef.current =
          Math.abs(appliedTop - prevDomTop) > 0.5
            ? { kind: 'instant', targetTop: appliedTop }
            : null;
        scrollTopRef.current = appliedTop;
        updateQuantizedWindow(appliedTop);
        losslessOriginRef.current = null;
        const anchor = captureViewportAnchor(displayRows, virtualIndex, metrics, appliedTop, {
          viewportHeight: liveViewportH,
          focusedDisplayIndex: targetRowIdx,
        });
        viewPosRef.current = recordUserScroll(viewPosRef.current, anchor);
        if (getActiveOverlayStack(viewPosRef.current).length === 0) {
          scheduleScrollPersist();
        }
        if (jumpTarget.selectTrack !== false) {
          const idxMap = getDerivedRowsIndex(displayRows);
          const pos = idxMap.visibleTrackIndexToNavPos.get(jumpTarget.trackIndex);
          if (pos !== undefined) {
            // Prevent Hook #4 (pruneSelection) from remapping focusPos back to the
            // stale pre-jump track in the same commit (split-brain selection).
            skipPruneForNavRef.current = idxMap.navItems;
            commitUserSelection(selectNavItemAt(idxMap.navItems, pos));
          }
        }
        if (jumpTarget.focusScroller !== false) {
          scroller.focus({ preventScroll: true });
        }
        return;
      }

      // Still hidden after clearing search -> check if its owning album group is collapsed
      const collapsedOwner = displayRows.find(
        (r) => r.kind === 'group' && r.collapsed && r.trackIndices.includes(jumpTarget.trackIndex),
      );
      if (collapsedOwner) {
        singleGroupToggleRef.current = false;
        bypassFloorOnceRef.current = true;
        tailFloorRef.current = 0;
        setCollapsedGroups((prev) => {
          if (!prev.has(collapsedOwner.key)) return prev;
          const next = new Set(prev);
          next.delete(collapsedOwner.key);
          return next;
        });
        return;
      }

      // If playlist is fully loaded and unfiltered yet track is absent, clear stale target
      if (!isFiltered && tracksComplete) {
        pendingJumpTargetRef.current = null;
      }
    }

    if (resetScrollToTop) {
      if (scroller) {
        const prevDomTop = scroller.scrollTop;
        scroller.scrollTop = 0;
        programmaticScrollTargetRef.current =
          Math.abs(scroller.scrollTop - prevDomTop) > 0.5
            ? { kind: 'instant', targetTop: 0 }
            : null;
      }
      scrollTopRef.current = 0;
      updateQuantizedWindow(0);
      return;
    }

    const pending = viewPosRef.current.pendingRestore;
    if (pending && pending.playlistKey === playlistKey && scroller) {
      const liveViewportH = scroller.clientHeight;
      if (liveViewportH <= 0) {
        // Container not laid out yet (e.g. WebView2 cold-start 0x0/hidden):
        // hold pendingRestore until ResizeObserver delivers real geometry.
        return;
      }

      if (pending.anchor.scrollTop <= 0 && pending.anchor.rowKind === null) {
        const prevDomTop = scroller.scrollTop;
        scroller.scrollTop = 0;
        programmaticScrollTargetRef.current =
          Math.abs(scroller.scrollTop - prevDomTop) > 0.5
            ? { kind: 'instant', targetTop: 0 }
            : null;
        scrollTopRef.current = 0;
        updateQuantizedWindow(0);
        const appliedAnchor = captureViewportAnchor(displayRows, virtualIndex, metrics, 0);
        viewPosRef.current = completePendingRestore(viewPosRef.current, appliedAnchor, true);
        return;
      }

      if (virtualIndex.totalHeight > 0) {
        const resolved = resolveViewportAnchor(
          pending.anchor,
          displayRows,
          virtualIndex,
          metrics,
          liveViewportH,
        );
        const maxScroll = Math.max(0, virtualIndex.totalHeight - liveViewportH);
        const prevDomTop = scroller.scrollTop;
        scroller.scrollTop = resolved.scrollTop;
        // Read-back verification: inspect what the browser actually applied to DOM.
        // Only arm programmaticScrollTargetRef when scrollTop actually changed (browser
        // only fires an async scroll event when scrollTop moves; leaving it armed on a
        // 0 px no-op would swallow the user's next small scroll).
        const actualTop = scroller.scrollTop;
        programmaticScrollTargetRef.current =
          Math.abs(actualTop - prevDomTop) > 0.5
            ? { kind: 'instant', targetTop: actualTop }
            : null;
        scrollTopRef.current = actualTop;
        updateQuantizedWindow(actualTop);

        const evaluation = evaluatePendingRestore({
          anchor: pending.anchor,
          resolved,
          maxScroll,
          tracksComplete,
          domViewportHeight: liveViewportH,
          domScrollHeight: scroller.scrollHeight,
          actualDomScrollTop: actualTop,
        });

        if (evaluation.satisfied) {
          // If an in-place layout transform (e.g. grouping OFF or collapse all) clamped
          // near the bottom or fell back across row kinds, retain the lossless origin
          // strictly for an immediate round-trip back to the originating layout signature.
          const degradedLayout =
            pending.reason === 'layout-preserve' &&
            pending.anchor.rowKind !== null &&
            (!resolved.matched ||
              resolved.clamped ||
              resolved.matchedKind !== pending.anchor.rowKind);
          const originSig = prevLayoutSnapshotRef.current?.layoutSignature ?? null;
          losslessOriginRef.current =
            degradedLayout && originSig && originSig !== layoutSignature
              ? { layoutSignature: originSig, anchor: pending.anchor }
              : null;
          const appliedAnchor = degradedLayout
            ? pending.anchor
            : captureViewportAnchor(displayRows, virtualIndex, metrics, actualTop, {
                viewportHeight: liveViewportH,
                focusedDisplayIndex: focusedDisplayIdxRef.current,
              });
          viewPosRef.current = completePendingRestore(viewPosRef.current, appliedAnchor, true);
          const upgradedLegacy =
            (pending.reason === 'hydration' || pending.reason === 'playlist-switch') &&
            pending.anchor.rowKind === null;
          if (
            !degradedLayout &&
            getActiveOverlayStack(viewPosRef.current).length === 0 &&
            (pending.reason === 'layout-preserve' || upgradedLegacy)
          ) {
            scheduleScrollPersist();
          }
        }
        return;
      }

      if (tracks.length === 0 && tracksComplete) {
        const prevDomTop = scroller.scrollTop;
        scroller.scrollTop = 0;
        programmaticScrollTargetRef.current =
          Math.abs(scroller.scrollTop - prevDomTop) > 0.5
            ? { kind: 'instant', targetTop: 0 }
            : null;
        scrollTopRef.current = 0;
        updateQuantizedWindow(0);
        viewPosRef.current = completePendingRestore(viewPosRef.current, ZERO_ANCHOR, true);
        return;
      }
    }

    if (scroller && tailFloorRef.current <= 0) {
      const liveViewportH = scroller.clientHeight > 0 ? scroller.clientHeight : viewportH;
      const maxScroll = Math.max(0, virtualIndex.totalHeight - liveViewportH);
      if (scroller.scrollTop > maxScroll) {
        scroller.scrollTop = maxScroll;
      }
    }
    const curTop = scroller ? scroller.scrollTop : scrollTopRef.current;
    scrollTopRef.current = curTop;
    updateQuantizedWindow(curTop);
  }, [
    playlistId,
    playlistKey,
    playlistHydrated,
    tracksComplete,
    isFiltered,
    isSortedView,
    sortKey,
    sortDiscardEvent.tick,
    sortDiscardEvent.playlistKey,
    settings.showGroupHeaders,
    metrics,
    collapsedGroups,
    displayRows,
    virtualIndex,
    measuredViewportH,
    viewportH,
    tracks.length,
    totalTracksCount,
    updateQuantizedWindow,
    scheduleScrollPersist,
    flushScrollPersist,
    commitUserSelection,
  ]);

  const {
    navItems,
    navPrimaryIndices,
    playlistIndexToNavPos,
    visibleTrackIndexToNavPos,
    groupKeyToNavPos,
    allGroupKeys,
  } = useMemo(() => getDerivedRowsIndex(displayRows), [displayRows]);

  const presentPlaylistIndices = useMemo(
    () => tracks.map((t) => t.playlistIndex),
    [tracks],
  );

  // Sync user-initiated playlist cursor & selection to foobar2000 so native
  // "Playback follows cursor" (even in Shuffle) and host commands share one truth.
  useEffect(() => {
    const syncPlaylistId = pendingUserCursorSyncRef.current;
    if (syncPlaylistId === null) return;
    pendingUserCursorSyncRef.current = null;
    if (!playlistHydrated || syncPlaylistId !== playlistId) return;
    const focusNav =
      selection.focusPos !== null ? (navItems[selection.focusPos] ?? null) : null;
    const focusTrackIndex = focusNav ? focusNav.primaryPlaylistIndex : null;
    const selectedIndices = getSortedSelectedIndices(selection.selected, totalTracksCount);
    void bridge.syncPlaylistCursor(playlistId, focusTrackIndex, selectedIndices, totalTracksCount);
  }, [bridge, playlistHydrated, playlistId, selection, navItems, totalTracksCount]);

  // Honor foobar2000's "Cursor follows playback" setting on genuine track transitions
  // (never on cold start, pause/resume, seek, reorder, or passive UI changes).
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const viewportReady = Boolean(scroller && scroller.clientHeight > 0);
    const visiblePos =
      playingTrackIndex !== null ? visibleTrackIndexToNavPos.get(playingTrackIndex) : undefined;
    const collapsedOwner =
      visiblePos === undefined &&
      playingTrackIndex !== null &&
      !isFiltered &&
      playingPlaylistId === playlistId
        ? displayRows.find(
            (r) => r.kind === 'group' && r.collapsed && r.trackIndices.includes(playingTrackIndex),
          )
        : undefined;
    const decision = evaluateCursorFollow({
      cursorFollowsPlayback,
      trackChangeSeq,
      lastConsumedSeq: lastConsumedTrackChangeSeqRef.current,
      playlistHydrated,
      tracksComplete,
      isDragging: isDraggingActiveRef.current,
      activePlaylistId: playlistId,
      playingPlaylistId,
      playingTrackIndex,
      visiblePos,
      viewportReady,
      collapsedGroupKey: collapsedOwner && collapsedOwner.kind === 'group' ? collapsedOwner.key : null,
    });

    if (decision.action === 'noop' || decision.action === 'defer') {
      return;
    }

    if (decision.action === 'expand-and-defer') {
      singleGroupToggleRef.current = true;
      bypassFloorOnceRef.current = true;
      tailFloorRef.current = 0;
      setCollapsedGroups((prev) => {
        if (!prev.has(decision.groupKey)) return prev;
        const next = new Set(prev);
        next.delete(decision.groupKey);
        return next;
      });
      return;
    }

    if (decision.action !== 'follow') {
      lastConsumedTrackChangeSeqRef.current = decision.nextConsumedSeq;
      return;
    }

    const entry = navItems[decision.visiblePos];
    if (!scroller || !entry || scroller.clientHeight <= 0) {
      return;
    }

    lastConsumedTrackChangeSeqRef.current = decision.nextConsumedSeq;

    // Move selection & active-descendant focus without stealing DOM keyboard focus
    // from search inputs, dialogs, or other interactive controls.
    skipPruneForNavRef.current = navItems;
    setSelection((prev) => {
      if (
        playingTrackIndex !== null &&
        prev.selected.size === 1 &&
        prev.selected.has(playingTrackIndex) &&
        prev.focusPos === decision.visiblePos &&
        prev.anchorPos === decision.visiblePos
      ) {
        return prev;
      }
      return selectNavItemAt(navItems, decision.visiblePos);
    });

    const liveViewportH = scroller.clientHeight;
    const rowTop = virtualIndex.offsets[entry.displayIdx] ?? 0;
    const nextTop = computeCursorFollowScrollTop(
      rowTop,
      metrics.trackRowPx,
      scroller.scrollTop,
      liveViewportH,
      virtualIndex.totalHeight,
    );
    if (nextTop !== null) {
      tailFloorRef.current = 0;
      if (canvasRef.current) {
        canvasRef.current.style.height = `${virtualIndex.totalHeight}px`;
      }
      const prevDomTop = scroller.scrollTop;
      scroller.scrollTop = nextTop;
      const appliedTop = scroller.scrollTop;
      programmaticScrollTargetRef.current =
        Math.abs(appliedTop - prevDomTop) > 0.5
          ? { kind: 'instant', targetTop: appliedTop }
          : null;
      scrollTopRef.current = appliedTop;
      updateQuantizedWindow(appliedTop);
      losslessOriginRef.current = null;
      const anchor = captureViewportAnchor(displayRows, virtualIndex, metrics, appliedTop, {
        viewportHeight: liveViewportH,
        focusedDisplayIndex: entry.displayIdx,
      });
      viewPosRef.current = recordUserScroll(viewPosRef.current, anchor);
      if (getActiveOverlayStack(viewPosRef.current).length === 0) {
        scheduleScrollPersist();
      }
    }
  }, [
    cursorFollowsPlayback,
    trackChangeSeq,
    playlistHydrated,
    tracksComplete,
    isFiltered,
    playlistId,
    playingPlaylistId,
    playingTrackIndex,
    visibleTrackIndexToNavPos,
    navItems,
    displayRows,
    virtualIndex,
    metrics,
    measuredViewportH,
    viewportH,
    updateQuantizedWindow,
    scheduleScrollPersist,
  ]);

  // Keep selection synced before paint after reorder, remove, keyboard expand/collapse, or filter updates
  // (while preserving tracks belonging to collapsed albums so collapsed headers stay selectable).
  useLayoutEffect(() => {
    const pending = pendingReorderSelectionRef.current;
    if (pending && pending.length > 0) {
      pendingReorderSelectionRef.current = null;
      const firstPos = playlistIndexToNavPos.get(pending[0]!) ?? 0;
      commitUserSelection({
        selected: new Set(pending),
        focusPos: firstPos,
        anchorPos: firstPos,
      });
      pendingPostCommitEnsureRef.current = { pos: firstPos };
      return;
    }
    const removePos = pendingRemoveFocusPosRef.current;
    if (removePos !== null) {
      pendingRemoveFocusPosRef.current = null;
      if (navItems.length === 0) {
        commitUserSelection(EMPTY_SELECTION);
      } else {
        const safePos = Math.max(0, Math.min(navItems.length - 1, removePos));
        commitUserSelection(selectNavItemAt(navItems, safePos));
      }
      return;
    }
    const pendingGroupKey = pendingFocusGroupKeyRef.current;
    if (pendingGroupKey !== null) {
      pendingFocusGroupKeyRef.current = null;
      const pos = groupKeyToNavPos.get(pendingGroupKey);
      if (pos !== undefined) {
        commitUserSelection(selectNavItemAt(navItems, pos));
        pendingPostCommitEnsureRef.current = { pos };
        return;
      }
    }
    const pendingPlIdx = pendingFocusPlaylistIndexRef.current;
    if (pendingPlIdx !== null) {
      pendingFocusPlaylistIndexRef.current = null;
      const pos = playlistIndexToNavPos.get(pendingPlIdx);
      if (pos !== undefined) {
        commitUserSelection(selectNavItemAt(navItems, pos));
        pendingPostCommitEnsureRef.current = { pos };
        return;
      }
    }
    if (skipPruneForNavRef.current === navItems) {
      skipPruneForNavRef.current = null;
      return;
    }
    setSelection((prev) => {
      if (prev.selected.size === 0 && prev.focusPos === null && prev.anchorPos === null) {
        return prev;
      }
      const prevSem = lastSemanticSelectionRef.current;
      const semanticRemap = prevSem
        ? {
            playlistIndexToNavPos,
            prevFocusPlaylistIndex: prevSem.focusPlaylistIndex,
            prevAnchorPlaylistIndex: prevSem.anchorPlaylistIndex,
          }
        : undefined;
      return pruneSelection(prev, navPrimaryIndices, presentPlaylistIndices, semanticRemap);
    });
  }, [navItems, navPrimaryIndices, presentPlaylistIndices, playlistIndexToNavPos, groupKeyToNavPos, commitUserSelection]);

  const totalDuration = useMemo(() => getTotalDuration(tracks), [tracks]);

  const viewMode = resolveViewMode(settings.showGroupHeaders);
  const viewDepth = useMemo(
    () => resolveViewDepth(settings.showGroupHeaders, allGroupKeys, collapsedGroups),
    [settings.showGroupHeaders, allGroupKeys, collapsedGroups],
  );
  const collapseAllBtnRef = useRef<HTMLButtonElement | null>(null);
  const expandAllBtnRef = useRef<HTMLButtonElement | null>(null);

  const canReorder = tracksComplete && !isFiltered && !isSortedView && totalTracksCount > 1;
  const reorderDisabledReason: 'filtered' | 'sorted' | null = isFiltered
    ? 'filtered'
    : isSortedView
      ? 'sorted'
      : null;

  const selectedSorted = useMemo(
    () => getSortedSelectedIndices(selection.selected, totalTracksCount),
    [selection.selected, totalTracksCount],
  );

  const canMoveUp = useMemo(() => {
    if (!canReorder || selectedSorted.length === 0) return false;
    return computeStepMovePermutation(totalTracksCount, selectedSorted, -1).changed;
  }, [canReorder, selectedSorted, totalTracksCount]);

  const canMoveDown = useMemo(() => {
    if (!canReorder || selectedSorted.length === 0) return false;
    return computeStepMovePermutation(totalTracksCount, selectedSorted, 1).changed;
  }, [canReorder, selectedSorted, totalTracksCount]);

  const ensureNavPosInView = useCallback(
    (pos: number | null, edgeDir?: NavDirection) => {
      if (pos === null || !scrollerRef.current) return;
      const item = navItems[pos];
      if (!item) return;
      const scroller = scrollerRef.current;
      const liveViewportH = scroller.clientHeight > 0 ? scroller.clientHeight : viewportH;
      const currentTop = scroller.scrollTop;
      let nextTop: number | null;
      if (edgeDir === 'home' && pos === 0) {
        nextTop = currentTop > 0 ? 0 : null;
      } else if (edgeDir === 'end' && pos === navItems.length - 1) {
        const bottomTop = Math.max(0, virtualIndex.totalHeight - liveViewportH);
        nextTop = Math.abs(bottomTop - currentTop) >= 0.5 ? bottomTop : null;
      } else {
        const rowTop = virtualIndex.offsets[item.displayIdx] ?? 0;
        const rowHeight =
          item.kind === 'collapsed-group' ? metrics.groupHeaderPx : metrics.trackRowPx;
        nextTop = computeScrollTopForRow(rowTop, rowHeight, currentTop, liveViewportH);
      }
      if (nextTop !== null) {
        const prevDomTop = scroller.scrollTop;
        scroller.scrollTop = nextTop;
        const appliedTop = scroller.scrollTop;
        programmaticScrollTargetRef.current =
          Math.abs(appliedTop - prevDomTop) > 0.5
            ? { kind: 'instant', targetTop: appliedTop }
            : null;
        scrollTopRef.current = appliedTop;
        updateQuantizedWindow(appliedTop);
        losslessOriginRef.current = null;
        const anchor = captureViewportAnchor(
          displayRowsRef.current,
          virtualIndexRef.current,
          metricsRef.current,
          appliedTop,
          {
            viewportHeight: liveViewportH,
            focusedDisplayIndex: item.displayIdx,
          },
        );
        viewPosRef.current = recordUserScroll(viewPosRef.current, anchor);
        if (getActiveOverlayStack(viewPosRef.current).length === 0) {
          scheduleScrollPersist();
        }
      }
    },
    [
      navItems,
      virtualIndex.offsets,
      virtualIndex.totalHeight,
      metrics.trackRowPx,
      metrics.groupHeaderPx,
      viewportH,
      scheduleScrollPersist,
      updateQuantizedWindow,
    ],
  );

  const handleStepMove = useCallback(
    (delta: -1 | 1) => {
      if (!canReorder || selectedSorted.length === 0) return;
      const plan = computeStepMovePermutation(totalTracksCount, selectedSorted, delta);
      if (!plan.changed) return;
      const expectedSelection = plan.newSelectedIndices;
      pendingReorderSelectionRef.current = expectedSelection;
      const result = onReorderTracks(plan.order);
      if (result && typeof result.then === 'function') {
        void result.then(
          (res) => {
            if (!res?.ok && pendingReorderSelectionRef.current === expectedSelection) {
              pendingReorderSelectionRef.current = null;
            }
          },
          () => {
            if (pendingReorderSelectionRef.current === expectedSelection) {
              pendingReorderSelectionRef.current = null;
            }
          },
        );
      }
      const firstNew = plan.newSelectedIndices[0];
      if (firstNew !== undefined) {
        const pos = playlistIndexToNavPos.get(firstNew) ?? firstNew;
        ensureNavPosInView(Math.min(navItems.length - 1, pos));
      }
    },
    [
      canReorder,
      selectedSorted,
      totalTracksCount,
      onReorderTracks,
      playlistIndexToNavPos,
      navItems.length,
      ensureNavPosInView,
    ],
  );

  const handleRemoveSelected = useCallback(() => {
    if (selectedSorted.length === 0) return;
    let firstNavPos = navItems.length;
    for (const plIdx of selectedSorted) {
      const pos = playlistIndexToNavPos.get(plIdx);
      if (pos !== undefined && pos < firstNavPos) firstNavPos = pos;
    }
    pendingRemoveFocusPosRef.current = firstNavPos < navItems.length ? firstNavPos : 0;
    onRemoveTracks(selectedSorted);
  }, [selectedSorted, navItems.length, playlistIndexToNavPos, onRemoveTracks]);

  const toggleGroup = useCallback((key: string, returnFocus = false) => {
    singleGroupToggleRef.current = true;
    losslessOriginRef.current = null;
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (returnFocus) {
      scrollerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (modalOpen) return;
      const key = event.key;
      const lower = key.toLowerCase();

      if (matchesShortcut(event, 'del')) {
        if (selectedSorted.length > 0) {
          event.preventDefault();
          handleRemoveSelected();
        }
        return;
      }

      if (matchesKeyCombo(event, 'Alt+Enter')) {
        if (selectedSorted.length > 0) {
          event.preventDefault();
          onShowProperties(selectedSorted);
        }
        return;
      }

      // Shift+F10 / ContextMenu key: Native track context menu at focused row
      if (matchesKeyCombo(event, 'ContextMenu') || matchesKeyCombo(event, 'Shift+F10')) {
        if (selectedSorted.length > 0 && isFilteredRef.current) {
          const target = {
            playlistId: playlistIdRef.current,
            trackIndex: selectedSorted[0]!,
          };
          filterSelectedTrackRef.current = target;
          filterContextMenuTrackRef.current = target;
        }
        if (selectedSorted.length > 0 && bridge.mode === 'webview2') {
          event.preventDefault();
          const handles = collectHandlesForIndices(tracks, selectedSorted);
          const focusedNav =
            selection.focusPos !== null ? (navItems[selection.focusPos] ?? null) : null;
          const focusedEl = scrollerRef.current?.querySelector<HTMLElement>('.is-focused');
          const anchorRect = (focusedEl ?? scrollerRef.current)?.getBoundingClientRect();
          const x = anchorRect ? Math.round(anchorRect.left + Math.min(anchorRect.width * 0.35, 180)) : 200;
          const y = anchorRect ? Math.round(anchorRect.top + anchorRect.height * 0.5) : 200;
          void bridge.showTrackContextMenu(handles, x, y, {
            playlistId,
            trackIndices: selectedSorted,
            focusTrackIndex: focusedNav?.primaryPlaylistIndex ?? selectedSorted[0] ?? null,
            totalTracksCount,
          });
        }
        return;
      }

      if (matchesShortcut(event, 'undo')) {
        event.preventDefault();
        if (matchesKeyCombo(event, 'Ctrl+Y') || matchesKeyCombo(event, 'Ctrl+Shift+Z')) {
          onRedoPlaylist();
        } else {
          onUndoPlaylist();
        }
        return;
      }
      if (matchesKeyCombo(event, 'Ctrl+C')) {
        if (selectedSorted.length > 0) {
          event.preventDefault();
          const selSet = new Set(selectedSorted);
          onCopyTracks(tracks.filter((t) => selSet.has(t.playlistIndex)));
        }
        return;
      }
      if (matchesKeyCombo(event, 'Ctrl+X')) {
        if (selectedSorted.length > 0) {
          event.preventDefault();
          const selSet = new Set(selectedSorted);
          onCopyTracks(tracks.filter((t) => selSet.has(t.playlistIndex)));
          onRemoveTracks(selectedSorted);
        }
        return;
      }
      if (matchesKeyCombo(event, 'Ctrl+V')) {
        event.preventDefault();
        onPasteClipboard();
        return;
      }

      if (matchesKeyCombo(event, 'Alt+↑')) {
        event.preventDefault();
        handleStepMove(-1);
        return;
      }
      if (matchesKeyCombo(event, 'Alt+↓')) {
        event.preventDefault();
        handleStepMove(1);
        return;
      }

      if (matchesShortcut(event, 'select')) {
        event.preventDefault();
        commitUserSelection((prev) => selectAllNavItems(navItems, prev.focusPos));
        return;
      }

      // Tree-style ArrowRight / ArrowLeft to expand/collapse the focused album group
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        const focusedNav = selection.focusPos !== null ? navItems[selection.focusPos] : undefined;
        if (key === 'ArrowRight' && focusedNav?.kind === 'collapsed-group') {
          event.preventDefault();
          pendingFocusPlaylistIndexRef.current = focusedNav.primaryPlaylistIndex;
          toggleGroup(focusedNav.groupKey);
          return;
        }
        if (
          key === 'ArrowLeft' &&
          settings.showGroupHeaders &&
          focusedNav?.kind === 'track' &&
          focusedNav.groupKey
        ) {
          event.preventDefault();
          pendingFocusGroupKeyRef.current = focusedNav.groupKey;
          toggleGroup(focusedNav.groupKey);
          return;
        }
      }

      let dir: NavDirection | null = null;
      if (key === 'ArrowDown') dir = 'down';
      else if (key === 'ArrowUp') dir = 'up';
      else if (key === 'PageDown') dir = 'pageDown';
      else if (key === 'PageUp') dir = 'pageUp';
      else if (key === 'Home') dir = 'home';
      else if (key === 'End') dir = 'end';

      if (dir !== null) {
        event.preventDefault();
        losslessOriginRef.current = null;
        if (dir === 'home' || dir === 'end') {
          tailFloorRef.current = 0;
          if (canvasRef.current) {
            canvasRef.current.style.height = `${virtualIndexRef.current.totalHeight}px`;
          }
        }
        const refItem =
          (selection.focusPos !== null ? navItems[selection.focusPos] : undefined) ?? navItems[0];
        const refRowPx =
          refItem?.kind === 'collapsed-group' ? metrics.groupHeaderPx : metrics.trackRowPx;
        const pageStep = Math.max(1, Math.floor(viewportH / Math.max(1, refRowPx)) - 1);
        const next = navigateNavItems(
          selection,
          navItems,
          dir,
          pageStep,
          event.shiftKey,
        );
        if (isFilteredRef.current && next.focusPos !== null) {
          const focusedItem = navItems[next.focusPos];
          if (focusedItem) {
            filterSelectedTrackRef.current = {
              playlistId: playlistIdRef.current,
              trackIndex: focusedItem.primaryPlaylistIndex,
            };
          }
        }
        commitUserSelection(next);
        ensureNavPosInView(next.focusPos, dir);
        return;
      }

      if (key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const targetPos = selection.focusPos;
        const focusedNav = targetPos !== null ? navItems[targetPos] : undefined;
        const plIdx =
          focusedNav?.primaryPlaylistIndex ??
          (selectedSorted.length > 0 ? selectedSorted[0] : undefined);
        if (plIdx !== undefined) {
          event.preventDefault();
          if (isFilteredRef.current) {
            filterPlayedTrackRef.current = {
              playlistId: playlistIdRef.current,
              trackIndex: plIdx,
            };
          }
          onPlayTrack(plIdx);
        }
        return;
      }

      // Windows Explorer-style type-ahead jump on printable characters (works across
      // both expanded tracks and collapsed album headers)
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        key.length === 1 &&
        key !== ' ' &&
        key !== '/' &&
        key !== '?'
      ) {
        const now = performance.now();
        const ta = typeAheadRef.current;
        const fresh = now - ta.lastAt > 800;
        // Let standalone 'm' toggle mute in App unless already typing a multi-char prefix
        if (fresh && lower === 'm') {
          return;
        }
        if (!fresh) {
          // Consume every character of an active multi-char type-ahead word (e.g. "gamma")
          // so mid-word 'm' never leaks up to App.tsx's single-key Mute shortcut.
          event.preventDefault();
        }
        const nextBuf = fresh ? key : ta.buffer + key;
        ta.buffer = nextBuf;
        ta.lastAt = now;
        const startPos = fresh
          ? selection.focusPos !== null
            ? selection.focusPos + 1
            : 0
          : (selection.focusPos ?? 0);
        const matchPos = findNavTypeAheadMatch(navItems, nextBuf, startPos);
        if (matchPos !== null) {
          event.preventDefault();
          losslessOriginRef.current = null;
          const next = selectNavItemAt(navItems, matchPos);
          commitUserSelection(next);
          ensureNavPosInView(matchPos);
        }
      }
    },
    [
      modalOpen,
      handleRemoveSelected,
      onShowProperties,
      onCopyTracks,
      onPasteClipboard,
      onUndoPlaylist,
      onRedoPlaylist,
      handleStepMove,
      toggleGroup,
      settings.showGroupHeaders,
      tracks,
      navItems,
      viewportH,
      metrics.trackRowPx,
      metrics.groupHeaderPx,
      selection,
      commitUserSelection,
      ensureNavPosInView,
      selectedSorted,
      onPlayTrack,
    ],
  );

  // Route playlist navigation keys from anywhere outside text inputs, dialogs, sliders,
  // or menus (so focus on TopBar/NowPlaying/action buttons never silently kills Home/End/Page/Arrows).
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (modalOpen || event.defaultPrevented) return;
      const scroller = scrollerRef.current;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (scroller && target && scroller.contains(target)) {
        // Already handled by scroller's own onKeyDown
        return;
      }
      const tag = target?.tagName ?? '';
      if (
        isTextEntryTarget(target) ||
        tag === 'SELECT' ||
        Boolean(document.querySelector('[data-testid="order-fanout"]')) ||
        target?.closest(
          'dialog, [role="dialog"], [role="menu"], [role="radiogroup"], [role="toolbar"], [role="separator"], [data-testid="order-fanout"]',
        )
      ) {
        return;
      }

      const inSlider = Boolean(target?.closest('input[type="range"], [role="slider"]'));
      const lower = event.key.toLowerCase();
      const isUnmodifiedNav =
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === 'ArrowDown' ||
          event.key === 'ArrowUp' ||
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight' ||
          event.key === 'PageDown' ||
          event.key === 'PageUp' ||
          event.key === 'Home' ||
          event.key === 'End');
      if (inSlider && isUnmodifiedNav) {
        // Keep native slider arrow/Home/End/PgUp/PgDn stepping when a slider holds focus
        return;
      }

      // Pure list-navigation & playlist-level shortcuts have no native action on ordinary
      // toolbar/header/window buttons (controls that DO own arrows, like sidebar playlist items
      // or the playback-order trigger, already call event.preventDefault() before bubbling here).
      const isGlobalListNavKey =
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'PageDown' ||
        event.key === 'PageUp' ||
        event.key === 'Home' ||
        event.key === 'End' ||
        matchesShortcut(event, 'del') ||
        matchesKeyCombo(event, 'Alt+Enter') ||
        matchesKeyCombo(event, 'Shift+F10') ||
        matchesKeyCombo(event, 'ContextMenu') ||
        ((event.ctrlKey || event.metaKey) &&
          (lower === 'a' ||
            lower === 'z' ||
            lower === 'y' ||
            lower === 'c' ||
            lower === 'x' ||
            lower === 'v'));

      if (isGlobalListNavKey) {
        scroller?.focus({ preventScroll: true });
        handleListKeyDown(event);
        return;
      }

      // Button-conflicting keys (Enter, Delete, ArrowLeft/Right) stay off buttons/links/chrome
      if (
        tag === 'BUTTON' ||
        tag === 'A' ||
        target?.closest('nav, header, footer')
      ) {
        return;
      }

      const isContextKey =
        event.key === 'Enter' ||
        event.key === 'Delete' ||
        ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey);

      if (!isContextKey) return;
      scroller?.focus({ preventScroll: true });
      handleListKeyDown(event);
    };

    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [modalOpen, handleListKeyDown]);

  // Stable ref snapshots so memoized TrackRowView & AlbumGroupRowView keep 100% stable callback identity
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const totalTracksCountRef = useRef(totalTracksCount);
  totalTracksCountRef.current = totalTracksCount;
  const canReorderRef = useRef(canReorder);
  canReorderRef.current = canReorder;
  const navItemsRef = useRef(navItems);
  navItemsRef.current = navItems;
  const playlistIndexToNavPosRef = useRef(playlistIndexToNavPos);
  playlistIndexToNavPosRef.current = playlistIndexToNavPos;
  const groupKeyToNavPosRef = useRef(groupKeyToNavPos);
  groupKeyToNavPosRef.current = groupKeyToNavPos;

  const dragContextKey = `${playlistKey}|${isFiltered ? 1 : 0}|${isSortedView ? 1 : 0}|${tracksComplete ? 1 : 0}|${totalTracksCount}`;

  const { dragState, startHandleDrag } = useTrackDragReorder({
    scrollerRef,
    scrollTopRef,
    pendingReorderSelectionRef,
    isDraggingActiveRef,
    dragContextKey,
    displayRows,
    virtualIndex,
    totalTracksCount,
    metrics,
    canReorderRef,
    selectionRef,
    totalTracksCountRef,
    navItemsRef,
    playlistIndexToNavPosRef,
    markUserCursorChange,
    setSelection,
    onReorderTracks,
    updateQuantizedWindow,
  });

  const handlePlayTrack = useCallback(
    (playlistIndex: number) => {
      if (isFilteredRef.current) {
        filterPlayedTrackRef.current = {
          playlistId: playlistIdRef.current,
          trackIndex: playlistIndex,
        };
      }
      onPlayTrack(playlistIndex);
    },
    [onPlayTrack],
  );

  const handleRowClick = useCallback((event: MouseEvent, track: Track) => {
    const pos = playlistIndexToNavPosRef.current.get(track.playlistIndex);
    if (pos === undefined) return;
    losslessOriginRef.current = null;
    if (isFilteredRef.current) {
      filterSelectedTrackRef.current = {
        playlistId: playlistIdRef.current,
        trackIndex: track.playlistIndex,
      };
    }
    const items = navItemsRef.current;

    if (event.shiftKey) {
      commitUserSelection((prev) => selectNavRangeTo(prev, items, pos));
    } else if (event.ctrlKey || event.metaKey) {
      commitUserSelection((prev) => toggleNavItemAt(prev, items, pos));
    } else {
      commitUserSelection(selectNavItemAt(items, pos));
    }

    scrollerRef.current?.focus({ preventScroll: true });
  }, [commitUserSelection]);

  const handleGroupHeaderClick = useCallback((event: MouseEvent, groupKey: string) => {
    losslessOriginRef.current = null;
    const collapsedNavPos = groupKeyToNavPosRef.current.get(groupKey);
    if (collapsedNavPos !== undefined) {
      const items = navItemsRef.current;
      const collapsedItem = items[collapsedNavPos];
      if (isFilteredRef.current && collapsedItem) {
        filterSelectedTrackRef.current = {
          playlistId: playlistIdRef.current,
          trackIndex: collapsedItem.primaryPlaylistIndex,
        };
      }
      if (event.shiftKey) {
        commitUserSelection((prev) => selectNavRangeTo(prev, items, collapsedNavPos));
      } else if (event.ctrlKey || event.metaKey) {
        commitUserSelection((prev) => toggleNavItemAt(prev, items, collapsedNavPos));
      } else {
        commitUserSelection(selectNavItemAt(items, collapsedNavPos));
      }
      scrollerRef.current?.focus({ preventScroll: true });
      return;
    }

    const rows = displayRowsRef.current;
    const headerRow = rows.find((r) => r.kind === 'group' && r.key === groupKey);
    const groupIndices = headerRow && headerRow.kind === 'group' ? headerRow.trackIndices : [];
    if (groupIndices.length === 0) return;

    if (isFilteredRef.current) {
      filterSelectedTrackRef.current = {
        playlistId: playlistIdRef.current,
        trackIndex: groupIndices[0]!,
      };
    }

    const firstPos = playlistIndexToNavPosRef.current.get(groupIndices[0]!) ?? null;
    if (event.ctrlKey || event.metaKey) {
      commitUserSelection((prev) => {
        const next = new Set(prev.selected);
        const allSelected = groupIndices.every((idx) => next.has(idx));
        for (const idx of groupIndices) {
          if (allSelected) next.delete(idx);
          else next.add(idx);
        }
        return { selected: next, focusPos: firstPos, anchorPos: firstPos };
      });
    } else {
      commitUserSelection({
        selected: new Set(groupIndices),
        focusPos: firstPos,
        anchorPos: firstPos,
      });
    }
    scrollerRef.current?.focus({ preventScroll: true });
  }, [commitUserSelection]);

  const handleGroupHeaderContextMenu = useCallback(
    (event: MouseEvent, groupKey: string) => {
      losslessOriginRef.current = null;
      const rows = displayRowsRef.current;
      const headerRow = rows.find((r) => r.kind === 'group' && r.key === groupKey);
      const groupIndices = headerRow && headerRow.kind === 'group' ? headerRow.trackIndices : [];
      if (groupIndices.length === 0) return;

      if (isFilteredRef.current) {
        const target = {
          playlistId: playlistIdRef.current,
          trackIndex: groupIndices[0]!,
        };
        filterSelectedTrackRef.current = target;
        filterContextMenuTrackRef.current = target;
      }

      const collapsedNavPos = groupKeyToNavPosRef.current.get(groupKey);
      const firstTrackNavPos = playlistIndexToNavPosRef.current.get(groupIndices[0]!) ?? null;
      const curSel = selectionRef.current;
      const resolved = resolveGroupHeaderContextMenuSelection(
        curSel,
        groupIndices,
        totalTracksCountRef.current,
        navItemsRef.current,
        collapsedNavPos,
        firstTrackNavPos,
      );
      const existingFocusNav =
        curSel.focusPos !== null ? (navItemsRef.current[curSel.focusPos] ?? null) : null;
      const focusTrackIndex =
        resolved.nextSelection === null
          ? (existingFocusNav?.primaryPlaylistIndex ?? groupIndices[0] ?? resolved.targetIndices[0] ?? null)
          : (groupIndices[0] ?? resolved.targetIndices[0] ?? null);
      if (resolved.nextSelection !== null) {
        if (bridge.mode !== 'webview2') {
          commitUserSelection(resolved.nextSelection);
        } else {
          setSelection(resolved.nextSelection);
        }
      }
      scrollerRef.current?.focus({ preventScroll: true });

      if (bridge.mode === 'webview2' && resolved.targetIndices.length > 0) {
        event.preventDefault();
        const handles = collectHandlesForIndices(tracksRef.current, resolved.targetIndices);
        void bridge.showTrackContextMenu(handles, event.clientX, event.clientY, {
          playlistId: playlistIdRef.current,
          trackIndices: resolved.targetIndices,
          focusTrackIndex,
          totalTracksCount: totalTracksCountRef.current,
        });
      }
    },
    [bridge, commitUserSelection],
  );

  const handleRowContextMenu = useCallback(
    (event: MouseEvent, track: Track) => {
      if (isFilteredRef.current) {
        const target = {
          playlistId: playlistIdRef.current,
          trackIndex: track.playlistIndex,
        };
        filterSelectedTrackRef.current = target;
        filterContextMenuTrackRef.current = target;
      }
      const curSel = selectionRef.current;
      const total = totalTracksCountRef.current;
      let targetIndices: number[];
      if (curSel.selected.has(track.playlistIndex)) {
        targetIndices = getSortedSelectedIndices(curSel.selected, total);
      } else {
        const pos = playlistIndexToNavPosRef.current.get(track.playlistIndex);
        if (pos !== undefined) {
          if (bridge.mode !== 'webview2') {
            commitUserSelection(selectNavItemAt(navItemsRef.current, pos));
          } else {
            setSelection(selectNavItemAt(navItemsRef.current, pos));
          }
        }
        targetIndices = [track.playlistIndex];
      }
      scrollerRef.current?.focus({ preventScroll: true });

      if (bridge.mode === 'webview2' && targetIndices.length > 0) {
        event.preventDefault();
        const handles = collectHandlesForIndices(tracksRef.current, targetIndices);
        void bridge.showTrackContextMenu(handles, event.clientX, event.clientY, {
          playlistId: playlistIdRef.current,
          trackIndices: targetIndices,
          focusTrackIndex: track.playlistIndex,
          totalTracksCount: total,
        });
      }
    },
    [bridge, commitUserSelection],
  );

  const handleAddToQueueSingle = useCallback(
    (playlistIndex: number) => {
      onAddToQueue([playlistIndex]);
    },
    [onAddToQueue],
  );

  const setViewMode = (target: ViewMode, returnFocus = false) => {
    const transition = transitionViewMode(target, collapsedGroups);
    const showHeadersChanged = transition.showGroupHeaders !== settings.showGroupHeaders;
    if (showHeadersChanged) {
      singleGroupToggleRef.current = false;
      tailFloorRef.current = 0;
      bypassFloorOnceRef.current = true;
      onSetGroupHeaders(transition.showGroupHeaders);
    }
    if (returnFocus) {
      scrollerRef.current?.focus({ preventScroll: true });
    }
  };

  const setViewDepth = (target: ViewDepthMode, returnFocus = false) => {
    const keys = settings.showGroupHeaders ? allGroupKeys : extractGroupKeys(tracks);
    const transition = transitionViewDepth(target, keys, collapsedGroups);
    const showHeadersChanged = transition.showGroupHeaders !== settings.showGroupHeaders;
    if (transition.collapsedChanged || showHeadersChanged) {
      singleGroupToggleRef.current = false;
      tailFloorRef.current = 0;
      bypassFloorOnceRef.current = true;
    }
    if (transition.collapsedChanged) {
      setCollapsedGroups(transition.collapsedGroups);
    }
    if (showHeadersChanged) {
      onSetGroupHeaders(transition.showGroupHeaders);
    }
    if (returnFocus) {
      scrollerRef.current?.focus({ preventScroll: true });
    } else if (target === 'collapsed') {
      requestAnimationFrame(() => expandAllBtnRef.current?.focus({ preventScroll: true }));
    } else if (target === 'expanded') {
      requestAnimationFrame(() => collapseAllBtnRef.current?.focus({ preventScroll: true }));
    }
  };

  const jumpToPlaying = useCallback(() => {
    if (playingPlaylistId !== playlistId || playingTrackIndex === null) return;
    const rowIdx = displayRows.findIndex(
      (r) => r.kind === 'track' && r.track.playlistIndex === playingTrackIndex,
    );
    if (rowIdx < 0) {
      // Track is currently hidden by a collapsed album group or an active search filter:
      // reveal it and let the layout effect complete the scroll/selection once visible.
      pendingJumpTargetRef.current = { playlistId, trackIndex: playingTrackIndex };
      const collapsedOwner = displayRows.find(
        (r) => r.kind === 'group' && r.collapsed && r.trackIndices.includes(playingTrackIndex),
      );
      if (collapsedOwner) {
        singleGroupToggleRef.current = false;
        bypassFloorOnceRef.current = true;
        tailFloorRef.current = 0;
        setCollapsedGroups((prev) => {
          if (!prev.has(collapsedOwner.key)) return prev;
          const next = new Set(prev);
          next.delete(collapsedOwner.key);
          return next;
        });
        return;
      }
      if (isFiltered) {
        onClearSearch();
      }
      return;
    }

    if (!scrollerRef.current) return;
    if (scrollerRef.current.clientHeight <= 0) {
      pendingJumpTargetRef.current = { playlistId, trackIndex: playingTrackIndex };
      return;
    }
    pendingJumpTargetRef.current = null;
    tailFloorRef.current = 0;
    if (canvasRef.current) {
      canvasRef.current.style.height = `${virtualIndex.totalHeight}px`;
    }
    const liveViewportH = scrollerRef.current.clientHeight;
    const top = virtualIndex.offsets[rowIdx] ?? 0;
    const maxScroll = Math.max(0, virtualIndex.totalHeight - liveViewportH);
    const centered = Math.max(0, Math.min(maxScroll, Math.round(top - liveViewportH * 0.35)));
    const startTop = scrollerRef.current.scrollTop;
    programmaticScrollTargetRef.current =
      Math.abs(centered - startTop) > 2
        ? { kind: 'smooth', targetTop: centered, prevTop: startTop, startedAt: performance.now() }
        : null;
    scrollerRef.current.scrollTo({ top: centered, behavior: 'smooth' });
    losslessOriginRef.current = null;
    const anchor = captureViewportAnchor(displayRows, virtualIndex, metrics, centered, {
      viewportHeight: liveViewportH,
      focusedDisplayIndex: rowIdx,
    });
    viewPosRef.current = recordUserScroll(viewPosRef.current, anchor);
    if (getActiveOverlayStack(viewPosRef.current).length === 0) {
      scheduleScrollPersist();
    }
    const pos = visibleTrackIndexToNavPos.get(playingTrackIndex);
    if (pos !== undefined) {
      commitUserSelection(selectNavItemAt(navItems, pos));
    }
    scrollerRef.current.focus({ preventScroll: true });
  }, [
    playingPlaylistId,
    playlistId,
    playingTrackIndex,
    displayRows,
    virtualIndex,
    metrics,
    isFiltered,
    onClearSearch,
    visibleTrackIndexToNavPos,
    navItems,
    commitUserSelection,
    scheduleScrollPersist,
  ]);

  // Consume each jumpToPlayingTick increment at most ONCE (prevents unexpected viewport yank)
  useEffect(() => {
    if (jumpToPlayingTick > lastHandledJumpTickRef.current) {
      lastHandledJumpTickRef.current = jumpToPlayingTick;
      jumpToPlaying();
    }
  }, [jumpToPlayingTick, jumpToPlaying]);

  const [colMenu, setColMenu] = useState<{ x: number; y: number; column: ResizableColumn | null } | null>(null);
  const colHeadRef = useRef<HTMLDivElement | null>(null);
  const colMenuRef = useRef<HTMLDivElement | null>(null);
  const colMenuTriggerRef = useRef<HTMLElement | null>(null);
  const closeColMenu = useCallback((restoreFocus: boolean) => {
    setColMenu(null);
    if (!restoreFocus) return;
    const trigger = colMenuTriggerRef.current;
    if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
      if (document.activeElement === trigger) return;
    }
    scrollerRef.current?.focus({ preventScroll: true });
  }, []);

  const {
    draggingCol,
    hasCustomCols,
    mainColumnStyle,
    handleAutoFitColumn,
    handleAutoFitAllColumns,
    handleResetColumnWidths,
    startColResize,
  } = useColumnResize({
    scrollerRef,
    colHeadRef,
    rootFontPx: metrics.rootFontPx,
    tracks,
    columnWidthsEm: settings.columnWidthsEm,
    showPlayCount: settings.showPlayCount,
    onUpdateColumnWidths,
  });

  useEffect(() => {
    if (modalOpen && colMenu) {
      setColMenu(null);
    }
  }, [modalOpen, colMenu]);

  useEffect(() => {
    onColMenuOpenChange?.(colMenu !== null);
    if (!colMenu) {
      return () => {
        onColMenuOpenChange?.(false);
      };
    }
    requestAnimationFrame(() => {
      const firstItem = colMenuRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not([aria-disabled="true"])',
      );
      firstItem?.focus({ preventScroll: true });
    });
    const onPointerDown = (e: PointerEvent) => {
      if (colMenuRef.current?.contains(e.target as Node)) return;
      closeColMenu(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (modalOpen || document.querySelector('dialog[open]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        closeColMenu(true);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      onColMenuOpenChange?.(false);
    };
  }, [colMenu, onColMenuOpenChange, closeColMenu, modalOpen]);

  useEffect(() => {
    onReorderDragChange?.(Boolean(dragState) || draggingCol !== null);
    return () => {
      onReorderDragChange?.(false);
    };
  }, [dragState, draggingCol, onReorderDragChange]);

  const renderSortBtn = (
    col: SortColumn,
    label: string,
    className: string,
    resizable?: { col: ResizableColumn; edges: readonly { side: 'left' | 'right'; dir: 1 | -1 }[] },
  ) => {
    const active = sortState?.column === col;
    const arrow = active ? (sortState.direction === 'asc' ? ' ▲' : ' ▼') : '';
    const tooltip = !active
      ? t('playlist.sortTooltipIdle', { label })
      : sortState.direction === 'asc'
        ? t('playlist.sortTooltipAsc', { label })
        : t('playlist.sortTooltipDesc', { label });
    const btn = (
      <button
        type="button"
        className={`${resizable ? '' : className} sf-col-sort-btn ${active ? 'is-sorted' : ''}`.trim()}
        aria-sort={active ? (sortState.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
        onClick={(e) => {
          onSortColumn(col);
          if (e.detail > 0) scrollerRef.current?.focus({ preventScroll: true });
        }}
        {...tooltipProps('labeled-extra', tooltip)}
      >
        <span>{label}</span>
        {arrow && <span className="sf-sort-arrow" aria-hidden="true">{arrow}</span>}
      </button>
    );
    if (!resizable) return btn;
    return (
      <div
        className={`${className} sf-col-head-cell`}
        data-col-id={resizable.col}
      >
        {btn}
        {resizable.edges.map((edge) => (
          <span
            key={edge.side}
            role="separator"
            aria-orientation="vertical"
            aria-label={t('playlist.colResizeLabel', { label })}
            data-testid={`col-resizer-${resizable.col}-${edge.side}`}
            className={`sf-col-resizer is-${edge.side} ${draggingCol === resizable.col ? 'is-dragging' : ''}`}
            onPointerDown={(e) => startColResize(e, resizable.col, edge.dir)}
            onDblClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleAutoFitColumn(resizable.col);
            }}
          />
        ))}
      </div>
    );
  };

  const sliceStart = Math.max(0, Math.min(windowRange.startIndex, displayRows.length));
  const sliceEnd = Math.max(sliceStart, Math.min(windowRange.endIndex, displayRows.length));
  const sliceLen = sliceEnd - sliceStart;
  const poolSize = sliceLen <= 48 ? 48 : sliceLen <= 64 ? 64 : 128;
  const windowRangeRef = useRef({ sliceStart, sliceEnd });
  windowRangeRef.current = { sliceStart, sliceEnd };

  // Assign visible rows to stable modulo slots and sort by ascending slot so DOM child order
  // NEVER rotates during smooth scroll or fast fling (zero insertBefore / zero createElement!).
  const pooledTracks: Array<{ slot: number; absIndex: number; row: Extract<DisplayRow, { kind: 'track' }> }> = [];
  const pooledGroups: Array<{ slot: number; absIndex: number; row: AlbumGroupHeaderRow }> = [];
  const pooledDiscs: Array<{ slot: number; absIndex: number; row: DiscDividerRow }> = [];
  for (let absIndex = sliceStart; absIndex < sliceEnd; absIndex++) {
    const row = displayRows[absIndex];
    if (!row) continue;
    const slot = absIndex % poolSize;
    if (row.kind === 'group') {
      pooledGroups.push({ slot, absIndex, row });
    } else if (row.kind === 'disc') {
      pooledDiscs.push({ slot, absIndex, row });
    } else {
      pooledTracks.push({ slot, absIndex, row });
    }
  }
  pooledTracks.sort((a, b) => a.slot - b.slot);
  pooledGroups.sort((a, b) => a.slot - b.slot);
  pooledDiscs.sort((a, b) => a.slot - b.slot);

  const canJump = playingPlaylistId !== null && playingTrackIndex !== null;
  const prevSemSel = lastSemanticSelectionRef.current;
  const effectiveFocusPos =
    selection.focusPos !== null &&
    prevSemSel &&
    prevSemSel.navItems !== navItems &&
    prevSemSel.focusPlaylistIndex !== null
      ? (playlistIndexToNavPos.get(prevSemSel.focusPlaylistIndex) ?? selection.focusPos)
      : selection.focusPos;
  const focusedNav = effectiveFocusPos !== null ? (navItems[effectiveFocusPos] ?? null) : null;
  const focusedDisplayIdx = focusedNav?.displayIdx ?? null;
  focusedDisplayIdxRef.current = focusedDisplayIdx;
  const focusedPlaylistIndex =
    focusedNav?.kind === 'track' ? focusedNav.primaryPlaylistIndex : null;
  const focusedGroupKey =
    focusedNav?.kind === 'collapsed-group' ? focusedNav.groupKey : null;
  const focusedDomId =
    focusedNav?.kind === 'track'
      ? `sf-track-row-${focusedNav.primaryPlaylistIndex}`
      : focusedNav?.kind === 'collapsed-group'
        ? `sf-group-row-${focusedNav.primaryPlaylistIndex}`
        : undefined;

  const focusArtworkStateRef = useRef({
    playingTrackIdx: canJump ? playingTrackIndex : null,
    focusedPlaylistIdx: focusedPlaylistIndex,
    focusedGroupKey,
    selectedSet: selection.selected,
  });
  focusArtworkStateRef.current = {
    playingTrackIdx: canJump ? playingTrackIndex : null,
    focusedPlaylistIdx: focusedPlaylistIndex,
    focusedGroupKey,
    selectedSet: selection.selected,
  };

  // Partition rendered album headers into focus-weighted visible covers (Priority 1:
  // playing album -> focused/selected album -> closest on-screen albums) and adjacent
  // local-only overscan (Priority 2).
  const collectViewportArtworkPaths = useCallback((): {
    visible: string[];
    overscan: string[];
  } => {
    const rows = displayRowsRef.current;
    const idx = virtualIndexRef.current;
    const { sliceStart: s0, sliceEnd: s1 } = windowRangeRef.current;
    const top = scrollTopRef.current;
    const bottom = top + viewportHRef.current;
    const groupH = metricsRef.current.groupHeaderPx;
    const {
      playingTrackIdx,
      focusedPlaylistIdx,
      focusedGroupKey: fGroupKey,
      selectedSet,
    } = focusArtworkStateRef.current;
    const fDispIdx = focusedDisplayIdxRef.current;

    const rankedVisible: Array<{ path: string; weight: number; dist: number; order: number }> = [];
    const overscan: string[] = [];

    for (let i = s0; i < s1 && i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.kind !== 'group' || r.artworkUrl || !r.firstTrackPath) continue;
      const rowTop = idx.offsets[i] ?? 0;
      const rowBottom = rowTop + groupH;
      const headerInView = rowBottom >= top && rowTop <= bottom;

      const firstTi = r.trackIndices[0] ?? -1;
      const isPlayingGroup =
        playingTrackIdx !== null &&
        firstTi >= 0 &&
        r.trackIndices.includes(playingTrackIdx);

      let isFocusedOrSelected =
        fGroupKey === r.key ||
        (focusedPlaylistIdx !== null &&
          firstTi >= 0 &&
          r.trackIndices.includes(focusedPlaylistIdx));

      if (!isFocusedOrSelected && selectedSet.size > 0 && firstTi >= 0) {
        for (let k = 0; k < r.trackIndices.length; k++) {
          if (selectedSet.has(r.trackIndices[k]!)) {
            isFocusedOrSelected = true;
            break;
          }
        }
      }

      if (isPlayingGroup || isFocusedOrSelected || headerInView) {
        const weight = isPlayingGroup ? 0 : isFocusedOrSelected ? 1 : 2;
        const dist = fDispIdx !== null ? Math.abs(i - fDispIdx) : i;
        rankedVisible.push({ path: r.firstTrackPath, weight, dist, order: i });
      } else {
        overscan.push(r.firstTrackPath);
      }
    }

    rankedVisible.sort((a, b) => a.weight - b.weight || a.dist - b.dist || a.order - b.order);
    return {
      visible: rankedVisible.map((x) => x.path),
      overscan,
    };
  }, []);

  // Synchronize visible & overscan album covers on mount, playlist switch, collapse-all,
  // filter/focus change, or virtual-window crossing (L2 IndexedDB hydrates immediately
  // even during scroll; local host fetches wait 48ms; external online lookups wait 260ms
  // of stationary dwell so scrolling never spams or aborts network requests).
  const showCoverArtRef = useRef(settings.showCoverArt);
  showCoverArtRef.current = settings.showCoverArt;

  useEffect(() => {
    if (!settings.showCoverArt || !bridge.syncArtworkViewport) return;
    const { visible, overscan } = collectViewportArtworkPaths();
    if (visible.length === 0 && overscan.length === 0) return;
    const scrolling = isScrollingRef.current;
    void bridge.syncArtworkViewport(visible, overscan, ARTWORK_THUMB_BUCKET, {
      deferHostFetch: scrolling,
      deferOnlineFetch: scrolling || onlineScrollIdleTimerRef.current !== null,
    });
  }, [
    bridge,
    settings.showCoverArt,
    playlistId,
    displayRows,
    windowRange.startIndex,
    windowRange.endIndex,
    viewportH,
    playingPlaylistId,
    playingTrackIndex,
    focusedPlaylistIndex,
    focusedGroupKey,
    collectViewportArtworkPaths,
  ]);

  // Record committed layout geometry & semantic focus AFTER the main layout-restore effect so the
  // next bulk layout transform (Alben <-> Offen <-> Liste, zoom, density) captures the exact
  // Locus-of-Attention row and remaps focusPos semantically without index drift.
  useLayoutEffect(() => {
    const liveH = scrollerRef.current?.clientHeight ?? 0;
    const effectiveH = liveH > 0 ? liveH : viewportH;
    const curLayoutSig = `${settings.showGroupHeaders ? 1 : 0}:${metrics.trackRowPx}:${metrics.groupHeaderPx}:${collapsedGroups.size}`;
    const anchorNav =
      selection.anchorPos !== null &&
      lastSemanticSelectionRef.current &&
      lastSemanticSelectionRef.current.navItems !== navItems &&
      lastSemanticSelectionRef.current.anchorPlaylistIndex !== null
        ? (navItems[
            playlistIndexToNavPos.get(lastSemanticSelectionRef.current.anchorPlaylistIndex) ??
              selection.anchorPos
          ] ?? null)
        : selection.anchorPos !== null
          ? (navItems[selection.anchorPos] ?? null)
          : null;
    lastSemanticSelectionRef.current = {
      navItems,
      focusPlaylistIndex: focusedNav?.primaryPlaylistIndex ?? null,
      anchorPlaylistIndex: anchorNav?.primaryPlaylistIndex ?? null,
    };
    prevLayoutSnapshotRef.current = {
      playlistKey,
      isFiltered,
      layoutSignature: curLayoutSig,
      displayRows,
      virtualIndex,
      metrics,
      viewportH: effectiveH,
      focusedDisplayIdx,
    };
  }, [
    playlistKey,
    isFiltered,
    settings.showGroupHeaders,
    collapsedGroups.size,
    displayRows,
    virtualIndex,
    metrics,
    viewportH,
    focusedDisplayIdx,
    navItems,
    focusedNav,
    selection.anchorPos,
    playlistIndexToNavPos,
  ]);

  const hasSelection = selectedSorted.length > 0;

  // Re-align scroll position synchronously before paint whenever a keyboard navigation
  // action also changed layout height (e.g. album collapse).
  useLayoutEffect(() => {
    const pending = pendingPostCommitEnsureRef.current;
    if (!pending) return;
    pendingPostCommitEnsureRef.current = null;
    ensureNavPosInView(pending.pos, pending.edgeDir);
  }, [selection, navItems, ensureNavPosInView]);

  const sortColumnLabel = (col: SortColumn): string => {
    switch (col) {
      case 'trackNumber':
        return t('playlist.colTrackNum');
      case 'title':
        return t('playlist.colTitle');
      case 'artist':
        return t('playlist.colArtist');
      case 'rating':
        return t('playlist.colRating');
      case 'playCount':
        return t('playlist.colPlays');
      case 'codec':
        return t('playlist.colCodec');
      case 'duration':
        return t('playlist.colDuration');
    }
  };

  // Compute dynamic scroll-floor cushion synchronously DURING render (before DOM commit)
  // so localized in-place contractions (collapsing an album near the bottom) never cause
  // Chromium to clamp scrollTop upward under the user's pointer, while large contractions
  // (Undo, search refinement, sort switch, mass delete) never strand the viewport in void.
  const metricsKey = `${metrics.trackRowPx}:${metrics.groupHeaderPx}`;
  const prevEnv = prevRenderEnvRef.current;
  const sameStableContext =
    prevEnv !== null &&
    prevEnv.playlistKey === playlistKey &&
    prevEnv.searchKey === searchKey &&
    prevEnv.sortKey === sortKey &&
    prevEnv.showGroupHeaders === settings.showGroupHeaders &&
    prevEnv.metricsKey === metricsKey;
  const bypassFloor = bypassFloorOnceRef.current;
  bypassFloorOnceRef.current = false;

  if (!sameStableContext || bypassFloor) {
    tailFloorRef.current = 0;
  } else {
    const contentShrank = virtualIndex.totalHeight < prevEnv.totalHeight;
    const viewportGrew = viewportH > prevEnv.viewportH;
    if (contentShrank || viewportGrew) {
      tailFloorRef.current = engageScrollFloor(
        tailFloorRef.current,
        virtualIndex.totalHeight,
        scrollTopRef.current,
        viewportH,
        metrics.trackRowPx,
      );
    } else if (tailFloorRef.current > 0) {
      // Also ratchet/clamp active tailFloor on dynamic viewport shrink or content growth
      // so `tailFloor <= contentH + viewportH - minVisible` holds under every resize.
      tailFloorRef.current = ratchetScrollFloor(
        tailFloorRef.current,
        virtualIndex.totalHeight,
        scrollTopRef.current,
        viewportH,
        metrics.trackRowPx,
      );
    }
  }
  prevRenderEnvRef.current = {
    playlistKey,
    searchKey,
    sortKey,
    showGroupHeaders: settings.showGroupHeaders,
    metricsKey,
    totalHeight: virtualIndex.totalHeight,
    viewportH,
  };
  const canvasHeightPx = Math.max(virtualIndex.totalHeight, tailFloorRef.current);

  // Reconcile DOM canvas height after every commit so imperative onScroll ratcheting
  // and Preact VDOM style diffing can never desynchronize `canvasRef.current.style.height`.
  useLayoutEffect(() => {
    if (displayRows.length === 0 || !canvasRef.current) return;
    const desiredHeight = `${Math.max(virtualIndex.totalHeight, tailFloorRef.current)}px`;
    if (canvasRef.current.style.height !== desiredHeight) {
      canvasRef.current.style.height = desiredHeight;
    }
  });

  const handleMenuAddToQueue = useCallback(
    () => onAddToQueue(selectedSorted),
    [onAddToQueue, selectedSorted],
  );
  const handleMenuMoveUp = useCallback(() => handleStepMove(-1), [handleStepMove]);
  const handleMenuMoveDown = useCallback(() => handleStepMove(1), [handleStepMove]);
  const handleMenuClearSelection = useCallback(() => {
    commitUserSelection(EMPTY_SELECTION);
  }, [commitUserSelection]);

  return (
    <main id="sf-main-content" className="sf-main" tabIndex={-1} style={mainColumnStyle}>
      <div className="sf-pl-header">
        <div className="sf-pl-title-wrap">
          <h1>{playlistName}</h1>
          <span className="sf-pl-meta" data-testid="playlist-meta">
            {plural(tracks.length, 'playlist.trackCountOne', 'playlist.trackCountOther')} ·{' '}
            {formatDurationSummary(totalDuration)}
            {isFiltered ? t('playlist.filterSuffix', { query: searchQuery.trim() }) : ''}
          </span>
          {sortState && (
            <span className="sf-sort-pill" data-testid="sort-indicator">
              <span>
                {t('playlist.sortedPill', {
                  label: sortColumnLabel(sortState.column),
                  dir: sortState.direction === 'asc' ? '▲' : '▼',
                })}
              </span>
              <button
                type="button"
                className="sf-selection-clear"
                data-testid="btn-clear-sort"
                aria-label={t('playlist.clearSortLabel')}
                {...tooltipProps('icon-control', t('playlist.clearSortTitle'))}
                onClick={() => {
                  onClearSort();
                  scrollerRef.current?.focus({ preventScroll: true });
                }}
              >
                <CloseIcon size="0.8em" />
              </button>
            </span>
          )}
          {selectedSorted.length >= 2 && (
            <span className="sf-selection-pill" data-testid="selection-count">
              <span>{t('playlist.selectedCount', { count: formatNumber(selectedSorted.length) })}</span>
              <button
                type="button"
                className="sf-selection-clear"
                data-testid="btn-clear-selection"
                aria-label={t('playlist.clearSelectionLabel')}
                {...tooltipProps(
                  'icon-control',
                  t(
                    canEscapeClearSelection !== false
                      ? 'playlist.clearSelectionTitle'
                      : 'playlist.clearSelectionLabel',
                  ),
                )}
                onClick={() => {
                  commitUserSelection(EMPTY_SELECTION);
                  scrollerRef.current?.focus({ preventScroll: true });
                }}
              >
                <CloseIcon size="0.8em" />
              </button>
            </span>
          )}
        </div>

        <div className="sf-pl-actions">
          <div
            className="sf-view-depth-switch"
            role="radiogroup"
            aria-label={t('playlist.viewDepthLabel')}
            data-testid="view-depth-switch"
            data-view-mode={viewMode}
            data-view-depth={viewDepth.state}
            data-total-groups={viewDepth.totalGroups}
            data-collapsed-groups={viewDepth.collapsedCount}
            onKeyDown={handleRadiogroupKeyDown}
          >
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'flat'}
              tabIndex={viewMode === 'flat' ? 0 : -1}
              data-radio-value="flat"
              data-lit={viewMode === 'flat' ? 'true' : 'false'}
              className={`sf-view-depth-btn ${viewMode === 'flat' ? 'is-active' : ''}`}
              {...tooltipProps('labeled-extra', t('playlist.viewFlatTitle'))}
              onClick={(e) => setViewMode('flat', e.detail > 0)}
            >
              {t('playlist.viewFlat')}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'albums'}
              tabIndex={viewMode === 'albums' ? 0 : -1}
              data-radio-value="albums"
              data-lit={viewMode === 'albums' ? 'true' : 'false'}
              className={`sf-view-depth-btn ${viewMode === 'albums' ? 'is-active' : ''}`}
              {...tooltipProps('labeled-extra', t('playlist.viewAlbumsTitle'))}
              onClick={(e) => setViewMode('albums', e.detail > 0)}
            >
              {t('playlist.viewAlbums')}
            </button>
          </div>

          <div
            className="sf-album-fold-group"
            role="group"
            aria-label={t('playlist.albumFoldGroupLabel')}
            data-testid="album-fold-group"
          >
            <button
              ref={collapseAllBtnRef}
              type="button"
              className="sf-album-fold-btn"
              data-testid="btn-collapse-all"
              disabled={!viewDepth.canCollapseAll}
              aria-label={t('playlist.collapseAllLabel')}
              {...tooltipProps(
                'icon-control',
                viewDepth.state === 'mixed'
                  ? t('playlist.collapseAllMixedTitle', {
                      total: formatNumber(viewDepth.totalGroups),
                      collapsed: formatNumber(viewDepth.collapsedCount),
                    })
                  : t('playlist.collapseAllTitle'),
              )}
              onClick={(e) => {
                if (viewDepth.canCollapseAll) setViewDepth('collapsed', e.detail > 0);
              }}
            >
              <CollapseAllIcon size="0.95em" />
            </button>
            <button
              ref={expandAllBtnRef}
              type="button"
              className="sf-album-fold-btn"
              data-testid="btn-expand-all"
              disabled={!viewDepth.canExpandAll}
              aria-label={t('playlist.expandAllLabel')}
              {...tooltipProps(
                'icon-control',
                viewDepth.state === 'mixed'
                  ? t('playlist.expandAllMixedTitle', {
                      total: formatNumber(viewDepth.totalGroups),
                      expanded: formatNumber(viewDepth.expandedCount),
                    })
                  : t('playlist.expandAllTitle'),
              )}
              onClick={(e) => {
                if (viewDepth.canExpandAll) setViewDepth('expanded', e.detail > 0);
              }}
            >
              <ExpandAllIcon size="0.95em" />
            </button>
          </div>

          <button
            type="button"
            className="sf-chip-btn sf-chip-icon-btn"
            data-testid="btn-jump-to-playing"
            disabled={!canJump}
            aria-label={t('playlist.jumpToPlaying')}
            onClick={onJumpToPlaying}
            {...tooltipProps('icon-control', t('playlist.jumpToPlayingTitle'))}
          >
            <TargetIcon size="0.95em" />
          </button>

          <PlaylistSelectionMenu
            modalOpen={modalOpen}
            hasSelection={hasSelection}
            isFiltered={isFiltered}
            isSortedView={isSortedView}
            canApplySort={canApplySort}
            isApplyingSort={isApplyingSort}
            tracksComplete={tracksComplete}
            totalTracksCount={totalTracksCount}
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            canEscapeClearSelection={Boolean(canEscapeClearSelection)}
            onAddToQueue={handleMenuAddToQueue}
            onMoveUp={handleMenuMoveUp}
            onMoveDown={handleMenuMoveDown}
            onRemoveSelected={handleRemoveSelected}
            onClearSelection={handleMenuClearSelection}
            onApplySortToPlaylist={onApplySortToPlaylist}
            onClearSort={onClearSort}
            onOpenChange={onSelectionMenuOpenChange}
          />
        </div>
      </div>

      <div className="sf-col-head-host">
      <div
        ref={colHeadRef}
        className="sf-col-head"
        role="group"
        aria-label={t('playlist.colSortGroupLabel')}
        onContextMenu={(e) => {
          e.preventDefault();
          const cell = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-col-id]');
          const headTarget = (e.target as HTMLElement | null)?.closest<HTMLElement>(
            '.sf-col-sort-btn, .sf-col-head-cell',
          );
          colMenuTriggerRef.current = headTarget?.matches('.sf-col-sort-btn')
            ? headTarget
            : (headTarget?.querySelector<HTMLElement>('.sf-col-sort-btn') ?? null);
          const colId = (cell?.getAttribute('data-col-id') as ResizableColumn | null) ?? null;
          const x = Math.min(e.clientX, Math.max(8, window.innerWidth - 230));
          const y = Math.min(e.clientY, Math.max(8, window.innerHeight - 130));
          setColMenu({ x, y, column: colId });
        }}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            e.stopPropagation();
            const targetEl = e.target as HTMLElement | null;
            const cell = targetEl?.closest<HTMLElement>('[data-col-id]');
            const btn = targetEl?.closest<HTMLElement>('.sf-col-sort-btn');
            colMenuTriggerRef.current = btn ?? null;
            const rect = (btn ?? colHeadRef.current)?.getBoundingClientRect();
            const colId = (cell?.getAttribute('data-col-id') as ResizableColumn | null) ?? null;
            const x = Math.min(rect ? rect.left : 16, Math.max(8, window.innerWidth - 230));
            const y = Math.min(rect ? rect.bottom + 2 : 80, Math.max(8, window.innerHeight - 130));
            setColMenu({ x, y, column: colId });
          }
        }}
      >
        <span className="sf-col-grip" aria-hidden="true" />
        {renderSortBtn('trackNumber', t('playlist.colTrackNum'), 'sf-col-num')}
        {renderSortBtn('title', t('playlist.colTitle'), 'sf-col-title')}
        {renderSortBtn('artist', t('playlist.colArtist'), 'sf-col-artist', {
          col: 'artist',
          edges: [
            { side: 'left', dir: -1 },
            { side: 'right', dir: 1 },
          ],
        })}
        {settings.showRating && renderSortBtn('rating', t('playlist.colRating'), 'sf-col-rating')}
        {settings.showPlayCount &&
          renderSortBtn('playCount', t('playlist.colPlays'), 'sf-col-plays', {
            col: 'plays',
            edges: [{ side: 'right', dir: 1 }],
          })}
        {renderSortBtn('codec', t('playlist.colCodec'), 'sf-col-codec', {
          col: 'codec',
          edges: [{ side: 'right', dir: 1 }],
        })}
        {renderSortBtn('duration', t('playlist.colDuration'), 'sf-col-dur', {
          col: 'duration',
          edges: [{ side: 'left', dir: -1 }],
        })}
      </div>
      </div>

      {colMenu && (
        <div
          ref={colMenuRef}
          className="sf-menu-list sf-col-context-menu"
          role="menu"
          aria-label={t('playlist.colMenuLabel')}
          data-testid="col-context-menu"
          style={{ left: `${colMenu.x}px`, top: `${colMenu.y}px` }}
          onKeyDown={(e) =>
            handleMenuKeyDown(
              e,
              (restore) => closeColMenu(restore),
              { includeAriaDisabled: true },
            )
          }
        >
          {colMenu.column && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="sf-menu-item"
              data-testid="col-menu-autofit-one"
              {...tooltipProps('labeled-plain')}
              onClick={() => {
                handleAutoFitColumn(colMenu.column!);
                closeColMenu(true);
              }}
            >
              {t('playlist.colAutoFitOne', {
                label:
                  colMenu.column === 'artist'
                    ? t('playlist.colArtist')
                    : colMenu.column === 'plays'
                      ? t('playlist.colPlays')
                      : colMenu.column === 'codec'
                        ? t('playlist.colCodec')
                        : t('playlist.colDuration'),
              })}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="col-menu-autofit-all"
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              handleAutoFitAllColumns();
              closeColMenu(true);
            }}
          >
            {t('playlist.colAutoFitAll')}
          </button>
          <hr className="sf-menu-sep" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="col-menu-reset"
            aria-disabled={!hasCustomCols ? 'true' : undefined}
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              if (!hasCustomCols) return;
              handleResetColumnWidths();
              closeColMenu(true);
            }}
          >
            {t('playlist.colResetWidths')}
          </button>
          {sortState && (
            <>
              <hr className="sf-menu-sep" />
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="sf-menu-item"
                data-testid="col-menu-apply-sort"
                aria-disabled={!canApplySort ? 'true' : undefined}
                {...tooltipProps(
                  'labeled-extra',
                  canApplySort
                    ? t('playlist.applySortTitle')
                    : isApplyingSort
                      ? t('playlist.applySortBusyHint')
                      : !tracksComplete
                        ? t('playlist.applySortLoadingHint')
                        : t('playlist.applySortTooFewHint'),
                )}
                onClick={() => {
                  if (!canApplySort) return;
                  onApplySortToPlaylist();
                  closeColMenu(true);
                }}
              >
                {t('playlist.applySortToPlaylist')}
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="sf-menu-item"
                data-testid="col-menu-reset-sort"
                {...tooltipProps('labeled-extra', t('playlist.resetSortTitle'))}
                onClick={() => {
                  onClearSort();
                  closeColMenu(true);
                }}
              >
                {t('playlist.resetSortOrder')}
              </button>
            </>
          )}
        </div>
      )}

      <div className="sf-scroller-host">
      <div
        ref={scrollerRef}
        className={`sf-scroller ${settings.showGridLines ? 'has-grid' : ''}`}
        role="listbox"
        tabIndex={0}
        aria-label={t('playlist.listLabel', { name: playlistName })}
        aria-multiselectable="true"
        aria-activedescendant={focusedDomId}
        onKeyDown={handleListKeyDown}
        onWheel={() => {
          programmaticScrollTargetRef.current = null;
          pendingJumpTargetRef.current = null;
          losslessOriginRef.current = null;
          viewPosRef.current = cancelPendingRestore(viewPosRef.current);
        }}
        onPointerDown={(e) => {
          if (e.target === scrollerRef.current) {
            programmaticScrollTargetRef.current = null;
            pendingJumpTargetRef.current = null;
            losslessOriginRef.current = null;
            viewPosRef.current = cancelPendingRestore(viewPosRef.current);
          }
        }}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (
            (target === scrollerRef.current || target.classList.contains('sf-virtual-canvas')) &&
            (selectionRef.current.selected.size > 0 || selectionRef.current.focusPos !== null)
          ) {
            commitUserSelection(EMPTY_SELECTION);
          }
        }}
        onScroll={(e) => {
          const top = (e.currentTarget as HTMLDivElement).scrollTop;
          scrollTopRef.current = top;
          isScrollingRef.current = true;

          // Monotonically shrink any active bottom scroll-floor cushion as the user scrolls up
          // (zero visual jump, steady-state cleanup once content naturally covers viewport).
          if (tailFloorRef.current > 0) {
            const nextFloor = ratchetScrollFloor(
              tailFloorRef.current,
              virtualIndexRef.current.totalHeight,
              top,
              viewportHRef.current,
              metricsRef.current.trackRowPx,
            );
            if (nextFloor !== tailFloorRef.current) {
              tailFloorRef.current = nextFloor;
              if (canvasRef.current) {
                canvasRef.current.style.height = `${Math.max(virtualIndexRef.current.totalHeight, nextFloor)}px`;
              }
            }
          }

          // Browser scroll events are already frame-coalesced; update the quantized window
          // immediately so crossing a quantum boundary paints on the SAME frame (no 1-frame lag),
          // while scrolling inside the 8-row overscan buffer is a pure O(log N) no-op.
          updateQuantizedWindow(top);

          if (scrollIdleTimerRef.current !== null) clearTimeout(scrollIdleTimerRef.current);
          if (onlineScrollIdleTimerRef.current !== null) {
            clearTimeout(onlineScrollIdleTimerRef.current);
          }
          scrollIdleTimerRef.current = setTimeout(() => {
            scrollIdleTimerRef.current = null;
            isScrollingRef.current = false;
            // Stage 1 settle (48ms): dispatch fast local host reads & cached online-album hits
            // while holding off external HTTP searches until the viewport dwells (260ms).
            if (showCoverArtRef.current && bridge.syncArtworkViewport) {
              const { visible, overscan } = collectViewportArtworkPaths();
              if (visible.length > 0 || overscan.length > 0) {
                void bridge.syncArtworkViewport(visible, overscan, ARTWORK_THUMB_BUCKET, {
                  deferHostFetch: false,
                  deferOnlineFetch: onlineScrollIdleTimerRef.current !== null,
                });
              }
            }
          }, 48);
          onlineScrollIdleTimerRef.current = setTimeout(() => {
            onlineScrollIdleTimerRef.current = null;
            // Stage 2 dwell settle (260ms): viewport is genuinely stationary -> allow bounded
            // focus-ordered online fallback lookups for visible locally-missing albums.
            if (showCoverArtRef.current && bridge.syncArtworkViewport && !isScrollingRef.current) {
              const { visible, overscan } = collectViewportArtworkPaths();
              if (visible.length > 0 || overscan.length > 0) {
                void bridge.syncArtworkViewport(visible, overscan, ARTWORK_THUMB_BUCKET, {
                  deferHostFetch: false,
                  deferOnlineFetch: false,
                });
              }
            }
          }, 260);

          const expectedProgrammatic = programmaticScrollTargetRef.current;
          if (expectedProgrammatic !== null) {
            if (expectedProgrammatic.kind === 'instant') {
              if (Math.abs(top - expectedProgrammatic.targetTop) <= 2) {
                programmaticScrollTargetRef.current = null;
                return;
              }
              programmaticScrollTargetRef.current = null;
            } else {
              if (Math.abs(top - expectedProgrammatic.targetTop) <= 2) {
                programmaticScrollTargetRef.current = null;
                return;
              }
              const movingToward =
                expectedProgrammatic.targetTop >= expectedProgrammatic.prevTop
                  ? top >= expectedProgrammatic.prevTop - 1 &&
                    top <= expectedProgrammatic.targetTop + 2
                  : top <= expectedProgrammatic.prevTop + 1 &&
                    top >= expectedProgrammatic.targetTop - 2;
              if (movingToward && performance.now() - expectedProgrammatic.startedAt < 1500) {
                expectedProgrammatic.prevTop = top;
                return;
              }
              programmaticScrollTargetRef.current = null;
            }
          }

          if (
            viewPosRef.current.phase === 'ready' &&
            viewPosRef.current.activePlaylistKey === playlistKey &&
            viewPosRef.current.pendingRestore === null
          ) {
            losslessOriginRef.current = null;
            const anchor = captureViewportAnchor(
              displayRowsRef.current,
              virtualIndexRef.current,
              metricsRef.current,
              top,
              {
                viewportHeight: viewportHRef.current,
                focusedDisplayIndex: focusedDisplayIdxRef.current,
              },
            );
            viewPosRef.current = recordUserScroll(viewPosRef.current, anchor);
            if (getActiveOverlayStack(viewPosRef.current).length === 0) {
              scheduleScrollPersist();
            }
          }
        }}
      >
        {displayRows.length === 0 ? (
          <div key="empty-state" className="sf-empty-state">
            <p>{t('playlist.empty')}</p>
          </div>
        ) : (
          <div
            key="virtual-canvas"
            ref={canvasRef}
            className="sf-virtual-canvas"
            style={{ height: `${canvasHeightPx}px` }}
          >
            {pooledGroups.map(({ slot, absIndex, row }) => {
              const isSelected =
                row.collapsed &&
                row.trackIndices.length > 0 &&
                row.trackIndices.every((idx) => selection.selected.has(idx));
              const isFocused = row.collapsed && focusedGroupKey === row.key;
              return (
                <AlbumGroupRowView
                  key={`gs-${slot}`}
                  bridge={bridge}
                  row={row}
                  topPx={virtualIndex.offsets[absIndex] ?? 0}
                  showCoverArt={settings.showCoverArt}
                  showReleaseInfo={settings.showReleaseInfo}
                  isSelected={isSelected}
                  isFocused={isFocused}
                  onHeaderClick={handleGroupHeaderClick}
                  onHeaderContextMenu={handleGroupHeaderContextMenu}
                  onToggleGroup={toggleGroup}
                />
              );
            })}

            {pooledDiscs.map(({ slot, absIndex, row }) => (
              <DiscDividerRowView
                key={`ds-${slot}`}
                row={row}
                topPx={virtualIndex.offsets[absIndex] ?? 0}
              />
            ))}

            {pooledTracks.map(({ slot, absIndex, row }) => {
              const track = row.track;
              const isCurrent =
                playingPlaylistId === playlistId && playingTrackIndex === track.playlistIndex;
              const isSelected = selection.selected.has(track.playlistIndex);
              const isFocused = focusedPlaylistIndex === track.playlistIndex;
              const isDragging = Boolean(dragState?.active && dragState.indicesSet.has(track.playlistIndex));

              return (
                <TrackRowView
                  key={`ts-${slot}`}
                  track={track}
                  stripeAlt={row.stripeIndex % 2 === 1}
                  topPx={virtualIndex.offsets[absIndex] ?? 0}
                  isCurrent={isCurrent}
                  isPlayingAudio={isCurrent && isPlayingAudio}
                  isSelected={isSelected}
                  isFocused={isFocused}
                  isDragging={isDragging}
                  canReorder={canReorder}
                  reorderDisabledReason={reorderDisabledReason}
                  showRating={settings.showRating}
                  showPlayCount={settings.showPlayCount}
                  onRowClick={handleRowClick}
                  onRowContextMenu={handleRowContextMenu}
                  onPlayTrack={handlePlayTrack}
                  onAddToQueueSingle={handleAddToQueueSingle}
                  onRateTrack={onRateTrack}
                  onStartHandleDrag={startHandleDrag}
                />
              );
            })}

            {dragState?.active && dragState.markerTopPx !== null && (
              <div
                className="sf-drop-marker"
                data-testid="reorder-drop-marker"
                style={{ transform: `translateY(${dragState.markerTopPx}px)` }}
                aria-hidden="true"
              />
            )}
          </div>
        )}
      </div>
      </div>

      {dragState?.active && (
        <div
          className="sf-drag-pill"
          style={{
            transform: `translate(${Math.round(dragState.pointerClientX + 14)}px, ${Math.round(dragState.pointerClientY - 14)}px)`,
          }}
          aria-hidden="true"
        >
          {plural(dragState.indices.length, 'playlist.dragPillOne', 'playlist.dragPillOther')}
        </div>
      )}
    </main>
  );
}

export const PlaylistView = memo(PlaylistViewInner);
