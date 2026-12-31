import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createPlayerBridge } from './bridge/createBridge';
import type { ColumnWidthsEm } from './domain/columnWidths';
import { filterTracks } from './domain/grouping';
import { resolveEscapeAction, sortTracksForView } from './domain/playlistOps';
import {
  isNativeActionTarget,
  isTextEntryTarget,
  matchesKeyCombo,
  matchesShortcut,
} from './domain/shortcuts';
import {
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  computeMinWindowSize,
  stepScale,
} from './domain/scale';
import {
  DEFAULT_SETTINGS,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  loadSettings,
} from './domain/settings';
import { startupPerf } from './domain/startupPerf';
import { tooltipProps } from './domain/tooltipPolicy';
import {
  reconcileDefaultPlaylistKeyOnRemove,
  removePlaylistFromPinnedKeys,
  resolveDefaultPlaylistKey,
  togglePinnedPlaylistKey,
} from './domain/playlistRoles';
import { playlistStorageKey } from './domain/viewPositionStorage';
import type {
  PlaybackState,
  PlaylistSummary,
  QueueState,
  Settings,
  Track,
  WindowChromeState,
} from './domain/types';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { I18nProvider } from './ui/I18nContext';
import { LibrarySearchDialog } from './ui/LibrarySearchDialog';
import { LyricsDrawer, type LyricsSyncToastAction, type LyricsSyncUndoHandle } from './ui/LyricsDrawer';
import { NowPlayingBar } from './ui/NowPlayingBar';
import { PlaylistView } from './ui/PlaylistView';
import { QueueDrawer } from './ui/QueueDrawer';
import { SettingsDialog } from './ui/SettingsDialog';
import { ShortcutsDialog } from './ui/ShortcutsDialog';
import { Sidebar } from './ui/Sidebar';
import { TooltipLayer, wasTooltipDismissedByEvent } from './ui/TooltipLayer';
import { TopBar } from './ui/TopBar';
import { startPointerDragSession, useActiveDragSessionRef } from './ui/pointerDragSession';
import { useAppAppearance } from './ui/useAppAppearance';
import { usePlaybackHistoryNav } from './ui/usePlaybackHistoryNav';
import { usePlaylistSort } from './ui/usePlaylistSort';

const EMPTY_PLAYBACK: PlaybackState = {
  status: 'stopped',
  position: 0,
  duration: 0,
  volume: 80,
  isMuted: false,
  order: 'default',
  cursorFollowsPlayback: false,
  playbackFollowsCursor: false,
  trackChangeSeq: 0,
  playingPlaylistId: null,
  playingTrackIndex: null,
  currentTrack: null,
};

const INITIAL_WINDOW_STATE: WindowChromeState = {
  isMaximized: false,
  isFocused: true,
  isFullscreen: false,
};

