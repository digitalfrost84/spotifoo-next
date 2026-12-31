import {
  ADAPTIVE_SCHEME_DARK_THRESHOLD,
  ADAPTIVE_SCHEME_LIGHT_THRESHOLD,
} from './appearanceState';
import {
  STUDIO_MONOCHROME_DARK_TEXT,
  STUDIO_MONOCHROME_LIGHT_TEXT,
  auditDarkPaletteContrast,
  auditLightPaletteContrast,
  contrastRatio,
  hexToOklch,
  hexToRgba,
  hueDistanceDeg,
  maxInGamutChroma,
  oklchToHex,
  rgbToOklab,
  solveLightnessForContrast,
  synthesizeDarkTextScale,
  synthesizeLightTextScale,
  synthesizeThemePair,
  type AccentVibrancy,
  type ChromaProfile,
  type OklabColor,
  type PaletteContrastViolation,
  type SurfaceMode,
  type ThemeColors,
  type ThemeRecipe,
} from './themeEngine';
import type { ResolvedColorScheme, ThemePresetId } from './types';

/** Downscaled canvas sample edge in pixels (40x40 = 1,600 pixels, ~1–4 ms in JS). */
export const ADAPTIVE_COVER_SAMPLE_PX = 40;

/**
 * Debounce delay on track-to-track skips once an adaptive palette is already showing.
 * Prevents strobing (WCAG 2.3.1) during rapid Next/Prev skipping before the smooth
 * 450 ms GPU compositor crossfade begins.
 */
export const ADAPTIVE_THEME_SKIP_DEBOUNCE_MS = 100;

/**
 * Grace window to hold the last adaptive palette while a newly started track's artwork
 * attaches asynchronously from the host/IDB, preventing an intermediate flash to the
 * static fallback theme.
 */
export const ADAPTIVE_THEME_MISSING_GRACE_MS = 450;

/** Hard decode timeout for untrusted/stalled image URLs so async work never wedges a fence. */
export const ADAPTIVE_THEME_DECODE_TIMEOUT_MS = 2_000;

/** Bounded in-memory LRU capacity for extracted cover palettes (steady-state memory cap). */
export const ADAPTIVE_THEME_CACHE_MAX_ENTRIES = 64;

const KMEANS_MAX_CLUSTERS = 8;
const KMEANS_MAX_ITERS = 12;

export interface RgbaPixelSurface {
  readonly data: Uint8ClampedArray | readonly number[];
  readonly width: number;
  readonly height: number;
}

export type AdaptiveCoverRegime = 'pure-bw' | 'atmospheric-mono' | 'mono-splash' | 'chromatic';

export interface AdaptiveCoverPalette {
  readonly recipe: ThemeRecipe;
  readonly dark: ThemeColors;
  readonly light: ThemeColors;
  /** Fraction of opaque pixels with perceptible color (OKLCH C >= 0.032). */
  readonly chromaticShare: number;
  /** Spatial-weighted mean OKLCH chroma across opaque pixels. */
  readonly meanChroma: number;
  /** Continuous cover polarity index: 0 = deeply dark cover, 1 = bright light cover. */
  readonly coverLightness: number;
  /** Classified chromatic regime used to derive the surface/accent strategy. */
  readonly regime: AdaptiveCoverRegime;
}

export interface ExtractAdaptiveCoverOptions {
  /** Fallback theme id carried on the synthesized recipe for identity/attribute continuity. */
  readonly baseThemeId?: ThemePresetId;
  /**
   * Optional surface mode override; honors `aaa` when the user's base theme is WCAG AAA
   * (Beacon) so high-contrast preference retains strict precedence.
   */
  readonly surfaceMode?: SurfaceMode;
}

export type AdaptiveHarmonyViolation = PaletteContrastViolation;

interface WeightedPixel extends OklabColor {
  readonly w: number;
}

interface OklabCluster {
  readonly share: number;
  readonly L: number;
  readonly a: number;
  readonly b: number;
  readonly C: number;
  readonly meanC: number;
  readonly H: number;
  readonly peakC: number;
  readonly peakL: number;
  readonly peakH: number;
}

