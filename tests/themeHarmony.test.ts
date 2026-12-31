import { describe, expect, it } from 'vitest';

import {
  apcaContrast,
  auditPaletteContrast,
  auditThemeHarmony,
  contrastRatio,
  hexToOklch,
  hueDistanceDeg,
  oklchToHex,
  synthesizeThemePair,
  TEXT_CONTRAST_ENVELOPES,
  type ThemeColors,
  type ThemeRecipe,
} from '../src/domain/themeEngine';
import { THEME_LIST } from '../src/domain/themes';

describe('OKLCH perceptual theme engine & Dark<->Light harmony contract', () => {
  it('enforces 0 harmony/contrast/uniformity violations across all 27 canonical themes', () => {
    const allViolations = THEME_LIST.flatMap((def) =>
      auditThemeHarmony(def.recipe, def.dark, def.light),
    );
    expect(allViolations).toEqual([]);
  });

  it('maintains uniform sidebar<->canvas section transitions across every standard theme in both Dark and Light', () => {
    const standard = THEME_LIST.filter((d) => (d.recipe.surfaceMode ?? 'standard') === 'standard');
    expect(standard.length).toBe(25);

    const darkSteps = standard.map((d) => hexToOklch(d.dark.bgSurface).L - hexToOklch(d.dark.bgDeep).L);
    const lightSteps = standard
      .filter((d) => d.light)
      .map((d) => hexToOklch(d.light!.bgSurface).L - hexToOklch(d.light!.bgDeep).L);

    expect(Math.max(...darkSteps) - Math.min(...darkSteps)).toBeLessThan(0.014);
    expect(Math.max(...lightSteps) - Math.min(...lightSteps)).toBeLessThan(0.014);
  });

  it('keeps Phthalo Dark and Phthalo Light tightly coupled in the same PG7 green/jade family', () => {
    const phthalo = THEME_LIST.find((d) => d.id === 'phthalo')!;
    expect(phthalo.light).toBeDefined();

    const dBg = hexToOklch(phthalo.dark.bgDeep);
    const lBg = hexToOklch(phthalo.light!.bgDeep);
    const dAcc = hexToOklch(phthalo.dark.accent);
    const lAcc = hexToOklch(phthalo.light!.accent);

    expect(hueDistanceDeg(dBg.H, lBg.H)).toBeLessThan(10);
    expect(hueDistanceDeg(dAcc.H, lAcc.H)).toBeLessThan(10);
    expect(lBg.C).toBeGreaterThanOrEqual(0.02);
    expect(lAcc.C).toBeGreaterThanOrEqual(0.09);
    expect(contrastRatio(phthalo.light!.accentText, phthalo.light!.bgDeep)).toBeGreaterThanOrEqual(4.7);
    expect(contrastRatio(phthalo.light!.accentContrast, phthalo.light!.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it('calibrates Neutral as an achromatic studio gray card without dark-mode white bloom while keeping CRT untouched', () => {
    const neutral = THEME_LIST.find((d) => d.id === 'neutral')!;
    const crt = THEME_LIST.find((d) => d.id === 'crt')!;
    expect(neutral).toBeDefined();
    expect(neutral.supportsColorMode).toBe(true);
    expect(neutral.light).toBeDefined();

    // Pure achromatic surfaces & accents (exact R=G=B gray with C ≈ 0 in Dark and Light)
    for (const hex of [
      neutral.dark.bgDeep,
      neutral.dark.bgSurface,
      neutral.dark.accent,
      neutral.light!.bgDeep,
      neutral.light!.bgSurface,
      neutral.light!.accent,
    ]) {
      expect(hex.slice(1, 3)).toBe(hex.slice(3, 5));
      expect(hex.slice(3, 5)).toBe(hex.slice(5, 7));
      expect(hexToOklch(hex).C).toBeLessThan(1e-5);
    }

    // Calibrated anti-bloom Dark & anti-glare Light studio monochrome (calm on both polarities)
    const neutralDarkAccCr = contrastRatio(neutral.dark.accent, neutral.dark.bgSurface);
    expect(neutralDarkAccCr).toBeGreaterThanOrEqual(7.0);
    expect(neutralDarkAccCr).toBeLessThan(9.0);
    expect(hexToOklch(neutral.dark.bgDeep).L).toBeGreaterThan(hexToOklch(crt.dark.bgDeep).L + 0.025);
    expect(hexToOklch(neutral.dark.textStrong).L).toBeLessThan(hexToOklch(crt.dark.textStrong).L);
    expect(hexToOklch(neutral.light!.textStrong).L).toBeGreaterThanOrEqual(0.285);
    expect(hexToOklch(neutral.light!.textPrimary).L).toBeGreaterThanOrEqual(0.36);
    expect(contrastRatio(neutral.dark.accentContrast, neutral.dark.accent)).toBeGreaterThanOrEqual(7.0);

    // CRT retro preset remains untouched
    expect(hexToOklch(crt.dark.accent).L).toBeGreaterThan(0.88);
  });

  it('proves the harmony gate catches broken Dark, broken Light, and mismatched Dark<->Light edits', () => {
    const baseRecipe: ThemeRecipe = {
      id: 'phthalo',
      baseHue: 172,
      accentHue: 169,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      supportsColorMode: true,
    };
    const { dark, light } = synthesizeThemePair(baseRecipe);
    expect(auditThemeHarmony(baseRecipe, dark, light)).toEqual([]);

    const foggyDark: ThemeColors = { ...dark, bgDeep: '#232a2e', bgSurface: '#2d353b', bgElevated: '#343f44' };
    expect(auditThemeHarmony(baseRecipe, foggyDark, light).map((v) => v.rule)).toContain(
      'dark-anti-washout-canvas',
    );

    const wireframeDark: ThemeColors = { ...dark, border: '#285247' };
    expect(auditThemeHarmony(baseRecipe, wireframeDark, light).map((v) => v.rule)).toContain(
      'dark-no-wireframe-chroma-escalation',
    );

    const deadInkLight: ThemeColors = { ...light!, accent: '#14362c' };
    expect(auditThemeHarmony(baseRecipe, dark, deadInkLight).map((v) => v.rule)).toContain(
      'light-accent-vibrancy-floor',
    );

    const beigeLight: ThemeColors = { ...light!, bgDeep: '#e8e5dc', bgSurface: '#f5f3ec' };
    const clashRules = auditThemeHarmony(baseRecipe, dark, beigeLight).map((v) => v.rule);
    expect(clashRules).toContain('pair-surface-hue-harmony');
    expect(clashRules).toContain('pair-light-atmosphere-presence');

    const wrongAccentLight: ThemeColors = { ...light!, accent: '#c85016', accentText: '#a74315' };
    expect(auditThemeHarmony(baseRecipe, dark, wrongAccentLight).map((v) => v.rule)).toContain(
      'pair-accent-hue-harmony',
    );

    const flatLight: ThemeColors = { ...light!, bgDeep: light!.bgSurface };
    expect(auditThemeHarmony(baseRecipe, dark, flatLight).map((v) => v.rule)).toContain(
      'light-uniform-section-transition',
    );

    // Anti-halation gate catches overbright dark-mode text even when WCAG CR stays <= 14:1
    const overbrightDark: ThemeColors = {
      ...dark,
      textPrimary: oklchToHex(0.885, 0.015, 240),
      textStrong: oklchToHex(0.96, 0.01, 240),
    };
    const halationRules = auditThemeHarmony(baseRecipe, overbrightDark, light).map((v) => v.rule);
    expect(halationRules).toContain('dark-anti-halation-lightness');
    expect(halationRules).toContain('dark-anti-halation-apca');

    // Inverse Light-mode anti-glare gate catches harsh jet-black ink (#181818 / L=0.210, L=0.315)
    const harshBlackLight: ThemeColors = {
      ...light!,
      textPrimary: oklchToHex(0.315, 0.015, 172),
      textStrong: oklchToHex(0.21, 0.01, 172),
    };
    const lightGlareRules = auditThemeHarmony(baseRecipe, dark, harshBlackLight).map((v) => v.rule);
    expect(lightGlareRules).toContain('light-anti-glare-lightness');
    expect(lightGlareRules).toContain('light-anti-glare-apca');
    expect(auditPaletteContrast('dark', dark)).toEqual([]);
    expect(auditPaletteContrast('light', light!)).toEqual([]);
    expect(TEXT_CONTRAST_ENVELOPES.light.strongLBound).toBeGreaterThanOrEqual(0.25);

    // APCA sign polarity & identity sanity
    expect(apcaContrast('#c7d1d8', '#1b242a')).toBeLessThan(-70);
    expect(apcaContrast('#1b242a', '#f2f5f7')).toBeGreaterThan(80);
    expect(apcaContrast('#808080', '#808080')).toBe(0);
  });
});
