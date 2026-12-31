import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  computeReorderPermutation,
  getSortedSelectedIndices,
  selectNavItemAt,
  type NavigableRowItem,
  type SelectionState,
} from '../domain/playlistOps';
import type { DisplayRow, LayoutMetrics, Track } from '../domain/types';
import { rowHeightFor, type VirtualIndex } from '../domain/virtualList';
import { startPointerDragSession, useActiveDragSessionRef } from './pointerDragSession';

export interface ActiveDragState {
  pointerId: number;
  captureElement: HTMLElement | null;
  dragContextKey: string;
  dragTotalTracks: number;
  indices: number[];
  indicesSet: ReadonlySet<number>;
  startY: number;
  active: boolean;
  insertBeforeIndex: number | null;
  markerTopPx: number | null;
  pointerClientX: number;
  pointerClientY: number;
}

interface UseTrackDragReorderOptions {
  scrollerRef: { current: HTMLDivElement | null };
  scrollTopRef: { current: number };
  pendingReorderSelectionRef: { current: number[] | null };
  isDraggingActiveRef: { current: boolean };
  dragContextKey: string;
  displayRows: readonly DisplayRow[];
  virtualIndex: VirtualIndex;
  totalTracksCount: number;
  metrics: LayoutMetrics;
  canReorderRef: { current: boolean };
  selectionRef: { current: SelectionState };
  totalTracksCountRef: { current: number };
  navItemsRef: { current: readonly NavigableRowItem[] };
  playlistIndexToNavPosRef: { current: ReadonlyMap<number, number> };
  markUserCursorChange: () => void;
  setSelection: (next: SelectionState) => void;
  onReorderTracks: (order: number[]) => Promise<{ ok: boolean }> | void;
  updateQuantizedWindow: (top: number) => void;
}