function normalizeHueDeg(h: number): number {
  const mod = h % 360;
  return mod < 0 ? mod + 360 : mod;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Smooth C1 periodic interpolation across OKLCH hue knots [0..360). */
function sampleHueCurve(hue: number, knots: readonly (readonly [number, number])[]): number {
  const h = normalizeHueDeg(hue);
  const n = knots.length;
  const firstH = knots[0]![0];
  const hAdj = h < firstH ? h + 360 : h;
  for (let i = 0; i < n; i++) {
    const [h0, v0] = knots[i]!;
    const [h1Raw, v1] = knots[(i + 1) % n]!;
    const h1 = i + 1 < n ? h1Raw : h1Raw + 360;
    if (hAdj >= h0 && hAdj <= h1) {
      const t = (hAdj - h0) / Math.max(1e-6, h1 - h0);
      const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
      return v0 + (v1 - v0) * ease;
    }
  }
  return knots[0]![1];
}

/**
 * Perceptual Dark-Surface Chroma Ceiling by Hue:
 * Cool nocturnal blues/indigos (205°–272°) stay crisp up to C ≈ 0.052;
 * warm terracotta/brown (25°–76°) stays smoked (<= 0.020) so dark themes never turn muddy brown;
 * yellow/olive (82°–125°) stays restrained (<= 0.017) to avoid murky swamp-khaki.
 */
const DARK_SURFACE_CHROMA_KNOTS: readonly (readonly [number, number])[] = [
  [0, 0.027],
  [28, 0.022],
  [52, 0.019],
  [76, 0.018],
  [98, 0.017],
  [125, 0.019],
  [160, 0.028],
  [195, 0.038],
  [225, 0.046],
  [255, 0.052],
  [275, 0.038],
  [305, 0.027],
  [335, 0.026],
];

/**
 * Perceptual Light-Surface Chroma Ceiling by Hue:
 * Sunny yellow/cream (80°–112°) and pool aqua/sky (185°–225°) stay luminous & faithful at
 * higher chroma; violet/indigo (265°–315°) stays refined (<= 0.024) to avoid pastel lavender.
 */
const LIGHT_SURFACE_CHROMA_KNOTS: readonly (readonly [number, number])[] = [
  [0, 0.036],
  [35, 0.042],
  [65, 0.052],
  [95, 0.115],
  [115, 0.075],
  [155, 0.045],
  [205, 0.062],
  [245, 0.034],
  [275, 0.022],
  [310, 0.024],
];

function darkSurfaceMaxChroma(hue: number): number {
  return sampleHueCurve(hue, DARK_SURFACE_CHROMA_KNOTS);
}

function lightSurfaceMaxChroma(hue: number): number {
  return sampleHueCurve(hue, LIGHT_SURFACE_CHROMA_KNOTS);
}

/**
 * Pulls dark sRGB navy hues (OKLCH 266°–290° at L < 0.45) gently back toward perceptual
 * royal/cobalt blue so navy album artwork does not shift lavender when brightened.
 */
function correctDarkNavyPurple(hue: number, clusterL: number): number {
  const h = normalizeHueDeg(hue);
  if (h >= 266 && h <= 290 && clusterL < 0.45) {
    const darkFactor = smoothstep(0.45, 0.22, clusterL);
    const inBand = 1 - Math.abs(h - 278) / 14;
    return normalizeHueDeg(h - clamp(inBand, 0, 1) * darkFactor * 16);
  }
  return h;
}

/**
 * Deterministic 3D OKLab K-Means++ (farthest-first seeding, zero Math.random).
 * Preserves small vibrant focal pops (typography, flames, prisms) in distinct clusters
 * and computes top-30% peak chroma per cluster so matte shadow edges never dilute accents.
 */
function clusterOklabPixels(pixels: readonly WeightedPixel[], maxK = KMEANS_MAX_CLUSTERS): OklabCluster[] {
  if (pixels.length === 0) return [];

  let sumW = 0;
  let mL = 0;
  let ma = 0;
  let mb = 0;
  for (const p of pixels) {
    sumW += p.w;
    mL += p.w * p.L;
    ma += p.w * p.a;
    mb += p.w * p.b;
  }
  mL /= sumW;
  ma /= sumW;
  mb /= sumW;

  let anchorIdx = 0;
  let anchorDist = Infinity;
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i]!;
    const d = (p.L - mL) ** 2 + (p.a - ma) ** 2 + (p.b - mb) ** 2;
    if (d < anchorDist) {
      anchorDist = d;
      anchorIdx = i;
    }
  }

  const anchor = pixels[anchorIdx]!;
  const centers: { L: number; a: number; b: number }[] = [{ L: anchor.L, a: anchor.a, b: anchor.b }];

  // Weight chroma axes 3.2x in squared distance so small vivid accents separate from dark backgrounds.
  const dist2 = (p: WeightedPixel, c: { L: number; a: number; b: number }) =>
    (p.L - c.L) ** 2 + 3.2 * ((p.a - c.a) ** 2 + (p.b - c.b) ** 2);

  const minDist = new Float64Array(pixels.length).fill(Infinity);
  for (let k = 1; k < maxK; k++) {
    const last = centers[k - 1]!;
    let farIdx = -1;
    let farVal = -1;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i]!;
      const d = dist2(p, last);
      if (d < minDist[i]!) minDist[i] = d;
      const score = minDist[i]! * (0.4 + p.w);
      if (score > farVal) {
        farVal = score;
        farIdx = i;
      }
    }
    if (farIdx < 0 || farVal < 1e-6) break;
    const picked = pixels[farIdx]!;
    centers.push({ L: picked.L, a: picked.a, b: picked.b });
  }

  const kAct = centers.length;
  const assign = new Int32Array(pixels.length);

  for (let iter = 0; iter < KMEANS_MAX_ITERS; iter++) {
    let changed = false;
    const acc = Array.from({ length: kAct }, () => ({ w: 0, L: 0, a: 0, b: 0 }));
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i]!;
      let bestK = 0;
      let bestD = Infinity;
      for (let k = 0; k < kAct; k++) {
        const d = dist2(p, centers[k]!);
        if (d < bestD) {
          bestD = d;
          bestK = k;
        }
      }
      if (assign[i] !== bestK) {
        assign[i] = bestK;
        changed = true;
      }
      const slot = acc[bestK]!;
      slot.w += p.w;
      slot.L += p.w * p.L;
      slot.a += p.w * p.a;
      slot.b += p.w * p.b;
    }
    for (let k = 0; k < kAct; k++) {
      const slot = acc[k]!;
      if (slot.w > 0) {
        centers[k] = { L: slot.L / slot.w, a: slot.a / slot.w, b: slot.b / slot.w };
      }
    }
    if (!changed) break;
  }

  const buckets: WeightedPixel[][] = Array.from({ length: kAct }, () => []);
  for (let i = 0; i < pixels.length; i++) {
    buckets[assign[i]!]!.push(pixels[i]!);
  }

  const clusters: OklabCluster[] = [];
  for (let k = 0; k < kAct; k++) {
    const pts = buckets[k]!;
    if (pts.length === 0) continue;

    let w = 0;
    let sL = 0;
    let sa = 0;
    let sb = 0;
    let sC = 0;
    for (const p of pts) {
      w += p.w;
      sL += p.w * p.L;
      sa += p.w * p.a;
      sb += p.w * p.b;
      sC += p.w * p.C;
    }
    const L = sL / w;
    const a = sa / w;
    const b = sb / w;
    const C = Math.hypot(a, b);
    const meanC = sC / w;
    const H = C < 1e-6 ? 0 : normalizeHueDeg((Math.atan2(b, a) * 180) / Math.PI);

    // Top-30% chromatic pixels within the cluster preserve accent vibrancy without shadow dilution.
    const sorted = pts.slice().sort((x, y) => y.C - x.C);
    const topN = Math.max(1, Math.ceil(sorted.length * 0.3));
    let tw = 0;
    let tC = 0;
    let ta = 0;
    let tb = 0;
    let tL = 0;
    for (let j = 0; j < topN; j++) {
      const p = sorted[j]!;
      tw += p.w;
      tC += p.w * p.C;
      ta += p.w * p.a;
      tb += p.w * p.b;
      tL += p.w * p.L;
    }
    const peakC = tC / tw;
    const peakL = tL / tw;
    const peakH =
      Math.hypot(ta, tb) < 1e-6 ? H : normalizeHueDeg((Math.atan2(tb, ta) * 180) / Math.PI);

    clusters.push({ share: w / sumW, L, a, b, C, meanC, H, peakC, peakL, peakH });
  }

  clusters.sort((x, y) => y.share - x.share);
  return clusters;
}

