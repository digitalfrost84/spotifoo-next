import { describe, expect, it } from 'vitest';
import { resolveEscapeAction } from '../src/domain/playlistOps';
import {
  ALL_SHORTCUTS,
  ALL_SHORTCUT_TOKENS,
  SHORTCUT_GROUPS,
  getHostReservedKeys,
  isNativeActionTarget,
  isTextEntryTarget,
  isValidHostKeyString,
  matchesKeyCombo,
  matchesShortcut,
} from '../src/domain/shortcuts';

describe('shortcut registry', () => {
  it('defines unique shortcut IDs across all four groups', () => {
    expect(SHORTCUT_GROUPS.map((g) => g.id)).toEqual(['window', 'playlist', 'playlists', 'playback']);
    const ids = ALL_SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const tok of [
      'F1',
      'F2',
      'F3',
      'F4',
      'F11',
      'Ctrl+B',
      'Ctrl+Shift+Q',
      'Ctrl+Shift+L',
      'Ctrl+Enter',
      'Ctrl+M',
      'Ctrl+X',
      'Ctrl+Z',
      'Ctrl+Tab',
      'Shift+F10',
    ]) {
      expect(ALL_SHORTCUT_TOKENS.has(tok), `missing token ${tok}`).toBe(true);
    }
  });

  it('matches canonical keyboard shortcut combinations accurately', () => {
    expect(matchesKeyCombo({ key: 'F11' }, 'F11')).toBe(true);
    expect(matchesKeyCombo({ key: 'F11', ctrlKey: true }, 'F11')).toBe(false);
    expect(matchesKeyCombo({ key: 'F2' }, 'F2')).toBe(true);
    expect(matchesKeyCombo({ key: 'F3' }, 'F3')).toBe(true);
    expect(matchesShortcut({ key: 'F4' }, 'order')).toBe(true);
    expect(matchesShortcut({ key: 'b', ctrlKey: true }, 'sidebar')).toBe(true);
    expect(matchesShortcut({ key: 'L', ctrlKey: true, shiftKey: true }, 'lyrics')).toBe(true);
    expect(matchesShortcut({ key: 'l', ctrlKey: true, shiftKey: false }, 'lyrics')).toBe(false);
    expect(matchesShortcut({ key: 'Enter', ctrlKey: true }, 'libCreate')).toBe(true);
    expect(matchesShortcut({ key: 'm', ctrlKey: true }, 'vol')).toBe(true);
    expect(matchesShortcut({ key: 'm' }, 'vol')).toBe(true);
    expect(matchesKeyCombo({ key: 'x', ctrlKey: true }, 'Ctrl+X')).toBe(true);
    expect(matchesKeyCombo({ key: 'Z', ctrlKey: true, shiftKey: true }, 'Ctrl+Shift+Z')).toBe(true);
    expect(matchesKeyCombo({ key: 'z', ctrlKey: true }, 'Ctrl+Shift+Z')).toBe(false);
    expect(matchesKeyCombo({ key: 'F10', shiftKey: true }, 'Shift+F10')).toBe(true);
    expect(matchesKeyCombo({ key: 'Enter', altKey: true }, 'Alt+Enter')).toBe(true);
    expect(matchesKeyCombo({ key: ' ' }, 'Space')).toBe(true);
    expect(matchesKeyCombo({ key: 'Escape' }, 'Esc')).toBe(true);
    expect(matchesKeyCombo({ key: '=', ctrlKey: true }, 'Ctrl++')).toBe(true);
    expect(matchesKeyCombo({ key: '+', ctrlKey: true, shiftKey: false }, 'Ctrl++')).toBe(true);
    expect(matchesKeyCombo({ key: '+', ctrlKey: true, shiftKey: true }, 'Ctrl++')).toBe(true);
    expect(matchesKeyCombo({ key: '-', ctrlKey: true, shiftKey: false }, 'Ctrl+-')).toBe(true);
    expect(matchesKeyCombo({ key: '0', ctrlKey: true, shiftKey: true }, 'Ctrl+0')).toBe(true);
    expect(matchesKeyCombo({ key: ',', ctrlKey: true, shiftKey: false }, 'Ctrl+,')).toBe(true);
    expect(matchesShortcut({ key: 'F2' }, 'plRename')).toBe(true);
    expect(matchesShortcut({ key: 'F3' }, 'search')).toBe(true);
    expect(matchesShortcut({ key: 'f', ctrlKey: true }, 'search')).toBe(true);
    expect(matchesShortcut({ key: 'k', ctrlKey: true }, 'search')).toBe(true);
    // International keyboard layout regressions:
    // German/Nordic/Spanish QWERTZ Shift+7 produces { key: '/', shiftKey: true }
    expect(matchesKeyCombo({ key: '/', shiftKey: false }, '/')).toBe(true);
    expect(matchesKeyCombo({ key: '/', shiftKey: true }, '/')).toBe(true);
    expect(matchesShortcut({ key: '/', shiftKey: true }, 'search')).toBe(true);
    expect(matchesKeyCombo({ key: '/', ctrlKey: true, shiftKey: true }, '/')).toBe(false);
    // German Shift+ß and US Shift+/ produce { key: '?', shiftKey: true }
    expect(matchesKeyCombo({ key: '?', shiftKey: true }, '?')).toBe(true);
    expect(matchesShortcut({ key: '?', shiftKey: true }, 'help')).toBe(true);
    // Strict Shift separation must still hold for letters, named keys, F-keys, and arrows
    expect(matchesKeyCombo({ key: 'F', ctrlKey: true, shiftKey: true }, 'Ctrl+F')).toBe(false);
    expect(matchesKeyCombo({ key: 'P', ctrlKey: true, shiftKey: true }, 'Ctrl+P')).toBe(false);
    expect(matchesKeyCombo({ key: 'Tab', ctrlKey: true, shiftKey: true }, 'Ctrl+Tab')).toBe(false);
    expect(matchesKeyCombo({ key: 'F3', shiftKey: true }, 'F3')).toBe(false);
    expect(matchesKeyCombo({ key: 'ArrowUp', altKey: true, shiftKey: true }, 'Alt+↑')).toBe(false);
    expect(matchesShortcut({ key: 'z', ctrlKey: true, shiftKey: true }, 'undo')).toBe(true);
    expect(matchesShortcut({ key: 'Tab', ctrlKey: true, shiftKey: true }, 'plCycle')).toBe(true);
  });

  it('classifies text-entry inputs vs. range sliders and native action controls accurately', () => {
    expect(isTextEntryTarget(null)).toBe(false);
    expect(isTextEntryTarget({ tagName: 'DIV' })).toBe(false);
    expect(isTextEntryTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTextEntryTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextEntryTarget({ tagName: 'INPUT', type: 'search' })).toBe(true);
    expect(isTextEntryTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTextEntryTarget({ tagName: 'INPUT' })).toBe(true);
    // Range sliders (Seekbar / Volume) and checkboxes must NOT block app shortcuts
    expect(isTextEntryTarget({ tagName: 'INPUT', type: 'range' })).toBe(false);
    expect(isTextEntryTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextEntryTarget({ tagName: 'SELECT' })).toBe(false);

    // Space activates buttons, links, selects, and checkboxes, but NOT range sliders
    expect(isNativeActionTarget({ tagName: 'BUTTON' })).toBe(true);
    expect(isNativeActionTarget({ tagName: 'A' })).toBe(true);
    expect(isNativeActionTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isNativeActionTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(true);
    expect(isNativeActionTarget({ tagName: 'INPUT', type: 'range' })).toBe(false);
    expect(isNativeActionTarget({ tagName: 'DIV' })).toBe(false);
  });

  it('unwinds Escape layers deterministically with panels ahead of passive track selection', () => {
    const base = {
      dragActive: false,
      settingsOpen: false,
      shortcutsOpen: false,
      autoPopoverOpen: false,
      inlineRenameOpen: false,
      colMenuOpen: false,
      orderFanoutOpen: false,
      sidebarMenuOpen: false,
      searchInputFocused: false,
      playlistSearchInputFocused: false,
      hasSearchQuery: false,
      hasPlaylistSearchQuery: false,
      lyricsOpen: false,
      queueOpen: false,
      hasSelection: false,
    };

    // Lyrics/Queue close on 1st Esc even when a track is selected in the playlist
    expect(resolveEscapeAction({ ...base, lyricsOpen: true, hasSelection: true })).toBe(
      'close-lyrics',
    );
    expect(resolveEscapeAction({ ...base, queueOpen: true, hasSelection: true })).toBe(
      'close-queue',
    );
    expect(resolveEscapeAction({ ...base, hasSelection: true })).toBe('clear-selection');

    // Active search or sidebar filter unwinds before closing docked panels
    expect(
      resolveEscapeAction({
        ...base,
        hasSearchQuery: true,
        lyricsOpen: true,
        hasSelection: true,
      }),
    ).toBe('clear-search');
    expect(
      resolveEscapeAction({
        ...base,
        hasPlaylistSearchQuery: true,
        lyricsOpen: true,
        hasSelection: true,
      }),
    ).toBe('clear-playlist-search');

    // Focused empty search input blurs before closing docked panels
    expect(
      resolveEscapeAction({
        ...base,
        searchInputFocused: true,
        lyricsOpen: true,
      }),
    ).toBe('blur-search');
    expect(
      resolveEscapeAction({
        ...base,
        playlistSearchInputFocused: true,
        queueOpen: true,
      }),
    ).toBe('blur-playlist-search');

    // Transient popovers, inline rename, and menus unwind ahead of search/panels
    expect(
      resolveEscapeAction({
        ...base,
        autoPopoverOpen: true,
        hasSearchQuery: true,
        lyricsOpen: true,
      }),
    ).toBe('close-autopopover');
    expect(
      resolveEscapeAction({
        ...base,
        inlineRenameOpen: true,
        lyricsOpen: true,
      }),
    ).toBe('cancel-rename');
    expect(
      resolveEscapeAction({
        ...base,
        colMenuOpen: true,
        lyricsOpen: true,
      }),
    ).toBe('close-col-menu');
  });

  it('derives valid foo_ui_webview2 reserved keys for every Ctrl/Alt/F-key theme shortcut', () => {
    const reserved = getHostReservedKeys();
    for (const required of [
      'F1',
      'F2',
      'F3',
      'F4',
      'F11',
      'Shift+F10',
      'Ctrl+B',
      'Ctrl+F',
      'Ctrl+K',
      'Ctrl+L',
      'Ctrl+M',
      'Ctrl+Enter',
      'Ctrl+Shift+F',
      'Ctrl+Shift+L',
      'Ctrl+,',
      'Ctrl+P',
      'Ctrl+Shift+Q',
      'Ctrl+Shift+P',
      'Ctrl+Tab',
      'Ctrl+Shift+Tab',
      'Ctrl+N',
      'Ctrl+W',
      'Ctrl+O',
      'Ctrl+Shift+O',
      'Ctrl+=',
      'Ctrl+Shift+=',
      'Ctrl+-',
      'Ctrl+0',
      'Alt+Space',
      'Alt+Enter',
      'Alt+Up',
      'Alt+Down',
      'Alt+Left',
      'Alt+Right',
    ]) {
      expect(reserved, `missing reserved key ${required}`).toContain(required);
    }

    // Every reserved key must pass foo_ui_webview2's ParseKeyString grammar (one bad key aborts the whole batch!)
    for (const key of reserved) {
      expect(isValidHostKeyString(key), `invalid foo_ui_webview2 key string: ${key}`).toBe(true);
    }

    // Display-only or invalid tokens must never leak into reserved keys
    expect(reserved).not.toContain('Ctrl++');
    expect(reserved).not.toContain('Alt+↑');
    expect(reserved).not.toContain('Alt+↓');
    expect(isValidHostKeyString('Ctrl++')).toBe(false);
    expect(isValidHostKeyString('Alt+↑')).toBe(false);
  });
});
