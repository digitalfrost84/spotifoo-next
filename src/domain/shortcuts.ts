import type { MessageKey } from './i18n';

export type ShortcutGroupId = 'window' | 'playlist' | 'playlists' | 'playback';

/**
 * Execution scope for each keyboard shortcut:
 * - `global`: active everywhere (including over non-confirm dialogs)
 * - `workspace`: active whenever no modal `<dialog>` is open
 * - `non-text`: active outside modal dialogs and text-entry inputs (`<input type="text|search|...">`, `<textarea>`, `contenteditable`)
 * - `non-action`: active outside modal dialogs, text-entry inputs, and native clickable controls (`<button>`, `<a>`, `<select>`, checkboxes)
 * - `playlist`: active on the playlist track list (and forwarded globally when focus rests on non-input chrome)
 * - `dialog-libsearch`: active anywhere inside the Media Library Search `<dialog>`
 */
export type ShortcutScope =
  | 'global'
  | 'workspace'
  | 'non-text'
  | 'non-action'
  | 'playlist'
  | 'dialog-libsearch';

export interface ShortcutSpec {
  readonly id: string;
  readonly group: ShortcutGroupId;
  readonly scope: ShortcutScope;
  readonly keyLabelKey: MessageKey;
  readonly descKey: MessageKey;
  /** Canonical shortcut tokens used for matcher helpers, host reservation, and doc/UI drift checks. */
  readonly tokens: readonly string[];
  /** Locale message keys (tooltips, placeholders, inline `<kbd>` badges) that advertise this shortcut in the UI. */
  readonly uiHintKeys?: readonly MessageKey[];
}

export interface ShortcutGroupSpec {
  readonly id: ShortcutGroupId;
  readonly titleKey: MessageKey;
  readonly items: readonly ShortcutSpec[];
}

export interface KeyboardEventLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

export interface ShortcutTargetLike {
  readonly tagName?: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
  readonly getAttribute?: (name: string) => string | null;
}

const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'range',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'color',
  'file',
  'image',
  'hidden',
]);

const NATIVE_ACTION_INPUT_TYPES: ReadonlySet<string> = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'color',
  'file',
  'image',
]);

/**
 * Returns `true` strictly for text-editing targets (`<textarea>`, `contenteditable`,
 * and text-like `<input>` controls). Non-text inputs such as `<input type="range">`
 * (Seekbar / Volume slider) or `<input type="checkbox">` return `false` so single-key
 * and modified shortcuts (`Space`, `M`, `/`, `?`, `F2`, `Shift+Arrow`, `Esc`) keep
 * working immediately after dragging sliders.
 */
export function isTextEntryTarget(target: ShortcutTargetLike | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const rawType = (target.type || target.getAttribute?.('type') || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(rawType);
  }
  return false;
}

/**
 * Returns `true` for interactive controls where pressing unmodified `Space` triggers
 * a native browser activation (`<button>`, `<a>`, `<select>`, `<summary>`, checkboxes,
 * radios). Intentionally excludes `<input type="range">` so `Space` toggles Play/Pause
 * after adjusting volume or seeking.
 */
export function isNativeActionTarget(target: ShortcutTargetLike | null | undefined): boolean {
  if (!target) return false;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SELECT' || tag === 'SUMMARY') return true;
  // Note: intentionally do NOT match role="listbox" or role="option" here because
  // the main playlist scroller (.sf-scroller) uses role="listbox" and Space toggles Play/Pause there.
  const role = (target.getAttribute?.('role') || '').toLowerCase();
  if (role === 'combobox') return true;
  if (tag === 'INPUT') {
    const rawType = (target.type || target.getAttribute?.('type') || 'text').toLowerCase();
    return NATIVE_ACTION_INPUT_TYPES.has(rawType);
  }
  return false;
}