function classifyChromaProfile(surfC: number): ChromaProfile {
  if (surfC <= 0.001) return 'achromatic';
  if (surfC < 0.012) return 'subtle';
  if (surfC < 0.028) return 'balanced';
  return 'velvet';
}

function classifyAccentVibrancy(accC: number): AccentVibrancy {
  if (accC <= 0.001) return 'achromatic';
  if (accC < 0.08) return 'soft';
  if (accC < 0.145) return 'balanced';
  return 'vivid';
}

function pickGuaranteedContrastInk(accentHex: string, accentHue: number): string {
  const tintedDark = oklchToHex(
    0.14,
    Math.min(0.025, maxInGamutChroma(0.14, accentHue) * 0.6),
    accentHue,
  );
  const crWhite = contrastRatio('#ffffff', accentHex);
  const crTinted = contrastRatio(tintedDark, accentHex);
  if (crWhite >= crTinted && crWhite >= 4.5) return '#ffffff';
  if (crTinted >= 4.5) return tintedDark;
  // Pure black vs white mathematically guarantees max(CR) >= sqrt(21) ≈ 4.58 across all sRGB.
  const crBlack = contrastRatio('#000000', accentHex);
  return crWhite >= crBlack ? '#ffffff' : '#000000';
}

/**
 * Mechanical contrast, anti-halation & structural contract for synthesized adaptive palettes.
 * Reuses the exact same WCAG 1.4.3/1.4.11 and Dark anti-glare/APCA halation checks as static
 * themes (`auditDarkPaletteContrast` + `auditLightPaletteContrast` in `themeEngine.ts`), plus
 * monotonic Dark/Light elevation hierarchy for adaptive surface ranges.
 */
export function auditAdaptivePalette(palette: AdaptiveCoverPalette): AdaptiveHarmonyViolation[] {
  const mode: SurfaceMode = palette.recipe.surfaceMode ?? 'standard';
  const { dark, light } = palette;
  const violations: AdaptiveHarmonyViolation[] = [
    ...auditDarkPaletteContrast(dark, mode),
    ...auditLightPaletteContrast(light, mode),
  ];

  const push = (m: ResolvedColorScheme, rule: string, detail: string) =>
    violations.push({ mode: m, rule, detail });

  if (mode === 'standard') {
    const dDeep = hexToOklch(dark.bgDeep);
    const dSurf = hexToOklch(dark.bgSurface);
    const dElev = hexToOklch(dark.bgElevated);
    const dBrd = hexToOklch(dark.border);
    if (dDeep.L < 0.14 || dDeep.L > 0.27) {
      push('dark', 'dark-canvas-band', `bgDeep.L=${dDeep.L.toFixed(3)} outside [0.14, 0.27]`);
    }
    if (!(dDeep.L < dSurf.L && dSurf.L < dElev.L && dElev.L < dBrd.L)) {
      push('dark', 'dark-elevation-order', 'Expected bgDeep < bgSurface < bgElevated < border');
    }

    const lDeep = hexToOklch(light.bgDeep);
    const lSurf = hexToOklch(light.bgSurface);
    const lElev = hexToOklch(light.bgElevated);
    const lBrd = hexToOklch(light.border);
    if (lSurf.L < 0.92 || lSurf.L > 0.99) {
      push('light', 'light-paper-band', `bgSurface.L=${lSurf.L.toFixed(3)} outside [0.92, 0.99]`);
    }
    if (!(lBrd.L < lDeep.L && lDeep.L < lSurf.L && lSurf.L < lElev.L)) {
      push('light', 'light-elevation-order', 'Expected border < bgDeep < bgSurface < bgElevated');
    }
  }

  return violations;
}

