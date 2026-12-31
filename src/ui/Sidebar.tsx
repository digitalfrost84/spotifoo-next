import { Fragment } from 'preact';
import { overflowTooltipProps, tooltipProps } from '../domain/tooltipPolicy';
import { memo } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  partitionPinnedPlaylists,
  resolveDefaultPlaylistKey,
} from '../domain/playlistRoles';
import { filterPlaylistsByQuery, hasActivePlaylistSearchFilter } from '../domain/search';
import {
  captureSidebarScrollAnchor,
  loadPersistedSidebarScroll,
  resolveSidebarRevealScrollTop,
  resolveSidebarScrollTarget,
  savePersistedSidebarScroll,
  ZERO_SIDEBAR_SCROLL_ANCHOR,
  type SidebarItemGeometry,
  type SidebarScrollAnchor,
} from '../domain/sidebarScroll';
import type { PlaylistSummary } from '../domain/types';
import { playlistStorageKey } from '../domain/viewPositionStorage';
import { handleMenuKeyDown } from './apgKeyboard';
import { CloseIcon, InboxIcon, ListIcon, PinIcon, PlayIcon, PlusIcon, SearchIcon } from './Icons';
import { useI18n } from './I18nContext';

interface SidebarProps {
  playlists: readonly PlaylistSummary[];
  playlistsHydrated: boolean;
  activePlaylistId: number;
  pinnedPlaylistKeys: readonly string[];
  defaultPlaylistKey: string | null;
  widthPx: number;
  layoutKey: string;
  flushScrollRef?: { current: (() => void) | null };
  playlistSearchQuery: string;
  canEscapeClearFilter?: boolean;
  onPlaylistSearchChange: (value: string) => void;
  onEditingOpenChange?: (open: boolean) => void;
  onAnnounce?: (text: string) => void;
  canAcceptDrag: (dt: DataTransfer | null) => boolean;
  onSelectPlaylist: (playlistId: number) => void;
  onCreatePlaylist: () => void;
  onRenamePlaylist: (playlistId: number, name: string) => void;
  onRemovePlaylist: (playlistId: number) => void;
  onDuplicatePlaylist: (playlistId: number) => void;
  onClearPlaylist: (playlistId: number) => void;
  onTogglePinPlaylist: (playlist: PlaylistSummary) => void;
  onToggleDefaultPlaylist: (playlist: PlaylistSummary) => void;
  onDropFilesOnPlaylist: (playlistId: number, dt: DataTransfer | null) => void;
  renameActiveTick: number;
  onRenameActiveConsumed?: () => void;
  closeMenuTick: number;
  onMenuOpenChange: (open: boolean) => void;
}

interface ContextMenuState {
  playlistKey: string;
  x: number;
  y: number;
}

function measureListItems(list: HTMLUListElement): SidebarItemGeometry[] {
  const listRect = list.getBoundingClientRect();
  const scrollTop = list.scrollTop;
  const out: SidebarItemGeometry[] = [];
  const children = list.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i] as HTMLElement;
    const key = child.dataset.playlistKey;
    if (!key) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height <= 0) continue;
    out.push({
      key,
      top: rect.top - listRect.top + scrollTop,
      height: rect.height,
    });
  }
  return out;
}

