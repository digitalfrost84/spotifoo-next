import type { ColorMode, ResolvedColorScheme, ThemePresetId } from './types';
import {
  STUDIO_MONOCHROME_DARK_TEXT,
  STUDIO_MONOCHROME_LIGHT_TEXT,
  type ThemeColors,
  type ThemeRecipe,
  synthesizeThemePair,
} from './themeEngine';

export type AdaptiveThemeStatus = 'off' | 'cover' | 'fallback';

export interface ThemePalette extends ThemeColors {
  id: ThemePresetId;
  colorScheme: ResolvedColorScheme;
  styleVariant?: 'rams';
  adaptiveStatus?: AdaptiveThemeStatus;
}

export type ThemeGroup = 'spotifoo' | 'openclaw' | 'curated';

export interface ThemeDefinition {
  id: ThemePresetId;
  label: string;
  group: ThemeGroup;
  supportsColorMode: boolean;
  defaultScheme: ResolvedColorScheme;
  styleVariant?: 'rams';
  recipe: ThemeRecipe;
  dark: ThemeColors;
  light?: ThemeColors;
}

interface ThemeMeta {
  label: string;
  group: ThemeGroup;
  defaultScheme: ResolvedColorScheme;
  styleVariant?: 'rams';
}

function defineTheme(meta: ThemeMeta, recipe: ThemeRecipe): ThemeDefinition {
  const { dark, light } = synthesizeThemePair(recipe);
  return {
    id: recipe.id,
    label: meta.label,
    group: meta.group,
    supportsColorMode: recipe.supportsColorMode,
    defaultScheme: meta.defaultScheme,
    styleVariant: meta.styleVariant,
    recipe,
    dark,
    ...(light ? { light } : {}),
  };
}

/**
 * All 27 themes (3 SpotiFoo originals, 10 OpenClaw-inspired themes, 14 classic & curated
 * palettes) synthesized through the unified OKLCH perceptual theme engine so every Dark
 * and Light mode shares calibrated surface steps, non-washout depth, tactile Light
 * elevation, dual UI/text accents, and verified Dark<->Light family harmony.
 */