export function App() {
  const bridge = useMemo(() => createPlayerBridge(), []);

  const [settings, setSettings] = useState<Settings>(() =>
    loadSettings(typeof window !== 'undefined' ? window.localStorage : null),
  );
  const [playback, setPlayback] = useState<PlaybackState>(EMPTY_PLAYBACK);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [activePlaylistId, setActivePlaylistId] = useState(0);
  const [activePlaylistGuid, setActivePlaylistGuid] = useState<string | undefined>(undefined);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [queue, setQueue] = useState<QueueState>({ items: [], count: 0 });
  const [windowState, setWindowState] = useState<WindowChromeState>(INITIAL_WINDOW_STATE);
  const [bridgeReady, setBridgeReady] = useState(false);
  const [activeTracksLoaded, setActiveTracksLoaded] = useState(false);
  const [activeTracksPartial, setActiveTracksPartial] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [playlistSearchQuery, setPlaylistSearchQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [librarySearchOpen, setLibrarySearchOpen] = useState(false);
  const [confirmClosePlaylist, setConfirmClosePlaylist] = useState<PlaylistSummary | null>(null);
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  const [sidebarRenameOpen, setSidebarRenameOpen] = useState(false);
  const [orderFanoutOpen, setOrderFanoutOpen] = useState(false);
  const [scalePopoverOpen, setScalePopoverOpen] = useState(false);
  const [selectionMenuOpen, setSelectionMenuOpen] = useState(false);
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const [reorderDragActive, setReorderDragActive] = useState(false);
  const [focusedSearchKind, setFocusedSearchKind] = useState<'playlist' | 'sidebar' | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [clearSelectionTick, setClearSelectionTick] = useState(0);
  const [renameActiveTick, setRenameActiveTick] = useState(0);
  const [closeSidebarMenuTick, setCloseSidebarMenuTick] = useState(0);
  const [closeOrderFanoutTick, setCloseOrderFanoutTick] = useState(0);
  const [toggleOrderFanoutTick, setToggleOrderFanoutTick] = useState(0);
  const [jumpToPlayingTick, setJumpToPlayingTick] = useState(0);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [toast, setToast] = useState<{
    text: string;
    ok: boolean;
    action?: LyricsSyncToastAction;
  } | null>(null);

  const dragDepthRef = useRef(0);
  const sidebarResizeSessionRef = useActiveDragSessionRef();
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastHoldRef = useRef<{ hovered: boolean; focused: boolean; delayMs: number }>({
    hovered: false,
    focused: false,
    delayMs: 3600,
  });
  const lyricsSyncUndoRef = useRef<LyricsSyncUndoHandle | null>(null);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const activePlaylistIdRef = useRef(activePlaylistId);
  activePlaylistIdRef.current = activePlaylistId;
  const playlistsRef = useRef(playlists);
  playlistsRef.current = playlists;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const flushViewPositionRef = useRef<(() => void) | null>(null);
  const flushSidebarScrollRef = useRef<(() => void) | null>(null);
  const pendingFocusPlaylistSearchRef = useRef(false);
  const confirmReturnFocusRef = useRef<HTMLElement | null>(null);
  const modalReturnFocusRef = useRef<HTMLElement | null>(null);
  const modalOpenRef = useRef(false);
  modalOpenRef.current =
    settingsOpen || shortcutsOpen || librarySearchOpen || confirmClosePlaylist !== null;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const orderFanoutOpenRef = useRef(orderFanoutOpen);
  orderFanoutOpenRef.current = orderFanoutOpen;
  const sidebarMenuOpenRef = useRef(sidebarMenuOpen);
  sidebarMenuOpenRef.current = sidebarMenuOpen;

  const {
    systemColorScheme,
    palette,
    adaptiveTheme,
    appearanceState,
    metrics,
    translator,
    translatorRef,
  } = useAppAppearance({
      settings,
      setSettings,
      currentTrack: playback.currentTrack,
      playbackStatus: playback.status,
    });

  const restorePlaylistFocus = useCallback(() => {
    requestAnimationFrame(() => {
      if (document.querySelector('dialog[open]')) return;
      document.querySelector<HTMLElement>('.sf-scroller')?.focus({ preventScroll: true });
    });
  }, []);

  // Return focus to whatever opened the Settings / Shortcuts / Library dialog (usually its
  // toolbar button); fall back to the playlist when that element is gone or not focusable.
  const restoreModalReturnFocus = useCallback(() => {
    requestAnimationFrame(() => {
      if (modalOpenRef.current || document.querySelector('dialog[open]')) return;
      const ret = modalReturnFocusRef.current;
      modalReturnFocusRef.current = null;
      const cur = document.activeElement;
      if (
        cur &&
        cur !== document.body &&
        cur !== document.documentElement &&
        !cur.closest('dialog')
      ) {
        return;
      }
      if (ret && ret.isConnected) {
        ret.focus({ preventScroll: true });
        if (document.activeElement === ret) return;
      }
      document.querySelector<HTMLElement>('.sf-scroller')?.focus({ preventScroll: true });
    });
  }, []);

  const scheduleToastDismiss = useCallback((delayMs: number) => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastHoldRef.current.delayMs = delayMs;
    if (toastHoldRef.current.hovered || toastHoldRef.current.focused) {
      toastTimerRef.current = null;
      return;
    }
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, delayMs);
  }, []);

  const showToast = useCallback(
    (text: string, ok: boolean, action?: LyricsSyncToastAction) => {
      if (!text) return;
      setToast({ text, ok, action });
      setAnnouncement(text);
      const liveToastEl =
        action && typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>('[data-testid="sf-toast"]')
          : null;
      toastHoldRef.current.hovered = Boolean(liveToastEl?.matches?.(':hover'));
      toastHoldRef.current.focused = Boolean(
        liveToastEl && document.activeElement && liveToastEl.contains(document.activeElement),
      );
      scheduleToastDismiss(action ? 5500 : 3600);
    },
    [scheduleToastDismiss],
  );

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if (patch.uiScale !== undefined) {
        setAnnouncement(
          translatorRef.current.t('app.announceScale', { pct: Math.round(next.uiScale * 100) }),
        );
      }
      return next;
    });
  }, [translatorRef]);

  // Connect PlayerBridge once
  useEffect(() => {
    let disposed = false;
    startupPerf.setMode(bridge.mode);
    startupPerf.markAppMount();
    void bridge
      .init({
        onPlaybackChange: (next) => {
          if (!disposed) setPlayback(next);
        },
        onPlaylistsChange: (next) => {
          if (!disposed) setPlaylists(next);
        },
        onActivePlaylistTracksChange: (plId, nextTracks, meta) => {
          if (!disposed) {
            const switched = plId !== activePlaylistIdRef.current;
            setActivePlaylistId(plId);
            if (meta?.playlistGuid) {
              setActivePlaylistGuid(meta.playlistGuid);
            } else if (switched) {
              setActivePlaylistGuid(undefined);
            }
            setTracks(nextTracks);
            setActiveTracksLoaded(true);
            setActiveTracksPartial(meta?.isPartial === true);
          }
        },
        onQueueChange: (nextQueue) => {
          if (!disposed) setQueue(nextQueue);
        },
        onExternalDragChange: (active) => {
          if (!disposed) {
            if (!active) dragDepthRef.current = 0;
            setDragActive(active);
          }
        },
        onWindowStateChange: (nextWin) => {
          if (!disposed) setWindowState(nextWin);
        },
      })
      .then((initial) => {
        if (disposed) return;
        startupPerf.markBridgeReady();
        startupPerf.setCounts({
          playlistCount: initial.playlists.length,
          totalTracks: initial.tracks.length,
        });
        setPlayback(initial.playback);
        setPlaylists(initial.playlists);
        setActivePlaylistId(initial.activePlaylistId);
        setTracks(initial.tracks);
        setActiveTracksLoaded(true);
        setActiveTracksPartial(false);
        setQueue(initial.queue);
        setWindowState(initial.windowState);
        setBridgeReady(true);
      })
      .catch(() => {
        // A rejected boot must not leave the shell stuck in its pre-ready state.
        if (disposed) return;
        startupPerf.markBridgeReady();
        setActiveTracksLoaded(true);
        setBridgeReady(true);
        showToast(translatorRef.current.t('app.toastBridgeInitFailed'), false);
      });

    return () => {
      disposed = true;
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
      bridge.dispose();
    };
  }, [bridge]);

  // Record first paint and full-playlist paint milestones once per startup
  useEffect(() => {
    if (!activeTracksLoaded) return;
    const rafId = requestAnimationFrame(() => {
      startupPerf.markFirstTracksPaint();
      if (!activeTracksPartial) {
        startupPerf.markAllTracksPaint(tracks.length);
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [activeTracksLoaded, activeTracksPartial, tracks.length]);

  // Keep inactive-window dimming responsive in both WebView2 and browser preview
  useEffect(() => {
    const onFocus = () => setWindowState((prev) => ({ ...prev, isFocused: true }));
    const onBlur = () => setWindowState((prev) => ({ ...prev, isFocused: false }));
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const handleClearSearch = useCallback(() => setSearchQuery(''), []);
  const triggerJumpToPlaying = useCallback(() => setJumpToPlayingTick((n) => n + 1), []);

  const { handlePlaybackHistoryStep, cancelPendingHistoryNav, lastMouseHistoryAtRef } =
    usePlaybackHistoryNav({
    bridge,
    playback,
    activePlaylistId,
    modalOpen:
      settingsOpen || shortcutsOpen || librarySearchOpen || confirmClosePlaylist !== null,
    playbackRef,
    activePlaylistIdRef,
    playlistsRef,
    tracksRef,
    onClearSearch: handleClearSearch,
    onTriggerJumpToPlaying: triggerJumpToPlaying,
  });

  const handleJumpToPlayingGlobal = useCallback(() => {
    cancelPendingHistoryNav();
    if (playback.playingPlaylistId === null || playback.playingTrackIndex === null) return;
    if (playback.playingPlaylistId !== activePlaylistId) {
      setSearchQuery('');
      void bridge.selectPlaylist(playback.playingPlaylistId).then(() => {
        setJumpToPlayingTick((n) => n + 1);
      });
    } else {
      setJumpToPlayingTick((n) => n + 1);
    }
  }, [bridge, cancelPendingHistoryNav, playback.playingPlaylistId, playback.playingTrackIndex, activePlaylistId]);

  const executeRemovePlaylist = useCallback(
    (plId: number) => {
      const removed = playlistsRef.current.find((p) => p.id === plId) ?? null;
      void bridge.removePlaylist(plId).then((res) => {
        if (res.ok && removed) {
          const shiftLegacy = bridge.mode === 'webview2';
          const prevPinned = settingsRef.current.pinnedPlaylistKeys;
          const prevDefault = settingsRef.current.defaultPlaylistKey;
          const nextPinned = removePlaylistFromPinnedKeys(prevPinned, removed, shiftLegacy);
          const nextDefault = reconcileDefaultPlaylistKeyOnRemove(prevDefault, removed, shiftLegacy);
          const pinnedChanged =
            nextPinned.length !== prevPinned.length ||
            nextPinned.some((k, idx) => k !== prevPinned[idx]);
          if (pinnedChanged || nextDefault !== prevDefault) {
            updateSettings({
              ...(pinnedChanged ? { pinnedPlaylistKeys: nextPinned } : {}),
              ...(nextDefault !== prevDefault ? { defaultPlaylistKey: nextDefault } : {}),
            });
          }
        }
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast, updateSettings],
  );
  const handleRemovePlaylist = useCallback(
    (plId: number) => {
      const list = playlistsRef.current;
      const target = list.find((p) => p.id === plId);
      // Empty playlists or last-playlist error path do not need a confirmation dialog.
      if (list.length <= 1 || !target || target.trackCount === 0) {
        executeRemovePlaylist(plId);
        return;
      }
      confirmReturnFocusRef.current = document.activeElement as HTMLElement | null;
      setConfirmClosePlaylist(target);
    },
    [executeRemovePlaylist],
  );

  const openExclusiveModal = useCallback(
    (which: 'settings' | 'shortcuts' | 'library') => {
      if (confirmClosePlaylist !== null) return;
      // Remember the opener unless focus is already inside another dialog (modal-to-modal
      // switches keep the original opener).
      const active = document.activeElement as HTMLElement | null;
      if (!active?.closest('dialog')) {
        if (active?.closest('[data-testid="order-fanout"]')) {
          modalReturnFocusRef.current = document.querySelector<HTMLElement>(
            '[data-testid="btn-playback-order"]',
          );
        } else {
          modalReturnFocusRef.current = active && active !== document.body ? active : null;
        }
      }
      if (orderFanoutOpenRef.current) {
        setCloseOrderFanoutTick((n) => n + 1);
      }
      setSettingsOpen(which === 'settings');
      setShortcutsOpen(which === 'shortcuts');
      setLibrarySearchOpen(which === 'library');
    },
    [confirmClosePlaylist],
  );

  // Track focused search input so live `(Esc)` UI hints always reflect the true next Escape action
  useEffect(() => {
    const syncFocusedInput = () => {
      const el = document.activeElement as HTMLElement | null;
      const id = el?.id ?? '';
      if (id === 'sf-search-input') {
        setFocusedSearchKind('playlist');
      } else if (id === 'sf-playlist-search-input') {
        setFocusedSearchKind('sidebar');
      } else {
        setFocusedSearchKind(null);
      }
    };
    document.addEventListener('focusin', syncFocusedInput, true);
    document.addEventListener('focusout', syncFocusedInput, true);
    return () => {
      document.removeEventListener('focusin', syncFocusedInput, true);
      document.removeEventListener('focusout', syncFocusedInput, true);
    };
  }, []);

  // Single authoritative live Escape action (drives BOTH Escape execution AND honest `(Esc)` tooltips)
  const nextEscapeAction = useMemo(
    () =>
      resolveEscapeAction({
        dragActive: dragActive || reorderDragActive || resizingSidebar,
        settingsOpen: settingsOpen || librarySearchOpen || confirmClosePlaylist !== null,
        shortcutsOpen,
        autoPopoverOpen: scalePopoverOpen || selectionMenuOpen,
        inlineRenameOpen: sidebarRenameOpen,
        colMenuOpen,
        orderFanoutOpen,
        sidebarMenuOpen,
        searchInputFocused: focusedSearchKind === 'playlist',
        playlistSearchInputFocused: focusedSearchKind === 'sidebar',
        hasSearchQuery: searchQuery.length > 0,
        hasPlaylistSearchQuery: playlistSearchQuery.length > 0,
        lyricsOpen: settings.showLyricsPanel && !settings.showQueuePanel,
        queueOpen: settings.showQueuePanel,
        hasSelection,
      }),
    [
      dragActive,
      reorderDragActive,
      resizingSidebar,
      settingsOpen,
      librarySearchOpen,
      confirmClosePlaylist,
      shortcutsOpen,
      scalePopoverOpen,
      selectionMenuOpen,
      sidebarRenameOpen,
      colMenuOpen,
      orderFanoutOpen,
      sidebarMenuOpen,
      focusedSearchKind,
      searchQuery,
      playlistSearchQuery,
      settings.showLyricsPanel,
      settings.showQueuePanel,
      hasSelection,
    ],
  );

  // Global Windows & foobar2000 keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput = isTextEntryTarget(target);

      const modalOpen =
        settingsOpen || shortcutsOpen || librarySearchOpen || confirmClosePlaylist !== null;

      // F11: Toggle fullscreen
      if (matchesShortcut(event, 'fullscreen')) {
        event.preventDefault();
        void bridge.windowToggleFullscreen();
        return;
      }

      // Alt+Space: Native Windows system menu (standalone window)
      if (matchesShortcut(event, 'sysMenu')) {
        if (bridge.supportsWindowControls) {
          event.preventDefault();
          void bridge.windowShowSystemMenu(16, metrics.topBarPx);
        }
        return;
      }

      // F1 or '?' (outside inputs): Shortcuts overview (exclusive modal)
      if (matchesKeyCombo(event, 'F1')) {
        event.preventDefault();
        if (confirmClosePlaylist !== null) return;
        if (shortcutsOpen) {
          setShortcutsOpen(false);
        } else {
          openExclusiveModal('shortcuts');
        }
        return;
      }
      if (!inInput && !modalOpen && !orderFanoutOpenRef.current && !event.defaultPrevented && matchesKeyCombo(event, '?')) {
        event.preventDefault();
        openExclusiveModal('shortcuts');
        return;
      }

      // Ctrl+Shift+F / Ctrl+L : Media Library Search & Autoplaylist builder
      if (matchesShortcut(event, 'libSearch')) {
        event.preventDefault();
        openExclusiveModal('library');
        return;
      }

      // Ctrl+F / Ctrl+K / F3: Focus playlist filter search
      if (
        !modalOpen &&
        (matchesKeyCombo(event, 'Ctrl+F') ||
          matchesKeyCombo(event, 'Ctrl+K') ||
          matchesKeyCombo(event, 'F3'))
      ) {
        event.preventDefault();
        if (orderFanoutOpenRef.current) {
          setCloseOrderFanoutTick((n) => n + 1);
        }
        const input = document.getElementById('sf-search-input') as HTMLInputElement | null;
        if (input) {
          input.focus();
          input.select();
        }
        return;
      }

      // Ctrl+, : Theme settings dialog
      if (matchesKeyCombo(event, 'Ctrl+,')) {
        event.preventDefault();
        openExclusiveModal('settings');
        return;
      }

      // Ctrl+B : Toggle playlist sidebar
      if (matchesShortcut(event, 'sidebar')) {
        if (confirmClosePlaylist !== null) return;
        event.preventDefault();
        setSettingsOpen(false);
        setShortcutsOpen(false);
        setLibrarySearchOpen(false);
        const nextCollapsed = !settingsRef.current.sidebarCollapsed;
        if (nextCollapsed) {
          setSidebarMenuOpen(false);
          setSidebarRenameOpen(false);
        }
        updateSettings({ sidebarCollapsed: nextCollapsed });
        return;
      }

      // Ctrl+Shift+Q : Toggle Queue drawer
      if (matchesShortcut(event, 'queue')) {
        if (confirmClosePlaylist !== null) return;
        event.preventDefault();
        setSettingsOpen(false);
        setShortcutsOpen(false);
        setLibrarySearchOpen(false);
        const nextOpen = !settingsRef.current.showQueuePanel;
        updateSettings({
          showQueuePanel: nextOpen,
          ...(nextOpen ? { showLyricsPanel: false } : {}),
        });
        return;
      }

      // Ctrl+Shift+L : Toggle Lyrics & Details drawer
      if (matchesShortcut(event, 'lyrics')) {
        if (confirmClosePlaylist !== null) return;
        event.preventDefault();
        setSettingsOpen(false);
        setShortcutsOpen(false);
        setLibrarySearchOpen(false);
        const nextOpen = !settingsRef.current.showLyricsPanel;
        updateSettings({
          showLyricsPanel: nextOpen,
          ...(nextOpen ? { showQueuePanel: false } : {}),
        });
        return;
      }

      // Ctrl+Shift+P : Focus sidebar playlist filter (expanding sidebar if collapsed)
      if (matchesShortcut(event, 'plFilter')) {
        if (confirmClosePlaylist !== null) return;
        event.preventDefault();
        setSettingsOpen(false);
        setShortcutsOpen(false);
        setLibrarySearchOpen(false);
        if (orderFanoutOpenRef.current) {
          setCloseOrderFanoutTick((n) => n + 1);
        }
        if (settingsRef.current.sidebarCollapsed) {
          pendingFocusPlaylistSearchRef.current = true;
          updateSettings({ sidebarCollapsed: false });
        } else {
          const input = document.getElementById('sf-playlist-search-input') as HTMLInputElement | null;
          if (input) {
            input.focus();
            input.select();
          }
        }
        return;
      }

      // Ctrl+P : foobar2000 native Preferences
      if (matchesKeyCombo(event, 'Ctrl+P')) {
        event.preventDefault();
        if (!modalOpen) void bridge.showPreferences();
        return;
      }

      // Ctrl+O / Ctrl+Shift+O : Open files / folder
      if (matchesShortcut(event, 'open')) {
        event.preventDefault();
        if (modalOpen) return;
        const op = event.shiftKey
          ? bridge.openFolderDialog(activePlaylistId)
          : bridge.openFilesDialog(activePlaylistId);
        void op.then((res) => {
          if (res.message) showToast(res.message, res.ok);
        });
        return;
      }

      // Ctrl+N : New playlist (outside text inputs)
      if (!inInput && matchesShortcut(event, 'plNew')) {
        event.preventDefault();
        if (modalOpen) return;
        setPlaylistSearchQuery('');
        void bridge.createPlaylist().then((res) => {
          if (res.message) showToast(res.message, res.ok);
        });
        return;
      }

      // Ctrl+W : Close active playlist (outside text inputs and modals)
      if (!inInput && !modalOpen && matchesShortcut(event, 'plClose')) {
        event.preventDefault();
        handleRemovePlaylist(activePlaylistId);
        return;
      }

      // Ctrl+Tab / Ctrl+Shift+Tab : Cycle playlists
      if (!modalOpen && !event.metaKey && matchesShortcut(event, 'plCycle')) {
        const list = playlistsRef.current;
        if (list.length > 1) {
          event.preventDefault();
          const curIdx = list.findIndex((p) => p.id === activePlaylistIdRef.current);
          const delta = event.shiftKey ? -1 : 1;
          const nextIdx = curIdx >= 0 ? (curIdx + delta + list.length) % list.length : 0;
          const nextPl = list[nextIdx];
          if (nextPl) {
            cancelPendingHistoryNav();
            setSearchQuery('');
            void bridge.selectPlaylist(nextPl.id);
          }
        }
        return;
      }

      // Global Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z : Undo / redo
      // Focus-scoped inside the Lyrics drawer when synced lyrics are open so
      // Ctrl+Z never silently mutates the background playlist; otherwise operates
      // on the active playlist (works even from toolbar buttons or sidebar).
      if (!inInput && !modalOpen && !event.defaultPrevented && matchesShortcut(event, 'undo')) {
        event.preventDefault();
        const isRedo =
          matchesKeyCombo(event, 'Ctrl+Y') || matchesKeyCombo(event, 'Ctrl+Shift+Z');
        const inLyricsDrawer = Boolean(target?.closest('.sf-lyrics-drawer'));
        const lyricsUndo = lyricsSyncUndoRef.current;
        if (
          inLyricsDrawer &&
          settingsRef.current.showLyricsPanel &&
          !settingsRef.current.showQueuePanel &&
          lyricsUndo?.hasSyncedLyrics()
        ) {
          if (isRedo) {
            lyricsUndo.redo();
          } else {
            lyricsUndo.undo();
          }
          return;
        }
        const plId = activePlaylistIdRef.current;
        const op = isRedo ? bridge.redoPlaylist(plId) : bridge.undoPlaylist(plId);
        void op.then((res) => {
          if (res.message) showToast(res.message, res.ok);
        });
        return;
      }

      // F2 : Rename active playlist
      if (!inInput && !modalOpen && matchesShortcut(event, 'plRename')) {
        event.preventDefault();
        if (orderFanoutOpenRef.current) {
          setCloseOrderFanoutTick((n) => n + 1);
        }
        if (settingsRef.current.sidebarCollapsed) {
          updateSettings({ sidebarCollapsed: false });
        }
        setRenameActiveTick((n) => n + 1);
        return;
      }

      // '/' : Quick search focus
      if (!inInput && !modalOpen && !orderFanoutOpenRef.current && !event.defaultPrevented && matchesKeyCombo(event, '/')) {
        event.preventDefault();
        const input = document.getElementById('sf-search-input') as HTMLInputElement | null;
        if (input) {
          input.focus();
          input.select();
        }
        return;
      }

      // Single authoritative Escape unwind (1 layer per press)
      if (matchesShortcut(event, 'esc') && !event.defaultPrevented) {
        // Native top-layer auto-popovers (e.g. Display Scale popover or selection menu)
        // handle Escape themselves — let the browser close only that layer.
        // Crucially uses `[popover="auto"]` so `#sf-tooltip` (`popover="manual"`) never blocks Escape.
        if (document.querySelector('[popover="auto"]:popover-open')) {
          return;
        }
        const searchFocused = target?.id === 'sf-search-input';
        const plSearchFocused = target?.id === 'sf-playlist-search-input';
        const liveSettings = settingsRef.current;
        const escAction = resolveEscapeAction({
          dragActive: false,
          settingsOpen: settingsOpen || librarySearchOpen || confirmClosePlaylist !== null,
          shortcutsOpen,
          orderFanoutOpen: orderFanoutOpenRef.current,
          sidebarMenuOpen: sidebarMenuOpenRef.current,
          searchInputFocused: searchFocused,
          playlistSearchInputFocused: plSearchFocused,
          hasSearchQuery: searchQuery.length > 0,
          hasPlaylistSearchQuery: playlistSearchQuery.length > 0,
          lyricsOpen: liveSettings.showLyricsPanel && !liveSettings.showQueuePanel,
          queueOpen: liveSettings.showQueuePanel,
          hasSelection,
        });
        if (escAction === 'close-order-fanout') {
          event.preventDefault();
          setCloseOrderFanoutTick((n) => n + 1);
          return;
        }
        if (escAction === 'close-sidebar-menu') {
          event.preventDefault();
          setCloseSidebarMenuTick((n) => n + 1);
          return;
        }
        if (escAction === 'close-lyrics') {
          event.preventDefault();
          const fromDrawer = Boolean(target?.closest('.sf-lyrics-drawer'));
          updateSettings({ showLyricsPanel: false });
          if (fromDrawer) restorePlaylistFocus();
          return;
        }
        if (escAction === 'close-queue') {
          event.preventDefault();
          const fromDrawer = Boolean(target?.closest('.sf-lyrics-drawer'));
          updateSettings({ showQueuePanel: false });
          if (fromDrawer) restorePlaylistFocus();
          return;
        }
        if (escAction === 'clear-selection') {
          event.preventDefault();
          setClearSelectionTick((n) => n + 1);
          return;
        }
        if (escAction === 'clear-search' && !inInput) {
          event.preventDefault();
          setSearchQuery('');
          return;
        }
        if (escAction === 'clear-playlist-search' && !inInput) {
          event.preventDefault();
          setPlaylistSearchQuery('');
          return;
        }
        if (
          escAction === 'none' &&
          !wasTooltipDismissedByEvent(event) &&
          !inInput &&
          !target?.closest('.sf-scroller')
        ) {
          event.preventDefault();
          restorePlaylistFocus();
          return;
        }
      }

      // Zoom Ctrl+ / Ctrl- / Ctrl+0
      if (matchesKeyCombo(event, 'Ctrl++')) {
        event.preventDefault();
        updateSettings({
          uiScale: stepScale(settings.uiScale, 0.05, UI_SCALE_MIN, UI_SCALE_MAX),
        });
        return;
      }

      if (matchesKeyCombo(event, 'Ctrl+-')) {
        event.preventDefault();
        updateSettings({
          uiScale: stepScale(settings.uiScale, -0.05, UI_SCALE_MIN, UI_SCALE_MAX),
        });
        return;
      }

      if (matchesKeyCombo(event, 'Ctrl+0')) {
        event.preventDefault();
        updateSettings({ uiScale: 1.0, fontScale: 1.0 });
        return;
      }

      // BrowserBack / BrowserForward or Alt+ArrowLeft / Alt+ArrowRight : Playback history Back / Forward
      if (
        !modalOpen &&
        (event.key === 'BrowserBack' ||
          event.key === 'BrowserForward' ||
          (!inInput && matchesShortcut(event, 'playbackHistory')))
      ) {
        event.preventDefault();
        if (
          (event.key === 'BrowserBack' || event.key === 'BrowserForward') &&
          performance.now() - lastMouseHistoryAtRef.current < 80
        ) {
          return;
        }
        const isForward =
          event.key === 'BrowserForward' || matchesKeyCombo(event, 'Alt+→');
        handlePlaybackHistoryStep(isForward ? 1 : -1);
        return;
      }

      // Shift+ArrowLeft / Shift+ArrowRight : Seek -/+10s
      if (!inInput && !modalOpen && matchesShortcut(event, 'seek')) {
        const pb = playbackRef.current;
        if (pb.currentTrack && pb.duration > 0) {
          event.preventDefault();
          const delta = matchesKeyCombo(event, 'Shift+→') ? 10 : -10;
          const next = Math.max(0, Math.min(pb.duration, pb.position + delta));
          void bridge.seek(next);
        }
        return;
      }

      // F4 : Toggle Playback Order fanout picker from anywhere
      if (!modalOpen && !event.defaultPrevented && matchesShortcut(event, 'order')) {
        event.preventDefault();
        setToggleOrderFanoutTick((n) => n + 1);
        return;
      }

      // M / Ctrl+M : Toggle Mute (outside text inputs; respects active type-ahead preventDefault)
      if (!inInput && !modalOpen && !event.defaultPrevented && matchesShortcut(event, 'vol')) {
        event.preventDefault();
        void bridge.toggleMute();
        return;
      }

      // Space : Play / Pause
      const inNativeActionControl = isNativeActionTarget(target);
      if (
        !inInput &&
        !inNativeActionControl &&
        !modalOpen &&
        !event.defaultPrevented &&
        matchesShortcut(event, 'space')
      ) {
        event.preventDefault();
        void bridge.playPause();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    bridge,
    activePlaylistId,
    hasSelection,
    metrics.topBarPx,
    searchQuery,
    playlistSearchQuery,
    settings.showLyricsPanel,
    settings.showQueuePanel,
    settings.sidebarCollapsed,
    settings.uiScale,
    settingsOpen,
    shortcutsOpen,
    librarySearchOpen,
    confirmClosePlaylist,
    orderFanoutOpen,
    sidebarMenuOpen,
    showToast,
    updateSettings,
    restorePlaylistFocus,
    handleRemovePlaylist,
    openExclusiveModal,
    handlePlaybackHistoryStep,
  ]);

  const handleDropOnPlaylist = useCallback(
    (playlistId: number, dt: DataTransfer | null) => {
      dragDepthRef.current = 0;
      setDragActive(false);
      void bridge.handleExternalDrop(playlistId, dt).then((res) => {
        if (res.message) {
          showToast(res.message, res.ok);
        }
      });
    },
    [bridge, showToast],
  );

  // Resizable Sidebar splitter pointer drag (built on shared pointerDragSession for blur/unmount safety)
  const startSidebarResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sidebarEl = document.getElementById('sf-sidebar');
    const startW = sidebarEl ? sidebarEl.getBoundingClientRect().width : metrics.sidebarPx;
    const startX = e.clientX;
    const startSetting = settingsRef.current.sidebarWidthPx;
    setResizingSidebar(true);

    sidebarResizeSessionRef.current?.cancel();
    const session = startPointerDragSession({
      pointerId: e.pointerId,
      captureElement: e.currentTarget instanceof HTMLElement ? e.currentTarget : null,
      rootClass: 'sf-is-resizing-col',
      activateRootClassImmediately: true,
      onButtonsReleased: 'commit',
      onMove: (ev) => {
        const next = Math.round(
          Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, startW + (ev.clientX - startX))),
        );
        updateSettings({ sidebarWidthPx: next });
      },
      onCommit: () => {
        setResizingSidebar(false);
      },
      onCancel: () => {
        updateSettings({ sidebarWidthPx: startSetting });
        setResizingSidebar(false);
      },
      onFinally: () => {
        if (sidebarResizeSessionRef.current === session) {
          sidebarResizeSessionRef.current = null;
        }
      },
    });
    sidebarResizeSessionRef.current = session;
  };

  const activePlaylist = playlists.find((p) => p.id === activePlaylistId);
  const activePlaylistKey = playlistStorageKey(
    activePlaylistId,
    activePlaylist?.guid ?? activePlaylistGuid,
  );
  const playlistHydrated = activeTracksLoaded || bridgeReady;
  const expectedTotalTracks = activePlaylist
    ? Math.max(tracks.length, activePlaylist.trackCount)
    : tracks.length;
  const tracksComplete =
    playlistHydrated && !activeTracksPartial && tracks.length >= expectedTotalTracks;

  const {
    sortState,
    isSortedView,
    isApplyingSort,
    sortDiscardEvent,
    handleSortColumn,
    handleClearSort,
    handleApplySortToPlaylist,
  } = usePlaylistSort({
    bridge,
    activePlaylistId,
    hostTracks: tracks,
    tracksComplete,
    playlistsRef,
    translatorRef,
    showToast,
  });

  const filteredTracks = useMemo(
    () => filterTracks(tracks, searchQuery),
    [tracks, searchQuery],
  );
  const displayedTracks = useMemo(
    () => sortTracksForView(filteredTracks, sortState),
    [filteredTracks, sortState],
  );
  const canApplySort =
    sortState !== null && tracksComplete && tracks.length > 1 && !isApplyingSort;
  const canAcceptDrag = useCallback((dt: DataTransfer | null) => bridge.hasDragFiles(dt), [bridge]);
  const effectiveSidebarWidth = settings.sidebarWidthPx > 0 ? settings.sidebarWidthPx : metrics.sidebarPx;

  // Complete deferred focus into sidebar playlist search synchronously on commit after uncollapsing sidebar via Ctrl+Shift+P
  useLayoutEffect(() => {
    if (!settings.sidebarCollapsed && pendingFocusPlaylistSearchRef.current) {
      pendingFocusPlaylistSearchRef.current = false;
      const input = document.getElementById('sf-playlist-search-input') as HTMLInputElement | null;
      if (input) {
        input.focus();
        input.select();
      }
    }
  }, [settings.sidebarCollapsed]);

  // Sync opt-in online artwork & lyrics fallback settings to bridge before child effects run.
  useLayoutEffect(() => {
    bridge.setOnlineArtworkEnabled?.(settings.fetchOnlineCoverArt);
  }, [bridge, settings.fetchOnlineCoverArt]);

  useLayoutEffect(() => {
    bridge.setOnlineLyricsEnabled?.(settings.fetchOnlineLyrics);
  }, [bridge, settings.fetchOnlineLyrics]);

  // Set the constant, scale-invariant minimum standalone window size once on startup.
  // Never re-runs on uiScale/fontScale/density changes so scaling never moves the window.
  useEffect(() => {
    if (!bridgeReady || !bridge.supportsWindowControls) return;
    const min = computeMinWindowSize();
    void bridge.windowSetMinSize(min.widthPx, min.heightPx);
  }, [bridge, bridgeReady]);

  // Stable callbacks so `playback:time` ticks never re-render memoized TopBar / Sidebar / PlaylistView
  const handleUiScaleChange = useCallback(
    (uiScale: number) => {
      updateSettings({ uiScale });
    },
    [updateSettings],
  );
  const handleFontScaleChange = useCallback(
    (fontScale: number) => {
      updateSettings({ fontScale });
    },
    [updateSettings],
  );
  const handleDensityChange = useCallback(
    (density: Settings['density']) => {
      updateSettings({ density });
    },
    [updateSettings],
  );
  const handleZoomStep = useCallback(
    (delta: number) => {
      const prevScale = settingsRef.current.uiScale;
      const nextScale = stepScale(prevScale, delta, UI_SCALE_MIN, UI_SCALE_MAX);
      if (nextScale === prevScale) return;
      updateSettings({ uiScale: nextScale });
    },
    [updateSettings],
  );
  const handleZoomReset = useCallback(() => {
    updateSettings({ uiScale: 1.0, fontScale: 1.0 });
  }, [updateSettings]);
  const handleTogglePinPlaylist = useCallback(
    (playlist: PlaylistSummary) => {
      const key = playlistStorageKey(playlist.id, playlist.guid);
      const wasPinned = settingsRef.current.pinnedPlaylistKeys.includes(key);
      const nextKeys = togglePinnedPlaylistKey(settingsRef.current.pinnedPlaylistKeys, key);
      updateSettings({ pinnedPlaylistKeys: nextKeys });
      const msg = translatorRef.current.t(
        wasPinned ? 'sidebar.statusUnpinned' : 'sidebar.statusPinned',
        { name: playlist.name },
      );
      setAnnouncement(msg);
      showToast(msg, true);
    },
    [updateSettings, showToast],
  );
  const handleToggleDefaultPlaylist = useCallback(
    (playlist: PlaylistSummary) => {
      const key = playlistStorageKey(playlist.id, playlist.guid);
      const currentDefault = resolveDefaultPlaylistKey(
        playlistsRef.current,
        settingsRef.current.defaultPlaylistKey,
      );
      const isCurrentlyDefault = currentDefault === key;
      updateSettings({ defaultPlaylistKey: isCurrentlyDefault ? '' : key });
      const msg = translatorRef.current.t(
        isCurrentlyDefault ? 'sidebar.statusDefaultUnset' : 'sidebar.statusDefaultSet',
        { name: playlist.name },
      );
      setAnnouncement(msg);
      showToast(msg, true);
    },
    [updateSettings, showToast],
  );
  const handleToggleSidebar = useCallback(() => {
    updateSettings({ sidebarCollapsed: !settingsRef.current.sidebarCollapsed });
  }, [updateSettings]);
  const handleToggleQueue = useCallback(() => {
    const nextOpen = !settingsRef.current.showQueuePanel;
    updateSettings({
      showQueuePanel: nextOpen,
      ...(nextOpen ? { showLyricsPanel: false } : {}),
    });
  }, [updateSettings]);
  const handleToggleLyrics = useCallback(() => {
    const nextOpen = !settingsRef.current.showLyricsPanel;
    updateSettings({
      showLyricsPanel: nextOpen,
      ...(nextOpen ? { showQueuePanel: false } : {}),
    });
  }, [updateSettings]);
  const handleOpenMainMenu = useCallback(
    (screenX?: number, screenY?: number) => {
      if (bridge.mode === 'mock') {
        showToast(translatorRef.current.t('app.toastMainMenuHostOnly'), true);
        return;
      }
      void bridge.showMainMenu(screenX, screenY);
    },
    [bridge, showToast],
  );
  const handleOpenLibrarySearch = useCallback(
    () => openExclusiveModal('library'),
    [openExclusiveModal],
  );
  const handleOpenShortcuts = useCallback(
    () => openExclusiveModal('shortcuts'),
    [openExclusiveModal],
  );
  const handleOpenSettings = useCallback(
    () => openExclusiveModal('settings'),
    [openExclusiveModal],
  );
  const handleOpenHostPreferences = useCallback(() => {
    void bridge.showPreferences();
  }, [bridge]);
  const handleRenameActiveConsumed = useCallback(() => {
    setRenameActiveTick(0);
  }, []);
  const handleSetCursorFollowsPlayback = useCallback(
    (enabled: boolean) => {
      void bridge.setCursorFollowsPlayback(enabled);
    },
    [bridge],
  );
  const handleSetPlaybackFollowsCursor = useCallback(
    (enabled: boolean) => {
      void bridge.setPlaybackFollowsCursor(enabled);
    },
    [bridge],
  );
  const handleWindowDrag = useCallback(() => {
    void bridge.windowStartDrag();
  }, [bridge]);
  const handleWindowMinimize = useCallback(() => {
    void bridge.windowMinimize();
  }, [bridge]);
  const handleWindowToggleMaximize = useCallback(() => {
    void bridge.windowToggleMaximize();
  }, [bridge]);
  const handleWindowShowSystemMenu = useCallback(
    (x: number, y: number) => {
      void bridge.windowShowSystemMenu(x, y);
    },
    [bridge],
  );
  const handleWindowClose = useCallback(() => {
    flushViewPositionRef.current?.();
    flushSidebarScrollRef.current?.();
    void bridge.windowClose();
  }, [bridge]);

  const handleUpdateColumnWidths = useCallback(
    (columnWidthsEm: ColumnWidthsEm) => {
      updateSettings({ columnWidthsEm });
    },
    [updateSettings],
  );
  const handleSelectPlaylist = useCallback(
    (plId: number) => {
      cancelPendingHistoryNav();
      setSearchQuery('');
      void bridge.selectPlaylist(plId);
    },
    [bridge, cancelPendingHistoryNav],
  );
  const handleCreatePlaylist = useCallback(() => {
    setPlaylistSearchQuery('');
    void bridge.createPlaylist().then((res) => {
      if (res.message) showToast(res.message, res.ok);
    });
  }, [bridge, showToast]);
  const handleRenamePlaylist = useCallback(
    (plId: number, name: string) => {
      void bridge.renamePlaylist(plId, name).then((res) => {
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast],
  );
  const handleDuplicatePlaylist = useCallback(
    (plId: number) => {
      void bridge.duplicatePlaylist(plId).then((res) => {
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast],
  );
  const handleClearPlaylist = useCallback(
    (plId: number) => {
      void bridge.clearPlaylist(plId).then((res) => {
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast],
  );

  const handleSetGroupHeaders = useCallback(
    (enabled: boolean) => {
      if (settingsRef.current.showGroupHeaders !== enabled) {
        updateSettings({ showGroupHeaders: enabled });
      }
    },
    [updateSettings],
  );
  const handlePlayTrack = useCallback(
    (idx: number) => {
      cancelPendingHistoryNav();
      void bridge.playTrack(activePlaylistIdRef.current, idx);
    },
    [bridge, cancelPendingHistoryNav],
  );
  const handleRateTrack = useCallback(
    (track: Track, rating: number) => {
      void bridge.setTrackRating(track, rating);
    },
    [bridge],
  );
  const handleAddToQueue = useCallback(
    (indices: number[]) => {
      void bridge.addToQueue(activePlaylistIdRef.current, indices).then((res) => {
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast],
  );
  const handleRemoveFromQueue = useCallback(
    (queueIndex: number) => {
      void bridge.removeFromQueue(queueIndex).then((res) => {
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast],
  );
  const handleMoveQueueItem = useCallback(
    (fromIndex: number, toIndex: number) => {
      void bridge.moveQueueItem(fromIndex, toIndex).then((res) => {
        if (!res.ok && res.message) showToast(res.message, false);
        else if (res.ok) setAnnouncement(translatorRef.current.t('app.announceQueueOrderUpdated'));
      });
    },
    [bridge, showToast],
  );
  const handleClearQueue = useCallback(() => {
    void bridge.clearQueue().then((res) => {
      if (res.message) showToast(res.message, res.ok);
    });
  }, [bridge, showToast]);
  const handleReorderTracks = useCallback(
    (order: number[]) => {
      const plId = activePlaylistIdRef.current;
      return bridge.reorderTracks(plId, order).then((res) => {
        if (!res.ok && res.message) showToast(res.message, false);
        else if (res.ok) setAnnouncement(translatorRef.current.t('app.announceTrackOrderUpdated'));
        return res;
      });
    },
    [bridge, showToast],
  );
  const handleRemoveTracks = useCallback(
    (indices: number[]) => {
      void bridge.removeTracks(activePlaylistIdRef.current, indices).then((res) => {
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast],
  );
  const handleShowProperties = useCallback(
    (indices: number[]) => {
      void bridge.showTrackProperties(activePlaylistIdRef.current, indices).then((res) => {
        if (!res.ok && res.message) showToast(res.message, false);
      });
    },
    [bridge, showToast],
  );
  const handleCopyTracks = useCallback(
    (selectedTracks: readonly Track[]) => {
      void bridge.copyTracksToClipboard(selectedTracks).then((res) => {
        if (res.message) showToast(res.message, res.ok);
      });
    },
    [bridge, showToast],
  );
  const handlePasteClipboard = useCallback(() => {
    void bridge.pasteFromClipboard(activePlaylistIdRef.current).then((res) => {
      if (res.message) showToast(res.message, res.ok);
    });
  }, [bridge, showToast]);
  const handleUndoPlaylist = useCallback(() => {
    const plId = activePlaylistIdRef.current;
    void bridge.undoPlaylist(plId).then((res) => {
      if (res.message) showToast(res.message, res.ok);
    });
  }, [bridge, showToast]);
  const handleRedoPlaylist = useCallback(() => {
    const plId = activePlaylistIdRef.current;
    void bridge.redoPlaylist(plId).then((res) => {
      if (res.message) showToast(res.message, res.ok);
    });
  }, [bridge, showToast]);

  return (
    <I18nProvider translator={translator}>
    <div
      className={`sf-shell ${dragActive ? 'is-drag-active' : ''} ${!windowState.isFocused ? 'is-unfocused' : ''}`}
      style={{ '--sidebar-live-px': `${effectiveSidebarWidth}px` } as Record<string, string>}
      onDragEnter={(e) => {
        if (!canAcceptDrag(e.dataTransfer)) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(e) => {
        if (!canAcceptDrag(e.dataTransfer)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        if (!dragActive) setDragActive(true);
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setDragActive(false);
        }
      }}
      onDrop={(e) => {
        if (!canAcceptDrag(e.dataTransfer)) return;
        e.preventDefault();
        handleDropOnPlaylist(activePlaylistId, e.dataTransfer);
      }}
    >
      <a href="#sf-main-content" className="skip-link visually-hidden">
        {translator.t('app.skipToTracks')}
      </a>

      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <TopBar
        mode={bridge.mode}
        supportsWindowControls={bridge.supportsWindowControls}
        windowState={windowState}
        searchQuery={searchQuery}
        matchedTracksCount={filteredTracks.length}
        totalTracksCount={tracks.length}
        canEscapeClearSearch={nextEscapeAction === 'clear-search'}
        onSearchChange={setSearchQuery}
        onScaleOpenChange={setScalePopoverOpen}
        uiScale={settings.uiScale}
        fontScale={settings.fontScale}
        density={settings.density}
        rootFontPx={metrics.rootFontPx}
        onUiScaleChange={handleUiScaleChange}
        onFontScaleChange={handleFontScaleChange}
        onDensityChange={handleDensityChange}
        onZoomStep={handleZoomStep}
        onZoomReset={handleZoomReset}
        sidebarOpen={!settings.sidebarCollapsed}
        onToggleSidebar={handleToggleSidebar}
        queueOpen={settings.showQueuePanel}
        queueCount={queue.count}
        onToggleQueue={handleToggleQueue}
        lyricsOpen={settings.showLyricsPanel}
        onToggleLyrics={handleToggleLyrics}
        onOpenMainMenu={handleOpenMainMenu}
        onOpenLibrarySearch={handleOpenLibrarySearch}
        onOpenSettings={handleOpenSettings}
        onWindowDrag={handleWindowDrag}
        onWindowMinimize={handleWindowMinimize}
        onWindowToggleMaximize={handleWindowToggleMaximize}
        onWindowShowSystemMenu={handleWindowShowSystemMenu}
        onWindowClose={handleWindowClose}
      />

      <div className={`sf-workspace ${!settings.sidebarCollapsed ? 'has-sidebar' : ''}`}>
        {!settings.sidebarCollapsed && (
          <>
            <Sidebar
              playlists={playlists}
              playlistsHydrated={bridgeReady || playlists.length > 0}
              activePlaylistId={activePlaylistId}
              pinnedPlaylistKeys={settings.pinnedPlaylistKeys}
              defaultPlaylistKey={settings.defaultPlaylistKey}
              widthPx={settings.sidebarWidthPx}
              layoutKey={`${settings.uiScale}:${settings.fontScale}`}
              flushScrollRef={flushSidebarScrollRef}
              playlistSearchQuery={playlistSearchQuery}
              canEscapeClearFilter={nextEscapeAction === 'clear-playlist-search'}
              onPlaylistSearchChange={setPlaylistSearchQuery}
              onEditingOpenChange={setSidebarRenameOpen}
              onAnnounce={setAnnouncement}
              canAcceptDrag={canAcceptDrag}
              onSelectPlaylist={handleSelectPlaylist}
              onCreatePlaylist={handleCreatePlaylist}
              onRenamePlaylist={handleRenamePlaylist}
              onRemovePlaylist={handleRemovePlaylist}
              onDuplicatePlaylist={handleDuplicatePlaylist}
              onClearPlaylist={handleClearPlaylist}
              onTogglePinPlaylist={handleTogglePinPlaylist}
              onToggleDefaultPlaylist={handleToggleDefaultPlaylist}
              onDropFilesOnPlaylist={handleDropOnPlaylist}
              renameActiveTick={renameActiveTick}
              onRenameActiveConsumed={handleRenameActiveConsumed}
              closeMenuTick={closeSidebarMenuTick}
              onMenuOpenChange={setSidebarMenuOpen}
            />

            <div
              className={`sf-splitter ${resizingSidebar ? 'is-active' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label={translator.t('app.splitterLabel')}
              aria-valuemin={SIDEBAR_WIDTH_MIN}
              aria-valuemax={SIDEBAR_WIDTH_MAX}
              aria-valuenow={Math.round(effectiveSidebarWidth)}
              tabIndex={0}
              {...tooltipProps('icon-control', translator.t('app.splitterTitle'))}
              onPointerDown={startSidebarResize}
              onDblClick={() => updateSettings({ sidebarWidthPx: 0 })}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  updateSettings({
                    sidebarWidthPx: Math.max(SIDEBAR_WIDTH_MIN, Math.round(effectiveSidebarWidth - 16)),
                  });
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  updateSettings({
                    sidebarWidthPx: Math.min(SIDEBAR_WIDTH_MAX, Math.round(effectiveSidebarWidth + 16)),
                  });
                } else if (e.key === 'Home') {
                  e.preventDefault();
                  updateSettings({ sidebarWidthPx: 0 });
                }
              }}
            />
          </>
        )}

        <PlaylistView
          bridge={bridge}
          playlistName={activePlaylist?.name ?? translator.t('app.playlistFallbackName')}
          playlistId={activePlaylistId}
          playlistKey={activePlaylistKey}
          playlistHydrated={playlistHydrated}
          tracksComplete={tracksComplete}
          flushViewPositionRef={flushViewPositionRef}
          tracks={displayedTracks}
          totalTracksCount={tracks.length}
          searchQuery={searchQuery}
          modalOpen={settingsOpen || shortcutsOpen || librarySearchOpen || confirmClosePlaylist !== null}
          sortState={sortState}
          isSortedView={isSortedView}
          canApplySort={canApplySort}
          isApplyingSort={isApplyingSort}
          sortDiscardEvent={sortDiscardEvent}
          playingPlaylistId={playback.playingPlaylistId}
          playingTrackIndex={playback.playingTrackIndex}
          isPlayingAudio={playback.status === 'playing'}
          cursorFollowsPlayback={playback.cursorFollowsPlayback}
          trackChangeSeq={playback.trackChangeSeq}
          metrics={metrics}
          settings={settings}
          onSetGroupHeaders={handleSetGroupHeaders}
          onUpdateColumnWidths={handleUpdateColumnWidths}
          onClearSearch={handleClearSearch}
          onPlayTrack={handlePlayTrack}
          onRateTrack={handleRateTrack}
          onAddToQueue={handleAddToQueue}
          onReorderTracks={handleReorderTracks}
          onRemoveTracks={handleRemoveTracks}
          onSortColumn={handleSortColumn}
          onClearSort={handleClearSort}
          onApplySortToPlaylist={handleApplySortToPlaylist}
          onShowProperties={handleShowProperties}
          onCopyTracks={handleCopyTracks}
          onPasteClipboard={handlePasteClipboard}
          onUndoPlaylist={handleUndoPlaylist}
          onRedoPlaylist={handleRedoPlaylist}
          clearSelectionTick={clearSelectionTick}
          jumpToPlayingTick={jumpToPlayingTick}
          onJumpToPlaying={handleJumpToPlayingGlobal}
          canEscapeClearSelection={nextEscapeAction === 'clear-selection'}
          onHasSelectionChange={setHasSelection}
          onSelectionMenuOpenChange={setSelectionMenuOpen}
          onColMenuOpenChange={setColMenuOpen}
          onReorderDragChange={setReorderDragActive}
        />

        {settings.showQueuePanel && (
          <QueueDrawer
            queue={queue}
            canEscapeClose={nextEscapeAction === 'close-queue'}
            onMoveItem={handleMoveQueueItem}
            onRemoveItem={handleRemoveFromQueue}
            onClearQueue={handleClearQueue}
            onSelectPlaylist={handleSelectPlaylist}
            onClose={() => {
              updateSettings({ showQueuePanel: false });
              restorePlaylistFocus();
            }}
          />
        )}

        {settings.showLyricsPanel && !settings.showQueuePanel && (
          <LyricsDrawer
            bridge={bridge}
            track={playback.currentTrack}
            position={playback.position}
            isPlaying={playback.status === 'playing'}
            playbackStatus={playback.status}
            fetchOnlineLyrics={settings.fetchOnlineLyrics}
            autoScroll={settings.lyricsAutoScroll}
            canEscapeClose={nextEscapeAction === 'close-lyrics'}
            onToggleAutoScroll={(enabled) => updateSettings({ lyricsAutoScroll: enabled })}
            onNotify={showToast}
            syncUndoRef={lyricsSyncUndoRef}
            onClose={() => {
              updateSettings({ showLyricsPanel: false });
              restorePlaylistFocus();
            }}
          />
        )}
      </div>

      <NowPlayingBar
        bridge={bridge}
        playback={playback}
        showSpectrum={settings.showSpectrum}
        accentColor={palette.accent}
        peakColor={palette.textStrong}
        canJumpToPlaying={
          playback.playingPlaylistId !== null && playback.playingTrackIndex !== null
        }
        onJumpToPlaying={handleJumpToPlayingGlobal}
        closeOrderFanoutTick={closeOrderFanoutTick}
        toggleOrderFanoutTick={toggleOrderFanoutTick}
        modalOpen={settingsOpen || shortcutsOpen || librarySearchOpen || confirmClosePlaylist !== null}
        onOrderFanoutOpenChange={setOrderFanoutOpen}
        onManualTransport={cancelPendingHistoryNav}
      />

      {dragActive && (
        <div className="sf-drop-overlay" aria-hidden="true">
          <div className="sf-drop-card">
            <strong>{translator.t('app.dropTitle')}</strong>
            <span>
              {translator.t('app.dropHint', {
                playlist: activePlaylist?.name ?? translator.t('app.playlistFallbackName'),
              })}
            </span>
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`sf-toast ${toast.ok ? 'is-ok' : 'is-warn'} ${toast.action ? 'has-action' : ''}`}
          data-testid="sf-toast"
          onPointerEnter={() => {
            if (!toast.action) return;
            toastHoldRef.current.hovered = true;
            if (toastTimerRef.current !== null) {
              clearTimeout(toastTimerRef.current);
              toastTimerRef.current = null;
            }
          }}
          onPointerLeave={() => {
            if (!toast.action) return;
            toastHoldRef.current.hovered = false;
            scheduleToastDismiss(2200);
          }}
          onFocusCapture={() => {
            if (!toast.action) return;
            toastHoldRef.current.focused = true;
            if (toastTimerRef.current !== null) {
              clearTimeout(toastTimerRef.current);
              toastTimerRef.current = null;
            }
          }}
          onBlurCapture={(e) => {
            if (!toast.action) return;
            const nextFocus = e.relatedTarget as Node | null;
            if (!nextFocus || !e.currentTarget.contains(nextFocus)) {
              toastHoldRef.current.focused = false;
              scheduleToastDismiss(2200);
            }
          }}
        >
          <span>{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              className="sf-toast-action"
              data-testid="sf-toast-action"
              {...tooltipProps('labeled-plain')}
              onClick={() => {
                const fn = toast.action?.onAction;
                setToast(null);
                if (toastTimerRef.current !== null) {
                  clearTimeout(toastTimerRef.current);
                  toastTimerRef.current = null;
                }
                fn?.();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}

      {settingsOpen && (
        <SettingsDialog
          open={true}
          bridge={bridge}
          settings={settings}
          systemColorScheme={systemColorScheme}
          activePalette={palette}
          adaptiveTheme={adaptiveTheme}
          appearanceState={appearanceState}
          cursorFollowsPlayback={playback.cursorFollowsPlayback}
          onSetCursorFollowsPlayback={handleSetCursorFollowsPlayback}
          playbackFollowsCursor={playback.playbackFollowsCursor}
          onSetPlaybackFollowsCursor={handleSetPlaybackFollowsCursor}
          onUpdate={updateSettings}
          onOpenShortcuts={handleOpenShortcuts}
          onReset={() => setSettings({ ...DEFAULT_SETTINGS })}
          onNotify={showToast}
          onClose={() => {
            setSettingsOpen(false);
            restoreModalReturnFocus();
          }}
        />
      )}

      {shortcutsOpen && (
        <ShortcutsDialog
          open={true}
          onOpenHostPreferences={bridge.mode === 'webview2' ? handleOpenHostPreferences : undefined}
          onClose={() => {
            setShortcutsOpen(false);
            restoreModalReturnFocus();
          }}
        />
      )}

      {librarySearchOpen && (
        <LibrarySearchDialog
          open={true}
          bridge={bridge}
          onNotify={showToast}
          onClose={() => {
            setLibrarySearchOpen(false);
            restoreModalReturnFocus();
          }}
        />
      )}

      {confirmClosePlaylist !== null && (
        <ConfirmDialog
          open={true}
          dialogTestId="confirm-close-playlist-dialog"
          confirmTestId="btn-confirm-close-playlist"
          cancelTestId="btn-cancel-close-playlist"
          title={translator.t('confirm.closePlaylistTitle')}
          message={translator.t('confirm.closePlaylistMessage', {
            name: confirmClosePlaylist.name,
            count: translator.formatNumber(confirmClosePlaylist.trackCount),
          })}
          detail={translator.t('confirm.closePlaylistDetail')}
          confirmLabel={translator.t('confirm.closePlaylistConfirm')}
          cancelLabel={translator.t('confirm.cancel')}
          danger={true}
          onConfirm={() => {
            const target = confirmClosePlaylist;
            setConfirmClosePlaylist(null);
            // Re-resolve live numeric index by stable GUID/key so playlist shifts while the
            // confirmation dialog was open can never delete a different neighbor playlist (F18).
            const targetKey = playlistStorageKey(target.id, target.guid);
            const liveTarget = playlistsRef.current.find(
              (p) => playlistStorageKey(p.id, p.guid) === targetKey,
            );
            if (liveTarget) {
              executeRemovePlaylist(liveTarget.id);
            }
            restorePlaylistFocus();
          }}
          onCancel={() => {
            setConfirmClosePlaylist(null);
            const ret = confirmReturnFocusRef.current;
            confirmReturnFocusRef.current = null;
            if (ret && ret.isConnected) {
              requestAnimationFrame(() => ret.focus({ preventScroll: true }));
            } else {
              restorePlaylistFocus();
            }
          }}
        />
      )}
      <TooltipLayer />
    </div>
    </I18nProvider>
  );
}
