import { describe, expect, it } from 'vitest';
import {
  ADAPTIVE_FALLBACK_THEME_ID,
  ADAPTIVE_SCHEME_DARK_THRESHOLD,
  ADAPTIVE_SCHEME_LIGHT_THRESHOLD,
  isColorModeControlEnabled,
  resolveAdaptiveFallbackThemeId,
  resolveAppearanceState,
  selectColorModePatch,
  selectThemePresetPatch,
  toggleAdaptiveAutoSchemePatch,
  toggleAdaptiveCoverPatch,
} from '../src/domain/appearanceState';
import { DEFAULT_SETTINGS, parseSettings } from '../src/domain/settings';

describe('appearanceState formal state-machine contract', () => {
  it('defaults adaptiveCoverTheme to true and adaptiveCoverAutoScheme to false, normalizing persisted values', () => {
    expect(DEFAULT_SETTINGS.adaptiveCoverTheme).toBe(true);
    expect(DEFAULT_SETTINGS.adaptiveCoverAutoScheme).toBe(false);
    expect(parseSettings({ adaptiveCoverTheme: false }).adaptiveCoverTheme).toBe(false);
    expect(parseSettings({ adaptiveCoverAutoScheme: true }).adaptiveCoverAutoScheme).toBe(true);
    expect(parseSettings({ adaptiveCoverAutoScheme: 'cover' }).adaptiveCoverAutoScheme).toBe(false);
    expect(parseSettings({ theme: 'neutral' }).theme).toBe('neutral');
  });

  it('uses calibrated Neutral as the built-in adaptive fallback while preserving Beacon AAA precedence', () => {
    expect(ADAPTIVE_FALLBACK_THEME_ID).toBe('neutral');
    expect(resolveAdaptiveFallbackThemeId('miami')).toBe('neutral');
    expect(resolveAdaptiveFallbackThemeId('phthalo')).toBe('neutral');
    expect(resolveAdaptiveFallbackThemeId('spotifoo-orange')).toBe('neutral');
    expect(resolveAdaptiveFallbackThemeId('midnight')).toBe('neutral');
    expect(resolveAdaptiveFallbackThemeId('neutral')).toBe('neutral');
    expect(resolveAdaptiveFallbackThemeId('beacon')).toBe('beacon');
  });

  it('strictly respects System / Light / Dark across bright and dark covers when auto-scheme is OFF', () => {
    const base = {
      theme: 'miami' as const,
      colorMode: 'system' as const,
      adaptiveCoverTheme: true,
      adaptiveCoverAutoScheme: false,
    };

    // System=light must stay Light even when a pitch-dark cover plays
    const darkCoverOnLightSys = resolveAppearanceState(base, {
      systemColorScheme: 'light',
      coverStatus: 'cover',
      coverLightness: 0.08,
      previousEffectiveScheme: 'light',
    });
    expect(darkCoverOnLightSys.effectiveColorScheme).toBe('light');
    expect(darkCoverOnLightSys.schemeSource).toBe('mode');
    expect(darkCoverOnLightSys.colorModeControlEnabled).toBe(true);
    expect(darkCoverOnLightSys.fallbackThemeId).toBe('neutral');

    // System=dark must stay Dark even when a bright yellow cover plays
    const brightCoverOnDarkSys = resolveAppearanceState(base, {
      systemColorScheme: 'dark',
      coverStatus: 'cover',
      coverLightness: 1.0,
      previousEffectiveScheme: 'dark',
    });
    expect(brightCoverOnDarkSys.effectiveColorScheme).toBe('dark');
    expect(brightCoverOnDarkSys.schemeSource).toBe('mode');
  });

  it('switches Light/Dark by cover polarity with mid-lightness deadband when auto-scheme is ON', () => {
    const settings = {
      theme: 'nord' as const,
      colorMode: 'system' as const,
      adaptiveCoverTheme: true,
      adaptiveCoverAutoScheme: true,
    };

    // Header System/Light/Dark control is dimmed while cover governs polarity (zero dead clicks)
    expect(isColorModeControlEnabled(settings)).toBe(false);

    const bright = resolveAppearanceState(settings, {
      systemColorScheme: 'dark',
      coverStatus: 'cover',
      coverLightness: ADAPTIVE_SCHEME_LIGHT_THRESHOLD,
      previousEffectiveScheme: 'dark',
    });
    expect(bright.effectiveColorScheme).toBe('light');
    expect(bright.schemeSource).toBe('cover');

    // Mid-lightness cover (e.g. Sgt. Pepper at 0.50) preserves previous scheme ('light') -> no ping-pong
    const midFromLight = resolveAppearanceState(settings, {
      systemColorScheme: 'dark',
      coverStatus: 'cover',
      coverLightness: 0.5,
      previousEffectiveScheme: bright.effectiveColorScheme,
    });
    expect(midFromLight.effectiveColorScheme).toBe('light');

    const dark = resolveAppearanceState(settings, {
      systemColorScheme: 'light',
      coverStatus: 'cover',
      coverLightness: ADAPTIVE_SCHEME_DARK_THRESHOLD,
      previousEffectiveScheme: 'light',
    });
    expect(dark.effectiveColorScheme).toBe('dark');

    const midFromDark = resolveAppearanceState(settings, {
      systemColorScheme: 'light',
      coverStatus: 'cover',
      coverLightness: 0.5,
      previousEffectiveScheme: dark.effectiveColorScheme,
    });
    expect(midFromDark.effectiveColorScheme).toBe('dark');

    // When playback stops (fallback), Neutral gray card honors colorMode + systemColorScheme cleanly
    const stopped = resolveAppearanceState(settings, {
      systemColorScheme: 'light',
      coverStatus: 'fallback',
      coverLightness: null,
      previousEffectiveScheme: 'dark',
    });
    expect(stopped.paletteSource).toBe('fallback');
    expect(stopped.fallbackThemeId).toBe('neutral');
    expect(stopped.effectiveColorScheme).toBe('light');
    expect(stopped.schemeSource).toBe('mode');
  });

  it('preserves saved static theme on adaptive toggle round-trip while preset clicks switch directly with zero dead clicks', () => {
    const start = {
      ...DEFAULT_SETTINGS,
      theme: 'phthalo' as const,
      adaptiveCoverTheme: false,
      adaptiveCoverAutoScheme: true,
      colorMode: 'light' as const,
    };

    // Toggle adaptive ON then OFF preserves saved theme, colorMode, and autoScheme
    const toggledOn = { ...start, ...toggleAdaptiveCoverPatch(true) };
    expect(toggledOn.adaptiveCoverTheme).toBe(true);
    expect(toggledOn.theme).toBe('phthalo');
    const toggledBack = { ...toggledOn, ...toggleAdaptiveCoverPatch(false) };
    expect(toggledBack.adaptiveCoverTheme).toBe(false);
    expect(toggledBack.theme).toBe('phthalo');
    expect(toggledBack.adaptiveCoverAutoScheme).toBe(true);
    expect(toggledBack.colorMode).toBe('light');

    // Clicking a static preset (e.g. Neutral or Nord) while adaptive is ON switches cleanly to that preset
    const afterPresetPick = { ...toggledOn, ...selectThemePresetPatch('neutral') };
    expect(afterPresetPick.theme).toBe('neutral');
    expect(afterPresetPick.adaptiveCoverTheme).toBe(false);
    expect(afterPresetPick.adaptiveCoverAutoScheme).toBe(true);
    expect(afterPresetPick.colorMode).toBe('light');

    // Toggle autoScheme and colorMode individually
    const autoOff = { ...toggledOn, ...toggleAdaptiveAutoSchemePatch(false) };
    expect(isColorModeControlEnabled(autoOff)).toBe(true);
    const darkMode = { ...autoOff, ...selectColorModePatch('dark') };
    expect(darkMode.colorMode).toBe('dark');
    expect(darkMode.adaptiveCoverTheme).toBe(true);
  });

  it('eliminates dark-only fallback traps in adaptive mode because Neutral supports both Light and Dark', () => {
    const darkOnlySaved = {
      theme: 'spotifoo-orange' as const,
      colorMode: 'system' as const,
      adaptiveCoverTheme: true,
      adaptiveCoverAutoScheme: false,
    };

    // Adaptive ON enables top Color Scheme even when the saved static theme is dark-only
    expect(isColorModeControlEnabled(darkOnlySaved)).toBe(true);

    // While stopped (fallback) on System=light, Neutral Light applies cleanly (zero dark-only trap!)
    const fallbackRes = resolveAppearanceState(darkOnlySaved, {
      systemColorScheme: 'light',
      coverStatus: 'fallback',
      coverLightness: null,
    });
    expect(fallbackRes.paletteSource).toBe('fallback');
    expect(fallbackRes.fallbackThemeId).toBe('neutral');
    expect(fallbackRes.effectiveColorScheme).toBe('light');
    expect(fallbackRes.schemeSource).toBe('mode');

    // Static mode (adaptive OFF) still respects SpotiFoo Orange's dark-only nature
    const staticRes = resolveAppearanceState(
      { ...darkOnlySaved, adaptiveCoverTheme: false },
      { systemColorScheme: 'light', coverStatus: 'off', coverLightness: null },
    );
    expect(staticRes.paletteSource).toBe('preset');
    expect(staticRes.effectiveColorScheme).toBe('dark');
    expect(staticRes.schemeSource).toBe('theme-fixed');
    expect(staticRes.colorModeControlEnabled).toBe(false);
  });
});
