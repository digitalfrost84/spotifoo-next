import type { DensityMode, LayoutMetrics } from './types';

export const UI_SCALE_MIN = 0.75;
export const UI_SCALE_MAX = 4.00;
export const UI_SCALE_STEP = 0.05;

export const FONT_SCALE_MIN = 0.80;
export const FONT_SCALE_MAX = 2.00;
export const FONT_SCALE_STEP = 0.05;

/**
 * Constant, scale-independent minimum native window size (CSS px == DIPs),
 * enforced once on startup via `fb.ui.setMinSize` in standalone mode.
 *
 * Intentionally invariant across `uiScale`, `fontScale`, `density`, and sidebar
 * width so adjusting display scale never resizes or moves the OS window under
 * the user's pointer. Fits 13" 1080p laptops at 150% DPI (including 50/50 split)
 * and 4K TVs at 300% DPI (1280x672 work area).
 */
export const WINDOW_MIN_WIDTH_PX = 640;
export const WINDOW_MIN_HEIGHT_PX = 520;

const DENSITY_ROW_MULT: Record<DensityMode, number> = {
  compact: 1.0,
  normal: 1.17,
  comfortable: 1.38,
};

/** Round to 2 decimal places after clamping so slider / shortcut drift never accumulates. */
export function clampScale(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 1.0;
  const clamped = Math.min(max, Math.max(min, value));
  return Math.round(clamped * 100) / 100;
}

export function stepScale(current: number, delta: number, min: number, max: number): number {
  return clampScale(current + delta, min, max);
}

/**
 * Pure, deterministic layout metric computation across desktop, laptop, and
 * living-room TV viewing distances (`uiScale` 75%..400%, `fontScale` 80%..200%).
 *
 * Calibrated at 100% × 100% (`12 CSS px`) for desktop monitors using DIN 1450:2013
 * & ISO 9241-303 visual angles. Content typography (`rootFontPx`), row heights,
 * and album headers scale monotonically across the full 9..96 px range, while
 * peripheral chrome (`chromeFontPx`, bars, sidebar, hit targets) caps cleanly
 * above ~175% so TopBar, NowPlaying, popovers, and dialogs never overflow a
 * 1280x672 work area at 400% TV scale.
 */
export function computeMetrics(
  rawUiScale: number,
  rawFontScale: number,
  density: DensityMode,
): LayoutMetrics {
  const uiScale = clampScale(rawUiScale, UI_SCALE_MIN, UI_SCALE_MAX);
  const fontScale = clampScale(rawFontScale, FONT_SCALE_MIN, FONT_SCALE_MAX);
  const densityMult = DENSITY_ROW_MULT[density];

  const baseFontPx = 12;
  const rootFontPx = Math.max(9, Math.round(baseFontPx * uiScale * fontScale));
  const chromeFontPx = Math.min(20, rootFontPx);

  const minRowForFont = Math.ceil(rootFontPx * 1.65) + 3;
  const targetRow = Math.round(24 * uiScale * densityMult);
  const trackRowPx = Math.max(24, minRowForFont, targetRow);

  const coverPx = Math.min(88, Math.max(34, Math.round(42 * uiScale)));
  const minGroupForText = Math.ceil(rootFontPx * 3.1) + 12;
  const groupHeaderPx = Math.max(coverPx + 12, minGroupForText);
  const discDividerPx = Math.max(24, Math.ceil(rootFontPx * 1.65) + 4, Math.round(26 * uiScale));

  const sidebarPx = Math.min(380, Math.max(170, Math.round(210 * uiScale)));
  const topBarPx = Math.min(80, Math.max(36, Math.round(40 * uiScale), chromeFontPx + 24));
  const bottomBarPx = Math.min(120, Math.max(62, Math.round(70 * uiScale), coverPx + 24));
  const minTargetPx = Math.min(48, Math.max(24, Math.round(26 * uiScale)));

  return {
    uiScale,
    fontScale,
    rootFontPx,
    chromeFontPx,
    trackRowPx,
    groupHeaderPx,
    discDividerPx,
    coverPx,
    sidebarPx,
    topBarPx,
    bottomBarPx,
    minTargetPx,
  };
}

/**
 * Scale-invariant minimum window size (CSS px / DIPs).
 * Returns a constant floor so zooming or dragging the scale sliders never
 * triggers OS window resizing or movement under the user's cursor.
 */
export function computeMinWindowSize(): { widthPx: number; heightPx: number } {
  return {
    widthPx: WINDOW_MIN_WIDTH_PX,
    heightPx: WINDOW_MIN_HEIGHT_PX,
  };
}

export function applyMetricsToRoot(root: HTMLElement, m: LayoutMetrics): void {
  root.style.setProperty('--root-font-px', `${m.rootFontPx}px`);
  root.style.setProperty('--chrome-font-px', `${m.chromeFontPx}px`);
  root.style.setProperty('--track-row-px', `${m.trackRowPx}px`);
  root.style.setProperty('--group-header-px', `${m.groupHeaderPx}px`);
  root.style.setProperty('--disc-divider-px', `${m.discDividerPx}px`);
  root.style.setProperty('--cover-px', `${m.coverPx}px`);
  root.style.setProperty('--sidebar-px', `${m.sidebarPx}px`);
  root.style.setProperty('--top-bar-px', `${m.topBarPx}px`);
  root.style.setProperty('--bottom-bar-px', `${m.bottomBarPx}px`);
  root.style.setProperty('--min-target-px', `${m.minTargetPx}px`);
  root.dataset.scaleTier = m.rootFontPx >= 44 ? 'far' : m.rootFontPx >= 28 ? 'large' : 'standard';
  root.style.fontSize = `${m.chromeFontPx}px`;
}
