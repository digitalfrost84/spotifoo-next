import type { ResolvedColorScheme, ThemePresetId } from './types';

export interface ThemeColors {
  bgDeep: string;
  bgSurface: string;
  bgElevated: string;
  border: string;
  textMuted: string;
  textPrimary: string;
  textStrong: string;
  /** Vibrant UI accent for fills, sliders, stars, borders, play button (>= 3.0:1 WCAG 1.4.11). */
  accent: string;
  /** Accessible accent ink for text labels & artist headings (>= 4.5:1 WCAG 1.4.3). */
  accentText: string;
  /** High-contrast foreground rendered on top of solid `accent` fills (>= 4.5:1). */
  accentContrast: string;
  /** Soft translucent accent tint for active/playing rows and badges. */
  accentSoft: string;
}

export type ChromaProfile = 'achromatic' | 'subtle' | 'balanced' | 'velvet';
export type AccentVibrancy = 'achromatic' | 'soft' | 'balanced' | 'vivid';
export type SurfaceMode = 'standard' | 'oled' | 'aaa';

export interface ThemeRecipe {
  id: ThemePresetId;
  /** Atmospheric hue (0..360° OKLCH) for surfaces & tinted text. */
  baseHue: number;
  /** Signature accent hue (0..360° OKLCH), shared between Dark & Light. */
  accentHue: number;
  /** Atmospheric saturation profile for surfaces & tinted neutrals. */
  chromaProfile: ChromaProfile;
  /** Saturation character of the accent (soft pastel vs. balanced vs. vivid jewel/neon). */
  accentVibrancy: AccentVibrancy;
  /** Surface depth family: standard calibrated velvet, pure OLED black, or WCAG AAA >= 7:1. */
  surfaceMode?: SurfaceMode;
  /** Optional fine-tuning of Dark canvas lightness inside the calibrated velvet band [0.145, 0.190]. */
  darkCanvasL?: number;
  /** Optional fine-tuning of Dark accent lightness [0.58, 0.84] (also calibrates achromatic studio silver). */
  darkAccentL?: number;
  /** Optional fine-tuning of Dark strong heading lightness (e.g. anti-bloom studio monochrome). */
  darkTextStrongL?: number;
  /** Optional fine-tuning of Dark primary text lightness inside the anti-glare contrast band. */
  darkTextPrimaryL?: number;
  /** Optional fine-tuning of Light strong heading lightness (e.g. calibrated studio monochrome). */
  lightTextStrongL?: number;
  /** Optional fine-tuning of Light primary text lightness inside the anti-glare contrast band. */
  lightTextPrimaryL?: number;
  /** Whether the theme ships a paired Light mode. */
  supportsColorMode: boolean;
  /**
   * Explicit warm-paper Light base hue for heritage paper-split classics
   * (e.g. Solarized Parchment, Kanagawa Lotus, Alucard, SpotiFoo Cream).
   * Omitted by default so Light automatically inherits Dark's `baseHue`.
   */
  lightBaseHue?: number;
  /** Optional slight accent hue adjustment in Light mode (strictly bounded <= 18° by harmony contract). */
  lightAccentHue?: number;
  /** Explicit Light chroma profile override only when a warm-paper classic needs distinct paper warmth. */
  lightChromaProfile?: ChromaProfile;
  /** Documented rationale whenever `lightBaseHue` intentionally splits from `baseHue`. */
  paperSplitReason?: string;
}

export interface OklabColor {
  L: number;
  a: number;
  b: number;
  C: number;
  H: number;
}

export interface OklchColor {
  L: number;
  C: number;
  H: number;
}

// ── Exact OKLab / OKLCH <-> sRGB & WCAG 2.1 Color Science ─────────────────────

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const ch = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

export function rgbToOklab(r: number, g: number, b: number): OklabColor {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const b_ = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const C = Math.hypot(a, b_);
  const H = C < 1e-6 ? 0 : ((Math.atan2(b_, a) * 180) / Math.PI + 360) % 360;
  return { L, a, b: b_, C, H };
}

export function rgbToOklch(r: number, g: number, b: number): OklchColor {
  const { L, C, H } = rgbToOklab(r, g, b);
  return { L, C, H };
}

export function hexToOklch(hex: string): OklchColor {
  const [r, g, b] = hexToRgb(hex);
  return rgbToOklch(r, g, b);
}

