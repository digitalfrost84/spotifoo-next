import type { FontPresetId } from './types';

export interface FontPreset {
  id: FontPresetId;
  /** Harmonized typography roles switched together (UI · Editorial · Mono). */
  rolesLabel: string;
  /** Self-hosted stylesheets inside ./fonts/ required by this pairing (empty for System). */
  cssFiles: readonly string[];
  uiStack: string;
  /** Used for album titles, track titles, Now Playing title & lyrics. */
  editorialStack: string;
  /** Used for Library Query / syntax inputs & code snippets. */
  monoStack: string;
  /** Optional OpenType feature settings on :root. */
  fontFeatures?: string;
}

const SYS_UI_FALLBACK =
  '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
const SYS_MONO_FALLBACK =
  'ui-monospace, SFMono-Regular, Menlo, Consolas, "Microsoft YaHei UI", "PingFang SC", "Noto Sans Mono CJK SC", monospace';

const MONO_JETBRAINS = `"JetBrains Mono", ${SYS_MONO_FALLBACK}`;
const MONO_RECURSIVE = `"Recursive", ${SYS_MONO_FALLBACK}`;
const MONO_COMMIT = `"Commit Mono", ${SYS_MONO_FALLBACK}`;
const MONO_MAPLE = `"Maple Mono", ${SYS_MONO_FALLBACK}`;
const MONO_SPACE = `"Space Mono", ${SYS_MONO_FALLBACK}`;
const MONO_OPENMONO = `"OpenMono", ${SYS_MONO_FALLBACK}`;
const MONO_IBM_PLEX = `"IBM Plex Mono", ${SYS_MONO_FALLBACK}`;
const MONO_INTEL_ONE = `"Intel One Mono", ${SYS_MONO_FALLBACK}`;
const MONO_SYSTEM = `Consolas, "Cascadia Mono", ${SYS_MONO_FALLBACK}`;

/**
 * Curated self-hosted SIL OFL Sans + Mono typography pairings (serif-free for
 * crisp dense playlist scanning) with per-font dark-mode optical weight calibration
 * and clean Cyrillic / Simplified Chinese system-sans fallbacks.
 */