export function useTrackDragReorder({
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
}: UseTrackDragReorderOptions) {
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const dragContextKeyRef = useRef(dragContextKey);
  dragContextKeyRef.current = dragContextKey;
  const sessionRef = useActiveDragSessionRef();

  // Compute drop target from pointer clientY using O(log N) lookup in virtualIndex
  const resolveDropTarget = useCallback(
    (clientY: number, draggedIndices: readonly number[]) => {
      const scroller = scrollerRef.current;
      if (!scroller || displayRows.length === 0) {
        return { insertBeforeIndex: null, markerTopPx: null };
      }

      const rect = scroller.getBoundingClientRect();
      const yInContent = Math.max(
        0,
        Math.min(virtualIndex.totalHeight, clientY - rect.top + scroller.scrollTop),
      );

      let insertBeforeIndex: number;
      let markerTopPx: number;

      if (yInContent >= virtualIndex.totalHeight - 1) {
        insertBeforeIndex = totalTracksCount;
        markerTopPx = Math.max(0, virtualIndex.totalHeight - 2);
      } else {
        // Binary search row containing yInContent
        const count = displayRows.length;
        let lo = 0;
        let hi = count - 1;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (virtualIndex.offsets[mid + 1]! <= yInContent) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        const row = displayRows[lo]!;
        const rowTop = virtualIndex.offsets[lo] ?? 0;
        const rowH = rowHeightFor(row, metrics);

        if (row.kind === 'track') {
          const midY = rowTop + rowH / 2;
          if (yInContent < midY) {
            insertBeforeIndex = row.track.playlistIndex;
            markerTopPx = rowTop;
          } else {
            insertBeforeIndex = row.track.playlistIndex + 1;
            markerTopPx = rowTop + rowH;
          }
        } else if (row.kind === 'group') {
          // Pointer is over an album group header (expanded or collapsed): marker sits at
          // `rowTop` (above the group), so target the group's own first track (`trackIndices[0]`)
          // rather than skipping past collapsed albums to the next expanded track row!
          const groupFirstIdx = row.trackIndices[0];
          insertBeforeIndex = groupFirstIdx !== undefined ? groupFirstIdx : totalTracksCount;
          markerTopPx = rowTop;
        } else {
          // Disc divider row -> find the next track or group header after it
          let nextTrackIdx: number | null = null;
          for (let k = lo + 1; k < count; k++) {
            const candidate = displayRows[k]!;
            if (candidate.kind === 'track') {
              nextTrackIdx = candidate.track.playlistIndex;
              break;
            }
            if (candidate.kind === 'group' && candidate.trackIndices[0] !== undefined) {
              nextTrackIdx = candidate.trackIndices[0];
              break;
            }
          }
          insertBeforeIndex = nextTrackIdx ?? totalTracksCount;
          markerTopPx = rowTop;
        }
      }

      // Skip no-op drops
      const plan = computeReorderPermutation(totalTracksCount, draggedIndices, insertBeforeIndex);
      if (!plan.changed) {
        return { insertBeforeIndex: null, markerTopPx: null };
      }

      return { insertBeforeIndex, markerTopPx };
    },
    [scrollerRef, displayRows, virtualIndex.offsets, virtualIndex.totalHeight, totalTracksCount, metrics],
  );

  // Pointer drag lifecycle cleanup
  const finishDrag = useCallback(
    (commit: boolean) => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      document.documentElement.classList.remove('sf-is-reordering');

      const current = dragRef.current;
      dragRef.current = null;
      isDraggingActiveRef.current = false;
      setDragState(null);

      if (
        commit &&
        current &&
        current.active &&
        current.insertBeforeIndex !== null &&
        canReorderRef.current &&
        current.dragContextKey === dragContextKeyRef.current &&
        current.dragTotalTracks === totalTracksCountRef.current
      ) {
        const plan = computeReorderPermutation(
          totalTracksCount,
          current.indices,
          current.insertBeforeIndex,
        );
        if (plan.changed) {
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
        }
      }
    },
    [
      totalTracksCount,
      totalTracksCountRef,
      canReorderRef,
      onReorderTracks,
      pendingReorderSelectionRef,
      isDraggingActiveRef,
    ],
  );

  // Immediately cancel any active drag if the playlist, filter, sort, completeness, or track count changes mid-drag
  useEffect(() => {
    if (dragRef.current && dragRef.current.dragContextKey !== dragContextKey) {
      sessionRef.current?.cancel();
      if (dragRef.current) {
        finishDrag(false);
      }
    }
  }, [dragContextKey, finishDrag, sessionRef]);

  // Attach shared pointer-drag session (pointerId, blur, visibilitychange, e.buttons===0, Escape) & edge RAF
  useEffect(() => {
    const initial = dragRef.current;
    if (!dragState || !initial) return;

    const session = startPointerDragSession({
      pointerId: initial.pointerId,
      captureElement: initial.captureElement,
      rootClass: 'sf-is-reordering',
      activateRootClassImmediately: initial.active,
      onButtonsReleased: 'cancel',
      onMove: (e) => {
        const cur = dragRef.current;
        if (!cur || e.pointerId !== cur.pointerId) return;
        const moved = cur.active || Math.abs(e.clientY - cur.startY) >= 4;
        const target = moved
          ? resolveDropTarget(e.clientY, cur.indices)
          : { insertBeforeIndex: null, markerTopPx: null };

        if (moved) {
          session.activateRootClass();
        }

        const next: ActiveDragState = {
          ...cur,
          active: moved,
          insertBeforeIndex: target.insertBeforeIndex,
          markerTopPx: target.markerTopPx,
          pointerClientX: e.clientX,
          pointerClientY: e.clientY,
        };
        dragRef.current = next;
        isDraggingActiveRef.current = next.active;
        setDragState(next);
      },
      onCommit: () => {
        finishDrag(true);
      },
      onCancel: () => {
        finishDrag(false);
      },
      onFinally: () => {
        if (sessionRef.current === session) {
          sessionRef.current = null;
        }
      },
    });
    sessionRef.current = session;

    // Edge auto-scroll RAF loop while dragging near top/bottom edge
    let lastTs = performance.now();
    const tickScroll = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      const cur = dragRef.current;
      const scroller = scrollerRef.current;
      if (cur && cur.active && scroller) {
        const rect = scroller.getBoundingClientRect();
        const edgeZone = Math.min(48, rect.height / 3);
        let speedPxPerSec = 0;
        if (
          cur.pointerClientY < rect.top + edgeZone &&
          (cur.startY >= rect.top + edgeZone || cur.pointerClientY <= cur.startY)
        ) {
          const depth = Math.min(1.5, (rect.top + edgeZone - cur.pointerClientY) / edgeZone);
          speedPxPerSec = -depth * 420;
        } else if (
          cur.pointerClientY > rect.bottom - edgeZone &&
          (cur.startY <= rect.bottom - edgeZone || cur.pointerClientY >= cur.startY)
        ) {
          const depth = Math.min(1.5, (cur.pointerClientY - (rect.bottom - edgeZone)) / edgeZone);
          speedPxPerSec = depth * 420;
        }

        if (speedPxPerSec !== 0) {
          const nextScroll = Math.max(
            0,
            Math.min(
              scroller.scrollHeight - scroller.clientHeight,
              scroller.scrollTop + speedPxPerSec * dt,
            ),
          );
          if (Math.abs(nextScroll - scroller.scrollTop) >= 0.5) {
            scroller.scrollTop = nextScroll;
            scrollTopRef.current = nextScroll;
            updateQuantizedWindow(nextScroll);
            const target = resolveDropTarget(cur.pointerClientY, cur.indices);
            const updated: ActiveDragState = {
              ...cur,
              insertBeforeIndex: target.insertBeforeIndex,
              markerTopPx: target.markerTopPx,
            };
            dragRef.current = updated;
            setDragState(updated);
          }
        }
      }
      dragRafRef.current = requestAnimationFrame(tickScroll);
    };
    dragRafRef.current = requestAnimationFrame(tickScroll);

    return () => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      if (sessionRef.current === session) {
        sessionRef.current = null;
      }
      // Teardown listeners cleanly without cancelling if effect merely re-bound on deps
      if (session.isActive() && !dragRef.current) {
        session.cancel();
      } else if (session.isActive()) {
        session.cancel();
      }
    };
  }, [Boolean(dragState), finishDrag, resolveDropTarget, updateQuantizedWindow, scrollerRef, scrollTopRef, isDraggingActiveRef, sessionRef]);

  // Safety cleanup on unmount
  useEffect(() => {
    return () => {
      document.documentElement.classList.remove('sf-is-reordering');
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
    };
  }, []);

  const startHandleDrag = useCallback(
    (e: PointerEvent, track: Track) => {
      if (!canReorderRef.current || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      // Cancel any residual previous session cleanly before starting a new drag
      sessionRef.current?.cancel();

      const curSel = selectionRef.current;
      const total = totalTracksCountRef.current;
      let indices: number[];
      if (curSel.selected.has(track.playlistIndex)) {
        indices = getSortedSelectedIndices(curSel.selected, total);
      } else {
        const pos = playlistIndexToNavPosRef.current.get(track.playlistIndex);
        if (pos !== undefined) {
          markUserCursorChange();
          setSelection(selectNavItemAt(navItemsRef.current, pos));
        }
        indices = [track.playlistIndex];
      }

      const next: ActiveDragState = {
        pointerId: e.pointerId,
        captureElement: e.currentTarget instanceof HTMLElement ? e.currentTarget : null,
        dragContextKey: dragContextKeyRef.current,
        dragTotalTracks: total,
        indices,
        indicesSet: new Set(indices),
        startY: e.clientY,
        active: false,
        insertBeforeIndex: null,
        markerTopPx: null,
        pointerClientX: e.clientX,
        pointerClientY: e.clientY,
      };
      dragRef.current = next;
      isDraggingActiveRef.current = false;
      setDragState(next);
    },
    [
      canReorderRef,
      selectionRef,
      totalTracksCountRef,
      playlistIndexToNavPosRef,
      navItemsRef,
      markUserCursorChange,
      setSelection,
      isDraggingActiveRef,
      sessionRef,
    ],
  );

  return {
    dragState,
    startHandleDrag,
  };
}