export const THEME_DEFINITIONS: Record<ThemePresetId, ThemeDefinition> = {
  // ── Classic SpotiFoo Originals ──────────────────────────────────────────────
  'spotifoo-orange': defineTheme(
    {
      label: 'SpotiFoo Orange',
      group: 'spotifoo',
      defaultScheme: 'dark',
    },
    {
      id: 'spotifoo-orange',
      baseHue: 0,
      accentHue: 48,
      chromaProfile: 'achromatic',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.160,
      darkAccentL: 0.72,
      supportsColorMode: false,
    },
  ),
  'spotifoo-navy-lime': defineTheme(
    {
      label: 'SpotiFoo Navy Lime',
      group: 'spotifoo',
      defaultScheme: 'dark',
    },
    {
      id: 'spotifoo-navy-lime',
      baseHue: 256,
      accentHue: 134,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.175,
      darkAccentL: 0.80,
      supportsColorMode: false,
    },
  ),
  'spotifoo-magenta': defineTheme(
    {
      label: 'SpotiFoo Magenta',
      group: 'spotifoo',
      defaultScheme: 'dark',
    },
    {
      id: 'spotifoo-magenta',
      baseHue: 294,
      accentHue: 334,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.172,
      darkAccentL: 0.74,
      supportsColorMode: true,
      lightBaseHue: 86,
      lightChromaProfile: 'balanced',
      paperSplitReason: 'SpotiFoo 1.3.1 Cream Magenta heritage pairs dark plum with warm cream paper.',
    },
  ),

  // ── OpenClaw-Inspired Themes ────────────────────────────────────────────────
  miami: defineTheme(
    {
      label: 'Miami',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'miami',
      baseHue: 300,
      accentHue: 350,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.180,
      darkAccentL: 0.73,
      supportsColorMode: true,
    },
  ),
  claw: defineTheme(
    {
      label: 'OpenClaw',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'claw',
      baseHue: 265,
      accentHue: 24,
      chromaProfile: 'subtle',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.168,
      darkAccentL: 0.69,
      supportsColorMode: true,
    },
  ),
  knot: defineTheme(
    {
      label: 'Knot',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'knot',
      baseHue: 0,
      accentHue: 22,
      chromaProfile: 'achromatic',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.148,
      darkAccentL: 0.61,
      supportsColorMode: true,
    },
  ),
  dash: defineTheme(
    {
      label: 'Dash',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'dash',
      baseHue: 38,
      accentHue: 62,
      chromaProfile: 'balanced',
      accentVibrancy: 'balanced',
      darkCanvasL: 0.175,
      darkAccentL: 0.73,
      supportsColorMode: true,
    },
  ),
  absolutely: defineTheme(
    {
      label: 'Absolutely',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'absolutely',
      baseHue: 88,
      accentHue: 40,
      chromaProfile: 'subtle',
      accentVibrancy: 'balanced',
      darkCanvasL: 0.175,
      darkAccentL: 0.70,
      supportsColorMode: true,
    },
  ),
  tide: defineTheme(
    {
      label: 'Tide',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'tide',
      baseHue: 244,
      accentHue: 212,
      chromaProfile: 'balanced',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.175,
      darkAccentL: 0.75,
      supportsColorMode: true,
    },
  ),
  beacon: defineTheme(
    {
      label: 'Beacon (AAA)',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'beacon',
      baseHue: 0,
      accentHue: 82,
      chromaProfile: 'achromatic',
      accentVibrancy: 'vivid',
      surfaceMode: 'aaa',
      darkAccentL: 0.85,
      supportsColorMode: true,
    },
  ),
  phosphor: defineTheme(
    {
      label: 'Phosphor',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'phosphor',
      baseHue: 146,
      accentHue: 150,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.168,
      darkAccentL: 0.78,
      supportsColorMode: true,
    },
  ),
  crt: defineTheme(
    {
      label: 'CRT',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'crt',
      baseHue: 145,
      accentHue: 0,
      chromaProfile: 'achromatic',
      accentVibrancy: 'achromatic',
      darkCanvasL: 0.155,
      supportsColorMode: true,
    },
  ),
  manuscript: defineTheme(
    {
      label: 'Manuscript',
      group: 'openclaw',
      defaultScheme: 'dark',
    },
    {
      id: 'manuscript',
      baseHue: 80,
      accentHue: 260,
      chromaProfile: 'balanced',
      accentVibrancy: 'balanced',
      darkCanvasL: 0.178,
      darkAccentL: 0.74,
      supportsColorMode: true,
    },
  ),

  // ── Classic & Curated Themes ────────────────────────────────────────────────
  neutral: defineTheme(
    {
      label: 'Neutral',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'neutral',
      baseHue: 0,
      accentHue: 0,
      chromaProfile: 'achromatic',
      accentVibrancy: 'achromatic',
      darkCanvasL: 0.190,
      darkAccentL: 0.74,
      darkTextStrongL: STUDIO_MONOCHROME_DARK_TEXT.textStrongL,
      darkTextPrimaryL: STUDIO_MONOCHROME_DARK_TEXT.textPrimaryL,
      lightTextStrongL: STUDIO_MONOCHROME_LIGHT_TEXT.textStrongL,
      lightTextPrimaryL: STUDIO_MONOCHROME_LIGHT_TEXT.textPrimaryL,
      supportsColorMode: true,
    },
  ),
  rams: defineTheme(
    {
      label: 'Rams',
      group: 'curated',
      defaultScheme: 'dark',
      styleVariant: 'rams',
    },
    {
      id: 'rams',
      baseHue: 94,
      accentHue: 42,
      chromaProfile: 'subtle',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.172,
      darkAccentL: 0.70,
      supportsColorMode: true,
    },
  ),
  nord: defineTheme(
    {
      label: 'Nord',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'nord',
      baseHue: 256,
      accentHue: 222,
      chromaProfile: 'balanced',
      accentVibrancy: 'soft',
      darkCanvasL: 0.175,
      darkAccentL: 0.77,
      supportsColorMode: true,
    },
  ),
  catppuccin: defineTheme(
    {
      label: 'Catppuccin',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'catppuccin',
      baseHue: 282,
      accentHue: 302,
      chromaProfile: 'velvet',
      accentVibrancy: 'soft',
      darkCanvasL: 0.175,
      darkAccentL: 0.78,
      supportsColorMode: true,
    },
  ),
  gruvbox: defineTheme(
    {
      label: 'Gruvbox',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'gruvbox',
      baseHue: 66,
      accentHue: 108,
      chromaProfile: 'balanced',
      accentVibrancy: 'balanced',
      darkCanvasL: 0.175,
      darkAccentL: 0.77,
      supportsColorMode: true,
      lightBaseHue: 88,
      paperSplitReason: 'Classic Gruvbox pairs warm espresso-brown Dark with golden-parchment Light.',
    },
  ),
  'tokyo-night': defineTheme(
    {
      label: 'Tokyo Night',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'tokyo-night',
      baseHue: 272,
      accentHue: 256,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.174,
      darkAccentL: 0.73,
      supportsColorMode: true,
    },
  ),
  dracula: defineTheme(
    {
      label: 'Dracula',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'dracula',
      baseHue: 280,
      accentHue: 308,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.174,
      darkAccentL: 0.74,
      supportsColorMode: true,
      lightBaseHue: 92,
      lightChromaProfile: 'balanced',
      paperSplitReason: 'Official Dracula Dark + Alucard warm cream-parchment Light pairing.',
    },
  ),
  solarized: defineTheme(
    {
      label: 'Solarized',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'solarized',
      baseHue: 216,
      accentHue: 186,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.178,
      darkAccentL: 0.72,
      supportsColorMode: true,
      lightBaseHue: 92,
      lightChromaProfile: 'balanced',
      paperSplitReason: 'Classic Ethan Schoonover Solarized dark-petrol + warm-parchment duality.',
    },
  ),
  kanagawa: defineTheme(
    {
      label: 'Kanagawa',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'kanagawa',
      baseHue: 276,
      accentHue: 250,
      chromaProfile: 'balanced',
      accentVibrancy: 'soft',
      darkCanvasL: 0.175,
      darkAccentL: 0.74,
      supportsColorMode: true,
      lightBaseHue: 96,
      paperSplitReason: 'Kanagawa Wave (sumi-ink dark) paired with Lotus (warm Japanese paper light).',
    },
  ),
  'rose-pine': defineTheme(
    {
      label: 'Rosé Pine',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'rose-pine',
      baseHue: 292,
      accentHue: 12,
      chromaProfile: 'velvet',
      accentVibrancy: 'soft',
      darkCanvasL: 0.178,
      darkAccentL: 0.79,
      supportsColorMode: true,
      lightBaseHue: 48,
      lightChromaProfile: 'balanced',
      paperSplitReason: 'Rosé Pine Main (dusk aubergine) paired with Dawn (warm blush-ivory paper).',
    },
  ),
  everforest: defineTheme(
    {
      label: 'Everforest',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'everforest',
      baseHue: 156,
      accentHue: 126,
      chromaProfile: 'balanced',
      accentVibrancy: 'soft',
      darkCanvasL: 0.175,
      darkAccentL: 0.77,
      supportsColorMode: true,
      lightBaseHue: 102,
      paperSplitReason: 'Everforest pairs deep pine-slate Dark with warm botanical cream-sage Light.',
    },
  ),
  flexoki: defineTheme(
    {
      label: 'Flexoki',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'flexoki',
      baseHue: 82,
      accentHue: 186,
      chromaProfile: 'subtle',
      accentVibrancy: 'balanced',
      darkCanvasL: 0.168,
      darkAccentL: 0.73,
      supportsColorMode: true,
    },
  ),
  phthalo: defineTheme(
    {
      label: 'Phthalo',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'phthalo',
      baseHue: 172,
      accentHue: 169,
      chromaProfile: 'velvet',
      accentVibrancy: 'vivid',
      darkCanvasL: 0.180,
      darkAccentL: 0.76,
      supportsColorMode: true,
    },
  ),
  midnight: defineTheme(
    {
      label: 'AMOLED Midnight',
      group: 'curated',
      defaultScheme: 'dark',
    },
    {
      id: 'midnight',
      baseHue: 0,
      accentHue: 156,
      chromaProfile: 'achromatic',
      accentVibrancy: 'vivid',
      surfaceMode: 'oled',
      darkAccentL: 0.80,
      supportsColorMode: false,
    },
  ),
};