export const FONT_PRESETS: Record<FontPresetId, FontPreset> = {
  studio: {
    id: 'studio',
    rolesLabel: 'Inter · JetBrains Mono',
    cssFiles: ['inter.css', 'jetbrains-mono.css'],
    uiStack: `"Inter", ${SYS_UI_FALLBACK}`,
    editorialStack: `"Inter", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_JETBRAINS,
    fontFeatures: '"cv02", "cv03", "cv04", "cv11"',
  },
  'space-grotesk': {
    id: 'space-grotesk',
    rolesLabel: 'Space Grotesk · Space Mono',
    cssFiles: ['space-grotesk.css', 'space-mono.css'],
    uiStack: `"Space Grotesk", ${SYS_UI_FALLBACK}`,
    editorialStack: `"Space Grotesk", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_SPACE,
  },
  atelier: {
    id: 'atelier',
    rolesLabel: 'Geist · Recursive',
    cssFiles: ['geist.css', 'recursive.css'],
    uiStack: `"Geist", ${SYS_UI_FALLBACK}`,
    editorialStack: `"Geist", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_RECURSIVE,
  },
  vinyl: {
    id: 'vinyl',
    rolesLabel: 'Plus Jakarta Sans · Commit Mono',
    cssFiles: ['plus-jakarta-sans.css', 'commit-mono.css'],
    uiStack: `"Plus Jakarta Sans", ${SYS_UI_FALLBACK}`,
    editorialStack: `"Plus Jakarta Sans", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_COMMIT,
  },
  figtree: {
    id: 'figtree',
    rolesLabel: 'Figtree · Maple Mono',
    cssFiles: ['figtree.css', 'maple-mono.css'],
    uiStack: `"Figtree", ${SYS_UI_FALLBACK}`,
    editorialStack: `"Figtree", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_MAPLE,
  },
  reader: {
    id: 'reader',
    rolesLabel: 'Public Sans · OpenMono',
    cssFiles: ['public-sans.css', 'openmono.css'],
    uiStack: `"Public Sans", ${SYS_UI_FALLBACK}`,
    editorialStack: `"Public Sans", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_OPENMONO,
  },
  industrial: {
    id: 'industrial',
    rolesLabel: 'IBM Plex Sans · IBM Plex Mono',
    cssFiles: ['ibm-plex-sans.css', 'ibm-plex-mono.css'],
    uiStack: `"IBM Plex Sans", ${SYS_UI_FALLBACK}`,
    editorialStack: `"IBM Plex Sans", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_IBM_PLEX,
  },
  hyperlegible: {
    id: 'hyperlegible',
    rolesLabel: 'Atkinson Hyperlegible · Intel One Mono',
    cssFiles: ['atkinson-hyperlegible.css', 'intel-one-mono.css'],
    uiStack: `"Atkinson Hyperlegible Next", ${SYS_UI_FALLBACK}`,
    editorialStack: `"Atkinson Hyperlegible Next", ${SYS_UI_FALLBACK}`,
    monoStack: MONO_INTEL_ONE,
  },
  system: {
    id: 'system',
    rolesLabel: 'Segoe UI Variable · Consolas',
    cssFiles: [],
    uiStack: SYS_UI_FALLBACK,
    editorialStack: SYS_UI_FALLBACK,
    monoStack: MONO_SYSTEM,
  },
};

export const FONT_LIST: FontPreset[] = Object.values(FONT_PRESETS);

export function normalizeFontPresetId(value: unknown): FontPresetId | null {
  if (typeof value !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(FONT_PRESETS, value)) {
    return value as FontPresetId;
  }
  return null;
}

const FONT_LINK_ATTR = 'data-sf-font-css';
const PREVIEW_LINK_ATTR = 'data-sf-font-preview';

function ensureStylesheetLink(doc: Document, cssFile: string, attr: string): void {
  const existing = doc.head.querySelector<HTMLLinkElement>(`link[${attr}="${cssFile}"]`);
  if (existing) return;
  const link = doc.createElement('link');
  link.setAttribute(attr, cssFile);
  link.rel = 'stylesheet';
  link.href = `./fonts/${cssFile}`;
  doc.head.appendChild(link);
}

export function applyFontToRoot(doc: Document, fontId: FontPresetId): void {
  const preset = FONT_PRESETS[fontId] ?? FONT_PRESETS['space-grotesk'];
  const root = doc.documentElement;
  root.dataset.font = preset.id;
  root.style.setProperty('--font-ui', preset.uiStack);
  root.style.setProperty('--font-chat', preset.editorialStack);
  root.style.setProperty('--font-mono', preset.monoStack);
  root.style.setProperty('--font-features', preset.fontFeatures ?? 'normal');

  // Remove any legacy single-link node left over from older versions
  doc.getElementById('sf-dynamic-font-css')?.remove();

  const wanted = new Set(preset.cssFiles);
  for (const link of Array.from(doc.head.querySelectorAll<HTMLLinkElement>(`link[${FONT_LINK_ATTR}]`))) {
    const file = link.getAttribute(FONT_LINK_ATTR);
    if (!file || !wanted.has(file)) {
      link.remove();
    }
  }
  for (const cssFile of preset.cssFiles) {
    ensureStylesheetLink(doc, cssFile, FONT_LINK_ATTR);
  }
}

/**
 * Lazily loads the local @font-face stylesheets for all curated pairings once the
 * Settings dialog opens, so every pairing card renders an authentic live sample.
 */
export function preloadPairingPreviews(doc: Document): void {
  const seen = new Set<string>();
  for (const preset of FONT_LIST) {
    for (const cssFile of preset.cssFiles) {
      if (seen.has(cssFile)) continue;
      seen.add(cssFile);
      if (doc.head.querySelector(`link[${FONT_LINK_ATTR}="${cssFile}"]`)) continue;
      ensureStylesheetLink(doc, cssFile, PREVIEW_LINK_ATTR);
    }
  }
}
