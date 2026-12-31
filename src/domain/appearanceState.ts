import {
  THEME_DEFINITIONS,
  resolveEffectiveColorScheme,
  type AdaptiveThemeStatus,
} from './themes';
import type { ColorMode, ResolvedColorScheme, Settings, ThemePresetId } from './types';

/**
 * Calibrated photography gray-card fallback used whenever Adaptive Cover Theme is active
 * and no album cover is currently playing (stopped, missing artwork, or decode failure).
 * Neutral supports both Light and Dark, preventing dark-only fallback traps and keeping
 * cover-to-idle transitions free of arbitrary chromatic jumps.
 */
export const ADAPTIVE_FALLBACK_THEME_ID: ThemePresetId = 'neutral';

/**
 * Hysteresis thresholds for optional cover-driven Light/Dark switching
 * (`adaptiveCoverAutoScheme: true`). Mid-brightness covers inside (0.44, 0.56) hold the
 * previous resolved color scheme so borderline artwork never ping-pongs Light <-> Dark.
 */
export const ADAPTIVE_SCHEME_LIGHT_THRESHOLD = 0.56;
export const ADAPTIVE_SCHEME_DARK_THRESHOLD = 0.44;

export type AppearanceSettingsSlice = Pick<
  Settings,
  'theme' | 'colorMode' | 'adaptiveCoverTheme' | 'adaptiveCoverAutoScheme'
>;

export interface AppearanceRuntimeInput {
  readonly systemColorScheme: ResolvedColorScheme;
  readonly coverStatus: AdaptiveThemeStatus;
  /** Cover lightness in [0, 1] when `coverStatus === 'cover'`, else null. */
  readonly coverLightness: number | null;
  /** Prior effective scheme used as deadband anchor when cover lightness is mid-range. */
  readonly previousEffectiveScheme?: ResolvedColorScheme | null;
}

export type EffectiveSchemeSource = 'cover' | 'mode' | 'theme-fixed';
export type ActivePaletteSource = 'cover' | 'fallback' | 'preset';

export interface ResolvedAppearanceState {
  /** Which Light/Dark scheme is actually rendered right now. */
  readonly effectiveColorScheme: ResolvedColorScheme;
  /** Which authority decided `effectiveColorScheme`. */
  readonly schemeSource: EffectiveSchemeSource;
  /** Whether the rendered palette comes from the live cover, the adaptive fallback, or static preset. */
  readonly paletteSource: ActivePaletteSource;
  /**
   * Theme preset used whenever Adaptive Cover Theme is ON and no cover is active:
   * calibrated `neutral` by default, or `beacon` when WCAG AAA high-contrast precedence applies.
   */
  readonly fallbackThemeId: ThemePresetId;
  /**
   * Whether the top System/Light/Dark segmented control is interactive:
   * - Static mode: enabled iff the active preset supports Light & Dark.
   * - Adaptive mode: enabled iff `adaptiveCoverAutoScheme` is OFF (preventing dead clicks).
   */
  readonly colorModeControlEnabled: boolean;
}

/**
 * Resolves the adaptive idle fallback preset while preserving WCAG AAA high-contrast
 * precedence whenever the user's saved base theme is `beacon`.
 */
export function resolveAdaptiveFallbackThemeId(baseThemeId: ThemePresetId): ThemePresetId {
  const def = THEME_DEFINITIONS[baseThemeId] ?? THEME_DEFINITIONS['miami'];
  return def.recipe.surfaceMode === 'aaa' ? def.id : ADAPTIVE_FALLBACK_THEME_ID;
}

/**
 * Pure predicate deciding whether the System/Light/Dark selector is interactive.
 * Depends solely on durable user settings so header chrome never flickers on playback start/stop.
 */
export function isColorModeControlEnabled(
  settings: Pick<Settings, 'theme' | 'adaptiveCoverTheme' | 'adaptiveCoverAutoScheme'>,
): boolean {
  if (settings.adaptiveCoverTheme) {
    return !settings.adaptiveCoverAutoScheme;
  }
  const def = THEME_DEFINITIONS[settings.theme] ?? THEME_DEFINITIONS['miami'];
  return def.supportsColorMode;
}

/**
 * Pure deterministic resolver for the active Light/Dark scheme, palette source, and control gating.
 */
export function resolveAppearanceState(
  settings: AppearanceSettingsSlice,
  runtime: AppearanceRuntimeInput,
): ResolvedAppearanceState {
  const def = THEME_DEFINITIONS[settings.theme] ?? THEME_DEFINITIONS['miami'];
  const fallbackThemeId = resolveAdaptiveFallbackThemeId(settings.theme);
  const modeScheme = resolveEffectiveColorScheme(settings.colorMode, runtime.systemColorScheme);
  const colorModeControlEnabled = isColorModeControlEnabled(settings);

  if (settings.adaptiveCoverTheme) {
    if (runtime.coverStatus === 'cover') {
      if (settings.adaptiveCoverAutoScheme && runtime.coverLightness !== null) {
        let effectiveColorScheme: ResolvedColorScheme;
        if (runtime.coverLightness >= ADAPTIVE_SCHEME_LIGHT_THRESHOLD) {
          effectiveColorScheme = 'light';
        } else if (runtime.coverLightness <= ADAPTIVE_SCHEME_DARK_THRESHOLD) {
          effectiveColorScheme = 'dark';
        } else {
          effectiveColorScheme = runtime.previousEffectiveScheme ?? modeScheme;
        }
        return {
          effectiveColorScheme,
          schemeSource: 'cover',
          paletteSource: 'cover',
          fallbackThemeId,
          colorModeControlEnabled,
        };
      }

      return {
        effectiveColorScheme: modeScheme,
        schemeSource: 'mode',
        paletteSource: 'cover',
        fallbackThemeId,
        colorModeControlEnabled,
      };
    }

    // Built-in Neutral and Beacon (AAA) fallbacks both support Light & Dark, so adaptive idle
    // playback always honors the user's System / Light / Dark selection without dark-only traps.
    return {
      effectiveColorScheme: modeScheme,
      schemeSource: 'mode',
      paletteSource: 'fallback',
      fallbackThemeId,
      colorModeControlEnabled,
    };
  }

  if (def.supportsColorMode) {
    return {
      effectiveColorScheme: modeScheme,
      schemeSource: 'mode',
      paletteSource: 'preset',
      fallbackThemeId,
      colorModeControlEnabled,
    };
  }

  return {
    effectiveColorScheme: def.defaultScheme,
    schemeSource: 'theme-fixed',
    paletteSource: 'preset',
    fallbackThemeId,
    colorModeControlEnabled,
  };
}

/**
 * Pure Settings patch builders.
 * - Clicking a static preset card (including Neutral) activates that preset directly and exits
 *   adaptive cover mode so no preset click is ever a silent no-op.
 * - Toggling `adaptiveCoverTheme` ON/OFF preserves `theme`, `colorMode`, and
 *   `adaptiveCoverAutoScheme` cleanly so unchecking restores the user's saved static theme.
 */
export function selectThemePresetPatch(theme: ThemePresetId): Partial<Settings> {
  return { theme, adaptiveCoverTheme: false };
}

export function toggleAdaptiveCoverPatch(enabled: boolean): Partial<Settings> {
  return { adaptiveCoverTheme: enabled };
}

export function toggleAdaptiveAutoSchemePatch(enabled: boolean): Partial<Settings> {
  return { adaptiveCoverAutoScheme: enabled };
}

export function selectColorModePatch(colorMode: ColorMode): Partial<Settings> {
  return { colorMode };
}
