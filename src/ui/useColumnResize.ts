import { useCallback, useMemo, useState } from 'preact/hooks';
import {
  COLUMN_WIDTH_BOUNDS,
  RESIZABLE_COLUMNS,
  clampColumnEm,
  computeAutoFitEm,
  hasCustomColumnWidths,
  sampleTracksForAutoFit,
  type ColumnWidthsEm,
  type ResizableColumn,
} from '../domain/columnWidths';
import { formatBitrate, formatTime } from '../domain/format';
import type { Track } from '../domain/types';
import { useI18n } from './I18nContext';
import { startPointerDragSession, useActiveDragSessionRef } from './pointerDragSession';

interface UseColumnResizeOptions {
  scrollerRef: { current: HTMLDivElement | null };
  colHeadRef: { current: HTMLDivElement | null };
  rootFontPx: number;
  tracks: readonly Track[];
  columnWidthsEm: ColumnWidthsEm;
  showPlayCount: boolean;
  onUpdateColumnWidths: (widths: ColumnWidthsEm) => void;
}

export function useColumnResize({
  scrollerRef,
  colHeadRef,
  rootFontPx,
  tracks,
  columnWidthsEm,
  showPlayCount,
  onUpdateColumnWidths,
}: UseColumnResizeOptions) {
  const { t, formatNumber } = useI18n();
  const [liveColumnWidths, setLiveColumnWidths] = useState<ColumnWidthsEm | null>(null);
  const [draggingCol, setDraggingCol] = useState<ResizableColumn | null>(null);
  const dragSessionRef = useActiveDragSessionRef();

  const effectiveColumnWidths = liveColumnWidths ?? columnWidthsEm;
  const hasCustomCols = hasCustomColumnWidths(effectiveColumnWidths);

  const measureAutoFitColumn = useCallback(
    (col: ResizableColumn): number => {
      const rootPx = rootFontPx || 12;
      const scrollerEl = scrollerRef.current;
      const cs = scrollerEl ? getComputedStyle(scrollerEl) : null;
      const fontFamily = cs?.fontFamily || 'sans-serif';
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const fontSizePx = col === 'codec' ? rootPx * 0.85 : rootPx;
      if (ctx) {
        ctx.font = `500 ${fontSizePx}px ${fontFamily}`;
      }
      const measure = (text: string): number =>
        ctx ? ctx.measureText(text).width : text.length * fontSizePx * 0.6;

      const headerLabel =
        col === 'artist'
          ? t('playlist.colArtist')
          : col === 'plays'
            ? t('playlist.colPlays')
            : col === 'codec'
              ? t('playlist.colCodec')
              : t('playlist.colDuration');
      let maxPx = measure(headerLabel.toUpperCase()) + 14;
      const sampled = sampleTracksForAutoFit(tracks, 250);
      for (let i = 0; i < sampled.length; i++) {
        const tr = sampled[i]!;
        let text = '';
        if (col === 'artist') text = tr.artist || '';
        else if (col === 'plays') text = tr.playCount > 0 ? formatNumber(tr.playCount) : '·';
        else if (col === 'codec') text = formatBitrate(tr.codec, tr.bitrate);
        else text = formatTime(tr.duration);
        const w = measure(text);
        if (w > maxPx) maxPx = w;
      }
      return computeAutoFitEm(col, maxPx, rootPx);
    },
    [scrollerRef, rootFontPx, tracks, t, formatNumber],
  );

  const handleAutoFitColumn = useCallback(
    (col: ResizableColumn) => {
      const nextEm = measureAutoFitColumn(col);
      onUpdateColumnWidths({ ...columnWidthsEm, [col]: nextEm });
    },
    [measureAutoFitColumn, onUpdateColumnWidths, columnWidthsEm],
  );

  const handleAutoFitAllColumns = useCallback(() => {
    const next: ColumnWidthsEm = { ...columnWidthsEm };
    for (const col of RESIZABLE_COLUMNS) {
      if (col === 'plays' && !showPlayCount) continue;
      next[col] = measureAutoFitColumn(col);
    }
    onUpdateColumnWidths(next);
  }, [measureAutoFitColumn, onUpdateColumnWidths, columnWidthsEm, showPlayCount]);

  const handleResetColumnWidths = useCallback(() => {
    setLiveColumnWidths(null);
    onUpdateColumnWidths({});
  }, [onUpdateColumnWidths]);

  const startColResize = useCallback(
    (event: PointerEvent, col: ResizableColumn, dir: 1 | -1) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const rootPx = rootFontPx || 12;
      const colSelector =
        col === 'artist'
          ? '.sf-col-head-cell.sf-col-artist'
          : col === 'plays'
            ? '.sf-col-head-cell.sf-col-plays'
            : col === 'codec'
              ? '.sf-col-head-cell.sf-col-codec'
              : '.sf-col-head-cell.sf-col-dur';
      const cellEl = colHeadRef.current?.querySelector<HTMLElement>(colSelector);
      const startWidthPx = cellEl
        ? cellEl.getBoundingClientRect().width
        : (columnWidthsEm[col] ?? COLUMN_WIDTH_BOUNDS[col].defaultEm) * rootPx;
      const startX = event.clientX;
      const baseWidths = { ...columnWidthsEm };
      let latestWidths = baseWidths;
      let moved = false;

      dragSessionRef.current?.cancel();
      const session = startPointerDragSession({
        pointerId: event.pointerId,
        captureElement: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
        rootClass: 'sf-is-resizing-col',
        onButtonsReleased: 'cancel',
        onMove: (ev) => {
          const dx = ev.clientX - startX;
          if (!moved && Math.abs(dx) < 3) return;
          if (!moved) {
            moved = true;
            session.activateRootClass();
            setDraggingCol(col);
          }
          const nextEm = clampColumnEm(col, (startWidthPx + dx * dir) / rootPx);
          latestWidths = { ...baseWidths, [col]: nextEm };
          setLiveColumnWidths(latestWidths);
        },
        onCommit: () => {
          setDraggingCol(null);
          setLiveColumnWidths(null);
          if (moved) {
            onUpdateColumnWidths(latestWidths);
          }
        },
        onCancel: () => {
          setDraggingCol(null);
          setLiveColumnWidths(null);
        },
        onFinally: () => {
          if (dragSessionRef.current === session) {
            dragSessionRef.current = null;
          }
        },
      });
      dragSessionRef.current = session;
    },
    [colHeadRef, rootFontPx, columnWidthsEm, onUpdateColumnWidths, dragSessionRef],
  );

  const mainColumnStyle = useMemo(() => {
    const style: Record<string, string> = {};
    if (typeof effectiveColumnWidths.artist === 'number') {
      style['--col-artist-flex'] = `0 0 calc(var(--root-font-px) * ${effectiveColumnWidths.artist})`;
    }
    if (typeof effectiveColumnWidths.plays === 'number') {
      style['--col-plays-em'] = String(effectiveColumnWidths.plays);
    }
    if (typeof effectiveColumnWidths.codec === 'number') {
      style['--col-codec-em'] = String(effectiveColumnWidths.codec);
    }
    if (typeof effectiveColumnWidths.duration === 'number') {
      style['--col-dur-em'] = String(effectiveColumnWidths.duration);
    }
    return style;
  }, [effectiveColumnWidths]);

  return {
    draggingCol,
    hasCustomCols,
    mainColumnStyle,
    handleAutoFitColumn,
    handleAutoFitAllColumns,
    handleResetColumnWidths,
    startColResize,
  };
}
