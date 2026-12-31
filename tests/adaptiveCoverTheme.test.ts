import { describe, expect, it } from 'vitest';
import {
  AdaptivePaletteCache,
  areAdaptivePalettesClose,
  areAdaptiveRecipesClose,
  auditAdaptivePalette,
  extractAdaptiveCoverPalette,
  type RgbaPixelSurface,
} from '../src/domain/adaptiveCoverTheme';
import {
  apcaContrast,
  auditThemeHarmony,
  contrastRatio,
  hexToOklch,
  hueDistanceDeg,
  oklchToHex,
} from '../src/domain/themeEngine';
import { DEFAULT_SETTINGS, parseSettings } from '../src/domain/settings';

function makeSolidSurface(
  r: number,
  g: number,
  b: number,
  a = 255,
  size = 24,
): RgbaPixelSurface {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { data, width: size, height: size };
}

function makeSplitSurface(
  topRgb: readonly [number, number, number],
  bottomRgb: readonly [number, number, number],
  splitRatio = 0.65,
  size = 32,
): RgbaPixelSurface {
  const data = new Uint8ClampedArray(size * size * 4);
  const splitY = Math.round(size * splitRatio);
  for (let y = 0; y < size; y++) {
    const [r, g, b] = y < splitY ? topRgb : bottomRgb;
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return { data, width: size, height: size };
}

function makeAccentBoxSurface(
  bgRgb: readonly [number, number, number],
  accentRgb: readonly [number, number, number],
  boxFraction = 0.05,
  size = 40,
): RgbaPixelSurface {
  const data = new Uint8ClampedArray(size * size * 4);
  const side = Math.max(2, Math.round(Math.sqrt(size * size * boxFraction)));
  const start = Math.floor((size - side) / 2);
  const end = start + side;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const isAcc = x >= start && x < end && y >= start && y < end;
      const [r, g, b] = isAcc ? accentRgb : bgRgb;
      const idx = (y * size + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return { data, width: size, height: size };
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hDeg / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hDeg < 60) [r, g, b] = [c, x, 0];
  else if (hDeg < 120) [r, g, b] = [x, c, 0];
  else if (hDeg < 180) [r, g, b] = [0, c, x];
  else if (hDeg < 240) [r, g, b] = [0, x, c];
  else if (hDeg < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

describe('adaptiveCoverTheme V4 perceptual extraction & WCAG guarantees', () => {
  it('returns null cleanly on empty, degenerate, or fully transparent inputs', () => {
    expect(extractAdaptiveCoverPalette({ data: new Uint8ClampedArray(0), width: 0, height: 0 })).toBeNull();
    expect(extractAdaptiveCoverPalette({ data: new Uint8ClampedArray(12), width: 4, height: 4 })).toBeNull();
    expect(extractAdaptiveCoverPalette(makeSolidSurface(255, 0, 0, 0, 16))).toBeNull();
  });

  it('maps pure graphic B&W covers to crisp achromatic surfaces and lifts Dark for bright white covers', () => {
    const darkBw = makeSplitSurface([18, 18, 18], [46, 46, 46], 0.7, 32);
    const brightBw = makeSplitSurface([240, 240, 240], [32, 32, 32], 0.85, 32);

    const resDark = extractAdaptiveCoverPalette(darkBw)!;
    const resBright = extractAdaptiveCoverPalette(brightBw)!;

    expect(resDark.regime).toBe('pure-bw');
    expect(resDark.recipe.chromaProfile).toBe('achromatic');
    expect(resDark.recipe.accentVibrancy).toBe('achromatic');
    // Matte studio silver Dark accent & softened headings avoid harsh white bloom on B&W covers;
    // Light monochrome lifts charcoal out of pitch-black crush identically to Neutral Light.
    expect(hexToOklch(resDark.dark.accent).L).toBeGreaterThanOrEqual(0.72);
    expect(hexToOklch(resDark.dark.accent).L).toBeLessThanOrEqual(0.78);
    expect(hexToOklch(resDark.dark.textStrong).L).toBeLessThanOrEqual(0.92);
    expect(hexToOklch(resDark.light.textStrong).L).toBeGreaterThanOrEqual(0.285);
    expect(hexToOklch(resDark.light.textPrimary).L).toBeGreaterThanOrEqual(0.36);
    expect(auditAdaptivePalette(resDark)).toEqual([]);

    expect(resBright.regime).toBe('pure-bw');
    expect(hexToOklch(resBright.dark.accent).L).toBeLessThanOrEqual(0.8);
    expect(auditAdaptivePalette(resBright)).toEqual([]);
    // Symmetric inverse softening: bright white cover lifts Dark canvas above pitch black
    expect(hexToOklch(resBright.dark.bgDeep).L).toBeGreaterThan(hexToOklch(resDark.dark.bgDeep).L + 0.04);
  });

  it('keeps near-neutral surfaces and pulls a vivid accent from a small color splash on a B&W cover', () => {
    const splash = makeAccentBoxSurface([20, 20, 20], [230, 38, 56], 0.05, 40);
    const res = extractAdaptiveCoverPalette(splash)!;
    expect(res.regime).toBe('mono-splash');
    expect(hexToOklch(res.dark.bgDeep).C).toBeLessThan(0.01);
    expect(hueDistanceDeg(res.recipe.accentHue, 24)).toBeLessThan(25);
    expect(auditAdaptivePalette(res)).toEqual([]);
  });

  it('maps misty desaturated forest covers to smoky olive-charcoal + warm mist-brass (no cyan noise blowup)', () => {
    // Misty cool-grey lower forest + faint warm grey-parchment sky (Blackwater Park-style)
    const misty = makeSplitSurface([192, 188, 178], [52, 64, 66], 0.35, 36);
    const res = extractAdaptiveCoverPalette(misty)!;
    expect(res.regime).toBe('atmospheric-mono');
    // Smoky olive-charcoal surface (~90°–106°) and warm mist-brass accent (~74°–86°), never cyan!
    expect(hueDistanceDeg(res.recipe.baseHue, 96)).toBeLessThan(18);
    expect(hueDistanceDeg(res.recipe.accentHue, 80)).toBeLessThan(14);
    expect(hexToOklch(res.dark.bgDeep).C).toBeLessThanOrEqual(0.022);
    expect(auditAdaptivePalette(res)).toEqual([]);
  });

  it('corrects dark navy-purple shift and preserves small royal-blue focal typography (The 59 Sound-style)', () => {
    // 94% very dark navy (OKLCH ~275°) + 6% bright royal blue title (#0962cf)
    const cover = makeAccentBoxSurface([18, 20, 62], [9, 98, 207], 0.06, 40);
    const res = extractAdaptiveCoverPalette(cover)!;
    expect(res.regime).toBe('chromatic');
    // Pulled out of lavender/violet (>= 270°) into royal/cobalt blue (~254°–266°)
    expect(res.recipe.baseHue).toBeLessThan(268);
    expect(hueDistanceDeg(res.recipe.accentHue, 258)).toBeLessThan(15);
    // Light mode stays calm crisp paper (inverse polarity), zero pastel-lavender washout
    expect(hexToOklch(res.light.bgDeep).C).toBeLessThan(0.018);
    expect(auditAdaptivePalette(res)).toEqual([]);
  });

  it('keeps dark terracotta surfaces smoked while allowing deep nocturnal cobalt (hue-aware dark chroma ceiling)', () => {
    const cobaltCover = makeAccentBoxSurface([16, 42, 138], [242, 102, 24], 0.14, 40);
    const terracottaCover = makeSolidSurface(132, 64, 34, 255, 36);

    const resCobalt = extractAdaptiveCoverPalette(cobaltCover)!;
    const resTerra = extractAdaptiveCoverPalette(terracottaCover)!;

    // Cobalt blue dives deep into space-blue; warm terracotta stays smoked (not heavy brown)
    expect(hexToOklch(resCobalt.dark.bgDeep).C).toBeGreaterThan(0.035);
    expect(hexToOklch(resTerra.dark.bgDeep).C).toBeLessThanOrEqual(0.022);
    // Cobalt cover promotes fiery orange secondary accent without pastel salmon washout
    expect(hueDistanceDeg(resCobalt.recipe.accentHue, 40)).toBeLessThan(20);
    expect(auditAdaptivePalette(resCobalt)).toEqual([]);
    expect(auditAdaptivePalette(resTerra)).toEqual([]);
  });

  it('splits dual-tone aqua/cobalt covers across Light and Dark surfaces and swaps complementary accents', () => {
    // Upper 42% bright turquoise pool + lower 58% deep underwater cobalt (Nevermind-style)
    const dual = makeSplitSurface([96, 212, 232], [18, 72, 198], 0.42, 40);
    const res = extractAdaptiveCoverPalette(dual)!;

    expect(res.regime).toBe('chromatic');
    // Light surface adopts bright aqua (~195°–225°) with rich pool tint; Dark stays deep ocean cobalt (~250°–266°)
    expect(hueDistanceDeg(res.recipe.lightBaseHue ?? res.recipe.baseHue, 210)).toBeLessThan(20);
    expect(hueDistanceDeg(res.recipe.baseHue, 258)).toBeLessThan(18);
    expect(hexToOklch(res.light.bgDeep).C).toBeGreaterThan(0.035);
    // Complementary cross-accents: Dark gets aqua highlight, Light gets cobalt ink
    expect(hueDistanceDeg(res.recipe.accentHue, 210)).toBeLessThan(22);
    expect(hueDistanceDeg(res.recipe.lightAccentHue ?? res.recipe.accentHue, 258)).toBeLessThan(22);
    expect(auditAdaptivePalette(res)).toEqual([]);
  });

  it('lifts Dark mode into warm coffee-mocha for light parchment covers while keeping Light tone-on-tone', () => {
    // 78% vintage cream parchment + 22% charcoal photography (Rumours-style)
    const parchment = makeSplitSurface([232, 220, 194], [44, 40, 36], 0.78, 40);
    const res = extractAdaptiveCoverPalette(parchment)!;

    expect(res.coverLightness).toBeGreaterThan(0.75);
    // Lifted cozy Dark canvas (L >= 0.23, noticeably brighter than dark-cover obsidian ~0.182)
    expect(hexToOklch(res.dark.bgDeep).L).toBeGreaterThanOrEqual(0.23);
    expect(hexToOklch(res.dark.bgDeep).C).toBeGreaterThanOrEqual(0.011);
    // Light mode embodies warm vintage parchment
    expect(hexToOklch(res.light.bgDeep).C).toBeGreaterThanOrEqual(0.024);
    expect(auditAdaptivePalette(res)).toEqual([]);
  });

  it('gives bright yellow + red covers sunny yellow Light surfaces and clean graphite + canary gold Dark', () => {
    // 90% canary yellow + 10% vivid red focal subject (Die Aerzte-style)
    const yellowRed = makeAccentBoxSurface([248, 226, 42], [218, 36, 32], 0.1, 40);
    const res = extractAdaptiveCoverPalette(yellowRed)!;

    // Light mode immerses in genuine sunny yellow with red secondary accent
    expect(hexToOklch(res.light.bgDeep).C).toBeGreaterThan(0.07);
    expect(hueDistanceDeg(res.recipe.lightAccentHue ?? res.recipe.accentHue, 29)).toBeLessThan(18);
    // Dark mode stays clean lifted warm graphite (no swamp-olive) + canary gold accent
    expect(hexToOklch(res.dark.bgDeep).C).toBeLessThanOrEqual(0.012);
    expect(hexToOklch(res.dark.bgDeep).L).toBeGreaterThanOrEqual(0.23);
    expect(hueDistanceDeg(res.recipe.accentHue, 100)).toBeLessThan(16);
    expect(auditAdaptivePalette(res)).toEqual([]);
  });

  it('guarantees 0 auditAdaptivePalette violations across an exhaustive 360-degree hue, saturation & lightness sweep', () => {
    const violations: string[] = [];
    for (let h = 0; h < 360; h += 5) {
      for (const [s, l] of [
        [0.15, 0.14],
        [0.15, 0.25],
        [0.35, 0.42],
        [0.65, 0.50],
        [0.92, 0.52],
        [0.95, 0.80],
        [0.30, 0.90],
      ] as const) {
        const [r, g, b] = hslToRgb(h, s, l);
        const res = extractAdaptiveCoverPalette(makeSolidSurface(r, g, b, 255, 16));
        if (!res) {
          violations.push(`h=${h} s=${s} l=${l}: returned null`);
          continue;
        }
        const issues = auditAdaptivePalette(res);
        if (issues.length > 0) {
          violations.push(
            `h=${h} s=${s} l=${l}: ${issues.map((i) => `${i.mode}/${i.rule}(${i.detail})`).join(', ')}`,
          );
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps bright chromatic covers inside the shared static anti-halation envelope and catches blooming regressions', () => {
    // Bright white/sky background + denim-blue foreground (lifted dark canvas L ~ 0.25)
    const brightBlue = makeSplitSurface([236, 240, 244], [62, 118, 168], 0.65, 40);
    const res = extractAdaptiveCoverPalette(brightBlue)!;

    expect(res.coverLightness).toBeGreaterThan(0.75);
    expect(hexToOklch(res.dark.bgDeep).L).toBeGreaterThanOrEqual(0.23);
    // Uses the exact same calibrated dark text scale as static themes (no bright-cover boost)
    expect(hexToOklch(res.dark.textPrimary).L).toBeLessThanOrEqual(0.86);
    expect(hexToOklch(res.dark.textStrong).L).toBeLessThanOrEqual(0.95);
    expect(Math.abs(apcaContrast(res.dark.textPrimary, res.dark.bgDeep))).toBeLessThanOrEqual(79.5);
    expect(Math.abs(apcaContrast(res.dark.textStrong, res.dark.bgDeep))).toBeLessThanOrEqual(96.5);
    expect(auditAdaptivePalette(res)).toEqual([]);

    // Regression proof: the old L=0.885 bright-cover boost slips past WCAG CR <= 14:1
    // but is caught by the shared APCA & lightness anti-halation contract
    const blooming = {
      ...res,
      dark: {
        ...res.dark,
        textPrimary: oklchToHex(0.885, 0.015, res.recipe.baseHue),
        textStrong: oklchToHex(0.955, 0.008, res.recipe.baseHue),
      },
    };
    const rules = auditAdaptivePalette(blooming).map((v) => v.rule);
    expect(rules).toContain('dark-anti-halation-lightness');
    expect(rules).toContain('dark-anti-halation-apca');

    // Inverse Light-mode check: bright yellow-green cover keeps dark ink out of pitch-black glare
    const brightYellowGreen = makeAccentBoxSurface([214, 232, 82], [218, 36, 32], 0.1, 40);
    const resLight = extractAdaptiveCoverPalette(brightYellowGreen)!;
    expect(hexToOklch(resLight.light.textStrong).L).toBeGreaterThanOrEqual(0.265);
    expect(hexToOklch(resLight.light.textPrimary).L).toBeGreaterThanOrEqual(0.345);
    expect(apcaContrast(resLight.light.textPrimary, resLight.light.bgSurface)).toBeLessThanOrEqual(89.5);
    expect(apcaContrast(resLight.light.textStrong, resLight.light.bgElevated)).toBeLessThanOrEqual(101.2);
    expect(auditAdaptivePalette(resLight)).toEqual([]);

    // Regression proof: the old L=0.210/0.315 jet-black Light ink is caught by the bipolar Light gate
    const harshLight = {
      ...resLight,
      light: {
        ...resLight.light,
        textPrimary: oklchToHex(0.315, 0.02, resLight.recipe.lightBaseHue ?? resLight.recipe.baseHue),
        textStrong: oklchToHex(0.21, 0.015, resLight.recipe.lightBaseHue ?? resLight.recipe.baseHue),
      },
    };
    const lightRules = auditAdaptivePalette(harshLight).map((v) => v.rule);
    expect(lightRules).toContain('light-anti-glare-lightness');
    expect(lightRules).toContain('light-anti-glare-apca');
  });

  it('preserves WCAG AAA >= 7:1 contrast when surfaceMode is aaa (Beacon high-contrast precedence)', () => {
    const cover = makeSolidSurface(42, 130, 228, 255, 24);
    const res = extractAdaptiveCoverPalette(cover, { baseThemeId: 'beacon', surfaceMode: 'aaa' })!;
    expect(res.recipe.surfaceMode).toBe('aaa');
    expect(auditThemeHarmony(res.recipe, res.dark, res.light)).toEqual([]);
    expect(auditAdaptivePalette(res)).toEqual([]);
    expect(contrastRatio(res.dark.accent, res.dark.bgSurface)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(res.light.accentText, res.light.bgDeep)).toBeGreaterThanOrEqual(7.0);
  });

  it('maintains bounded LRU eviction in AdaptivePaletteCache and deduplicates close recipes', () => {
    const cache = new AdaptivePaletteCache(2);
    const p1 = extractAdaptiveCoverPalette(makeSolidSurface(220, 40, 60, 255, 16))!;
    const p2 = extractAdaptiveCoverPalette(makeSolidSurface(40, 120, 220, 255, 16))!;
    const p3 = extractAdaptiveCoverPalette(makeSolidSurface(40, 190, 110, 255, 16))!;

    cache.set('k1', p1);
    cache.set('k2', p2);
    // Touch k1 so k2 becomes least-recently-used
    expect(cache.get('k1')).toBe(p1);
    cache.set('k3', p3);

    expect(cache.size).toBe(2);
    expect(cache.get('k2')).toBeUndefined();
    expect(cache.get('k1')).toBe(p1);
    expect(cache.get('k3')).toBe(p3);

    expect(areAdaptiveRecipesClose(p1.recipe, { ...p1.recipe, baseHue: p1.recipe.baseHue + 0.8 })).toBe(true);
    expect(areAdaptiveRecipesClose(p1.recipe, p2.recipe)).toBe(false);
    expect(
      areAdaptiveRecipesClose(p1.recipe, { ...p1.recipe, darkCanvasL: (p1.recipe.darkCanvasL ?? 0.18) + 0.04 }),
    ).toBe(false);

    // F5: Beacon AAA dark vs bright achromatic covers share identical AAA recipe except coverLightness;
    // areAdaptivePalettesClose MUST distinguish them so Auto Light/Dark never stalls.
    const darkAaa = extractAdaptiveCoverPalette(makeSolidSurface(24, 24, 24, 255, 16), {
      baseThemeId: 'beacon',
      surfaceMode: 'aaa',
    })!;
    const lightAaa = extractAdaptiveCoverPalette(makeSolidSurface(240, 240, 240, 255, 16), {
      baseThemeId: 'beacon',
      surfaceMode: 'aaa',
    })!;
    expect(areAdaptiveRecipesClose(darkAaa.recipe, lightAaa.recipe)).toBe(true);
    expect(areAdaptivePalettesClose(darkAaa, lightAaa)).toBe(false);
    expect(areAdaptivePalettesClose(darkAaa, { ...darkAaa })).toBe(true);
  });

  it('defaults adaptiveCoverTheme to true and normalizes persisted settings cleanly', () => {
    expect(DEFAULT_SETTINGS.adaptiveCoverTheme).toBe(true);
    expect(parseSettings({ adaptiveCoverTheme: false }).adaptiveCoverTheme).toBe(false);
    expect(parseSettings({ adaptiveCoverTheme: true }).adaptiveCoverTheme).toBe(true);
    expect(parseSettings({ adaptiveCoverTheme: 'yes' }).adaptiveCoverTheme).toBe(true);
    expect(parseSettings(null).adaptiveCoverTheme).toBe(true);
  });
});
