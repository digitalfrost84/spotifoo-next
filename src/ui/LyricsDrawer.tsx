import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PlaybackClockHandle, PlayerBridge } from '../bridge/types';
import { formatBitrate, formatTime } from '../domain/format';
import {
  findActiveLyricIndex,
  parseLyrics,
  resolveEffectiveLyricTimeSec,
} from '../domain/lyrics';
import {
  applyLyricsSyncOffset,
  canRedoLyricsSync,
  canUndoLyricsSync,
  computeLyricSyncOffset,
  computeLyricsContentHash,
  createLyricsSyncHistory,
  formatSignedSyncOffset,
  lookupPersistedLyricsSyncOffset,
  peekUndoLyricsSyncOffset,
  persistLyricsSyncOffset,
  redoLyricsSync,
  resetLyricsSyncOffset,
  undoLyricsSync,
  type LyricsSyncHistory,
} from '../domain/lyricsSync';
import type { PlaybackState, Track } from '../domain/types';
import { tooltipProps } from '../domain/tooltipPolicy';
import { handleMenuKeyDown } from './apgKeyboard';
import { ClockSyncIcon, CloseIcon, CopyIcon, UndoIcon } from './Icons';
import { useI18n } from './I18nContext';

export interface LyricsSyncToastAction {
  readonly label: string;
  readonly onAction: () => void;
}

export interface LyricsSyncUndoHandle {
  readonly hasSyncedLyrics: () => boolean;
  readonly canUndo: () => boolean;
  readonly canRedo: () => boolean;
  readonly undo: () => boolean;
  readonly redo: () => boolean;
}

interface LyricsDrawerProps {
  bridge: PlayerBridge;
  track: Track | null;
  position: number;
  isPlaying: boolean;
  playbackStatus?: PlaybackState['status'];
  fetchOnlineLyrics?: boolean;
  autoScroll?: boolean;
  canEscapeClose?: boolean;
  onToggleAutoScroll?: (enabled: boolean) => void;
  onNotify?: (text: string, ok: boolean, action?: LyricsSyncToastAction) => void;
  syncUndoRef?: { current: LyricsSyncUndoHandle | null };
  onClose: () => void;
}

interface LyricContextMenuState {
  readonly lineIdx: number;
  readonly rawTimeSec: number;
  readonly lineText: string;
  readonly capturedPosSec: number;
  readonly canSyncAtOpen: boolean;
  readonly x: number;
  readonly y: number;
  readonly openedByKeyboard: boolean;
}

const LYRICS_LOADING_DELAY_MS = 150;
const USER_SCROLL_PAUSE_MS = 4000;
const LYRICS_POLL_MS = 50;
const SEEK_PENDING_GUARD_MS = 300;
const SCROLL_DURATION_MS = 420;
const SCROLL_DEADZONE_PX = 4;
const JUST_SYNCED_FLASH_MS = 450;

const EMPTY_SYNC_HISTORY: LyricsSyncHistory = createLyricsSyncHistory(0);

function getSafeLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

async function copyLineText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy synchronous execCommand fallback (e.g. non-secure host origin)
    }
  }
  if (typeof document === 'undefined') return false;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.appendChild(field);
  field.select();
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

/**
 * Resolves the subsong-preserving lyrics specifier for a track (`track.id` handle
 * with `|subsong:N` on multi-track / CUE containers, falling back to `track.path`).
 */
export function resolveLyricsTrackKey(
  track: Pick<Track, 'id' | 'path' | 'subsong'> | null | undefined,
): string | null {
  if (!track) return null;
  const id = typeof track.id === 'string' ? track.id.trim() : '';
  const path = typeof track.path === 'string' ? track.path.trim() : '';
  const sub =
    typeof track.subsong === 'number' && Number.isInteger(track.subsong) && track.subsong > 0
      ? track.subsong
      : 0;
  if (id) {
    if (sub > 0 && id === path && !/\|subsong:\d+$/i.test(id)) {
      return `${id}|subsong:${sub}`;
    }
    return id;
  }
  if (!path) return null;
  if (sub > 0 && !/\|subsong:\d+$/i.test(path)) {
    return `${path}|subsong:${sub}`;
  }
  return path;
}

export function buildLyricsRequestKey(
  track: Pick<Track, 'id' | 'path' | 'subsong'> | null | undefined,
  fetchOnlineLyrics: boolean,
): string | null {
  const trackKey = resolveLyricsTrackKey(track);
  return trackKey !== null ? `${trackKey}\0${fetchOnlineLyrics ? '1' : '0'}` : null;
}