/**
 * Pure Functional Core: extracts a polarity-aware Light + Dark OKLCH theme pair directly
 * from downscaled RGBA cover pixels using deterministic 3D OKLab clustering.
 *
 * Design invariants:
 * - Zero DOM, Canvas, Preact, or bridge dependencies.
 * - Returns `null` on empty, corrupt, or fully transparent inputs (callers never cache failures).
 * - Matched polarity (light cover in Light, dark cover in Dark) immerses surfaces in the cover's
 *   true hue/chroma within hue-aware perceptual envelopes (deep cool nights, smoked warm browns).
 * - Inverse polarity softens the bridge instead of pushing to extremes: bright covers lift Dark
 *   canvases out of pitch black; dark covers keep Light mode calm and grounded.
 * - Bright-yellow covers that cannot use yellow dark surfaces elevate canary gold as the Dark
 *   accent on clean warm graphite instead of murky olive.
 * - Distinguishes pure graphic B&W covers (neutral editorial monochrome) from misty/desaturated
 *   atmospheric covers (smoky olive-charcoal + warm mist-brass contrast).
 * - Preserves WCAG AAA >= 7:1 contrast when `surfaceMode === 'aaa'` (Beacon precedence).
 * - Every returned Dark + Light pair passes `auditAdaptivePalette` (WCAG >= 4.5:1 text, >= 3.0:1 UI).
 */