function oklchToLinearRgb(
  L: number,
  C: number,
  H: number,
): { r: number; g: number; b: number; inGamut: boolean } {
  const rad = (H * Math.PI) / 180;
  const a = C * Math.cos(rad);
  const b_ = C * Math.sin(rad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b_;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b_;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b_;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  const eps = 1e-6;
  const inGamut =
    r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;
  return { r, g, b, inGamut };
}

export function maxInGamutChroma(L: number, H: number): number {
  if (L <= 0.001 || L >= 0.999) return 0;
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    if (oklchToLinearRgb(L, mid, H).inGamut) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function oklchToHex(L: number, C: number, H: number): string {
  const safeL = Math.max(0, Math.min(1, L));
  const safeC = C <= 0 ? 0 : Math.min(C, maxInGamutChroma(safeL, H) * 0.985);
  const { r, g, b } = oklchToLinearRgb(safeL, safeC, H);
  return rgbToHex(linearToSrgb(r), linearToSrgb(g), linearToSrgb(b));
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * APCA-W3 (0.0.98G-4g) perceptual lightness contrast `Lc`.
 * Negative values indicate light text on a dark background (e.g. `-75` for comfortable dark-mode
 * body copy); positive values indicate dark text on a light background. Used alongside WCAG 2.1
 * contrast ratios to bound light-on-dark halation/bloom regardless of canvas elevation.
 */
export function apcaContrast(textHex: string, bgHex: string): number {
  const ySrgb = (hex: string): number => {
    const [r, g, b] = hexToRgb(hex);
    const y = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4;
    return y >= 0.022 ? y : y + (0.022 - y) ** 1.414;
  };
  const yt = ySrgb(textHex);
  const yb = ySrgb(bgHex);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  if (yb > yt) {
    const sapc = (yb ** 0.56 - yt ** 0.57) * 1.14;
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  }
  const sapc = (yb ** 0.65 - yt ** 0.62) * 1.14;
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
}

export function hueDistanceDeg(h1: number, h2: number): number {
  return Math.abs((((h1 - h2) % 360) + 540) % 360 - 180);
}

export function solveLightnessForContrast(
  targetCr: number,
  referenceHex: string,
  chromaAtL: (L: number) => number,
  H: number,
  direction: 'darker' | 'lighter',
  lo: number,
  hi: number,
): number {
  let low = lo;
  let high = hi;
  let best = direction === 'darker' ? lo : hi;
  for (let i = 0; i < 26; i++) {
    const mid = (low + high) * 0.5;
    const candidate = oklchToHex(mid, chromaAtL(mid), H);
    if (contrastRatio(candidate, referenceHex) >= targetCr) {
      best = mid;
      if (direction === 'darker') {
        low = mid;
      } else {
        high = mid;
      }
    } else if (direction === 'darker') {
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
}

// ── Unified Perceptual Grammar Constants ──────────────────────────────────────

interface ChromaSpec {
  darkSurface: number;
  darkTextMuted: number;
  darkTextPrimary: number;
  darkTextStrong: number;
  lightBgDeep: number;
  lightBgSurface: number;
  lightBgElevated: number;
  lightTextMuted: number;
  lightTextPrimary: number;
  lightTextStrong: number;
}

const CHROMA_SPECS: Record<ChromaProfile, ChromaSpec> = {
  achromatic: {
    darkSurface: 0,
    darkTextMuted: 0,
    darkTextPrimary: 0,
    darkTextStrong: 0,
    lightBgDeep: 0,
    lightBgSurface: 0,
    lightBgElevated: 0,
    lightTextMuted: 0,
    lightTextPrimary: 0,
    lightTextStrong: 0,
  },
  subtle: {
    darkSurface: 0.006,
    darkTextMuted: 0.014,
    darkTextPrimary: 0.009,
    darkTextStrong: 0.004,
    lightBgDeep: 0.011,
    lightBgSurface: 0.008,
    lightBgElevated: 0.002,
    lightTextMuted: 0.015,
    lightTextPrimary: 0.010,
    lightTextStrong: 0.006,
  },
  balanced: {
    darkSurface: 0.016,
    darkTextMuted: 0.036,
    darkTextPrimary: 0.024,
    darkTextStrong: 0.011,
    lightBgDeep: 0.020,
    lightBgSurface: 0.015,
    lightBgElevated: 0.004,
    lightTextMuted: 0.028,
    lightTextPrimary: 0.020,
    lightTextStrong: 0.013,
  },
  velvet: {
    darkSurface: 0.030,
    darkTextMuted: 0.068,
    darkTextPrimary: 0.045,
    darkTextStrong: 0.020,
    lightBgDeep: 0.024,
    lightBgSurface: 0.018,
    lightBgElevated: 0.005,
    lightTextMuted: 0.040,
    lightTextPrimary: 0.028,
    lightTextStrong: 0.018,
  },
};

const ACCENT_GAMUT_RATIO: Record<AccentVibrancy, { dark: number; lightUi: number; lightText: number }> = {
  achromatic: { dark: 0, lightUi: 0, lightText: 0 },
  soft: { dark: 0.56, lightUi: 0.72, lightText: 0.72 },
  balanced: { dark: 0.78, lightUi: 0.88, lightText: 0.86 },
  vivid: { dark: 0.90, lightUi: 0.94, lightText: 0.92 },
};

/** Canonical perceptual geometry shared across every theme for cross-theme consistency. */
const THEME_GRAMMAR = {
  dark: {
    defaultCanvasL: 0.175,
    surfaceStepL: 0.033,
    elevatedStepL: 0.077,
    borderStepL: 0.115,
    textStrongL: 0.945,
    textPrimaryL: 0.855,
    textMutedFloorL: 0.675,
    textMutedMinCrOnSurface: 5.2,
    accentMinCrOnSurface: 5.2,
  },
  light: {
    chromeDeepL: 0.934,
    canvasSurfaceL: 0.962,
    controlElevatedL: 0.994,
    borderL: 0.870,
    textStrongL: 0.275,
    textPrimaryL: 0.355,
    textMutedCeilingL: 0.505,
    textMutedMinCrOnChrome: 4.8,
    accentUiMinCrWithWhite: 4.55,
    accentUiMinCrOnCanvas: 3.55,
    accentTextMinCrOnChrome: 4.75,
  },
} as const;

/**
 * Calibrated anti-bloom Dark text lightness overrides shared by the Neutral studio gray-card
 * preset and pure B&W adaptive covers so idle <-> B&W transitions stay calm and glare-free.
 */
export const STUDIO_MONOCHROME_DARK_TEXT = {
  textStrongL: 0.91,
  textPrimaryL: 0.82,
} as const;

/**
 * Bipolar counterpart for Neutral studio gray-card and pure B&W adaptive covers in Light mode:
 * lifts achromatic charcoal out of pitch-black crush so Light monochrome matches Dark calm.
 */
export const STUDIO_MONOCHROME_LIGHT_TEXT = {
  textStrongL: 0.29,
  textPrimaryL: 0.365,
} as const;

export interface TextContrastEnvelope {
  readonly primaryCrMin: number;
  readonly primaryCrMax: number;
  readonly primaryApcaMin: number;
  readonly primaryApcaMax: number;
  readonly strongApcaMax: number;
  /** Dark enforces OKLCH lightness ceilings (<=); Light enforces OKLCH lightness floors (>=). */
  readonly primaryLBound: number;
  readonly strongLBound: number;
  /** Light-mode ceiling against elevated paper cards/controls (`bgElevated`). */
  readonly strongElevatedApcaMax?: number;
}

/**
 * Unified bipolar perceptual comfort envelopes for standard (non-AAA) palettes across static
 * and adaptive themes. Polarities share one architectural contract with vision-calibrated bounds:
 * Dark bounds light-on-dark Helmholtz halation; Light bounds inverse dark-on-light black-crush
 * and excessive APCA glare while preserving higher constricted-pupil readability.
 */
export const TEXT_CONTRAST_ENVELOPES: Record<ResolvedColorScheme, TextContrastEnvelope> = {
  dark: {
    primaryCrMin: 9.0,
    primaryCrMax: 14.0,
    primaryApcaMin: 65.0,
    primaryApcaMax: 79.5,
    strongApcaMax: 96.5,
    primaryLBound: 0.865,
    strongLBound: 0.950,
  },
  light: {
    primaryCrMin: 8.0,
    primaryCrMax: 12.0,
    primaryApcaMin: 76.0,
    primaryApcaMax: 89.5,
    strongApcaMax: 95.5,
    primaryLBound: 0.340,
    strongLBound: 0.260,
    strongElevatedApcaMax: 101.2,
  },
};

export interface TextChromaSpec {
  readonly strong: number;
  readonly primary: number;
  readonly muted: number;
}

export interface TextScale {
  readonly textStrong: string;
  readonly textPrimary: string;
  readonly textMuted: string;
}

/**
 * Shared Dark-mode text synthesizer used by both static theme recipes and adaptive cover
 * palettes. Keeps body & heading luminance inside the calibrated anti-halation envelope
 * (`THEME_GRAMMAR.dark`) across dark and lifted bright-cover canvases alike.
 */
export function synthesizeDarkTextScale(
  bgSurface: string,
  baseHue: number,
  chroma: TextChromaSpec,
  options: {
    readonly mode?: SurfaceMode;
    readonly textStrongL?: number;
    readonly textPrimaryL?: number;
  } = {},
): TextScale {
  const mode: SurfaceMode = options.mode ?? 'standard';
  if (mode === 'aaa') {
    return {
      textStrong: '#ffffff',
      textPrimary: '#ffffff',
      textMuted: oklchToHex(0.84, 0, baseHue),
    };
  }
  const textStrong = oklchToHex(
    options.textStrongL ?? THEME_GRAMMAR.dark.textStrongL,
    chroma.strong,
    baseHue,
  );
  const textPrimary = oklchToHex(
    options.textPrimaryL ?? THEME_GRAMMAR.dark.textPrimaryL,
    chroma.primary,
    baseHue,
  );
  const mutedL = Math.max(
    THEME_GRAMMAR.dark.textMutedFloorL,
    solveLightnessForContrast(
      THEME_GRAMMAR.dark.textMutedMinCrOnSurface,
      bgSurface,
      () => chroma.muted,
      baseHue,
      'lighter',
      0.55,
      0.86,
    ),
  );
  const textMuted = oklchToHex(mutedL, chroma.muted, baseHue);
  return { textStrong, textPrimary, textMuted };
}

/**
 * Shared Light-mode text synthesizer used by both static theme recipes and adaptive cover
 * palettes. Keeps dark ink inside the calibrated anti-glare envelope (`THEME_GRAMMAR.light`)
 * with rich surface-tinted charcoal instead of harsh jet black, plus >= 4.8:1 muted contrast.
 */
export function synthesizeLightTextScale(
  bgDeep: string,
  baseHue: number,
  chroma: TextChromaSpec,
  options: {
    readonly mode?: SurfaceMode;
    readonly textStrongL?: number;
    readonly textPrimaryL?: number;
  } = {},
): TextScale {
  const mode: SurfaceMode = options.mode ?? 'standard';
  if (mode === 'aaa') {
    const mutedL = solveLightnessForContrast(7.2, bgDeep, () => 0, baseHue, 'darker', 0.15, 0.48);
    return {
      textStrong: '#000000',
      textPrimary: '#000000',
      textMuted: oklchToHex(mutedL, 0, baseHue),
    };
  }
  const textStrong = oklchToHex(
    options.textStrongL ?? THEME_GRAMMAR.light.textStrongL,
    chroma.strong,
    baseHue,
  );
  const textPrimary = oklchToHex(
    options.textPrimaryL ?? THEME_GRAMMAR.light.textPrimaryL,
    chroma.primary,
    baseHue,
  );
  const mutedL = Math.min(
    THEME_GRAMMAR.light.textMutedCeilingL,
    solveLightnessForContrast(
      THEME_GRAMMAR.light.textMutedMinCrOnChrome,
      bgDeep,
      () => chroma.muted,
      baseHue,
      'darker',
      0.24,
      0.58,
    ),
  );
  const textMuted = oklchToHex(mutedL, chroma.muted, baseHue);
  return { textStrong, textPrimary, textMuted };
}

// ── Deterministic Synthesizer ─────────────────────────────────────────────────

function synthesizeDarkPalette(recipe: ThemeRecipe): ThemeColors {
  const mode: SurfaceMode = recipe.surfaceMode ?? 'standard';
  const cp = CHROMA_SPECS[recipe.chromaProfile];
  const baseH = recipe.baseHue;
  const accH = recipe.accentHue;

  let bgDeep: string;
  let bgSurface: string;
  let bgElevated: string;
  let border: string;

  if (mode === 'oled') {
    bgDeep = '#000000';
    bgSurface = oklchToHex(0.145, 0, baseH);
    bgElevated = oklchToHex(0.205, 0, baseH);
    border = oklchToHex(0.268, 0, baseH);
  } else if (mode === 'aaa') {
    bgDeep = '#000000';
    bgSurface = oklchToHex(0.155, 0, baseH);
    bgElevated = oklchToHex(0.210, 0, baseH);
    border = oklchToHex(0.500, 0, baseH);
  } else {
    const deepL = recipe.darkCanvasL ?? THEME_GRAMMAR.dark.defaultCanvasL;
    const flatC =
      cp.darkSurface <= 0 ? 0 : Math.min(cp.darkSurface, maxInGamutChroma(deepL, baseH) * 0.78);
    bgDeep = oklchToHex(deepL, flatC, baseH);
    bgSurface = oklchToHex(
      deepL + THEME_GRAMMAR.dark.surfaceStepL,
      flatC > 0 ? flatC + 0.001 : 0,
      baseH,
    );
    bgElevated = oklchToHex(
      deepL + THEME_GRAMMAR.dark.elevatedStepL,
      flatC > 0 ? flatC + 0.002 : 0,
      baseH,
    );
    border = oklchToHex(
      deepL + THEME_GRAMMAR.dark.borderStepL,
      flatC > 0 ? flatC + 0.002 : 0,
      baseH,
    );
  }

  const { textStrong, textPrimary, textMuted } = synthesizeDarkTextScale(
    bgSurface,
    baseH,
    {
      strong: cp.darkTextStrong,
      primary: cp.darkTextPrimary,
      muted: cp.darkTextMuted,
    },
    {
      mode,
      textStrongL: recipe.darkTextStrongL,
      textPrimaryL: recipe.darkTextPrimaryL,
    },
  );

  let accent: string;
  let accentText: string;
  let accentContrast: string;
  if (recipe.accentVibrancy === 'achromatic') {
    let accL = recipe.darkAccentL ?? 0.91;
    accent = oklchToHex(accL, 0, 0);
    if (contrastRatio(accent, bgSurface) < THEME_GRAMMAR.dark.accentMinCrOnSurface) {
      accL = solveLightnessForContrast(
        THEME_GRAMMAR.dark.accentMinCrOnSurface,
        bgSurface,
        () => 0,
        0,
        'lighter',
        accL,
        0.95,
      );
      accent = oklchToHex(accL, 0, 0);
    }
    accentText = accent;
    accentContrast = '#111111';
  } else {
    const ratio = ACCENT_GAMUT_RATIO[recipe.accentVibrancy].dark;
    const minAccentCr = mode === 'aaa' ? 7.2 : THEME_GRAMMAR.dark.accentMinCrOnSurface;
    let accL = mode === 'aaa' ? 0.85 : (recipe.darkAccentL ?? 0.74);
    accent = oklchToHex(accL, maxInGamutChroma(accL, accH) * ratio, accH);
    if (contrastRatio(accent, bgSurface) < minAccentCr) {
      accL = solveLightnessForContrast(
        minAccentCr,
        bgSurface,
        (L) => maxInGamutChroma(L, accH) * ratio,
        accH,
        'lighter',
        accL,
        0.90,
      );
      accent = oklchToHex(accL, maxInGamutChroma(accL, accH) * ratio, accH);
    }
    accentText = accent;

    const darkInk =
      mode === 'aaa'
        ? '#000000'
        : oklchToHex(0.14, Math.min(0.03, maxInGamutChroma(0.14, accH) * 0.7), accH);
    const crWhite = contrastRatio('#ffffff', accent);
    const crDark = contrastRatio(darkInk, accent);
    accentContrast = crWhite > crDark ? '#ffffff' : darkInk;
  }

  return {
    bgDeep,
    bgSurface,
    bgElevated,
    border,
    textMuted,
    textPrimary,
    textStrong,
    accent,
    accentText,
    accentContrast,
    accentSoft: hexToRgba(accent, 0.16),
  };
}

function synthesizeLightPalette(recipe: ThemeRecipe): ThemeColors {
  const mode: SurfaceMode = recipe.surfaceMode ?? 'standard';
  const cp = CHROMA_SPECS[recipe.lightChromaProfile ?? recipe.chromaProfile];
  const baseH = recipe.lightBaseHue ?? recipe.baseHue;
  const accH = recipe.lightAccentHue ?? recipe.accentHue;

  if (mode === 'aaa') {
    const bgDeep = oklchToHex(0.932, 0, baseH);
    const bgSurface = oklchToHex(0.985, 0, baseH);
    const bgElevated = '#ffffff';
    const border = oklchToHex(0.600, 0, baseH);
    const { textStrong, textPrimary, textMuted } = synthesizeLightTextScale(
      bgDeep,
      baseH,
      { strong: 0, primary: 0, muted: 0 },
      { mode: 'aaa' },
    );
    const accL = solveLightnessForContrast(
      7.2,
      bgDeep,
      (L) => maxInGamutChroma(L, accH) * 0.86,
      accH,
      'darker',
      0.22,
      0.56,
    );
    const accent = oklchToHex(accL, maxInGamutChroma(accL, accH) * 0.86, accH);
    return {
      bgDeep,
      bgSurface,
      bgElevated,
      border,
      textMuted,
      textPrimary,
      textStrong,
      accent,
      accentText: accent,
      accentContrast: '#ffffff',
      accentSoft: hexToRgba(accent, 0.12),
    };
  }

  const bgDeep = oklchToHex(THEME_GRAMMAR.light.chromeDeepL, cp.lightBgDeep, baseH);
  const bgSurface = oklchToHex(THEME_GRAMMAR.light.canvasSurfaceL, cp.lightBgSurface, baseH);
  const bgElevated = oklchToHex(THEME_GRAMMAR.light.controlElevatedL, cp.lightBgElevated, baseH);
  const border = oklchToHex(THEME_GRAMMAR.light.borderL, cp.lightBgDeep * 0.82, baseH);

  const { textStrong, textPrimary, textMuted } = synthesizeLightTextScale(
    bgDeep,
    baseH,
    {
      strong: cp.lightTextStrong,
      primary: cp.lightTextPrimary,
      muted: cp.lightTextMuted,
    },
    {
      mode,
      textStrongL: recipe.lightTextStrongL,
      textPrimaryL: recipe.lightTextPrimaryL,
    },
  );

  let accent: string;
  let accentText: string;
  const accentContrast = '#ffffff';

  if (recipe.accentVibrancy === 'achromatic') {
    accent = oklchToHex(STUDIO_MONOCHROME_LIGHT_TEXT.textStrongL, 0, 0);
    accentText = accent;
  } else {
    const { lightUi, lightText } = ACCENT_GAMUT_RATIO[recipe.accentVibrancy];
    let uiL = solveLightnessForContrast(
      THEME_GRAMMAR.light.accentUiMinCrWithWhite,
      '#ffffff',
      (L) => maxInGamutChroma(L, accH) * lightUi,
      accH,
      'darker',
      0.34,
      0.72,
    );
    accent = oklchToHex(uiL, maxInGamutChroma(uiL, accH) * lightUi, accH);
    if (contrastRatio(accent, bgSurface) < THEME_GRAMMAR.light.accentUiMinCrOnCanvas) {
      uiL = solveLightnessForContrast(
        THEME_GRAMMAR.light.accentUiMinCrOnCanvas,
        bgSurface,
        (L) => maxInGamutChroma(L, accH) * lightUi,
        accH,
        'darker',
        0.30,
        uiL,
      );
      accent = oklchToHex(uiL, maxInGamutChroma(uiL, accH) * lightUi, accH);
    }

    const txtL = solveLightnessForContrast(
      THEME_GRAMMAR.light.accentTextMinCrOnChrome,
      bgDeep,
      (L) => maxInGamutChroma(L, accH) * lightText,
      accH,
      'darker',
      0.26,
      uiL,
    );
    accentText = oklchToHex(txtL, maxInGamutChroma(txtL, accH) * lightText, accH);
  }

  return {
    bgDeep,
    bgSurface,
    bgElevated,
    border,
    textMuted,
    textPrimary,
    textStrong,
    accent,
    accentText,
    accentContrast,
    accentSoft: hexToRgba(accent, 0.13),
  };
}

export function synthesizeThemePair(recipe: ThemeRecipe): {
  dark: ThemeColors;
  light?: ThemeColors;
} {
  return {
    dark: synthesizeDarkPalette(recipe),
    ...(recipe.supportsColorMode ? { light: synthesizeLightPalette(recipe) } : {}),
  };
}

// ── Executable Cross-Theme & Dark<->Light Harmony Contract ────────────────────

export interface PaletteContrastViolation {
  readonly mode: ResolvedColorScheme;
  readonly rule: string;
  readonly detail: string;
}

export interface HarmonyViolation {
  themeId: ThemePresetId;
  mode: ResolvedColorScheme | 'pair';
  rule: string;
  detail: string;
}

/**
 * Unified bipolar contrast & anti-glare/anti-halation auditor enforced identically across
 * static themes (`auditThemeHarmony`) and cover-derived adaptive palettes (`auditAdaptivePalette`)
 * for BOTH Dark (light-on-dark halation) and Light (dark-on-light black-crush / glare) polarities.
 *
 * Beyond WCAG 1.4.3 / 1.4.11 floors, standard (non-AAA) palettes must stay inside their polarity's
 * calibrated comfort envelope (`TEXT_CONTRAST_ENVELOPES[scheme]`): bounded primary CR band,
 * OKLCH lightness ceiling (Dark) or floor (Light), APCA-W3 `|Lc|` body band & strong ceiling,
 * and strict monotonic ink hierarchy (`muted` -> `primary` -> `strong`).
 */
export function auditPaletteContrast(
  scheme: ResolvedColorScheme,
  palette: ThemeColors,
  mode: SurfaceMode = 'standard',
): PaletteContrastViolation[] {
  const violations: PaletteContrastViolation[] = [];
  const minTextCr = mode === 'aaa' ? 7.0 : 4.5;
  const minUiCr = mode === 'aaa' ? 4.5 : 3.0;
  const push = (rule: string, detail: string) => violations.push({ mode: scheme, rule, detail });

  const isDark = scheme === 'dark';
  const env = TEXT_CONTRAST_ENVELOPES[scheme];
  const refSurface = isDark ? palette.bgDeep : palette.bgSurface;
  const refLabel = isDark ? 'bgDeep' : 'bgSurface';
  const bandRule = isDark ? 'dark-anti-glare-text-band' : 'light-anti-glare-text-band';
  const lightnessRule = isDark ? 'dark-anti-halation-lightness' : 'light-anti-glare-lightness';
  const apcaRule = isDark ? 'dark-anti-halation-apca' : 'light-anti-glare-apca';
  const wcagRule = isDark ? 'dark-wcag-contrast' : 'light-wcag-contrast';
  const hierarchyRule = isDark ? 'dark-text-hierarchy' : 'light-text-hierarchy';

  if (mode === 'standard') {
    const primaryCr = contrastRatio(palette.textPrimary, refSurface);
    if (primaryCr < env.primaryCrMin || primaryCr > env.primaryCrMax) {
      push(
        bandRule,
        `CR(textPrimary/${refLabel})=${primaryCr.toFixed(2)} outside [${env.primaryCrMin.toFixed(1)}, ${env.primaryCrMax.toFixed(1)}]`,
      );
    }

    const tpL = hexToOklch(palette.textPrimary).L;
    const tsL = hexToOklch(palette.textStrong).L;
    const tmL = hexToOklch(palette.textMuted).L;

    if (isDark) {
      if (tpL > env.primaryLBound) {
        push(
          lightnessRule,
          `textPrimary.L=${tpL.toFixed(3)} > ${env.primaryLBound.toFixed(3)} (glare/bloom ceiling)`,
        );
      }
      if (tsL > env.strongLBound) {
        push(
          lightnessRule,
          `textStrong.L=${tsL.toFixed(3)} > ${env.strongLBound.toFixed(3)} (glare/bloom ceiling)`,
        );
      }
      if (!(tmL < tpL && tpL < tsL)) {
        push(
          hierarchyRule,
          `Dark text hierarchy inverted: muted=${tmL.toFixed(3)}, primary=${tpL.toFixed(3)}, strong=${tsL.toFixed(3)}`,
        );
      }
    } else {
      if (tpL < env.primaryLBound) {
        push(
          lightnessRule,
          `textPrimary.L=${tpL.toFixed(3)} < ${env.primaryLBound.toFixed(3)} (harsh black-ink floor)`,
        );
      }
      if (tsL < env.strongLBound) {
        push(
          lightnessRule,
          `textStrong.L=${tsL.toFixed(3)} < ${env.strongLBound.toFixed(3)} (harsh black-ink floor)`,
        );
      }
      if (!(tsL < tpL && tpL < tmL)) {
        push(
          hierarchyRule,
          `Light text hierarchy inverted: strong=${tsL.toFixed(3)}, primary=${tpL.toFixed(3)}, muted=${tmL.toFixed(3)}`,
        );
      }
    }

    const primaryApca = Math.abs(apcaContrast(palette.textPrimary, refSurface));
    if (primaryApca < env.primaryApcaMin || primaryApca > env.primaryApcaMax) {
      push(
        apcaRule,
        `|APCA(textPrimary/${refLabel})|=${primaryApca.toFixed(1)} outside [${env.primaryApcaMin.toFixed(1)}, ${env.primaryApcaMax.toFixed(1)}]`,
      );
    }
    const strongApca = Math.abs(apcaContrast(palette.textStrong, refSurface));
    if (strongApca > env.strongApcaMax) {
      push(
        apcaRule,
        `|APCA(textStrong/${refLabel})|=${strongApca.toFixed(1)} > ${env.strongApcaMax.toFixed(1)}`,
      );
    }
    if (env.strongElevatedApcaMax !== undefined) {
      const strongElevApca = Math.abs(apcaContrast(palette.textStrong, palette.bgElevated));
      if (strongElevApca > env.strongElevatedApcaMax) {
        push(
          apcaRule,
          `|APCA(textStrong/bgElevated)|=${strongElevApca.toFixed(1)} > ${env.strongElevatedApcaMax.toFixed(1)}`,
        );
      }
    }
  }

  for (const [label, fg, bg, min] of [
    ['textStrong/bgSurface', palette.textStrong, palette.bgSurface, minTextCr],
    ['textPrimary/bgSurface', palette.textPrimary, palette.bgSurface, minTextCr],
    ['textMuted/bgSurface', palette.textMuted, palette.bgSurface, minTextCr],
    ['textMuted/bgDeep', palette.textMuted, palette.bgDeep, minTextCr],
    ['accentText/bgSurface', palette.accentText, palette.bgSurface, minTextCr],
    ['accentText/bgDeep', palette.accentText, palette.bgDeep, minTextCr],
    ['accent/bgDeep', palette.accent, palette.bgDeep, minUiCr],
    ['accent/bgSurface', palette.accent, palette.bgSurface, minUiCr],
    ['accentContrast/accent', palette.accentContrast, palette.accent, minTextCr],
  ] as const) {
    const cr = contrastRatio(fg, bg);
    if (cr < min) {
      push(wcagRule, `${label}=${cr.toFixed(2)} < ${min}`);
    }
  }

  return violations;
}

/**
 * Shared Dark-mode contrast & anti-halation contract enforced identically on static themes
 * (`auditThemeHarmony`) and cover-derived adaptive palettes (`auditAdaptivePalette`).
 */
export function auditDarkPaletteContrast(
  dark: ThemeColors,
  mode: SurfaceMode = 'standard',
): PaletteContrastViolation[] {
  return auditPaletteContrast('dark', dark, mode);
}

/**
 * Shared Light-mode contrast & anti-glare contract enforced identically on static themes
 * (`auditThemeHarmony`) and cover-derived adaptive palettes (`auditAdaptivePalette`).
 */
export function auditLightPaletteContrast(
  light: ThemeColors,
  mode: SurfaceMode = 'standard',
): PaletteContrastViolation[] {
  return auditPaletteContrast('light', light, mode);
}

/**
 * Mechanical quality gate enforcing surface-step uniformity, calibrated-monitor
 * anti-washout bounds, tactile Light materiality, WCAG 1.4.3 / 1.4.11 contrast,
 * anti-halation APCA/lightness bounds, and Dark<->Light family harmony across every theme recipe.
 */
export function auditThemeHarmony(
  recipe: ThemeRecipe,
  dark: ThemeColors,
  light?: ThemeColors,
): HarmonyViolation[] {
  const violations: HarmonyViolation[] = [];
  const mode: SurfaceMode = recipe.surfaceMode ?? 'standard';

  const push = (m: ResolvedColorScheme | 'pair', rule: string, detail: string) =>
    violations.push({ themeId: recipe.id, mode: m, rule, detail });

  // ── 1. Dark Mode Structural & Anti-Washout Invariants ──
  const dDeep = hexToOklch(dark.bgDeep);
  const dSurf = hexToOklch(dark.bgSurface);
  const dElev = hexToOklch(dark.bgElevated);
  const dBrd = hexToOklch(dark.border);

  if (mode === 'standard') {
    if (dDeep.L < 0.14 || dDeep.L > 0.195) {
      push('dark', 'dark-anti-washout-canvas', `bgDeep.L=${dDeep.L.toFixed(3)} outside [0.14, 0.195]`);
    }
    const sidebarStep = dSurf.L - dDeep.L;
    if (sidebarStep < 0.024 || sidebarStep > 0.044) {
      push(
        'dark',
        'dark-uniform-section-transition',
        `bgSurface.L - bgDeep.L = ${sidebarStep.toFixed(3)} outside [0.024, 0.044]`,
      );
    }
    const elevSpan = dElev.L - dDeep.L;
    if (elevSpan < 0.062 || elevSpan > 0.095) {
      push(
        'dark',
        'dark-velvet-elevation-span',
        `bgElevated.L - bgDeep.L = ${elevSpan.toFixed(3)} outside [0.062, 0.095]`,
      );
    }
    const borderCr = contrastRatio(dark.border, dark.bgSurface);
    if (borderCr < 1.18 || borderCr > 1.42) {
      push('dark', 'dark-whisper-border', `CR(border/bgSurface)=${borderCr.toFixed(2)} outside [1.18, 1.42]`);
    }
    if (dBrd.C > dElev.C + 0.006) {
      push(
        'dark',
        'dark-no-wireframe-chroma-escalation',
        `border.C=${dBrd.C.toFixed(3)} exceeds bgElevated.C=${dElev.C.toFixed(3)}`,
      );
    }
  }

  for (const v of auditDarkPaletteContrast(dark, mode)) {
    push(v.mode, v.rule, v.detail);
  }

  // ── 2. Light Mode Tactile Materiality, Dual-Accent & Pair Harmony Invariants ──
  if (recipe.supportsColorMode) {
    if (!light) {
      push('pair', 'missing-light-twin', 'supportsColorMode=true requires synthesized light palette');
      return violations;
    }

    const lDeep = hexToOklch(light.bgDeep);
    const lSurf = hexToOklch(light.bgSurface);
    const lElev = hexToOklch(light.bgElevated);
    const lBrd = hexToOklch(light.border);
    const lAcc = hexToOklch(light.accent);
    const dAcc = hexToOklch(dark.accent);

    if (mode === 'standard') {
      if (lSurf.L < 0.945 || lSurf.L > 0.985) {
        push('light', 'light-paper-canvas-band', `bgSurface.L=${lSurf.L.toFixed(3)} outside [0.945, 0.985]`);
      }
      const sectionStep = lSurf.L - lDeep.L;
      if (sectionStep < 0.018 || sectionStep > 0.038) {
        push(
          'light',
          'light-uniform-section-transition',
          `bgSurface.L - bgDeep.L = ${sectionStep.toFixed(3)} outside [0.018, 0.038]`,
        );
      }
      if (lElev.L <= lSurf.L + 0.015) {
        push(
          'light',
          'light-control-elevation',
          `bgElevated.L=${lElev.L.toFixed(3)} not clearly above bgSurface.L=${lSurf.L.toFixed(3)}`,
        );
      }
      const brdStep = lDeep.L - lBrd.L;
      if (brdStep < 0.045 || brdStep > 0.090) {
        push('light', 'light-crisp-hairline', `bgDeep.L - border.L = ${brdStep.toFixed(3)} outside [0.045, 0.090]`);
      }
      if (recipe.accentVibrancy !== 'achromatic' && lAcc.C < 0.070) {
        push(
          'light',
          'light-accent-vibrancy-floor',
          `Light UI accent chroma C=${lAcc.C.toFixed(3)} < 0.070 (muddy/dead ink)`,
        );
      }
    }

    for (const v of auditLightPaletteContrast(light, mode)) {
      push(v.mode, v.rule, v.detail);
    }

    // ── 3. Dark <-> Light Family Coupling Contract ──
    if (recipe.accentVibrancy !== 'achromatic') {
      const accHueDelta = hueDistanceDeg(dAcc.H, lAcc.H);
      if (accHueDelta > 18) {
        push(
          'pair',
          'pair-accent-hue-harmony',
          `Dark accent hue (${dAcc.H.toFixed(1)}°) and Light accent hue (${lAcc.H.toFixed(1)}°) diverge by ${accHueDelta.toFixed(1)}° (> 18°)`,
        );
      }
    }

    if (recipe.lightBaseHue !== undefined) {
      if (!recipe.paperSplitReason || recipe.paperSplitReason.trim().length < 6) {
        push(
          'pair',
          'pair-paper-split-documented',
          'Explicit lightBaseHue divergence requires non-empty paperSplitReason',
        );
      }
    } else if (recipe.chromaProfile !== 'achromatic') {
      // At ultra-low dark chroma (< 0.010), 8-bit sRGB rounding introduces ~15-20° hue quantization noise;
      // use bgElevated's higher-precision chroma or allow quantization margin on subtle neutrals.
      const refDark = dDeep.C >= 0.01 ? dDeep : dElev;
      const maxHueDrift = refDark.C >= 0.01 && lDeep.C >= 0.01 ? 20 : 30;
      const bgHueDelta = hueDistanceDeg(refDark.H, lDeep.H);
      if (bgHueDelta > maxHueDrift) {
        push(
          'pair',
          'pair-surface-hue-harmony',
          `Dark bg hue (${refDark.H.toFixed(1)}°) and Light bg hue (${lDeep.H.toFixed(1)}°) diverge by ${bgHueDelta.toFixed(1)}° (> ${maxHueDrift}°)`,
        );
      }
    }

    const lightProfile = recipe.lightChromaProfile ?? recipe.chromaProfile;
    if ((lightProfile === 'balanced' || lightProfile === 'velvet') && lSurf.C < 0.012) {
      push(
        'pair',
        'pair-light-atmosphere-presence',
        `Tinted theme (${lightProfile}) collapsed to sterile Light paper C=${lSurf.C.toFixed(3)} (< 0.012)`,
      );
    }
  }

  return violations;
}