function SidebarInner({
  playlists,
  playlistsHydrated,
  activePlaylistId,
  pinnedPlaylistKeys,
  defaultPlaylistKey,
  widthPx,
  layoutKey,
  flushScrollRef,
  playlistSearchQuery,
  canEscapeClearFilter = true,
  onPlaylistSearchChange,
  onEditingOpenChange,
  onAnnounce,
  canAcceptDrag,
  onSelectPlaylist,
  onCreatePlaylist,
  onRenamePlaylist,
  onRemovePlaylist,
  onDuplicatePlaylist,
  onClearPlaylist,
  onTogglePinPlaylist,
  onToggleDefaultPlaylist,
  onDropFilesOnPlaylist,
  renameActiveTick,
  onRenameActiveConsumed,
  closeMenuTick,
  onMenuOpenChange,
}: SidebarProps) {
  const { t } = useI18n();
  const [dropTargetId, setDropTargetId] = useState<number | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const prevFilterActiveRef = useRef(false);
  const [measuredListHeight, setMeasuredListHeight] = useState(0);

  const initialPersistedScrollRef = useRef<SidebarScrollAnchor | null | undefined>(undefined);
  if (initialPersistedScrollRef.current === undefined) {
    initialPersistedScrollRef.current = loadPersistedSidebarScroll(
      typeof window !== 'undefined' ? window.localStorage : null,
    );
  }
  const phaseRef = useRef<'unhydrated' | 'ready'>('unhydrated');
  const pendingRestoreRef = useRef<SidebarScrollAnchor | null>(initialPersistedScrollRef.current);
  const baselineAnchorRef = useRef<SidebarScrollAnchor>(
    initialPersistedScrollRef.current ?? ZERO_SIDEBAR_SCROLL_ANCHOR,
  );
  const dirtyRef = useRef(false);
  const lastPersistedSnapshotRef = useRef<string | null>(null);
  const scrollPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const wasFilteredRef = useRef(false);
  const lastLayoutKeyRef = useRef<string | null>(null);
  const prevActiveKeyRef = useRef<string | null>(null);
  const prevActiveIndexRef = useRef<number>(-1);
  const prevEditingKeyRef = useRef<string | null>(null);

  const filteredPlaylists = useMemo(
    () => filterPlaylistsByQuery(playlists, playlistSearchQuery),
    [playlists, playlistSearchQuery],
  );
  const resolvedDefaultKey = useMemo(
    () => resolveDefaultPlaylistKey(playlists, defaultPlaylistKey),
    [playlists, defaultPlaylistKey],
  );
  const pinnedKeySet = useMemo(() => new Set(pinnedPlaylistKeys), [pinnedPlaylistKeys]);
  const partitionedPlaylists = useMemo(
    () => partitionPinnedPlaylists(filteredPlaylists, pinnedPlaylistKeys),
    [filteredPlaylists, pinnedPlaylistKeys],
  );
  const activeStorageKey = useMemo(() => {
    const active = playlists.find((p) => p.id === activePlaylistId);
    return active ? playlistStorageKey(active.id, active.guid) : null;
  }, [playlists, activePlaylistId]);
  const activeRenderedIndex = useMemo(() => {
    if (!activeStorageKey) return -1;
    return partitionedPlaylists.ordered.findIndex(
      (p) => playlistStorageKey(p.id, p.guid) === activeStorageKey,
    );
  }, [partitionedPlaylists.ordered, activeStorageKey]);
  const hasFilter = useMemo(
    () => hasActivePlaylistSearchFilter(playlistSearchQuery),
    [playlistSearchQuery],
  );
  const hasFilterRef = useRef(hasFilter);
  hasFilterRef.current = hasFilter;

  const flushScrollPersist = useCallback(() => {
    if (scrollPersistTimerRef.current !== null) {
      clearTimeout(scrollPersistTimerRef.current);
      scrollPersistTimerRef.current = null;
    }
    if (phaseRef.current !== 'ready' || !dirtyRef.current) return;
    const written = savePersistedSidebarScroll(
      typeof window !== 'undefined' ? window.localStorage : null,
      baselineAnchorRef.current,
      lastPersistedSnapshotRef.current,
    );
    if (written !== null) {
      lastPersistedSnapshotRef.current = written;
      dirtyRef.current = false;
    }
  }, []);

  const scheduleScrollPersist = useCallback(() => {
    if (phaseRef.current !== 'ready') return;
    if (scrollPersistTimerRef.current !== null) clearTimeout(scrollPersistTimerRef.current);
    scrollPersistTimerRef.current = setTimeout(() => {
      scrollPersistTimerRef.current = null;
      flushScrollPersist();
    }, 200);
  }, [flushScrollPersist]);

  // Expose synchronous flush to App (e.g. before native window close IPC)
  useEffect(() => {
    if (!flushScrollRef) return;
    flushScrollRef.current = flushScrollPersist;
    return () => {
      if (flushScrollRef.current === flushScrollPersist) {
        flushScrollRef.current = null;
      }
    };
  }, [flushScrollRef, flushScrollPersist]);

  // Flush synchronously on pagehide / beforeunload / visibility hidden / unmount (incl. sidebar collapse)
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushScrollPersist();
      }
    };
    window.addEventListener('pagehide', flushScrollPersist);
    window.addEventListener('beforeunload', flushScrollPersist);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushScrollPersist);
      window.removeEventListener('beforeunload', flushScrollPersist);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushScrollPersist();
    };
  }, [flushScrollPersist]);

  // Track sidebar list height via ResizeObserver so WebView2 cold-start 0 -> H triggers restore
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const update = () => {
      const h = Math.round(el.clientHeight);
      setMeasuredListHeight((prev) => (prev === h ? prev : h));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Authoritative synchronous layout restore for cold-start hydration, sidebar uncollapse,
  // filter overlay exit, and UI/font zoom re-anchoring.
  useLayoutEffect(() => {
    if (!playlistsHydrated) return;
    const list = listRef.current;
    if (!list || list.clientHeight <= 0) return;

    const applyRestore = (anchor: SidebarScrollAnchor) => {
      const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
      const target = resolveSidebarScrollTarget(anchor, measureListItems(list), maxScroll);
      list.scrollTop = target;
      const actualTop = list.scrollTop;
      programmaticScrollTargetRef.current = actualTop;
      return actualTop;
    };

    if (phaseRef.current !== 'ready') {
      if (hasFilter) {
        wasFilteredRef.current = true;
        return;
      }
      if (pendingRestoreRef.current !== null) {
        applyRestore(pendingRestoreRef.current);
        baselineAnchorRef.current = pendingRestoreRef.current;
        pendingRestoreRef.current = null;
      }
      phaseRef.current = 'ready';
      wasFilteredRef.current = false;
      lastLayoutKeyRef.current = layoutKey;
      prevActiveKeyRef.current = activeStorageKey;
      prevActiveIndexRef.current = activeRenderedIndex;
      prevEditingKeyRef.current = editingKey;
      return;
    }

    if (hasFilter) {
      wasFilteredRef.current = true;
      lastLayoutKeyRef.current = layoutKey;
    } else if (wasFilteredRef.current) {
      wasFilteredRef.current = false;
      applyRestore(baselineAnchorRef.current);
      lastLayoutKeyRef.current = layoutKey;
    } else if (lastLayoutKeyRef.current !== null && lastLayoutKeyRef.current !== layoutKey) {
      lastLayoutKeyRef.current = layoutKey;
      if (baselineAnchorRef.current.scrollTop > 0) {
        applyRestore(baselineAnchorRef.current);
      }
    } else {
      lastLayoutKeyRef.current = layoutKey;
    }

    // Reveal active playlist on genuine activation, structural move (pin/unpin), or inline rename (F2/dblclick),
    // revealing the RENAMED playlist's own key on rename rather than yanking to activeStorageKey (F25).
    const activeChanged =
      activeStorageKey !== null && activeStorageKey !== prevActiveKeyRef.current;
    const activeMoved =
      activeStorageKey !== null &&
      activeStorageKey === prevActiveKeyRef.current &&
      activeRenderedIndex >= 0 &&
      prevActiveIndexRef.current >= 0 &&
      activeRenderedIndex !== prevActiveIndexRef.current;
    const renameStarted = editingKey !== null && editingKey !== prevEditingKeyRef.current;

    if (activeStorageKey !== null) {
      prevActiveKeyRef.current = activeStorageKey;
    }
    prevActiveIndexRef.current = activeRenderedIndex;
    prevEditingKeyRef.current = editingKey;

    const revealTargetKey = renameStarted ? editingKey : activeStorageKey;
    if ((activeChanged || activeMoved || renameStarted) && revealTargetKey !== null) {
      const items = measureListItems(list);
      const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
      const nextTop = resolveSidebarRevealScrollTop(
        list.scrollTop,
        list.clientHeight,
        items,
        revealTargetKey,
        maxScroll,
      );
      if (nextTop !== null && Math.abs(nextTop - list.scrollTop) > 0.5) {
        list.scrollTop = nextTop;
        const actualTop = list.scrollTop;
        programmaticScrollTargetRef.current = actualTop;
        if (!hasFilter) {
          baselineAnchorRef.current = captureSidebarScrollAnchor(actualTop, items);
          dirtyRef.current = true;
          scheduleScrollPersist();
        }
      }
    }
  }, [
    playlistsHydrated,
    playlists,
    hasFilter,
    layoutKey,
    measuredListHeight,
    activeStorageKey,
    activeRenderedIndex,
    editingKey,
    scheduleScrollPersist,
  ]);

  const handleListScroll = useCallback(() => {
    if (phaseRef.current !== 'ready' || hasFilterRef.current) return;
    const list = listRef.current;
    if (!list) return;
    const top = list.scrollTop;
    if (programmaticScrollTargetRef.current !== null) {
      if (Math.abs(top - programmaticScrollTargetRef.current) <= 2) {
        programmaticScrollTargetRef.current = null;
        return;
      }
      programmaticScrollTargetRef.current = null;
    }
    baselineAnchorRef.current = captureSidebarScrollAnchor(top, measureListItems(list));
    dirtyRef.current = true;
    scheduleScrollPersist();
  }, [scheduleScrollPersist]);

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus) {
      const trigger = menuTriggerRef.current;
      if (trigger && trigger.isConnected) {
        requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
      }
    }
  }, []);

  useEffect(() => {
    onMenuOpenChange(menu !== null);
    return () => {
      onMenuOpenChange(false);
    };
  }, [menu, onMenuOpenChange]);

  useEffect(() => {
    onEditingOpenChange?.(editingKey !== null);
    return () => {
      onEditingOpenChange?.(false);
    };
  }, [editingKey, onEditingOpenChange]);

  // Move focus into the first enabled menuitem synchronously on commit when menu opens (APG Menu pattern)
  useLayoutEffect(() => {
    if (!menu) return;
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    );
    firstItem?.focus();
  }, [menu]);

  useEffect(() => {
    if (closeMenuTick > 0) {
      closeMenu(true);
      setEditingKey(null);
    }
  }, [closeMenuTick, closeMenu]);

  // Trigger inline rename on active playlist when F2 is pressed
  useEffect(() => {
    if (renameActiveTick <= 0) return;
    onRenameActiveConsumed?.();
    const active = playlists.find((p) => p.id === activePlaylistId);
    if (!active) return;
    if (!filteredPlaylists.some((p) => p.id === active.id)) {
      onPlaylistSearchChange('');
    }
    setMenu(null);
    setEditingKey(playlistStorageKey(active.id, active.guid));
    setEditDraft(active.name);
  }, [renameActiveTick]);

  useLayoutEffect(() => {
    if (editingKey !== null && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingKey, playlistSearchQuery]);

  // Debounced polite announcement of filtered playlist count
  useEffect(() => {
    if (!onAnnounce) return;
    if (!hasFilter) {
      if (prevFilterActiveRef.current) {
        prevFilterActiveRef.current = false;
        onAnnounce(t('sidebar.announceFilterCleared', { count: playlists.length }));
      }
      return;
    }
    prevFilterActiveRef.current = true;
    const timer = setTimeout(() => {
      const count = filteredPlaylists.length;
      onAnnounce(
        count === 0
          ? t('sidebar.announceFilterNone')
          : count === 1
            ? t('sidebar.announceFilterOne', { total: playlists.length })
            : t('sidebar.announceFilterMany', { matched: count, total: playlists.length }),
      );
    }, 350);
    return () => clearTimeout(timer);
  }, [hasFilter, filteredPlaylists.length, playlists.length, playlistSearchQuery, onAnnounce, t]);

  // Dismiss sidebar context menu on outside click or window blur
  useEffect(() => {
    if (!menu) return;
    const dismiss = () => setMenu(null);
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [menu]);

  const startRename = (pl: PlaylistSummary) => {
    setMenu(null);
    setEditingKey(playlistStorageKey(pl.id, pl.guid));
    setEditDraft(pl.name);
  };

  const commitRename = () => {
    if (editingKey === null) return;
    const targetKey = editingKey;
    const nextName = editDraft.trim();
    const target = playlists.find((p) => playlistStorageKey(p.id, p.guid) === targetKey);
    setEditingKey(null);
    if (target && nextName && nextName !== target.name) {
      onRenamePlaylist(target.id, nextName);
    }
  };

  const selectFirstMatch = () => {
    const first = filteredPlaylists[0];
    if (!first) return;
    if (first.id !== activePlaylistId) {
      onSelectPlaylist(first.id);
    }
    const scroller = document.querySelector<HTMLElement>('.sf-scroller');
    scroller?.focus({ preventScroll: true });
  };

  const handleSearchKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      // IME-safe enter handling
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      selectFirstMatch();
    } else if (event.key === 'ArrowDown') {
      const firstBtn = listRef.current?.querySelector<HTMLButtonElement>('button.sf-playlist-item');
      if (firstBtn) {
        event.preventDefault();
        firstBtn.focus();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (playlistSearchQuery) {
        onPlaylistSearchChange('');
      } else {
        searchInputRef.current?.blur();
        const scroller = document.querySelector<HTMLElement>('.sf-scroller');
        scroller?.focus({ preventScroll: true });
      }
    }
  };

  const handlePlaylistItemKeyDown = (event: KeyboardEvent, pl: PlaylistSummary) => {
    if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
      event.preventDefault();
      event.stopPropagation();
      const btn = event.currentTarget as HTMLButtonElement;
      const rect = btn.getBoundingClientRect();
      menuTriggerRef.current = btn;
      const x = Math.max(
        8,
        Math.min(rect.left + Math.min(rect.width * 0.5, 140), window.innerWidth - 200),
      );
      const y = Math.max(8, Math.min(rect.bottom + 2, window.innerHeight - 210));
      setMenu({ playlistKey: playlistStorageKey(pl.id, pl.guid), x, y });
      return;
    }

    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('button.sf-playlist-item') ?? [],
    );
    const idx = items.indexOf(event.currentTarget as HTMLButtonElement);
    if (idx < 0) return;

    event.preventDefault();
    if (event.key === 'ArrowDown') {
      items[Math.min(items.length - 1, idx + 1)]?.focus();
    } else if (event.key === 'ArrowUp') {
      if (idx === 0) {
        searchInputRef.current?.focus();
      } else {
        items[idx - 1]?.focus();
      }
    } else if (event.key === 'Home') {
      items[0]?.focus();
    } else if (event.key === 'End') {
      items[items.length - 1]?.focus();
    }
  };

  const menuPlaylist = menu
    ? playlists.find((p) => playlistStorageKey(p.id, p.guid) === menu.playlistKey)
    : null;

  return (
    <nav
      id="sf-sidebar"
      className="sf-sidebar"
      aria-label={t('sidebar.navLabel')}
      style={widthPx > 0 ? { width: `${widthPx}px` } : undefined}
    >
      <div className="sf-sidebar-head">
        <div className="sf-sidebar-head-title">
          <ListIcon size="1em" />
          <h2>{t('sidebar.heading')}</h2>
          {hasFilter && (
            <span
              className={`sf-sidebar-match-count ${filteredPlaylists.length === 0 ? 'is-empty' : ''}`}
              data-testid="playlist-search-count"
              {...tooltipProps(
                'labeled-extra',
                t('sidebar.matchCountTitle', {
                  matched: filteredPlaylists.length,
                  total: playlists.length,
                }),
              )}
            >
              {filteredPlaylists.length}/{playlists.length}
            </span>
          )}
        </div>
        <button
          type="button"
          className="sf-icon-btn sf-sidebar-add-btn"
          data-testid="btn-new-playlist"
          aria-label={t('sidebar.newPlaylistLabel')}
          {...tooltipProps('icon-control', t('sidebar.newPlaylistTitle'))}
          onClick={onCreatePlaylist}
        >
          <PlusIcon size="0.95em" />
        </button>
      </div>

      <search className="sf-sidebar-search">
        <form
          className={`sf-sidebar-search-form ${hasFilter ? 'has-filter' : ''}`}
          aria-label={t('sidebar.filterFormLabel')}
          onSubmit={(e) => {
            e.preventDefault();
            selectFirstMatch();
          }}
        >
          <label htmlFor="sf-playlist-search-input" className="visually-hidden">
            {t('sidebar.filterLabel')}
          </label>
          <span className="sf-sidebar-search-icon" aria-hidden="true">
            <SearchIcon size="0.92em" />
          </span>
          <input
            ref={searchInputRef}
            id="sf-playlist-search-input"
            name="playlistFilter"
            className="sf-sidebar-search-input"
            data-testid="playlist-search-input"
            type="search"
            value={playlistSearchQuery}
            placeholder={t('sidebar.filterPlaceholder')}
            {...tooltipProps('labeled-extra', t('sidebar.filterTitle'))}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellcheck={false}
            enterKeyHint="search"
            onInput={(e) => {
              setEditingKey(null);
              setMenu(null);
              onPlaylistSearchChange((e.currentTarget as HTMLInputElement).value);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          {playlistSearchQuery && (
            <button
              type="button"
              className="sf-sidebar-search-clear"
              data-testid="playlist-search-clear"
              aria-label={t('sidebar.filterClearLabel')}
              {...tooltipProps(
                'icon-control',
                t(
                  canEscapeClearFilter !== false
                    ? 'sidebar.filterClearTitle'
                    : 'sidebar.filterClearLabel',
                ),
              )}
              onClick={() => {
                onPlaylistSearchChange('');
                searchInputRef.current?.focus();
              }}
            >
              <CloseIcon size="0.85em" />
            </button>
          )}
        </form>
      </search>

      <ul ref={listRef} className="sf-playlist-list" role="list" onScroll={handleListScroll}>
        {filteredPlaylists.length === 0 && hasFilter ? (
          <li className="sf-playlist-empty" data-testid="playlist-search-empty">
            <span>{t('sidebar.filterEmpty', { query: playlistSearchQuery.trim() })}</span>
            <button
              type="button"
              className="sf-chip-btn sf-playlist-empty-reset"
              data-testid="playlist-search-reset"
              {...tooltipProps('labeled-plain')}
              onClick={() => {
                onPlaylistSearchChange('');
                searchInputRef.current?.focus();
              }}
            >
              {t('sidebar.filterReset')}
            </button>
          </li>
        ) : (
          partitionedPlaylists.ordered.map((pl, idx) => {
            const isActive = pl.id === activePlaylistId;
            const isDropTarget = dropTargetId === pl.id;
            const storageKey = playlistStorageKey(pl.id, pl.guid);
            const isEditing = editingKey === storageKey;
            const isDefault = resolvedDefaultKey !== null && storageKey === resolvedDefaultKey;
            const isPinned = pinnedKeySet.has(storageKey);
            const showPinDividerAfter =
              partitionedPlaylists.pinned.length > 0 &&
              partitionedPlaylists.rest.length > 0 &&
              idx === partitionedPlaylists.pinned.length - 1;

            return (
              <Fragment key={pl.id}>
                <li data-playlist-key={storageKey}>
                  {isEditing ? (
                    <div className="sf-playlist-item is-active is-editing">
                      <input
                        ref={editInputRef}
                        type="text"
                        className="sf-playlist-rename-input"
                        data-testid="playlist-rename-input"
                        aria-label={t('sidebar.renameLabel')}
                        value={editDraft}
                        onInput={(e) => setEditDraft((e.currentTarget as HTMLInputElement).value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (e.isComposing || e.keyCode === 229) return;
                            commitRename();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingKey(null);
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-playlist-id={pl.id}
                      data-default-playlist={isDefault ? 'true' : undefined}
                      data-pinned-playlist={isPinned ? 'true' : undefined}
                      className={`sf-playlist-item ${isActive ? 'is-active' : ''} ${pl.isPlaying ? 'is-playing' : ''} ${isDefault ? 'is-default' : ''} ${isPinned ? 'is-pinned' : ''} ${isDropTarget ? 'is-drop-target' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      {...tooltipProps('labeled-plain')}
                      onClick={(e) => {
                        onSelectPlaylist(pl.id);
                        if (e.detail > 0) {
                          document.querySelector<HTMLElement>('.sf-scroller')?.focus({ preventScroll: true });
                        }
                      }}
                      onKeyDown={(e) => handlePlaylistItemKeyDown(e, pl)}
                      onDblClick={(e) => {
                        e.preventDefault();
                        startRename(pl);
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          onRemovePlaylist(pl.id);
                        }
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) e.preventDefault();
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        menuTriggerRef.current = e.currentTarget as HTMLButtonElement;
                        const x = Math.min(e.clientX, window.innerWidth - 220);
                        const y = Math.min(e.clientY, window.innerHeight - 290);
                        setMenu({
                          playlistKey: storageKey,
                          x: Math.max(8, x),
                          y: Math.max(8, y),
                        });
                      }}
                      onDragEnter={(e) => {
                        if (!canAcceptDrag(e.dataTransfer)) return;
                        e.preventDefault();
                        setDropTargetId(pl.id);
                      }}
                      onDragOver={(e) => {
                        if (!canAcceptDrag(e.dataTransfer)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                        if (dropTargetId !== pl.id) setDropTargetId(pl.id);
                      }}
                      onDragLeave={(e) => {
                        if (dropTargetId === pl.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setDropTargetId(null);
                        }
                      }}
                      onDrop={(e) => {
                        if (!canAcceptDrag(e.dataTransfer)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        setDropTargetId(null);
                        onDropFilesOnPlaylist(pl.id, e.dataTransfer);
                      }}
                    >
                      <span className="sf-playlist-indicator" aria-hidden="true">
                        {pl.isPlaying ? (
                          <PlayIcon size="0.8em" />
                        ) : isDefault ? (
                          <InboxIcon size="0.88em" className="sf-playlist-default-icon" />
                        ) : isPinned ? (
                          <PinIcon size="0.8em" className="sf-playlist-pin-icon" />
                        ) : (
                          <span className="sf-playlist-bullet" />
                        )}
                      </span>
                      <span className="sf-playlist-name" {...overflowTooltipProps()}>{pl.name}</span>
                      {pl.isPlaying && isDefault && (
                        <span className="sf-playlist-role-icon is-default" aria-hidden="true">
                          <InboxIcon size="0.82em" />
                        </span>
                      )}
                      {isPinned && (isDefault || pl.isPlaying) && (
                        <span className="sf-playlist-role-icon is-pinned" aria-hidden="true">
                          <PinIcon size="0.76em" />
                        </span>
                      )}
                      <span className="sf-playlist-count">{pl.trackCount}</span>
                    </button>
                  )}
                </li>
                {showPinDividerAfter && (
                  <li
                    className="sf-playlist-pin-divider"
                    role="separator"
                    aria-hidden="true"
                  />
                )}
              </Fragment>
            );
          })
        )}
      </ul>

      {menu && menuPlaylist && (
        <div
          ref={menuRef}
          className="sf-context-menu"
          role="menu"
          aria-label={t('sidebar.menuLabel', { name: menuPlaylist.name })}
          style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => handleMenuKeyDown(e, closeMenu)}
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-context-item"
            {...tooltipProps('labeled-plain')}
            onClick={() => startRename(menuPlaylist)}
          >
            <span>{t('sidebar.menuRename')}</span>
            <kbd>{t('sidebar.kbdRename')}</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-context-item"
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              closeMenu(true);
              onDuplicatePlaylist(menuPlaylist.id);
            }}
          >
            <span>{t('sidebar.menuDuplicate')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-context-item"
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              closeMenu(true);
              onClearPlaylist(menuPlaylist.id);
            }}
          >
            <span>{t('sidebar.menuClear')}</span>
          </button>
          <div className="sf-context-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-context-item"
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              closeMenu(true);
              onTogglePinPlaylist(menuPlaylist);
            }}
          >
            <span>
              {pinnedKeySet.has(playlistStorageKey(menuPlaylist.id, menuPlaylist.guid))
                ? t('sidebar.menuUnpin')
                : t('sidebar.menuPin')}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-context-item"
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              closeMenu(true);
              onToggleDefaultPlaylist(menuPlaylist);
            }}
          >
            <span>
              {resolvedDefaultKey === playlistStorageKey(menuPlaylist.id, menuPlaylist.guid)
                ? t('sidebar.menuUnsetDefault')
                : t('sidebar.menuSetDefault')}
            </span>
          </button>
          <div className="sf-context-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-context-item"
            {...tooltipProps('labeled-plain')}
            onClick={() => {
              closeMenu(true);
              onCreatePlaylist();
            }}
          >
            <span>{t('sidebar.menuNew')}</span>
            <kbd>{t('sidebar.kbdNew')}</kbd>
          </button>
          {playlists.length > 1 && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="sf-context-item is-danger"
              {...tooltipProps('labeled-plain')}
              onClick={() => {
                setMenu(null);
                menuTriggerRef.current?.focus({ preventScroll: true });
                onRemovePlaylist(menuPlaylist.id);
              }}
            >
              <span>{t('sidebar.menuClose')}</span>
              <kbd>{t('sidebar.kbdClose')}</kbd>
            </button>
          )}
        </div>
      )}
    </nav>
  );
}

export const Sidebar = memo(SidebarInner);