export function extractAdaptiveCoverPalette(
  surface: RgbaPixelSurface,
  options: ExtractAdaptiveCoverOptions = {},
): AdaptiveCoverPalette | null {
  const { data, width, height } = surface;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length < width * height * 4
  ) {
    return null;
  }

  const baseThemeId: ThemePresetId = options.baseThemeId ?? 'miami';
  const surfaceMode: SurfaceMode = options.surfaceMode === 'aaa' ? 'aaa' : 'standard';

  const pixels: WeightedPixel[] = [];
  let sumW = 0;
  let sumL = 0;
  let sumC = 0;
  let lightW = 0;
  let chromW = 0;

  // Bright chromatic zone accumulator (pixels with L >= 0.60, C >= 0.020) for dual-tone covers
  let brightChromW = 0;
  let brightCos = 0;
  let brightSin = 0;
  let brightCSum = 0;
  let brightLSum = 0;

  // Faint warm mist/glow highlights in brighter half (anchors atmospheric near-monochrome covers)
  let warmMistW = 0;
  let warmMistCos = 0;
  let warmMistSin = 0;

  const allC: number[] = [];
  const allL: number[] = [];

  const marginX = Math.max(1, Math.floor(width * 0.08));
  const marginY = Math.max(1, Math.floor(height * 0.08));

  for (let y = 0; y < height; y++) {
    const inInnerY = y >= marginY && y < height - marginY;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const a = data[idx + 3] ?? 0;
      if (a < 128) continue;

      const r = (data[idx] ?? 0) / 255;
      const g = (data[idx + 1] ?? 0) / 255;
      const b = (data[idx + 2] ?? 0) / 255;

      const lab = rgbToOklab(r, g, b);
      const sw = inInnerY && x >= marginX && x < width - marginX ? 1.0 : 0.6;
      pixels.push({ ...lab, w: sw });

      sumW += sw;
      sumL += sw * lab.L;
      sumC += sw * lab.C;
      if (lab.L >= 0.62) lightW += sw;
      if (lab.C >= 0.032) chromW += sw;
      allC.push(lab.C);
      allL.push(lab.L);

      if (lab.L >= 0.60 && lab.C >= 0.020) {
        const bw = sw * (0.4 + lab.C * 3.0);
        const rad = (lab.H * Math.PI) / 180;
        brightChromW += sw;
        brightCos += Math.cos(rad) * bw;
        brightSin += Math.sin(rad) * bw;
        brightCSum += lab.C * sw;
        brightLSum += lab.L * sw;
      }

      if (lab.L >= 0.50 && lab.C >= 0.007 && lab.H >= 40 && lab.H <= 145) {
        const mw = sw * lab.C * (0.5 + lab.L);
        const rad = (lab.H * Math.PI) / 180;
        warmMistW += mw;
        warmMistCos += Math.cos(rad) * mw;
        warmMistSin += Math.sin(rad) * mw;
      }
    }
  }

  if (sumW <= 0 || pixels.length === 0) {
    return null;
  }

  allC.sort((a, b) => a - b);
  allL.sort((a, b) => a - b);
  const quantile = (arr: readonly number[], p: number) =>
    arr[Math.min(arr.length - 1, Math.floor(arr.length * p))]!;

  const meanL = sumL / sumW;
  const p50L = quantile(allL, 0.5);
  const meanC = sumC / sumW;
  const p90C = quantile(allC, 0.9);
  const p98C = quantile(allC, 0.98);
  const lightArea = lightW / sumW;
  const chromaticShare = chromW / sumW;
  const brightChromShare = brightChromW / sumW;

  // Continuous Cover Polarity Index: 0 = deeply dark cover, 0.5 = dual/mid, 1 = bright light cover
  const coverLightness = clamp(
    0.5 * smoothstep(0.3, 0.74, meanL) +
      0.3 * smoothstep(0.28, 0.76, p50L) +
      0.2 * smoothstep(0.12, 0.65, lightArea),
    0,
    1,
  );

  const clusters = clusterOklabPixels(pixels, KMEANS_MAX_CLUSTERS);

  const isPureGraphicBW = (meanC < 0.008 && p98C < 0.032) || (p90C < 0.012 && p98C < 0.025);
  const hasBoldSplashOnMono = !isPureGraphicBW && chromaticShare < 0.14 && p98C >= 0.07;
  const isAtmosphericMono =
    !isPureGraphicBW && !hasBoldSplashOnMono && chromaticShare < 0.1 && p90C < 0.032 && p98C < 0.055;

  const chromaticClusters = clusters.filter((c) => c.C >= 0.02 && c.L >= 0.06 && c.L <= 0.96);

  let regime: AdaptiveCoverRegime = 'chromatic';
  let darkBaseHue = 0;
  let lightBaseHue = 0;
  let darkSurfC = 0;
  let lightDeepC = 0;
  let lightSurfC = 0;
  let darkAccHue = 0;
  let lightAccHue = 0;
  let darkAccC = 0;
  let lightAccC = 0;

  if (isPureGraphicBW) {
    regime = 'pure-bw';
  } else if (isAtmosphericMono) {
    regime = 'atmospheric-mono';
    const hasWarmMist = warmMistW > 0.0005 * sumW;
    const mistHue = hasWarmMist
      ? normalizeHueDeg((Math.atan2(warmMistSin, warmMistCos) * 180) / Math.PI)
      : 96;
    // Smoky olive-charcoal base (~90°–106°) + muted warm mist-brass accent (~76°–86°)
    darkBaseHue = hasWarmMist ? clamp(mistHue, 90, 106) : 96;
    lightBaseHue = darkBaseHue;
    darkSurfC = lerp(0.017, 0.013, coverLightness);
    lightDeepC = lerp(0.012, 0.022, coverLightness);
    lightSurfC = lightDeepC * 0.65;
    darkAccHue = clamp(darkBaseHue - 14, 76, 86);
    lightAccHue = clamp(darkAccHue - 4, 72, 82);
    darkAccC = 0.064;
    lightAccC = 0.068;
  } else if (hasBoldSplashOnMono) {
    regime = 'mono-splash';
    const splashCandidates = clusters
      .filter((c) => c.peakC >= 0.065 && c.share >= 0.004)
      .map((c) => ({
        c,
        score: c.peakC ** 1.9 * Math.sqrt(c.share) * (0.4 + smoothstep(0.15, 0.55, c.peakL)),
      }))
      .sort((a, b) => b.score - a.score);
    const splash = splashCandidates[0]?.c ?? clusters[0]!;
    const accH = correctDarkNavyPurple(splash.peakH, splash.peakL);
    darkBaseHue = accH;
    lightBaseHue = accH;
    darkSurfC = 0.005;
    lightDeepC = 0.006;
    lightSurfC = 0.004;
    darkAccHue = accH;
    lightAccHue = accH;
    darkAccC = clamp(splash.peakC * 1.1, 0.1, 0.21);
    lightAccC = clamp(splash.peakC * 1.1, 0.1, 0.21);
  } else {
    regime = 'chromatic';
    const scoreDarkSurf = (c: OklabCluster) => {
      const lPref = c.L <= 0.58 ? 1.0 : lerp(1.0, 0.45, smoothstep(0.58, 0.9, c.L));
      const cPref = smoothstep(0.016, 0.075, c.C) * (0.55 + Math.min(c.C, 0.18) * 2.5);
      return c.share ** 0.9 * lPref * cPref;
    };
    const pool = chromaticClusters.length > 0 ? chromaticClusters : clusters;
    const darkBest = pool.slice().sort((a, b) => scoreDarkSurf(b) - scoreDarkSurf(a))[0]!;
    darkBaseHue = correctDarkNavyPurple(darkBest.H, darkBest.L);

    // Dual-tone covers with a substantial bright chromatic area (>= 22% with L >= 0.60)
    // supply that bright zone directly to Light surfaces while Dark inherits the deeper half.
    let hasBrightZone = false;
    let lightSourceC = Math.max(darkBest.C, meanC * 0.9);
    if (brightChromShare >= 0.22 && Math.hypot(brightCos, brightSin) > 1e-6) {
      const bH = normalizeHueDeg((Math.atan2(brightSin, brightCos) * 180) / Math.PI);
      const bL = brightLSum / brightChromW;
      const bC = brightCSum / brightChromW;
      lightBaseHue = correctDarkNavyPurple(bH, bL);
      lightSourceC = bC;
      hasBrightZone = true;
    } else {
      lightBaseHue = darkBaseHue;
    }

    const darkMatch = lerp(1.0, 0.58, smoothstep(0.45, 0.92, coverLightness));
    const effectiveLightPolarity = hasBrightZone
      ? Math.max(coverLightness, smoothstep(0.2, 0.5, brightChromShare) * 0.85)
      : coverLightness;
    const lightMatch = lerp(0.24, 1.0, smoothstep(0.32, 0.78, effectiveLightPolarity));

    const darkCoverCStrength = smoothstep(0.014, 0.11, Math.max(darkBest.C, meanC));
    const darkCap = darkSurfaceMaxChroma(darkBaseHue);
    darkSurfC = darkCap * (0.48 + 0.52 * darkCoverCStrength) * darkMatch;

    // Saturated bright-yellow covers turn murky olive if pushed onto dark surfaces;
    // keep their dark surface clean warm graphite and carry the iconic yellow in the Dark accent.
    const isSaturatedBrightYellow =
      coverLightness > 0.65 && darkBaseHue >= 82 && darkBaseHue <= 125 && darkBest.C >= 0.085;
    if (isSaturatedBrightYellow) {
      darkSurfC = Math.min(darkSurfC, 0.009);
    }

    // Gentle low-chroma parchment/cream light covers keep warm espresso-mocha dark tint.
    if (
      coverLightness > 0.65 &&
      !isSaturatedBrightYellow &&
      darkBaseHue >= 55 &&
      darkBaseHue <= 98 &&
      darkBest.C >= 0.022
    ) {
      darkSurfC = Math.max(darkSurfC, 0.015);
    }

    const lightCap = lightSurfaceMaxChroma(lightBaseHue);
    if (lightMatch > 0.55) {
      const proportionalC = lightSourceC * 0.68;
      lightDeepC = clamp(Math.min(lightCap, proportionalC) * lightMatch, 0.014, lightCap);
      if (lightSourceC >= 0.022 && lightSourceC < 0.055) {
        lightDeepC = Math.max(lightDeepC, clamp(lightSourceC * 0.92, 0.024, 0.036));
      }
      lightSurfC = lightDeepC * (lightDeepC > 0.048 ? 0.56 : 0.64);
    } else {
      const lightCoverCStrength = smoothstep(0.018, 0.14, lightSourceC);
      lightDeepC = clamp(lightCap * 0.34 * (0.45 + 0.55 * lightCoverCStrength), 0.01, 0.015);
      lightSurfC = lightDeepC * 0.62;
    }

    const scoreAccent = (c: OklabCluster) => {
      if (c.share < 0.008 || c.peakC < 0.035) return 0;
      const lBell = 1.0 - Math.abs(clamp(c.peakL, 0.15, 0.92) - 0.58) * 0.85;
      const areaF = Math.min(c.share, 0.25) ** 0.38;
      return c.peakC ** 1.85 * areaF * Math.max(0.25, lBell);
    };

    const accCandidates = clusters
      .map((c) => ({
        c,
        score: scoreAccent(c),
        hCorr: correctDarkNavyPurple(c.peakH, c.peakL),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);

    const pickAccentForBase = (surfH: number) => {
      if (accCandidates.length === 0) return { h: surfH, c: 0.065 };
      const topScore = accCandidates[0]!.score;
      const distinct = accCandidates.find(
        (x) =>
          hueDistanceDeg(x.hCorr, surfH) >= 34 &&
          x.c.peakC >= 0.085 &&
          x.c.share >= 0.012 &&
          x.score >= topScore * (hueDistanceDeg(x.hCorr, surfH) >= 45 ? 0.2 : 0.3),
      );
      const chosen = distinct ?? accCandidates[0]!;
      const targetC =
        chosen.c.peakC < 0.055
          ? clamp(chosen.c.peakC * 1.15, 0.036, 0.05)
          : clamp(chosen.c.peakC * 1.05, 0.085, 0.215);
      return { h: chosen.hCorr, c: targetC };
    };

    const darkAcc = pickAccentForBase(darkBaseHue);
    const lightAcc = pickAccentForBase(lightBaseHue);
    darkAccHue = darkAcc.h;
    darkAccC = darkAcc.c;
    lightAccHue = lightAcc.h;
    lightAccC = lightAcc.c;

    // Bright yellow covers whose surface yellow cannot render in Dark mode elevate canary gold
    // as the Dark accent on clean warm graphite while Light retains the secondary pop (e.g. red).
    if (isSaturatedBrightYellow && darkBest.peakC >= 0.14) {
      darkAccHue = darkBaseHue;
      darkAccC = clamp(darkBest.peakC * 0.9, 0.14, 0.185);
    }
  }

  // Honor WCAG AAA high-contrast precedence (e.g. Beacon base theme): pure AAA surfaces + cover accent hue.
  if (surfaceMode === 'aaa') {
    const aaaAccVib = classifyAccentVibrancy(Math.max(darkAccC, lightAccC));
    const aaaRecipe: ThemeRecipe = {
      id: baseThemeId,
      baseHue: 0,
      accentHue: Math.round(normalizeHueDeg(darkAccHue)),
      ...(hueDistanceDeg(darkAccHue, lightAccHue) > 1
        ? { lightAccentHue: Math.round(normalizeHueDeg(lightAccHue)) }
        : {}),
      chromaProfile: 'achromatic',
      accentVibrancy: aaaAccVib,
      surfaceMode: 'aaa',
      supportsColorMode: true,
    };
    const { dark, light } = synthesizeThemePair(aaaRecipe);
    return {
      recipe: aaaRecipe,
      dark,
      light: light ?? dark,
      chromaticShare,
      meanChroma: meanC,
      coverLightness,
      regime,
    };
  }

  // ── Symmetric Soft-Bridged Inverse Lightness Bounds ──
  // Dark covers stay deep velvety dark (L ≈ 0.182); bright light covers lift Dark canvases
  // to airy coffee/slate dark (L ≈ 0.254) instead of crushing into pitch black.
  const darkDeepL = lerp(0.182, 0.254, smoothstep(0.32, 0.95, coverLightness));
  const darkSurfStep = 0.036;
  const darkElevStep = 0.078;
  const darkBrdStep = 0.114;

  const lightDeepL = lightDeepC >= 0.028 ? 0.904 : lerp(0.922, 0.912, coverLightness);
  const lightSurfL = lightDeepC >= 0.028 ? 0.946 : lerp(0.954, 0.948, coverLightness);
  const lightElevL = lightDeepC >= 0.028 ? 0.986 : lerp(0.984, 0.988, coverLightness);

  // ── Synthesize Dark Palette ──
  const dFlatC =
    darkSurfC <= 0 ? 0 : Math.min(darkSurfC, maxInGamutChroma(darkDeepL, darkBaseHue) * 0.82);
  const dSurfC =
    dFlatC <= 0
      ? 0
      : Math.min(dFlatC * 1.1, maxInGamutChroma(darkDeepL + darkSurfStep, darkBaseHue) * 0.82);
  const dElevC =
    dFlatC <= 0
      ? 0
      : Math.min(dFlatC * 1.16, maxInGamutChroma(darkDeepL + darkElevStep, darkBaseHue) * 0.8);
  const dBrdC =
    dFlatC <= 0
      ? 0
      : Math.min(dFlatC * 1.12, maxInGamutChroma(darkDeepL + darkBrdStep, darkBaseHue) * 0.78);

  const dBgDeep = oklchToHex(darkDeepL, dFlatC, darkBaseHue);
  const dBgSurf = oklchToHex(darkDeepL + darkSurfStep, dSurfC, darkBaseHue);
  const dBgElev = oklchToHex(darkDeepL + darkElevStep, dElevC, darkBaseHue);
  const dBorder = oklchToHex(darkDeepL + darkBrdStep, dBrdC, darkBaseHue);

  const {
    textStrong: dTStrong,
    textPrimary: dTPrim,
    textMuted: dTMuted,
  } = synthesizeDarkTextScale(
    dBgSurf,
    darkBaseHue,
    {
      strong: Math.min(0.015, dFlatC * 0.45),
      primary: Math.min(0.026, dFlatC * 0.82),
      muted: Math.min(0.04, dFlatC * 1.2),
    },
    regime === 'pure-bw' ? STUDIO_MONOCHROME_DARK_TEXT : undefined,
  );

  let dAcc: string;
  let dAccText: string;
  let dAccCon: string;
  if (darkAccC <= 0) {
    let dL = 0.74;
    dAcc = oklchToHex(dL, 0, 0);
    if (contrastRatio(dAcc, dBgSurf) < 5.0) {
      dL = solveLightnessForContrast(5.0, dBgSurf, () => 0, 0, 'lighter', dL, 0.94);
      dAcc = oklchToHex(dL, 0, 0);
    }
    dAccText = dAcc;
    dAccCon = '#111111';
  } else {
    const isFieryRedOrange = darkAccHue >= 10 && darkAccHue <= 48 && darkAccC >= 0.12;
    let dAccLTarget = darkAccC < 0.075 ? 0.83 : isFieryRedOrange ? 0.675 : 0.755;
    if (darkAccHue >= 78 && darkAccHue <= 118 && darkAccC >= 0.11) {
      dAccLTarget = 0.85;
    }
    const dFn = (L: number) => Math.min(darkAccC, maxInGamutChroma(L, darkAccHue) * 0.9);
    let dL = dAccLTarget;
    dAcc = oklchToHex(dL, dFn(dL), darkAccHue);
    if (contrastRatio(dAcc, dBgSurf) < 5.0) {
      dL = solveLightnessForContrast(5.0, dBgSurf, dFn, darkAccHue, 'lighter', dL, 0.96);
      dAcc = oklchToHex(dL, dFn(dL), darkAccHue);
    }
    dAccText = dAcc;
    dAccCon = pickGuaranteedContrastInk(dAcc, darkAccHue);
  }

  // ── Synthesize Light Palette ──
  const lDC =
    lightDeepC <= 0 ? 0 : Math.min(lightDeepC, maxInGamutChroma(lightDeepL, lightBaseHue) * 0.86);
  const lSC =
    lightSurfC <= 0 ? 0 : Math.min(lightSurfC, maxInGamutChroma(lightSurfL, lightBaseHue) * 0.84);
  const lEC =
    lSC <= 0 ? 0 : Math.min(lSC * 0.42, maxInGamutChroma(lightElevL, lightBaseHue) * 0.78);
  const lBrdL = lightDeepL - 0.078;
  const lBC = lDC <= 0 ? 0 : Math.min(lDC * 0.9, maxInGamutChroma(lBrdL, lightBaseHue) * 0.82);

  const lBgDeep = oklchToHex(lightDeepL, lDC, lightBaseHue);
  const lBgSurf = oklchToHex(lightSurfL, lSC, lightBaseHue);
  const lBgElev = oklchToHex(lightElevL, lEC, lightBaseHue);
  const lBorder = oklchToHex(lBrdL, lBC, lightBaseHue);

  const {
    textStrong: lTStrong,
    textPrimary: lTPrim,
    textMuted: lTMuted,
  } = synthesizeLightTextScale(
    lBgDeep,
    lightBaseHue,
    {
      strong: Math.min(0.020, lDC * 0.32),
      primary: Math.min(0.028, lDC * 0.42),
      muted: Math.min(0.038, lDC * 0.52),
    },
    regime === 'pure-bw' ? STUDIO_MONOCHROME_LIGHT_TEXT : undefined,
  );

  let lAcc: string;
  let lAccText: string;
  const lAccCon = '#ffffff';
  if (lightAccC <= 0) {
    lAcc = oklchToHex(STUDIO_MONOCHROME_LIGHT_TEXT.textStrongL, 0, 0);
    lAccText = lAcc;
  } else {
    const lFn = (L: number) => Math.min(lightAccC, maxInGamutChroma(L, lightAccHue) * 0.9);
    let lUiL = solveLightnessForContrast(4.55, '#ffffff', lFn, lightAccHue, 'darker', 0.22, 0.72);
    lAcc = oklchToHex(lUiL, lFn(lUiL), lightAccHue);
    if (contrastRatio(lAcc, lBgSurf) < 3.6 || contrastRatio(lAcc, lBgDeep) < 3.2) {
      const targetSurfL = solveLightnessForContrast(
        3.6,
        lBgSurf,
        lFn,
        lightAccHue,
        'darker',
        0.2,
        lUiL,
      );
      const targetDeepL = solveLightnessForContrast(
        3.2,
        lBgDeep,
        lFn,
        lightAccHue,
        'darker',
        0.2,
        lUiL,
      );
      lUiL = Math.min(targetSurfL, targetDeepL);
      lAcc = oklchToHex(lUiL, lFn(lUiL), lightAccHue);
    }
    const lTxtL = solveLightnessForContrast(4.8, lBgDeep, lFn, lightAccHue, 'darker', 0.18, lUiL);
    lAccText = oklchToHex(lTxtL, lFn(lTxtL), lightAccHue);
  }

  const roundedDarkBaseH = Math.round(normalizeHueDeg(darkBaseHue));
  const roundedLightBaseH = Math.round(normalizeHueDeg(lightBaseHue));
  const roundedDarkAccH = Math.round(normalizeHueDeg(darkAccHue));
  const roundedLightAccH = Math.round(normalizeHueDeg(lightAccHue));

  const recipe: ThemeRecipe = {
    id: baseThemeId,
    baseHue: roundedDarkBaseH,
    accentHue: roundedDarkAccH,
    ...(roundedLightBaseH !== roundedDarkBaseH
      ? {
          lightBaseHue: roundedLightBaseH,
          paperSplitReason: 'Dual-tone cover bright half mapped to Light surfaces',
        }
      : {}),
    ...(roundedLightAccH !== roundedDarkAccH ? { lightAccentHue: roundedLightAccH } : {}),
    chromaProfile: classifyChromaProfile(Math.max(dFlatC, lDC)),
    accentVibrancy: classifyAccentVibrancy(Math.max(darkAccC, lightAccC)),
    surfaceMode: 'standard',
    darkCanvasL: Math.round(darkDeepL * 1000) / 1000,
    supportsColorMode: true,
  };

  const dark: ThemeColors = {
    bgDeep: dBgDeep,
    bgSurface: dBgSurf,
    bgElevated: dBgElev,
    border: dBorder,
    textMuted: dTMuted,
    textPrimary: dTPrim,
    textStrong: dTStrong,
    accent: dAcc,
    accentText: dAccText,
    accentContrast: dAccCon,
    accentSoft: hexToRgba(dAcc, 0.16),
  };

  const light: ThemeColors = {
    bgDeep: lBgDeep,
    bgSurface: lBgSurf,
    bgElevated: lBgElev,
    border: lBorder,
    textMuted: lTMuted,
    textPrimary: lTPrim,
    textStrong: lTStrong,
    accent: lAcc,
    accentText: lAccText,
    accentContrast: lAccCon,
    accentSoft: hexToRgba(lAcc, lDC > 0.04 ? 0.14 : 0.11),
  };

  return {
    recipe,
    dark,
    light,
    chromaticShare,
    meanChroma: meanC,
    coverLightness,
    regime,
  };
}

/**
 * True when two synthesized adaptive recipes are visually indistinguishable (within 1.5° hue,
 * 0.008 canvas lightness, and identical surface/vibrancy profiles). Used to suppress redundant
 * CSS transitions when switching between tracks on the same album with distinct blob URLs.
 */
export function areAdaptiveRecipesClose(a: ThemeRecipe | null, b: ThemeRecipe | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.chromaProfile !== b.chromaProfile) return false;
  if (a.accentVibrancy !== b.accentVibrancy) return false;
  if ((a.surfaceMode ?? 'standard') !== (b.surfaceMode ?? 'standard')) return false;
  if (Math.abs((a.darkCanvasL ?? 0.182) - (b.darkCanvasL ?? 0.182)) > 0.008) return false;
  if (a.chromaProfile !== 'achromatic') {
    if (hueDistanceDeg(a.baseHue, b.baseHue) > 1.5) return false;
    if (hueDistanceDeg(a.lightBaseHue ?? a.baseHue, b.lightBaseHue ?? b.baseHue) > 1.5) {
      return false;
    }
  }
  if (a.accentVibrancy !== 'achromatic') {
    if (hueDistanceDeg(a.accentHue, b.accentHue) > 1.5) return false;
    if (hueDistanceDeg(a.lightAccentHue ?? a.accentHue, b.lightAccentHue ?? b.accentHue) > 1.5) {
      return false;
    }
  }
  return true;
}