export const SHORTCUT_GROUPS: readonly ShortcutGroupSpec[] = [
  {
    id: 'window',
    titleKey: 'shortcuts.groupWindow',
    items: [
      { id: 'titleDbl', group: 'window', scope: 'global', keyLabelKey: 'shortcuts.k.titleDbl', descKey: 'shortcuts.d.titleDbl', tokens: [] },
      { id: 'sysMenu', group: 'window', scope: 'global', keyLabelKey: 'shortcuts.k.sysMenu', descKey: 'shortcuts.d.sysMenu', tokens: ['Alt+Space'] },
      { id: 'fullscreen', group: 'window', scope: 'global', keyLabelKey: 'shortcuts.k.fullscreen', descKey: 'shortcuts.d.fullscreen', tokens: ['F11'] },
      {
        id: 'esc',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.esc',
        descKey: 'shortcuts.d.esc',
        tokens: ['Esc'],
        uiHintKeys: [
          'confirm.cancelEsc',
          'topbar.searchTitle',
          'topbar.searchClearTitle',
          'sidebar.filterTitle',
          'sidebar.filterClearTitle',
          'playlist.clearSelectionTitle',
          'playlist.kbdClearSelection',
          'queue.closeTitle',
          'lyrics.closeTitle',
          'settings.closeTitle',
          'shortcuts.closeTitle',
          'libsearch.closeTitle',
        ],
      },
      {
        id: 'sidebar',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.sidebar',
        descKey: 'shortcuts.d.sidebar',
        tokens: ['Ctrl+B'],
        uiHintKeys: ['topbar.toggleSidebarTitle'],
      },
      {
        id: 'queue',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.queue',
        descKey: 'shortcuts.d.queue',
        tokens: ['Ctrl+Shift+Q'],
        uiHintKeys: ['topbar.queueTitleEmpty', 'topbar.queueTitleCount', 'queue.closeTitle', 'queue.closeTitleNoEsc'],
      },
      {
        id: 'lyrics',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.lyrics',
        descKey: 'shortcuts.d.lyrics',
        tokens: ['Ctrl+Shift+L'],
        uiHintKeys: ['topbar.lyricsTitle', 'lyrics.closeTitle', 'lyrics.closeTitleNoEsc'],
      },
      {
        id: 'search',
        group: 'window',
        scope: 'workspace',
        keyLabelKey: 'shortcuts.k.search',
        descKey: 'shortcuts.d.search',
        tokens: ['Ctrl+F', 'Ctrl+K', 'F3', '/'],
        uiHintKeys: ['topbar.searchPlaceholder', 'topbar.searchTitle'],
      },
      {
        id: 'libSearch',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.libSearch',
        descKey: 'shortcuts.d.libSearch',
        tokens: ['Ctrl+L', 'Ctrl+Shift+F'],
        uiHintKeys: ['topbar.libraryTitle'],
      },
      {
        id: 'libCreate',
        group: 'window',
        scope: 'dialog-libsearch',
        keyLabelKey: 'shortcuts.k.libCreate',
        descKey: 'shortcuts.d.libCreate',
        tokens: ['Ctrl+Enter'],
        uiHintKeys: ['libsearch.btnAutoTitle'],
      },
      {
        id: 'prefs',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.prefs',
        descKey: 'shortcuts.d.prefs',
        tokens: ['Ctrl+,', 'Ctrl+P'],
        uiHintKeys: ['topbar.settingsTitle', 'settings.hostHintKbd', 'settings.btnFb2kPrefs', 'shortcuts.btnHostPrefsTitle', 'bridge.libraryDisabled'],
      },
      {
        id: 'zoom',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.zoom',
        descKey: 'shortcuts.d.zoom',
        tokens: ['Ctrl++', 'Ctrl+-', 'Ctrl+−', 'Ctrl+0', 'Ctrl +', 'Ctrl −', 'Ctrl 0'],
        uiHintKeys: ['topbar.zoomOutTitle', 'topbar.zoomResetTitle', 'topbar.zoomInTitle', 'topbar.scaleTriggerTitle', 'topbar.scaleHint'],
      },
      {
        id: 'help',
        group: 'window',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.help',
        descKey: 'shortcuts.d.help',
        tokens: ['F1', '?'],
        uiHintKeys: ['topbar.shortcutsTitle'],
      },
    ],
  },
  {
    id: 'playlist',
    titleKey: 'shortcuts.groupPlaylist',
    items: [
      { id: 'nav', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.nav', descKey: 'shortcuts.d.nav', tokens: ['↑', '↓', 'PgUp', 'PgDn', 'Home', 'End'] },
      { id: 'select', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.select', descKey: 'shortcuts.d.select', tokens: ['Ctrl+A'] },
      { id: 'albumToggle', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.albumToggle', descKey: 'shortcuts.d.albumToggle', tokens: ['←', '→', 'ArrowLeft', 'ArrowRight'] },
      { id: 'typeAhead', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.typeAhead', descKey: 'shortcuts.d.typeAhead', tokens: [] },
      { id: 'play', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.play', descKey: 'shortcuts.d.play', tokens: ['Enter'] },
      { id: 'midQueue', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.midQueue', descKey: 'shortcuts.d.midQueue', tokens: [] },
      { id: 'context', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.context', descKey: 'shortcuts.d.context', tokens: ['Shift+F10', 'ContextMenu', 'Alt+Enter'] },
      {
        id: 'del',
        group: 'playlist',
        scope: 'playlist',
        keyLabelKey: 'shortcuts.k.del',
        descKey: 'shortcuts.d.del',
        tokens: ['Del'],
        uiHintKeys: ['playlist.removeSelectedTitle', 'playlist.kbdRemove'],
      },
      {
        id: 'undo',
        group: 'playlist',
        scope: 'non-text',
        keyLabelKey: 'shortcuts.k.undo',
        descKey: 'shortcuts.d.undo',
        tokens: ['Ctrl+Z', 'Ctrl+Y', 'Ctrl+Shift+Z'],
        uiHintKeys: ['playlist.removeSelectedTitle', 'bridge.removedTracksUndoOne', 'bridge.removedTracksUndoOther', 'bridge.playlistClearedUndo'],
      },
      {
        id: 'reorder',
        group: 'playlist',
        scope: 'playlist',
        keyLabelKey: 'shortcuts.k.reorder',
        descKey: 'shortcuts.d.reorder',
        tokens: ['Alt+↑', 'Alt+↓'],
        uiHintKeys: ['playlist.dragHandleTitle', 'playlist.kbdMoveUp', 'playlist.kbdMoveDown'],
      },
      { id: 'copyPaste', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.copyPaste', descKey: 'shortcuts.d.copyPaste', tokens: ['Ctrl+C', 'Ctrl+X', 'Ctrl+V'] },
      { id: 'sort', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.sort', descKey: 'shortcuts.d.sort', tokens: [] },
      { id: 'colResize', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.colResize', descKey: 'shortcuts.d.colResize', tokens: [] },
      { id: 'rate', group: 'playlist', scope: 'playlist', keyLabelKey: 'shortcuts.k.rate', descKey: 'shortcuts.d.rate', tokens: [] },
    ],
  },
  {
    id: 'playlists',
    titleKey: 'shortcuts.groupPlaylists',
    items: [
      {
        id: 'plFilter',
        group: 'playlists',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.plFilter',
        descKey: 'shortcuts.d.plFilter',
        tokens: ['Ctrl+Shift+P'],
        uiHintKeys: ['sidebar.filterTitle'],
      },
      { id: 'plCycle', group: 'playlists', scope: 'workspace', keyLabelKey: 'shortcuts.k.plCycle', descKey: 'shortcuts.d.plCycle', tokens: ['Ctrl+Tab', 'Ctrl+Shift+Tab'] },
      {
        id: 'plNew',
        group: 'playlists',
        scope: 'global',
        keyLabelKey: 'shortcuts.k.plNew',
        descKey: 'shortcuts.d.plNew',
        tokens: ['Ctrl+N'],
        uiHintKeys: ['sidebar.newPlaylistTitle', 'sidebar.kbdNew'],
      },
      {
        id: 'plRename',
        group: 'playlists',
        scope: 'non-text',
        keyLabelKey: 'shortcuts.k.plRename',
        descKey: 'shortcuts.d.plRename',
        tokens: ['F2'],
        uiHintKeys: ['sidebar.kbdRename'],
      },
      {
        id: 'plClose',
        group: 'playlists',
        scope: 'workspace',
        keyLabelKey: 'shortcuts.k.plClose',
        descKey: 'shortcuts.d.plClose',
        tokens: ['Ctrl+W'],
        uiHintKeys: ['sidebar.kbdClose'],
      },
      { id: 'open', group: 'playlists', scope: 'global', keyLabelKey: 'shortcuts.k.open', descKey: 'shortcuts.d.open', tokens: ['Ctrl+O', 'Ctrl+Shift+O'] },
      { id: 'sidebarSplit', group: 'playlists', scope: 'workspace', keyLabelKey: 'shortcuts.k.sidebarSplit', descKey: 'shortcuts.d.sidebarSplit', tokens: [] },
    ],
  },
  {
    id: 'playback',
    titleKey: 'shortcuts.groupPlayback',
    items: [
      {
        id: 'space',
        group: 'playback',
        scope: 'non-action',
        keyLabelKey: 'shortcuts.k.space',
        descKey: 'shortcuts.d.space',
        tokens: ['Space'],
        uiHintKeys: ['nowplaying.playTitle', 'nowplaying.pauseTitle'],
      },
      { id: 'playbackHistory', group: 'playback', scope: 'non-text', keyLabelKey: 'shortcuts.k.history', descKey: 'shortcuts.d.history', tokens: ['Alt+←', 'Alt+→'] },
      {
        id: 'seek',
        group: 'playback',
        scope: 'non-text',
        keyLabelKey: 'shortcuts.k.seek',
        descKey: 'shortcuts.d.seek',
        tokens: ['Shift+←', 'Shift+→'],
        uiHintKeys: ['nowplaying.seekRowTitle'],
      },
      {
        id: 'vol',
        group: 'playback',
        scope: 'non-text',
        keyLabelKey: 'shortcuts.k.vol',
        descKey: 'shortcuts.d.vol',
        tokens: ['M', 'Ctrl+M'],
        uiHintKeys: ['nowplaying.volumeGroupTitle', 'nowplaying.muteTitle', 'nowplaying.unmuteTitle'],
      },
      {
        id: 'order',
        group: 'playback',
        scope: 'workspace',
        keyLabelKey: 'shortcuts.k.order',
        descKey: 'shortcuts.d.order',
        tokens: ['F4'],
        uiHintKeys: ['nowplaying.orderTitle'],
      },
      { id: 'jump', group: 'playback', scope: 'workspace', keyLabelKey: 'shortcuts.k.jump', descKey: 'shortcuts.d.jump', tokens: [] },
      { id: 'lyricSeek', group: 'playback', scope: 'workspace', keyLabelKey: 'shortcuts.k.lyricSeek', descKey: 'shortcuts.d.lyricSeek', tokens: [] },
      { id: 'queueJump', group: 'playback', scope: 'workspace', keyLabelKey: 'shortcuts.k.queueJump', descKey: 'shortcuts.d.queueJump', tokens: [] },
    ],
  },
];

export const ALL_SHORTCUTS: readonly ShortcutSpec[] = SHORTCUT_GROUPS.flatMap((g) => g.items);

export const ALL_SHORTCUT_TOKENS: ReadonlySet<string> = new Set(
  ALL_SHORTCUTS.flatMap((s) => s.tokens),
);

const SHORTCUT_BY_ID: ReadonlyMap<string, ShortcutSpec> = new Map(
  ALL_SHORTCUTS.map((s) => [s.id, s]),
);

/**
 * Matches a keyboard event against any registered combo of shortcut `id`.
 */
export function matchesShortcut(event: KeyboardEventLike, id: string): boolean {
  const spec = SHORTCUT_BY_ID.get(id);
  if (!spec) return false;
  for (let i = 0; i < spec.tokens.length; i++) {
    if (matchesKeyCombo(event, spec.tokens[i]!)) return true;
  }
  return false;
}

/**
 * Matches a keyboard event against a canonical shortcut combo such as
 * `"Ctrl+F"`, `"Ctrl+Shift+Z"`, `"Alt+Enter"`, `"Shift+F10"`, `"F3"`, or `"Space"`.
 */
export function matchesKeyCombo(event: KeyboardEventLike, combo: string): boolean {
  const parts = combo.split('+');
  let needCtrl = false;
  let needAlt = false;
  let needShift = false;
  let targetKey = parts[parts.length - 1] ?? '';
  if (combo.endsWith('++')) {
    targetKey = '+';
    parts.splice(parts.length - 2, 2);
  } else {
    parts.pop();
  }
  for (const mod of parts) {
    if (mod === 'Ctrl') needCtrl = true;
    else if (mod === 'Alt') needAlt = true;
    else if (mod === 'Shift') needShift = true;
  }

  const hasCtrl = Boolean(event.ctrlKey || event.metaKey);
  const hasAlt = Boolean(event.altKey);
  const hasShift = Boolean(event.shiftKey);

  if (hasCtrl !== needCtrl || hasAlt !== needAlt) return false;
  // For letters, named keys (Tab, F1-F12, Space, Enter, Esc, Del), and arrows, Shift is an
  // intentional modifier (e.g. Ctrl+F vs Ctrl+Shift+F). For punctuation/symbols & digits
  // (e.g. '/', '?', '+', '-', ',', '0'), non-US layouts require Shift just to produce the
  // character (e.g. German/Nordic/Spanish Shift+7 -> '/', French AZERTY Shift+à -> '0'),
  // and `event.key` already carries the layout-resolved glyph.
  const isArrowSymbol =
    targetKey === '↑' || targetKey === '↓' || targetKey === '←' || targetKey === '→';
  const isLetterOrNamedKey =
    targetKey.length > 1 || isArrowSymbol || /^[a-zA-Z]$/.test(targetKey);
  if ((needShift || isLetterOrNamedKey) && hasShift !== needShift) return false;

  if (targetKey === 'Space') return event.key === ' ';
  if (targetKey === 'Esc') return event.key === 'Escape';
  if (targetKey === 'Del') return event.key === 'Delete';
  if (targetKey === '↑') return event.key === 'ArrowUp';
  if (targetKey === '↓') return event.key === 'ArrowDown';
  if (targetKey === '←') return event.key === 'ArrowLeft';
  if (targetKey === '→') return event.key === 'ArrowRight';
  if (targetKey === '+') return event.key === '+' || event.key === '=';
  if (targetKey === '−') return event.key === '-';
  if (targetKey.length === 1) return event.key.toLowerCase() === targetKey.toLowerCase();
  return event.key === targetKey;
}

/**
 * Keys that `foo_ui_webview2` unconditionally keeps for the page without needing
 * `fb.keyboard.setReservedKeys` (see `foo_ui_webview2` Keyboard shortcuts inside the WebView).
 */
const HOST_ALWAYS_PAGE_KEYS: ReadonlySet<string> = new Set([
  'Ctrl+A',
  'Ctrl+C',
  'Ctrl+V',
  'Ctrl+X',
  'Ctrl+Y',
  'Ctrl+Z',
  'Ctrl+Shift+Z',
  'Ctrl+Insert',
  'Backspace',
  'Delete',
  'Esc',
  'Escape',
  'Tab',
  'Enter',
]);

/**
 * Valid base keys accepted by `foo_ui_webview2`'s `keyboard_hotkey_rules::ParseKeyString`.
 * Note: `+` is stripped by `ParseKeyString` as a delimiter, so `=` (`VK_OEM_PLUS`) must be used.
 */
const VALID_HOST_BASE_KEYS: ReadonlySet<string> = new Set([
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
  'SPACE', 'ENTER', 'RETURN', 'TAB', 'ESCAPE', 'ESC',
  'BACKSPACE', 'DELETE', 'DEL', 'INSERT', 'INS',
  'HOME', 'END', 'PAGEUP', 'PAGEDOWN',
  'UP', 'DOWN', 'LEFT', 'RIGHT',
  'PLAYPAUSE', 'MEDIASTOP', 'NEXTTRACK', 'PREVTRACK',
  'VOLUMEUP', 'VOLUMEDOWN', 'VOLUMEMUTE',
  '-', '=', '[', ']', ';', "'", ',', '.', '/', '\\', '`',
]);

/**
 * Mirrors `foo_ui_webview2`'s `keyboard_hotkey_rules::ParseKeyString` so tests fail closed
 * if any reserved key string would trigger `INVALID_PARAMS` on the host.
 */
export function isValidHostKeyString(keyStr: string): boolean {
  let key = keyStr;
  for (const mod of ['Ctrl', 'Control', 'Alt', 'Shift', 'Win']) {
    const modPrefix = `${mod.toLowerCase()}+`;
    let lower = key.toLowerCase();
    let idx = lower.indexOf(modPrefix);
    while (idx !== -1) {
      key = key.slice(0, idx) + key.slice(idx + mod.length + 1);
      lower = key.toLowerCase();
      idx = lower.indexOf(modPrefix);
    }
  }
  while (key.length > 0 && (key[0] === ' ' || key[0] === '+')) key = key.slice(1);
  while (key.length > 0 && (key[key.length - 1] === ' ' || key[key.length - 1] === '+')) {
    key = key.slice(0, -1);
  }
  return VALID_HOST_BASE_KEYS.has(key.toUpperCase());
}

/**
 * Converts a canonical shortcut token from `SHORTCUT_GROUPS` into zero or more
 * `foo_ui_webview2` `keyboard.setReservedKeys` key strings.
 * Only combinations intercepted by `foo_ui_webview2` before page `keydown`
 * (`Ctrl+*`, `Alt+*`, `Win+*`, or `F1–F12`) need host reservation.
 */
function tokenToHostReservedKeys(token: string): readonly string[] {
  // Skip display-only aliases (e.g. "Ctrl +", "Ctrl −", "Ctrl 0", "Ctrl+−")
  if (token.includes(' ') || token.includes('−')) return [];
  if (HOST_ALWAYS_PAGE_KEYS.has(token)) return [];

  // Special case: Ctrl++ matches both '+' and '=' on keyboards; foo_ui_webview2 maps '=' -> VK_OEM_PLUS
  if (token === 'Ctrl++') return ['Ctrl+=', 'Ctrl+Shift+='];

  // Map unicode arrows to foo_ui_webview2 key names
  const mapped = token
    .replaceAll('↑', 'Up')
    .replaceAll('↓', 'Down')
    .replaceAll('←', 'Left')
    .replaceAll('→', 'Right');

  const isCtrlAltWin = /^(?:Ctrl|Alt|Win)\+/i.test(mapped) || /\+(?:Ctrl|Alt|Win)\+/i.test(mapped);
  const isFunctionKey = /(?:^|\+)F(?:[1-9]|1[0-2])$/i.test(mapped);
  if (!isCtrlAltWin && !isFunctionKey) return [];

  return isValidHostKeyString(mapped) ? [mapped] : [];
}

/**
 * Derives the exact deduplicated list of key combinations to pass to
 * `fb.keyboard.setReservedKeys(...)` directly from `SHORTCUT_GROUPS`.
 * Single source of truth: adding a `Ctrl`/`Alt`/`F1–F12` shortcut to `SHORTCUT_GROUPS`
 * automatically reserves it from foobar2000 host interception in `foo_ui_webview2` v2.2.0+.
 */
export function getHostReservedKeys(): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const shortcut of ALL_SHORTCUTS) {
    for (const token of shortcut.tokens) {
      for (const hostKey of tokenToHostReservedKeys(token)) {
        if (!seen.has(hostKey)) {
          seen.add(hostKey);
          result.push(hostKey);
        }
      }
    }
  }
  return result;
}
