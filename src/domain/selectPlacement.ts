export interface SelectRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SelectPopupPlacement {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly maxHeight: number;
  readonly placement: 'bottom' | 'top';
  readonly scrollable: boolean;
}

export const SELECT_VIEWPORT_MARGIN_PX = 8;
export const SELECT_TRIGGER_GAP_PX = 4;
const SELECT_MIN_MENU_HEIGHT_PX = 96;
export const SELECT_CLASSIC_SCROLLBAR_RESERVE_PX = 18;

/**
 * Pure, deterministic viewport-clamped placement with automatic upward flip
 * and explicit `scrollable` gating.
 *
 * `naturalBorderBoxWidth` and `naturalBorderBoxHeight` are the full border-box
 * intrinsic dimensions (including borders and padding).
 *
 * Guarantees for every viewport `>= 640x520` and trigger inside the viewport:
 *  - `8 <= left` and `left + width <= viewportWidth - 8`
 *  - When `scrollable === false`, all options fit naturally without clamping
 *    (`top >= 8` and `top + naturalBorderBoxHeight <= viewportHeight - 8`), so
 *    the caller keeps `overflow-y: hidden` and `max-height: none` (zero spurious
 *    1-2 px border-box or fractional-DPI scrollbars).
 *  - When `scrollable === true`, `width` reserves `+18 px` for classic non-overlay
 *    Windows scrollbars so option labels do not truncate when scrolling activates.
 *  - Zero overlap with the trigger button (`top >= triggerBottom + 4` or `top + maxHeight <= triggerTop - 4`).
 */
export function computeSelectPopupPlacement(
  viewportWidth: number,
  viewportHeight: number,
  trigger: SelectRect,
  naturalBorderBoxWidth: number,
  naturalBorderBoxHeight: number,
  containerRightEdge?: number,
): SelectPopupPlacement {
  const vw = Math.max(320, Math.floor(viewportWidth));
  const vh = Math.max(240, Math.floor(viewportHeight));
  const trigL = Math.round(trigger.left);
  const trigW = Math.max(40, Math.ceil(trigger.width));
  const trigTopFloor = Math.floor(trigger.top);
  const trigBottomCeil = Math.ceil(trigger.top + trigger.height);
  const trigRight = Math.round(trigger.left + trigger.width);

  const natW = Math.max(trigW, Math.ceil(naturalBorderBoxWidth || trigW));
  const natH = Math.max(32, Math.ceil(naturalBorderBoxHeight || 180));

  const spaceBelow = vh - trigBottomCeil - SELECT_TRIGGER_GAP_PX - SELECT_VIEWPORT_MARGIN_PX;
  const spaceAbove = trigTopFloor - SELECT_TRIGGER_GAP_PX - SELECT_VIEWPORT_MARGIN_PX;

  const placeBottom =
    spaceBelow >= SELECT_MIN_MENU_HEIGHT_PX && (spaceBelow >= natH || spaceBelow >= spaceAbove);

  let placement: 'bottom' | 'top';
  let maxHeight: number;
  let top: number;
  let scrollable: boolean;

  if (placeBottom) {
    placement = 'bottom';
    scrollable = natH > spaceBelow;
    maxHeight = Math.max(32, Math.min(natH, spaceBelow));
    top = Math.max(
      SELECT_VIEWPORT_MARGIN_PX,
      Math.min(trigBottomCeil + SELECT_TRIGGER_GAP_PX, vh - SELECT_VIEWPORT_MARGIN_PX - maxHeight),
    );
  } else if (spaceAbove >= 32) {
    placement = 'top';
    scrollable = natH > spaceAbove;
    maxHeight = Math.max(32, Math.min(natH, spaceAbove));
    top = Math.max(
      SELECT_VIEWPORT_MARGIN_PX,
      trigTopFloor - SELECT_TRIGGER_GAP_PX - maxHeight,
    );
  } else {
    const availViewportH = Math.max(32, vh - 2 * SELECT_VIEWPORT_MARGIN_PX);
    placement = 'bottom';
    scrollable = natH > availViewportH;
    maxHeight = Math.min(natH, availViewportH);
    top = Math.max(
      SELECT_VIEWPORT_MARGIN_PX,
      vh - SELECT_VIEWPORT_MARGIN_PX - maxHeight,
    );
  }

  const maxAvailW = Math.max(120, vw - 2 * SELECT_VIEWPORT_MARGIN_PX);
  const desiredW = scrollable ? natW + SELECT_CLASSIC_SCROLLBAR_RESERVE_PX : natW;
  const width = Math.min(maxAvailW, Math.max(trigW, desiredW));

  const preferredRight =
    containerRightEdge !== undefined && Number.isFinite(containerRightEdge)
      ? Math.min(
          vw - SELECT_VIEWPORT_MARGIN_PX,
          Math.max(trigRight, Math.floor(containerRightEdge)),
        )
      : vw - SELECT_VIEWPORT_MARGIN_PX;

  const alignedLeft = trigL + width > preferredRight ? preferredRight - width : trigL;
  const left = Math.max(
    SELECT_VIEWPORT_MARGIN_PX,
    Math.min(alignedLeft, vw - SELECT_VIEWPORT_MARGIN_PX - width),
  );

  return { left, top, width, maxHeight, placement, scrollable };
}

/**
 * Case-insensitive W3C APG type-ahead matcher for select options.
 * - Multi-char prefix queries search starting from `currentIndex` (inclusive when prefix grows).
 * - Repeated single-character presses (e.g. `'e'`, `'e'`) cycle through matching options after `currentIndex`.
 */
export function findNextSelectTypeAheadIndex(
  labels: readonly string[],
  currentIndex: number,
  query: string,
  cycleFromNext: boolean,
): number {
  const clean = query.trim().toLowerCase();
  if (!clean || labels.length === 0) return -1;
  const n = labels.length;
  const base = currentIndex >= 0 && currentIndex < n ? currentIndex : 0;
  const start = cycleFromNext ? (base + 1) % n : base;

  for (let offset = 0; offset < n; offset++) {
    const idx = (start + offset) % n;
    const label = (labels[idx] ?? '').trim().toLowerCase();
    if (label.startsWith(clean)) return idx;
  }
  return -1;
}