function classifyCoverLightnessBand(lightness: number): 'dark' | 'mid' | 'light' {
  if (lightness >= ADAPTIVE_SCHEME_LIGHT_THRESHOLD) return 'light';
  if (lightness <= ADAPTIVE_SCHEME_DARK_THRESHOLD) return 'dark';
  return 'mid';
}

/**
 * True when two extracted adaptive cover palettes are visually indistinguishable AND share
 * compatible coverLightness for auto-scheme Light/Dark switching (preventing Beacon AAA or
 * same-hue covers crossing the (0.44, 0.56) hysteresis thresholds from stalling auto-scheme).
 */
export function areAdaptivePalettesClose(
  a: AdaptiveCoverPalette | null,
  b: AdaptiveCoverPalette | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (!areAdaptiveRecipesClose(a.recipe, b.recipe)) return false;
  if (classifyCoverLightnessBand(a.coverLightness) !== classifyCoverLightnessBand(b.coverLightness)) {
    return false;
  }
  if (Math.abs(a.coverLightness - b.coverLightness) > 0.03) return false;
  return true;
}

/**
 * Bounded LRU cache for cover-derived palettes (steady-state cap, zero DOM dependencies).
 * Keys should include both the cover URL and surface mode (`standard` vs `aaa`).
 */
export class AdaptivePaletteCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, AdaptiveCoverPalette>();

  constructor(maxEntries = ADAPTIVE_THEME_CACHE_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string): AdaptiveCoverPalette | undefined {
    if (!key) return undefined;
    const hit = this.map.get(key);
    if (!hit) return undefined;
    // Promote to most-recently-used
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: AdaptiveCoverPalette): void {
    if (!key) return;
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }
}
