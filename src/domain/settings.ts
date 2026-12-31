import { normalizeColumnWidthsEm } from './columnWidths';
import { normalizeFontPresetId } from './fonts';
import { normalizeLanguageSetting } from './i18n';
import {
  normalizeDefaultPlaylistKey,
  normalizePinnedPlaylistKeys,
} from './playlistRoles';
import { FONT_SCALE_MAX, FONT_SCALE_MIN, UI_SCALE_MAX, UI_SCALE_MIN, clampScale } from './scale';
import { normalizeThemePresetId } from './themes';
import type { ColorMode, DensityMode, Settings, ThemePresetId } from './types';

export const SETTINGS_STORAGE_KEY = 'spotifoo-next.settings.v1';

export const SIDEBAR_WIDTH_MIN = 170;
export const SIDEBAR_WIDTH_MAX = 420;

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 1,
  language: 'auto',
  theme: 'miami',
  adaptiveCoverTheme: true,
  adaptiveCoverAutoScheme: false,
  colorMode: 'system',
  font: 'space-grotesk',
  uiScale: 1.0,
  fontScale: 1.0,
  density: 'normal',
  showGroupHeaders: true,
  showReleaseInfo: true,
  showCoverArt: true,
  fetchOnlineCoverArt: true,
  fetchOnlineLyrics: true,
  lyricsAutoScroll: true,
  showGridLines: true,
  showSpectrum: false,
  showPlayCount: true,
  showRating: true,
  showLyricsPanel: false,
  showQueuePanel: false,
  sidebarCollapsed: false,
  sidebarWidthPx: 0,
  pinnedPlaylistKeys: [],
  defaultPlaylistKey: null,
  columnWidthsEm: {},
};

const VALID_DENSITIES: ReadonlySet<string> = new Set<DensityMode>([
  'compact',
  'normal',
  'comfortable',
]);

function parseThemeId(value: unknown): ThemePresetId {
  return normalizeThemePresetId(value) ?? DEFAULT_SETTINGS.theme;
}

function isColorMode(value: unknown): value is ColorMode {
  return value === 'system' || value === 'dark' || value === 'light';
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Validates and normalizes untrusted JSON into a safe Settings object.
 * Replaces SpotiFoo's legacy 30-folder zero-byte filesystem scheme with one schema-checked record.
 */
export function parseSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const showQueuePanel = asBool(obj.showQueuePanel, DEFAULT_SETTINGS.showQueuePanel);
  const showLyricsPanel = showQueuePanel
    ? false
    : asBool(obj.showLyricsPanel, DEFAULT_SETTINGS.showLyricsPanel);

  const colorMode: ColorMode = isColorMode(obj.colorMode) ? obj.colorMode : DEFAULT_SETTINGS.colorMode;

  return {
    schemaVersion: 1,
    language: normalizeLanguageSetting(obj.language),
    theme: parseThemeId(obj.theme),
    adaptiveCoverTheme: asBool(obj.adaptiveCoverTheme, DEFAULT_SETTINGS.adaptiveCoverTheme),
    adaptiveCoverAutoScheme: asBool(
      obj.adaptiveCoverAutoScheme,
      DEFAULT_SETTINGS.adaptiveCoverAutoScheme,
    ),
    colorMode,
    font: normalizeFontPresetId(obj.font) ?? DEFAULT_SETTINGS.font,
    uiScale:
      typeof obj.uiScale === 'number'
        ? clampScale(obj.uiScale, UI_SCALE_MIN, UI_SCALE_MAX)
        : DEFAULT_SETTINGS.uiScale,
    fontScale:
      typeof obj.fontScale === 'number'
        ? clampScale(obj.fontScale, FONT_SCALE_MIN, FONT_SCALE_MAX)
        : DEFAULT_SETTINGS.fontScale,
    density:
      typeof obj.density === 'string' && VALID_DENSITIES.has(obj.density)
        ? (obj.density as DensityMode)
        : DEFAULT_SETTINGS.density,
    showGroupHeaders: asBool(obj.showGroupHeaders, DEFAULT_SETTINGS.showGroupHeaders),
    showReleaseInfo: asBool(obj.showReleaseInfo, DEFAULT_SETTINGS.showReleaseInfo),
    showCoverArt: asBool(obj.showCoverArt, DEFAULT_SETTINGS.showCoverArt),
    fetchOnlineCoverArt: asBool(obj.fetchOnlineCoverArt, DEFAULT_SETTINGS.fetchOnlineCoverArt),
    fetchOnlineLyrics: asBool(obj.fetchOnlineLyrics, DEFAULT_SETTINGS.fetchOnlineLyrics),
    lyricsAutoScroll: asBool(obj.lyricsAutoScroll, DEFAULT_SETTINGS.lyricsAutoScroll),
    showGridLines: asBool(obj.showGridLines, DEFAULT_SETTINGS.showGridLines),
    showSpectrum: asBool(obj.showSpectrum, DEFAULT_SETTINGS.showSpectrum),
    showPlayCount: asBool(obj.showPlayCount, DEFAULT_SETTINGS.showPlayCount),
    showRating: asBool(obj.showRating, DEFAULT_SETTINGS.showRating),
    showLyricsPanel,
    showQueuePanel,
    sidebarCollapsed: asBool(obj.sidebarCollapsed, DEFAULT_SETTINGS.sidebarCollapsed),
    sidebarWidthPx:
      typeof obj.sidebarWidthPx === 'number' &&
      Number.isFinite(obj.sidebarWidthPx) &&
      obj.sidebarWidthPx > 0
        ? Math.round(Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, obj.sidebarWidthPx)))
        : 0,
    pinnedPlaylistKeys: normalizePinnedPlaylistKeys(obj.pinnedPlaylistKeys),
    defaultPlaylistKey: normalizeDefaultPlaylistKey(obj.defaultPlaylistKey),
    columnWidthsEm: normalizeColumnWidthsEm(obj.columnWidthsEm),
  };
}

export function loadSettings(storage: Pick<Storage, 'getItem'> | null | undefined): Settings {
  if (!storage) return { ...DEFAULT_SETTINGS };
  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return parseSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  settings: Settings,
): void {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(parseSettings(settings)));
  } catch {
    // Storage quota or private mode failure: keep in-memory state functional.
  }
}