export function normalizeThemePresetId(value: unknown): ThemePresetId | null {
  if (typeof value !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(THEME_DEFINITIONS, value)) {
    return value as ThemePresetId;
  }
  return null;
}

export const THEME_LIST: ThemeDefinition[] = Object.values(THEME_DEFINITIONS);

export function resolveEffectiveColorScheme(
  colorMode: ColorMode,
  systemScheme: ResolvedColorScheme = 'dark',
): ResolvedColorScheme {
  return colorMode === 'system' ? systemScheme : colorMode;
}

export function resolveThemePalette(
  id: ThemePresetId,
  colorMode: ColorMode,
  systemScheme: ResolvedColorScheme = 'dark',
): ThemePalette {
  const def = THEME_DEFINITIONS[id] ?? THEME_DEFINITIONS['miami'];
  const effectiveMode: ResolvedColorScheme = def.supportsColorMode
    ? resolveEffectiveColorScheme(colorMode, systemScheme)
    : def.defaultScheme;
  const colors = effectiveMode === 'light' && def.light ? def.light : def.dark;
  return {
    id: def.id,
    colorScheme: effectiveMode,
    styleVariant: def.styleVariant,
    ...colors,
  };
}

export function applyThemeToRoot(
  root: HTMLElement,
  palette: ThemePalette,
  colorModeSetting?: ColorMode,
): void {
  if (root.style.colorScheme !== palette.colorScheme) {
    root.style.colorScheme = palette.colorScheme;
  }
  if (root.dataset.theme !== palette.id) {
    root.dataset.theme = palette.id;
  }
  if (root.dataset.colorMode !== palette.colorScheme) {
    root.dataset.colorMode = palette.colorScheme;
  }
  const nextModeSetting = colorModeSetting ?? palette.colorScheme;
  if (root.dataset.colorModeSetting !== nextModeSetting) {
    root.dataset.colorModeSetting = nextModeSetting;
  }
  const nextAdaptiveStatus = palette.adaptiveStatus ?? 'off';
  if (root.dataset.adaptiveTheme !== nextAdaptiveStatus) {
    root.dataset.adaptiveTheme = nextAdaptiveStatus;
  }
  if (palette.styleVariant) {
    if (root.dataset.styleVariant !== palette.styleVariant) {
      root.dataset.styleVariant = palette.styleVariant;
    }
  } else if ('styleVariant' in root.dataset) {
    delete root.dataset.styleVariant;
  }

  // Sync <meta name="color-scheme"> only when scheme actually changes (avoids :root:has() churn)
  const meta = root.ownerDocument?.querySelector('meta[name="color-scheme"]');
  if (meta && meta.getAttribute('content') !== palette.colorScheme) {
    meta.setAttribute('content', palette.colorScheme);
  }

  root.style.setProperty('--bg-deep', palette.bgDeep);
  root.style.setProperty('--bg-surface', palette.bgSurface);
  root.style.setProperty('--bg-elevated', palette.bgElevated);
  root.style.setProperty('--border', palette.border);
  root.style.setProperty('--text-muted', palette.textMuted);
  root.style.setProperty('--text-primary', palette.textPrimary);
  root.style.setProperty('--text-strong', palette.textStrong);
  root.style.setProperty('--accent', palette.accent);
  root.style.setProperty('--accent-text', palette.accentText);
  root.style.setProperty('--accent-contrast', palette.accentContrast);
  root.style.setProperty('--accent-soft', palette.accentSoft);
}