export function LyricsDrawer({
  bridge,
  track,
  position,
  isPlaying,
  playbackStatus,
  fetchOnlineLyrics = false,
  autoScroll = true,
  canEscapeClose = true,
  onToggleAutoScroll,
  onNotify,
  syncUndoRef,
  onClose,
}: LyricsDrawerProps) {
  const { t } = useI18n();
  const trackKey = resolveLyricsTrackKey(track);
  const requestKey = buildLyricsRequestKey(track, fetchOnlineLyrics);
  const effectiveStatus: PlaybackState['status'] =
    playbackStatus ?? (isPlaying ? 'playing' : 'stopped');
  const canSync = effectiveStatus !== 'stopped';

  const [lyricsResult, setLyricsResult] = useState<{ key: string; text: string | null } | null>(
    null,
  );
  const [showLoadingKey, setShowLoadingKey] = useState<string | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [syncState, setSyncState] = useState<{
    scopeKey: string;
    history: LyricsSyncHistory;
  } | null>(null);
  const [justSyncedIdx, setJustSyncedIdx] = useState<number | null>(null);
  const [lyricMenu, setLyricMenu] = useState<LyricContextMenuState | null>(null);

  // Derive loading & lyrics synchronously from `requestKey` so initial mount and
  // track transitions never flash "No lyrics found" or stale lyrics for a frame.
  const isCurrentLyricsLoaded = requestKey !== null && lyricsResult?.key === requestKey;
  const loading = requestKey !== null && !isCurrentLyricsLoaded;
  const showLoading = loading && showLoadingKey === requestKey;
  const lyrics = isCurrentLyricsLoaded ? lyricsResult.text : null;

  const bodyRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLButtonElement>(null);
  const manualScrollUntilRef = useRef<number>(0);
  const lastScrolledIndexRef = useRef<number>(-1);
  const scrollRafRef = useRef<number | null>(null);
  const justSyncedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const menuAnchorRef = useRef<HTMLSpanElement>(null);
  const menuPopoverRef = useRef<HTMLDivElement>(null);
  const menuListRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuOpenedByKeyboardRef = useRef(false);
  const menuClosedFromPointerRef = useRef(false);

  const cancelScrollAnimation = () => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      cancelScrollAnimation();
      if (justSyncedTimerRef.current !== null) {
        clearTimeout(justSyncedTimerRef.current);
        justSyncedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setCoverFailed(false);
  }, [trackKey, track?.artworkUrl]);

  useEffect(() => {
    let cancelled = false;
    cancelScrollAnimation();
    manualScrollUntilRef.current = 0;
    lastScrolledIndexRef.current = -1;
    setJustSyncedIdx(null);
    // Always reset drawer scroll to cover/header on track transitions so unsynced
    // tracks or tracks with long intros never stay stuck down at the prior song's scroll.
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }

    if (!track || !trackKey || !requestKey) {
      setLyricsResult(null);
      setShowLoadingKey(null);
      return;
    }

    // Delay visible loading indicator by 150 ms so fast local tag reads never flash.
    const delayTimer = setTimeout(() => {
      if (!cancelled) setShowLoadingKey(requestKey);
    }, LYRICS_LOADING_DELAY_MS);
    void bridge
      .getLyrics(trackKey, {
        artist: track.artist || track.albumArtist,
        title: track.title,
        album: track.album,
        durationSec: track.duration,
        allowOnline: fetchOnlineLyrics,
      })
      .then((text) => {
        if (!cancelled) {
          clearTimeout(delayTimer);
          setLyricsResult({ key: requestKey, text });
          setShowLoadingKey(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          clearTimeout(delayTimer);
          setLyricsResult({ key: requestKey, text: null });
          setShowLoadingKey(null);
        }
      });
    return () => {
      cancelled = true;
      clearTimeout(delayTimer);
    };
  }, [bridge, trackKey, fetchOnlineLyrics, requestKey]);

  const parsed = useMemo(() => (lyrics ? parseLyrics(lyrics) : null), [lyrics]);
  const lyricsHash = useMemo(
    () => (parsed?.synced && lyrics ? computeLyricsContentHash(lyrics) : null),
    [parsed?.synced, lyrics],
  );
  const syncScopeKey =
    isCurrentLyricsLoaded && parsed?.synced && trackKey && lyricsHash
      ? `${trackKey}\0${lyricsHash}`
      : null;

  // Cold-boot / track-transition restoration is read-only and synchronous so a
  // persisted offset never flashes 0.0 s for a frame and never leaks across tracks.
  const initialSyncHistory = useMemo<LyricsSyncHistory>(() => {
    if (!syncScopeKey || !trackKey || !lyricsHash) return EMPTY_SYNC_HISTORY;
    const persisted = lookupPersistedLyricsSyncOffset(
      getSafeLocalStorage(),
      trackKey,
      lyricsHash,
    );
    return createLyricsSyncHistory(persisted);
  }, [syncScopeKey, trackKey, lyricsHash]);

  const syncHistory: LyricsSyncHistory =
    syncScopeKey === null
      ? EMPTY_SYNC_HISTORY
      : syncState?.scopeKey === syncScopeKey
        ? syncState.history
        : initialSyncHistory;
  const syncOffset = syncHistory.current;

  // Use the host SDK's native `PlaybackClock` (`playback:timeHighRes` + `hostTime`,
  // already output-buffer and DSP latency compensated by foobar2000) when available,
  // falling back to the coarse `position` prop on browser preview / mock bridges.
  // Only commit Preact state when `activeIndex` actually changes (0 re-renders/sec
  // between lyric lines instead of polling full component renders at 20 Hz).
  const clockRef = useRef<PlaybackClockHandle | null>(null);
  const clockSyncedRef = useRef(false);
  const pendingSeekRef = useRef<{ target: number; untilMs: number } | null>(null);
  const parsedRef = useRef(parsed);
  parsedRef.current = parsed;
  const positionPropRef = useRef(position);
  positionPropRef.current = position;
  const syncOffsetRef = useRef(syncOffset);
  syncOffsetRef.current = syncOffset;
  const syncHistoryRef = useRef(syncHistory);
  syncHistoryRef.current = syncHistory;
  const syncScopeKeyRef = useRef(syncScopeKey);
  syncScopeKeyRef.current = syncScopeKey;
  const trackKeyRef = useRef(trackKey);
  trackKeyRef.current = trackKey;
  const lyricsHashRef = useRef(lyricsHash);
  lyricsHashRef.current = lyricsHash;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const tRef = useRef(t);
  tRef.current = t;

  const readEffectivePosition = useCallback((): number => {
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const pendingSeek = pendingSeekRef.current;
    if (pendingSeek !== null) {
      if (now < pendingSeek.untilMs) {
        return pendingSeek.target;
      }
      pendingSeekRef.current = null;
    }
    if (clockRef.current && clockSyncedRef.current) {
      return clockRef.current.position();
    }
    return positionPropRef.current;
  }, []);

  const [activeIndex, setActiveIndex] = useState<number>(() =>
    parsed?.synced ? findActiveLyricIndex(parsed.lines, position, 0, syncOffset) : -1,
  );
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const syncActiveIndex = useCallback(
    (overridePos?: number, overrideOffset?: number) => {
      const currentParsed = parsedRef.current;
      const effOffset = overrideOffset ?? syncOffsetRef.current;
      const next = currentParsed?.synced
        ? findActiveLyricIndex(
            currentParsed.lines,
            overridePos ?? readEffectivePosition(),
            0,
            effOffset,
          )
        : -1;
      if (next !== activeIndexRef.current) {
        activeIndexRef.current = next;
        setActiveIndex(next);
      }
    },
    [readEffectivePosition],
  );

  useEffect(() => {
    clockSyncedRef.current = false;
    pendingSeekRef.current = null;
    const clock = bridge.acquirePlaybackClock?.() ?? null;
    clockRef.current = clock;
    if (!clock) return;

    const unsub = clock.onChange((reason) => {
      clockSyncedRef.current = true;
      if (reason === 'seek' || reason === 'track') {
        pendingSeekRef.current = null;
      }
      syncActiveIndex();
    });
    return () => {
      unsub();
      clock.dispose();
      if (clockRef.current === clock) {
        clockRef.current = null;
        clockSyncedRef.current = false;
      }
    };
  }, [bridge, syncActiveIndex]);

  useEffect(() => {
    pendingSeekRef.current = null;
  }, [trackKey]);

  useEffect(() => {
    syncActiveIndex();
  }, [parsed, position, isPlaying, syncOffset, syncActiveIndex]);

  useEffect(() => {
    if (!isPlaying || !parsed?.synced || !clockRef.current) return;
    const timer = setInterval(() => {
      syncActiveIndex();
    }, LYRICS_POLL_MS);
    return () => clearInterval(timer);
  }, [isPlaying, parsed?.synced, bridge, syncActiveIndex]);

  // Smoothly glide the active lyric line toward the upper-middle of the drawer via
  // a retargetable rAF ease-out curve (avoids Chromium's choppy native smooth-scroll
  // impulses and respects user scrolling immediately).
  useEffect(() => {
    if (!autoScroll) {
      cancelScrollAnimation();
      return;
    }
    if (!parsed?.synced || activeIndex < 0) return;
    if (activeIndex === lastScrolledIndexRef.current) return;
    if (performance.now() < manualScrollUntilRef.current) return;

    const bodyEl = bodyRef.current;
    const activeEl = activeLineRef.current;
    if (!bodyEl || !activeEl) return;

    lastScrolledIndexRef.current = activeIndex;

    const maxScroll = Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight);
    if (maxScroll <= 0) return;

    const desiredTop = activeEl.offsetTop - bodyEl.clientHeight * 0.42 + activeEl.clientHeight / 2;
    const targetTop = Math.max(0, Math.min(maxScroll, desiredTop));
    const startTop = bodyEl.scrollTop;
    const delta = targetTop - startTop;
    if (Math.abs(delta) < SCROLL_DEADZONE_PX) return;

    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    cancelScrollAnimation();

    if (reduceMotion || !isPlaying) {
      bodyEl.scrollTop = targetTop;
      return;
    }

    const startTime = performance.now();
    const duration = Math.min(SCROLL_DURATION_MS, Math.max(260, Math.abs(delta) * 2.5));

    const step = (now: number) => {
      if (now < manualScrollUntilRef.current) {
        scrollRafRef.current = null;
        return;
      }
      const progress = Math.min(1, (now - startTime) / duration);
      // Cubic ease-out: gentle deceleration into the resting line position
      const eased = 1 - (1 - progress) * (1 - progress) * (1 - progress);
      bodyEl.scrollTop = startTop + delta * eased;
      if (progress < 1) {
        scrollRafRef.current = requestAnimationFrame(step);
      } else {
        scrollRafRef.current = null;
      }
    };

    scrollRafRef.current = requestAnimationFrame(step);
  }, [autoScroll, parsed?.synced, activeIndex, isPlaying]);

  const pauseAutoScroll = useCallback(() => {
    cancelScrollAnimation();
    manualScrollUntilRef.current = performance.now() + USER_SCROLL_PAUSE_MS;
  }, []);

  const flashSyncedLine = useCallback((lineIdx: number) => {
    setJustSyncedIdx(lineIdx);
    if (justSyncedTimerRef.current !== null) clearTimeout(justSyncedTimerRef.current);
    justSyncedTimerRef.current = setTimeout(() => {
      setJustSyncedIdx(null);
      justSyncedTimerRef.current = null;
    }, JUST_SYNCED_FLASH_MS);
  }, []);

  const commitSyncHistory = useCallback(
    (next: LyricsSyncHistory) => {
      const scope = syncScopeKeyRef.current;
      const tKey = trackKeyRef.current;
      const hash = lyricsHashRef.current;
      if (!scope || !tKey || !hash) return;
      syncHistoryRef.current = next;
      syncOffsetRef.current = next.current;
      setSyncState({ scopeKey: scope, history: next });
      persistLyricsSyncOffset(getSafeLocalStorage(), tKey, hash, next.current);
      syncActiveIndex(undefined, next.current);
    },
    [syncActiveIndex],
  );

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleUndoSync = useCallback(
    (expectedScopeKey?: string | null): boolean => {
      if (!mountedRef.current) return false;
      if (expectedScopeKey && syncScopeKeyRef.current !== expectedScopeKey) {
        return false;
      }
      const res = undoLyricsSync(syncHistoryRef.current);
      if (!res.changed) return false;
      manualScrollUntilRef.current = 0;
      lastScrolledIndexRef.current = -1;
      commitSyncHistory(res.history);
      const tr = tRef.current;
      onNotifyRef.current?.(
        res.nextOffset === 0
          ? tr('lyrics.toastSyncUndoDefault')
          : tr('lyrics.toastSyncUndoOffset', { offset: formatSignedSyncOffset(res.nextOffset) }),
        true,
      );
      return true;
    },
    [commitSyncHistory],
  );

  const handleRedoSync = useCallback((): boolean => {
    const res = redoLyricsSync(syncHistoryRef.current);
    if (!res.changed) return false;
    manualScrollUntilRef.current = 0;
    lastScrolledIndexRef.current = -1;
    commitSyncHistory(res.history);
    const tr = tRef.current;
    onNotifyRef.current?.(
      res.nextOffset === 0
        ? tr('lyrics.toastSyncRedoDefault')
        : tr('lyrics.toastSyncRedoOffset', { offset: formatSignedSyncOffset(res.nextOffset) }),
      true,
    );
    return true;
  }, [commitSyncHistory]);

  const handleApplySyncAtPosition = useCallback(
    (lineIdx: number, rawTimeSec: number, capturedPosSec: number) => {
      const nextOffset = computeLyricSyncOffset(capturedPosSec, rawTimeSec);
      const res = applyLyricsSyncOffset(syncHistoryRef.current, nextOffset);
      // Preserve display inertia immediately under cursor instead of yanking the line away
      pauseAutoScroll();
      flashSyncedLine(lineIdx);
      const tr = tRef.current;
      if (!res.changed) {
        onNotifyRef.current?.(
          tr('lyrics.toastSyncAlreadyAligned', {
            offset: formatSignedSyncOffset(res.nextOffset),
          }),
          true,
        );
        return;
      }
      commitSyncHistory(res.history);
      const capturedScope = syncScopeKeyRef.current;
      onNotifyRef.current?.(
        res.nextOffset === 0
          ? tr('lyrics.toastSyncDefault')
          : tr('lyrics.toastSynced', { offset: formatSignedSyncOffset(res.nextOffset) }),
        true,
        {
          label: tr('lyrics.syncUndoBtn'),
          onAction: () => {
            handleUndoSync(capturedScope);
          },
        },
      );
    },
    [commitSyncHistory, flashSyncedLine, handleUndoSync, pauseAutoScroll],
  );

  const handleResetSync = useCallback(() => {
    const res = resetLyricsSyncOffset(syncHistoryRef.current);
    if (!res.changed) return;
    manualScrollUntilRef.current = 0;
    lastScrolledIndexRef.current = -1;
    commitSyncHistory(res.history);
    const capturedScope = syncScopeKeyRef.current;
    const tr = tRef.current;
    onNotifyRef.current?.(tr('lyrics.toastSyncReset'), true, {
      label: tr('lyrics.syncUndoBtn'),
      onAction: () => {
        handleUndoSync(capturedScope);
      },
    });
  }, [commitSyncHistory, handleUndoSync]);

  // Expose drawer-scoped Undo/Redo handle to App.tsx for Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z
  useEffect(() => {
    if (!syncUndoRef) return;
    const handle: LyricsSyncUndoHandle = {
      hasSyncedLyrics: () => Boolean(parsedRef.current?.synced && syncScopeKeyRef.current),
      canUndo: () => canUndoLyricsSync(syncHistoryRef.current),
      canRedo: () => canRedoLyricsSync(syncHistoryRef.current),
      undo: () => handleUndoSync(),
      redo: () => handleRedoSync(),
    };
    syncUndoRef.current = handle;
    return () => {
      if (syncUndoRef.current === handle) {
        syncUndoRef.current = null;
      }
    };
  }, [syncUndoRef, handleUndoSync, handleRedoSync]);

  // Point-anchored native popover="auto" context menu positioning & lifecycle
  const positionMenuFallback = useCallback((x: number, y: number) => {
    const popover = menuPopoverRef.current;
    if (!popover) return;
    if (typeof CSS !== 'undefined' && CSS.supports('position-area: block-end')) {
      popover.style.left = '';
      popover.style.top = '';
      return;
    }
    const rect = popover.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    const left = Math.max(pad, Math.min(maxLeft, x));
    const top = Math.max(pad, Math.min(maxTop, y));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }, []);

  const closeLyricMenu = useCallback((restoreFocus: boolean, fromPointer = false) => {
    menuClosedFromPointerRef.current = fromPointer;
    const trigger = menuTriggerRef.current;
    if (restoreFocus && trigger && trigger.isConnected) {
      try {
        trigger.focus({
          preventScroll: true,
          ...(fromPointer ? { focusVisible: false } : {}),
        } as FocusOptions);
      } catch {
        trigger.focus({ preventScroll: true });
      }
    }
    const popover = menuPopoverRef.current;
    if (popover && popover.matches(':popover-open')) {
      popover.hidePopover();
    } else {
      setLyricMenu(null);
    }
  }, []);

  const openLyricMenuAt = useCallback(
    (
      trigger: HTMLButtonElement,
      lineIdx: number,
      rawTimeSec: number,
      lineText: string,
      x: number,
      y: number,
      openedByKeyboard: boolean,
    ) => {
      // Freeze the exact sub-second PlaybackClock reading at right-click instant so
      // reading/clicking the menu never drifts off the sung beat.
      const capturedPosSec = readEffectivePosition();
      menuTriggerRef.current = trigger;
      menuOpenedByKeyboardRef.current = openedByKeyboard;
      menuClosedFromPointerRef.current = false;
      setLyricMenu({
        lineIdx,
        rawTimeSec,
        lineText,
        capturedPosSec,
        canSyncAtOpen: effectiveStatus !== 'stopped',
        x,
        y,
        openedByKeyboard,
      });
    },
    [effectiveStatus, readEffectivePosition],
  );

  // Sync popover visibility & placement whenever `lyricMenu` opens
  useEffect(() => {
    if (!lyricMenu) return;
    const popover = menuPopoverRef.current;
    const anchor = menuAnchorRef.current;
    if (!popover || !anchor) return;

    anchor.style.left = `${Math.round(lyricMenu.x)}px`;
    anchor.style.top = `${Math.round(lyricMenu.y)}px`;

    if (!popover.matches(':popover-open')) {
      try {
        (popover as HTMLElement & { showPopover: (opts?: { source?: HTMLElement }) => void }).showPopover(
          { source: anchor },
        );
      } catch {
        try {
          popover.showPopover();
        } catch {
          // Ignore if popover API unavailable in minimal test DOM
        }
      }
    }

    positionMenuFallback(lyricMenu.x, lyricMenu.y);

    if (menuOpenedByKeyboardRef.current) {
      const first = menuListRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      );
      first?.focus({ preventScroll: true });
    } else {
      menuListRef.current?.focus({ preventScroll: true });
    }
  }, [lyricMenu, positionMenuFallback]);

  // Mark outside pointer light-dismiss BEFORE native popover="auto" fires toggle(closed)
  // so clicking outside .sf-lyrics-drawer never yanks focus back into the drawer (F22).
  useEffect(() => {
    if (!lyricMenu) return;
    const onPointerDownCapture = (e: PointerEvent) => {
      const popover = menuPopoverRef.current;
      if (popover && e.target instanceof Node && popover.contains(e.target)) {
        return;
      }
      menuClosedFromPointerRef.current = true;
    };
    window.addEventListener('pointerdown', onPointerDownCapture, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDownCapture, true);
    };
  }, [lyricMenu]);

  // Listen to native popover close (Escape, light-dismiss outside click, hidePopover)
  useEffect(() => {
    const popover = menuPopoverRef.current;
    if (!popover) return;
    const onToggle = (event: Event) => {
      const toggleEvent = event as Event & { newState?: string };
      if (toggleEvent.newState === 'closed') {
        const trigger = menuTriggerRef.current;
        const fromPointer = menuClosedFromPointerRef.current;
        menuClosedFromPointerRef.current = false;
        setLyricMenu(null);
        // Restore keyboard focus to the triggering lyric line on Escape dismiss
        if (
          !fromPointer &&
          trigger &&
          trigger.isConnected &&
          (!document.activeElement ||
            document.activeElement === document.body ||
            popover.contains(document.activeElement))
        ) {
          trigger.focus({ preventScroll: true });
        }
      }
    };
    popover.addEventListener('toggle', onToggle);
    return () => popover.removeEventListener('toggle', onToggle);
  }, []);

  // Close context menu if track or synced lyrics change underneath
  useEffect(() => {
    const popover = menuPopoverRef.current;
    if (popover && popover.matches(':popover-open')) {
      popover.hidePopover();
    }
    setLyricMenu(null);
  }, [trackKey, parsed?.synced]);

  const handleToggleAutoScroll = () => {
    const next = !autoScroll;
    if (!next) {
      cancelScrollAnimation();
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0;
      }
    } else {
      manualScrollUntilRef.current = 0;
      lastScrolledIndexRef.current = -1;
    }
    onToggleAutoScroll?.(next);
  };

  const handleSeekLine = (rawTimeSec: number) => {
    cancelScrollAnimation();
    manualScrollUntilRef.current = 0;
    lastScrolledIndexRef.current = -1;
    const targetSec = resolveEffectiveLyricTimeSec(
      rawTimeSec,
      syncOffsetRef.current,
      track?.duration,
    );
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    pendingSeekRef.current = { target: targetSec, untilMs: now + SEEK_PENDING_GUARD_MS };
    syncActiveIndex(targetSec);
    void bridge.seek(targetSec);
  };

  const handleLineClick = (event: MouseEvent, lineIdx: number, rawTimeSec: number) => {
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (!canSync) {
        onNotify?.(t('lyrics.toastSyncStopped'), false);
        return;
      }
      const capturedPosSec = readEffectivePosition();
      handleApplySyncAtPosition(lineIdx, rawTimeSec, capturedPosSec);
      return;
    }
    handleSeekLine(rawTimeSec);
  };

  const handleLineContextMenu = (
    event: MouseEvent,
    lineIdx: number,
    rawTimeSec: number,
    lineText: string,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const btn = event.currentTarget as HTMLButtonElement;
    const isKeyboardOrigin = (event.clientX === 0 && event.clientY === 0) || event.button < 0;
    let x = event.clientX;
    let y = event.clientY;
    if (isKeyboardOrigin) {
      const rect = btn.getBoundingClientRect();
      x = rect.left + Math.min(24, rect.width / 2);
      y = rect.bottom;
    }
    openLyricMenuAt(btn, lineIdx, rawTimeSec, lineText, x, y, isKeyboardOrigin);
  };

  const handleLineKeyDown = (
    event: KeyboardEvent,
    lineIdx: number,
    rawTimeSec: number,
    lineText: string,
  ) => {
    if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      event.stopPropagation();
      const btn = event.currentTarget as HTMLButtonElement;
      const rect = btn.getBoundingClientRect();
      openLyricMenuAt(
        btn,
        lineIdx,
        rawTimeSec,
        lineText,
        rect.left + Math.min(24, rect.width / 2),
        rect.bottom,
        true,
      );
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (!canSync) {
        onNotify?.(t('lyrics.toastSyncStopped'), false);
        return;
      }
      handleApplySyncAtPosition(lineIdx, rawTimeSec, readEffectivePosition());
    }
  };

  const handleMenuItemPointerMove = (event: PointerEvent) => {
    const btn = event.currentTarget as HTMLButtonElement;
    if (document.activeElement !== btn) {
      try {
        btn.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
      } catch {
        btn.focus({ preventScroll: true });
      }
    }
  };

  const canUndo = canUndoLyricsSync(syncHistory);
  const prevUndoOffset = peekUndoLyricsSyncOffset(syncHistory);
  // Prune redundant menu actions:
  // - When currently synced and previous offset is 0 (Default), Reset sync IS the undo step.
  // - When currently synced and previous offset != 0, show both Undo sync (prev) and Reset sync.
  // - When currently at Default (0) right after a Reset, show Undo reset (prev).
  const showMenuUndoItem =
    canUndo && prevUndoOffset !== null && (syncOffset === 0 || prevUndoOffset !== 0);
  const showMenuResetItem = syncOffset !== 0;
  const menuPreviewOffset = lyricMenu
    ? computeLyricSyncOffset(lyricMenu.capturedPosSec, lyricMenu.rawTimeSec)
    : 0;
  const hasSyncMenuItems = Boolean(
    lyricMenu && (lyricMenu.canSyncAtOpen || showMenuUndoItem || showMenuResetItem),
  );

  return (
    <aside className="sf-lyrics-drawer" aria-label={t('lyrics.drawerLabel')}>
      <div className="sf-drawer-head">
        <h2>{t('lyrics.heading')}</h2>
        <div className="sf-drawer-head-actions">
          {onToggleAutoScroll && Boolean(parsed?.synced) && (
            <button
              type="button"
              className={`sf-chip-btn sf-queue-clear-btn ${autoScroll ? 'is-active' : ''}`}
              data-testid="btn-lyrics-autoscroll"
              aria-pressed={autoScroll}
              {...tooltipProps('labeled-extra', t('lyrics.autoScrollTitle'))}
              onClick={handleToggleAutoScroll}
            >
              {t('lyrics.autoScrollLabel')}
            </button>
          )}
          <button
            type="button"
            className="sf-icon-btn"
            data-testid="btn-close-lyrics-drawer"
            aria-label={t('lyrics.closeLabel')}
            {...tooltipProps(
              'icon-control',
              t(canEscapeClose ? 'lyrics.closeTitle' : 'lyrics.closeTitleNoEsc'),
            )}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      {track ? (
        <div
          ref={bodyRef}
          className="sf-drawer-body"
          onWheel={pauseAutoScroll}
          onTouchStart={pauseAutoScroll}
          onPointerDown={pauseAutoScroll}
        >
          {track.artworkUrl && !coverFailed && (
            <img
              src={track.artworkUrl}
              alt={t('lyrics.coverAlt', { name: track.album || track.title })}
              className="sf-drawer-cover"
              onError={() => setCoverFailed(true)}
            />
          )}
          <h3 className="sf-drawer-title">{track.title}</h3>
          <p className="sf-drawer-artist">
            {track.artist} · {track.album} {track.date ? `(${track.date})` : ''}
          </p>
          <dl className="sf-drawer-specs">
            <div>
              <dt>{t('lyrics.format')}</dt>
              <dd>{formatBitrate(track.codec, track.bitrate) || '—'}</dd>
            </div>
            <div>
              <dt>{t('lyrics.duration')}</dt>
              <dd>{formatTime(track.duration)}</dd>
            </div>
            <div>
              <dt>{t('lyrics.genre')}</dt>
              <dd>{track.genre || '—'}</dd>
            </div>
          </dl>
          <div className="sf-lyrics-text">
            {loading ? (
              showLoading ? (
                <p className="sf-muted">{t('lyrics.loading')}</p>
              ) : null
            ) : parsed?.synced ? (
              <>
                {syncOffset !== 0 && (
                  <div
                    className="sf-lyrics-sync-bar"
                    data-testid="lyrics-sync-bar"
                    role="status"
                    aria-live="polite"
                  >
                    <span className="sf-lyrics-sync-badge" data-testid="lyrics-sync-offset">
                      <ClockSyncIcon size="0.95em" />
                      <span>
                        {t('lyrics.syncActiveBadge', {
                          offset: formatSignedSyncOffset(syncOffset),
                        })}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="sf-chip-btn sf-lyrics-sync-reset"
                      data-testid="btn-lyrics-sync-reset"
                      {...tooltipProps('labeled-extra', t('lyrics.syncResetTitle'))}
                      onClick={handleResetSync}
                    >
                      {t('lyrics.syncResetBtn')}
                    </button>
                  </div>
                )}
                <div
                  className="sf-lyrics-synced"
                  role="list"
                  aria-label={t('lyrics.syncedLabel')}
                >
                  {parsed.lines.map((line, idx) => {
                    if (!line.text) {
                      return (
                        <div
                          key={`${idx}-${line.timeSec}`}
                          className="sf-lyric-break"
                          aria-hidden="true"
                        />
                      );
                    }
                    const isActive = idx === activeIndex;
                    const isPast = activeIndex >= 0 && idx < activeIndex;
                    const isJustSynced = idx === justSyncedIdx;
                    const cls = [
                      'sf-lyric-line',
                      isActive ? 'sf-lyric-line--active' : isPast ? 'sf-lyric-line--past' : '',
                      isJustSynced ? 'sf-lyric-line--just-synced' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    const effectiveTime = formatTime(
                      resolveEffectiveLyricTimeSec(line.timeSec, syncOffset, track.duration),
                    );
                    const lineTooltip = canSync
                      ? syncOffset !== 0
                        ? t('lyrics.seekToLineSyncedHint', {
                            time: effectiveTime,
                            offset: formatSignedSyncOffset(syncOffset),
                          })
                        : t('lyrics.seekToLineSyncHint', { time: effectiveTime })
                      : t('lyrics.seekToLine', { time: effectiveTime });
                    return (
                      <button
                        key={`${idx}-${line.timeSec}`}
                        ref={isActive ? activeLineRef : undefined}
                        type="button"
                        role="listitem"
                        className={cls}
                        data-lyric-index={idx}
                        aria-current={isActive ? 'true' : undefined}
                        {...tooltipProps('labeled-extra', lineTooltip)}
                        onClick={(e) => handleLineClick(e, idx, line.timeSec)}
                        onContextMenu={(e) => handleLineContextMenu(e, idx, line.timeSec, line.text)}
                        onKeyDown={(e) => handleLineKeyDown(e, idx, line.timeSec, line.text)}
                      >
                        {line.text}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : parsed ? (
              <pre>{parsed.plainText}</pre>
            ) : (
              <p className="sf-muted">{t('lyrics.notFound')}</p>
            )}
          </div>
        </div>
      ) : (
        <p className="sf-muted sf-drawer-empty">{t('lyrics.noTrack')}</p>
      )}

      {/* Zero-size fixed anchor + top-layer native popover="auto" context menu */}
      <span ref={menuAnchorRef} className="sf-lyric-menu-anchor" aria-hidden="true" />
      <div
        ref={menuPopoverRef}
        popover="auto"
        className="sf-menu-popover sf-lyric-menu-popover"
        data-testid="lyric-context-menu-popover"
      >
        {lyricMenu && (
          <div
            ref={menuListRef}
            className="sf-menu-list"
            role="menu"
            tabIndex={-1}
            aria-label={t('lyrics.menuLabel')}
            data-testid="lyric-context-menu"
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => handleMenuKeyDown(e, (restore) => closeLyricMenu(restore, false))}
          >
            {lyricMenu.canSyncAtOpen && (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="sf-menu-item"
                data-testid="lyric-menu-sync-here"
                {...tooltipProps('labeled-plain')}
                onPointerMove={handleMenuItemPointerMove}
                onClick={(e) => {
                  const fromPointer = e.detail > 0;
                  const target = lyricMenu;
                  closeLyricMenu(true, fromPointer);
                  handleApplySyncAtPosition(
                    target.lineIdx,
                    target.rawTimeSec,
                    target.capturedPosSec,
                  );
                }}
              >
                <span className="sf-menu-item-icon" aria-hidden="true">
                  <ClockSyncIcon size="0.95em" />
                </span>
                <span>
                  {menuPreviewOffset === 0
                    ? t('lyrics.menuSyncHereDefault', {
                        time: formatTime(lyricMenu.capturedPosSec),
                      })
                    : t('lyrics.menuSyncHere', {
                        time: formatTime(lyricMenu.capturedPosSec),
                        offset: formatSignedSyncOffset(menuPreviewOffset),
                      })}
                </span>
                <span className="sf-menu-hint" aria-hidden="true">
                  {t('lyrics.menuSyncHint')}
                </span>
              </button>
            )}

            {showMenuUndoItem && prevUndoOffset !== null && (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="sf-menu-item"
                data-testid="lyric-menu-undo-sync"
                {...tooltipProps('labeled-plain')}
                onPointerMove={handleMenuItemPointerMove}
                onClick={(e) => {
                  const fromPointer = e.detail > 0;
                  closeLyricMenu(true, fromPointer);
                  handleUndoSync();
                }}
              >
                <span className="sf-menu-item-icon" aria-hidden="true">
                  <UndoIcon size="0.95em" />
                </span>
                <span>
                  {syncOffset === 0
                    ? t('lyrics.menuUndoReset', {
                        offset: formatSignedSyncOffset(prevUndoOffset),
                      })
                    : prevUndoOffset === 0
                      ? t('lyrics.menuUndoSyncDefault')
                      : t('lyrics.menuUndoSync', {
                          offset: formatSignedSyncOffset(prevUndoOffset),
                        })}
                </span>
                <span className="sf-menu-hint" aria-hidden="true">
                  {t('lyrics.kbdUndo')}
                </span>
              </button>
            )}

            {showMenuResetItem && (
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="sf-menu-item"
                data-testid="lyric-menu-reset-sync"
                {...tooltipProps('labeled-plain')}
                onPointerMove={handleMenuItemPointerMove}
                onClick={(e) => {
                  const fromPointer = e.detail > 0;
                  closeLyricMenu(true, fromPointer);
                  handleResetSync();
                }}
              >
                <span className="sf-menu-item-icon" aria-hidden="true">
                  <UndoIcon size="0.95em" />
                </span>
                <span>{t('lyrics.menuResetSync')}</span>
                {!showMenuUndoItem && canUndo && (
                  <span className="sf-menu-hint" aria-hidden="true">
                    {t('lyrics.kbdUndo')}
                  </span>
                )}
              </button>
            )}

            {hasSyncMenuItems && <hr className="sf-menu-sep" />}

            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="sf-menu-item"
              data-testid="lyric-menu-copy-line"
              {...tooltipProps('labeled-plain')}
              onPointerMove={handleMenuItemPointerMove}
              onClick={(e) => {
                const fromPointer = e.detail > 0;
                const textToCopy = lyricMenu.lineText;
                closeLyricMenu(true, fromPointer);
                void copyLineText(textToCopy).then((copied) => {
                  onNotifyRef.current?.(
                    copied ? tRef.current('lyrics.toastCopied') : tRef.current('lyrics.toastCopyFailed'),
                    copied,
                  );
                });
              }}
            >
              <span className="sf-menu-item-icon" aria-hidden="true">
                <CopyIcon size="0.95em" />
              </span>
              <span>{t('lyrics.menuCopyLine')}</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
