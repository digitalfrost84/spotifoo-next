import type { DisplayRow, LayoutMetrics } from './types';

export interface VirtualIndex {
  /** Prefix sums of row top positions; length === rows.length + 1. */
  offsets: Float64Array;
  totalHeight: number;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number; // exclusive
  totalHeight: number;
}

export function rowHeightFor(row: DisplayRow, metrics: LayoutMetrics): number {
  if (row.kind === 'group') return metrics.groupHeaderPx;
  if (row.kind === 'disc') return metrics.discDividerPx;
  return metrics.trackRowPx;
}

const virtualIndexCache = new WeakMap<
  readonly DisplayRow[],
  { trackRowPx: number; groupHeaderPx: number; discDividerPx: number; index: VirtualIndex }
>();

export function buildVirtualIndex(
  rows: readonly DisplayRow[],
  metrics: LayoutMetrics,
): VirtualIndex {
  const cached = virtualIndexCache.get(rows);
  if (
    cached &&
    cached.trackRowPx === metrics.trackRowPx &&
    cached.groupHeaderPx === metrics.groupHeaderPx &&
    cached.discDividerPx === metrics.discDividerPx
  ) {
    return cached.index;
  }

  const offsets = new Float64Array(rows.length + 1);
  let y = 0;
  const trackH = metrics.trackRowPx;
  const groupH = metrics.groupHeaderPx;
  const discH = metrics.discDividerPx;
  for (let i = 0; i < rows.length; i++) {
    offsets[i] = y;
    const kind = rows[i]!.kind;
    y += kind === 'group' ? groupH : kind === 'disc' ? discH : trackH;
  }
  offsets[rows.length] = y;
  const index: VirtualIndex = { offsets, totalHeight: y };
  virtualIndexCache.set(rows, {
    trackRowPx: trackH,
    groupHeaderPx: groupH,
    discDividerPx: discH,
    index,
  });
  return index;
}

/**
 * Quantizes `[startIndex, endIndex)` outward to multiples of `quantum` so small
 * scroll increments inside the overscan buffer reuse the exact same virtual
 * window without triggering a Preact re-render on every wheel/scroll tick.
 */
export function quantizeVirtualWindow(
  raw: VirtualWindow,
  totalCount: number,
  quantum = 8,
): VirtualWindow {
  if (totalCount <= 0 || raw.endIndex <= raw.startIndex) return raw;
  const q = Math.max(1, Math.floor(quantum));
  const startIndex = Math.max(0, Math.floor(raw.startIndex / q) * q);
  const endIndex = Math.min(totalCount, Math.ceil(raw.endIndex / q) * q);
  return {
    startIndex,
    endIndex,
    totalHeight: raw.totalHeight,
  };
}

/**
 * Binary-searches the prefix-sum array to find the first row whose bottom > scrollTop.
 * Runs in O(log N) so 100,000-track playlists scroll at constant frame cost.
 */
export function computeVirtualWindow(
  index: VirtualIndex,
  scrollTop: number,
  viewportHeight: number,
  overscan = 6,
): VirtualWindow {
  const count = index.offsets.length - 1;
  if (count <= 0) {
    return { startIndex: 0, endIndex: 0, totalHeight: 0 };
  }

  const clampedTop = Math.max(0, scrollTop);
  const clampedViewport = Math.max(0, viewportHeight);
  const viewBottom = clampedTop + clampedViewport;

  // Find smallest i where offsets[i + 1] > clampedTop
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (index.offsets[mid + 1]! <= clampedTop) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const firstVisible = lo;

  // Find smallest j >= firstVisible where offsets[j] >= viewBottom
  let loEnd = firstVisible;
  let hiEnd = count;
  while (loEnd < hiEnd) {
    const mid = (loEnd + hiEnd) >>> 1;
    if (index.offsets[mid]! < viewBottom) {
      loEnd = mid + 1;
    } else {
      hiEnd = mid;
    }
  }
  const lastVisibleExclusive = Math.min(count, Math.max(firstVisible + 1, loEnd));

  const safeOverscan = Math.max(0, Math.floor(overscan));
  const startIndex = Math.max(0, firstVisible - safeOverscan);
  const endIndex = Math.min(count, lastVisibleExclusive + safeOverscan);

  return {
    startIndex,
    endIndex,
    totalHeight: index.totalHeight,
  };
}

/**
 * Computes the minimal scrollTop needed so a row at `[rowTop, rowTop + rowHeight]`
 * is fully visible inside `[currentScrollTop, currentScrollTop + viewportHeight]`.
 * Returns `null` if the row is already fully visible.
 */
export function computeScrollTopForRow(
  rowTop: number,
  rowHeight: number,
  currentScrollTop: number,
  viewportHeight: number,
): number | null {
  const safeTop = Math.max(0, rowTop);
  const safeHeight = Math.max(0, rowHeight);
  const safeScroll = Math.max(0, currentScrollTop);
  const safeViewport = Math.max(0, viewportHeight);

  if (safeViewport <= 0) {
    return safeTop !== safeScroll ? safeTop : null;
  }
  if (safeTop < safeScroll) {
    return safeTop;
  }
  const rowBottom = safeTop + safeHeight;
  const viewBottom = safeScroll + safeViewport;
  if (rowBottom > viewBottom) {
    return Math.max(0, rowBottom - safeViewport);
  }
  return null;
}
