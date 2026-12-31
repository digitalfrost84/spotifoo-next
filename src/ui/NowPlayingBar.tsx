import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PlayerBridge } from '../bridge/types';
import { formatBitrate, formatTime } from '../domain/format';
import { isTextEntryTarget } from '../domain/shortcuts';
import { tooltipProps } from '../domain/tooltipPolicy';
import {
  FANOUT_NEUTRAL_MODE,
  FANOUT_REPEAT_MODES,
  FANOUT_SHUFFLE_MODES,
  HUD_DURATION_MS,
  INITIAL_ORDER_CONTROL_STATE,
  LONG_PRESS_DELAY_MS,
  PLAYBACK_ORDER_META,
  PLAYBACK_ORDER_RING,
  matchFanoutOrderKey,
  reduceOrderControl,
} from '../domain/playbackOrder';
import type { OrderControlEvent, OrderControlState, OrderPointerTarget } from '../domain/playbackOrder';
import {
  beginVolumeDrag,
  extractWheelDelta,
  setVolumeDragFineMode,
  stepVolumeWheel,
  updateVolumeDrag,
  type VolumeDragState,
} from '../domain/volumeSlider';
import type { PlaybackOrder, PlaybackState } from '../domain/types';
import {
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  RepeatIcon,
  ShuffleIcon,
  StopIcon,
  TargetIcon,
  VolumeIcon,
} from './Icons';
import { useI18n } from './I18nContext';
import { SpectrumCanvas } from './SpectrumCanvas';

interface NowPlayingBarProps {
  bridge: PlayerBridge;
  playback: PlaybackState;
  showSpectrum: boolean;
  accentColor: string;
  peakColor: string;
  canJumpToPlaying: boolean;
  onJumpToPlaying: () => void;
  closeOrderFanoutTick?: number;
  toggleOrderFanoutTick?: number;
  modalOpen?: boolean;
  onOrderFanoutOpenChange?: (open: boolean) => void;
  onManualTransport?: () => void;
}

const FANOUT_FLAT_MODES: readonly PlaybackOrder[] = [
  ...FANOUT_REPEAT_MODES,
  ...FANOUT_SHUFFLE_MODES,
  FANOUT_NEUTRAL_MODE,
];

function focusTriggerSilently(el: HTMLButtonElement | null, visibleRing: boolean) {
  if (!el) return;
  try {
    el.focus({ preventScroll: true, ...(visibleRing ? {} : { focusVisible: false }) } as FocusOptions);
  } catch {
    el.focus({ preventScroll: true });
  }
}

export function NowPlayingBar({
  bridge,
  playback,
  showSpectrum,
  accentColor,
  peakColor,
  canJumpToPlaying,
  onJumpToPlaying,
  closeOrderFanoutTick = 0,
  toggleOrderFanoutTick = 0,
  modalOpen = false,
  onOrderFanoutOpenChange,
  onManualTransport,
}: NowPlayingBarProps) {
  const { t } = useI18n();
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [volumeDrag, setVolumeDrag] = useState<{ value: number; fine: boolean } | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [orderCtrl, setOrderCtrl] = useState<OrderControlState>(INITIAL_ORDER_CONTROL_STATE);
  const orderCtrlRef = useRef<OrderControlState>(INITIAL_ORDER_CONTROL_STATE);
  orderCtrlRef.current = orderCtrl;

  const orderWrapRef = useRef<HTMLDivElement>(null);
  const orderBtnRef = useRef<HTMLButtonElement>(null);
  const fanoutRef = useRef<HTMLDivElement>(null);
  const orderPointerIdRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openedByKeyboardRef = useRef(false);
  const fanoutReturnFocusRef = useRef<HTMLElement | null>(null);
  const lastToggleFanoutTickRef = useRef(toggleOrderFanoutTick);
  const prevOrderUiStateRef = useRef<OrderControlState['uiState']>(INITIAL_ORDER_CONTROL_STATE.uiState);
  const playbackOrderRef = useRef<PlaybackOrder>(playback.order);
  playbackOrderRef.current = playback.order;
  const modalOpenRef = useRef(modalOpen);
  modalOpenRef.current = modalOpen;

  const restoreFanoutOriginFocus = useCallback((visibleRing: boolean) => {
    const origin = fanoutReturnFocusRef.current;
    fanoutReturnFocusRef.current = null;
    if (origin && origin.isConnected && origin !== document.body) {
      try {
        origin.focus({
          preventScroll: true,
          ...(visibleRing ? {} : { focusVisible: false }),
        } as FocusOptions);
        return;
      } catch {
        origin.focus({ preventScroll: true });
        return;
      }
    }
    focusTriggerSilently(orderBtnRef.current, visibleRing);
  }, []);

  const seekSliderRef = useRef<HTMLInputElement>(null);
  const seekPointerIdRef = useRef<number | null>(null);
  const seekCancelledRef = useRef(false);
  const scrubDraftRef = useRef<number | null>(null);
  const scrubCommittedRef = useRef(false);
  const volumeSliderRef = useRef<HTMLInputElement>(null);
  const volumeDragRef = useRef<VolumeDragState | null>(null);
  const volumePointerIdRef = useRef<number | null>(null);
  const volumeDragMutatedRef = useRef(false);
  const volumeInteractionGenRef = useRef(0);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const track = playback.currentTrack;
  const isPlaying = playback.status === 'playing';
  const effectivePos = scrubValue ?? playback.position;
  const remaining = Math.max(0, playback.duration - effectivePos);
  const seekMax = Math.max(1, Math.floor(playback.duration));
  const seekValue = Math.floor(effectivePos);
  const seekDisabled = !track || playback.duration <= 0;
  const seekProgressPct = seekDisabled ? 0 : Math.max(0, Math.min(100, (seekValue / seekMax) * 100));
  const effectiveVolume =
    volumeDrag !== null ? volumeDrag.value : playback.isMuted ? 0 : playback.volume;
  const volumeProgressPct = Math.max(0, Math.min(100, effectiveVolume));
  const techInfo = track ? formatBitrate(track.codec, track.bitrate) : '';

  const orderMeta = PLAYBACK_ORDER_META[playback.order] ?? PLAYBACK_ORDER_META.default;
  const orderLabel = t(`order.${playback.order}.label`);
  const isFanoutVisible = orderCtrl.uiState === 'fanout-held' || orderCtrl.uiState === 'fanout-open';

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const clearHudTimer = useCallback(() => {
    if (hudTimerRef.current !== null) {
      clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
    }
  }, []);

  const dispatchOrderEvent = useCallback(
    (event: OrderControlEvent) => {
      const prev = orderCtrlRef.current;
      const { state: next, effect } = reduceOrderControl(prev, event);
      orderCtrlRef.current = next;
      setOrderCtrl(next);

      // Synchronize long-press timer strictly with `timerArmed` (no orphan timers)
      if (next.timerArmed && !prev.timerArmed) {
        clearLongPressTimer();
        longPressTimerRef.current = setTimeout(() => {
          longPressTimerRef.current = null;
          dispatchOrderEvent({ type: 'long-press-fire' });
        }, LONG_PRESS_DELAY_MS);
      } else if (!next.timerArmed && prev.timerArmed) {
        clearLongPressTimer();
      }

      // Synchronize transient status HUD timer (`HudAndFanoutDisjoint`)
      if (next.hudVisible) {
        clearHudTimer();
        hudTimerRef.current = setTimeout(() => {
          hudTimerRef.current = null;
          dispatchOrderEvent({ type: 'hud-timeout' });
        }, HUD_DURATION_MS);
      } else if (prev.hudVisible && !next.hudVisible) {
        clearHudTimer();
      }

      if (effect.type === 'cycle') {
        void bridge.cycleOrder(effect.delta);
      } else if (effect.type === 'set-order') {
        void bridge.setOrder(effect.order);
      }
    },
    [bridge, clearHudTimer, clearLongPressTimer],
  );

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      clearLongPressTimer();
      clearHudTimer();
    };
  }, [clearHudTimer, clearLongPressTimer]);

  // Notify App.tsx synchronously on commit so immediate Escape always sees the live fanout state
  useLayoutEffect(() => {
    onOrderFanoutOpenChange?.(isFanoutVisible);
  }, [isFanoutVisible, onOrderFanoutOpenChange]);

  // Honor external Escape unwind / modal-open dismissal tick from App.tsx synchronously
  useLayoutEffect(() => {
    if (closeOrderFanoutTick === 0) return;
    const shouldRestore = !modalOpenRef.current && !document.querySelector('dialog[open]');
    const visibleRing = document.documentElement.dataset.inputModality === 'keyboard';
    if (orderCtrlRef.current.uiState === 'fanout-open') {
      dispatchOrderEvent({ type: 'dismiss-fanout' });
      if (shouldRestore) restoreFanoutOriginFocus(visibleRing);
    } else if (orderCtrlRef.current.uiState === 'fanout-held' || orderCtrlRef.current.uiState === 'arming') {
      dispatchOrderEvent({ type: 'pointer-cancel-or-blur' });
      if (shouldRestore) restoreFanoutOriginFocus(visibleRing);
    }
  }, [closeOrderFanoutTick, dispatchOrderEvent, restoreFanoutOriginFocus]);

  // Honor global F4 shortcut from App.tsx to open/close the playback-order fanout from anywhere
  useLayoutEffect(() => {
    if (toggleOrderFanoutTick === lastToggleFanoutTickRef.current) return;
    lastToggleFanoutTickRef.current = toggleOrderFanoutTick;
    if (orderCtrlRef.current.uiState === 'fanout-open') {
      dispatchOrderEvent({ type: 'dismiss-fanout' });
      restoreFanoutOriginFocus(document.documentElement.dataset.inputModality === 'keyboard');
    } else if (orderCtrlRef.current.uiState === 'idle') {
      fanoutReturnFocusRef.current = document.activeElement as HTMLElement | null;
      openedByKeyboardRef.current = true;
      dispatchOrderEvent({ type: 'keyboard-open-fanout' });
    }
  }, [toggleOrderFanoutTick, dispatchOrderEvent, restoreFanoutOriginFocus]);

  // Move focus cleanly into the active option whenever the fanout enters `fanout-open`
  // (keyboard opens keep focus-visible; pointer opens focus silently so background text
  // inputs lose their blinking caret and no phantom focus ring appears).
  useEffect(() => {
    const prevUiState = prevOrderUiStateRef.current;
    prevOrderUiStateRef.current = orderCtrl.uiState;
    if (orderCtrl.uiState === 'fanout-open' && prevUiState !== 'fanout-open') {
      const fromKeyboard = openedByKeyboardRef.current;
      openedByKeyboardRef.current = false;
      const activeBtn = fanoutRef.current?.querySelector<HTMLButtonElement>(
        `[data-order-option="${playbackOrderRef.current}"]`,
      );
      focusTriggerSilently(
        activeBtn ?? null,
        fromKeyboard && document.documentElement.dataset.inputModality === 'keyboard',
      );
    }
  }, [orderCtrl.uiState]);

  // Resolve pointer hit target under (clientX, clientY) for press-drag-release
  const hitTestOrderTarget = useCallback(
    (clientX: number, clientY: number): { target: Exclude<OrderPointerTarget, 'none'>; option: PlaybackOrder | null } => {
      const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const optEl = hit?.closest<HTMLElement>('[data-order-option]');
      if (optEl && fanoutRef.current?.contains(optEl)) {
        return {
          target: 'option',
          option: optEl.dataset.orderOption as PlaybackOrder,
        };
      }
      if (hit && orderBtnRef.current?.contains(hit)) {
        return { target: 'trigger', option: null };
      }
      return { target: 'outside', option: null };
    },
    [],
  );

  // Global pointer & blur safety net (no stuck pointer state or orphan long-press timer).
  // Mounted once on component mount (with O(1) ref guards) so ultra-fast pointerdown->pointerup
  // clicks within a single animation frame can never race ahead of effect attachment.
  useEffect(() => {
    const onWindowPointerMove = (e: PointerEvent) => {
      if (!orderCtrlRef.current.pointerDown) return;
      if (orderPointerIdRef.current !== null && e.pointerId !== orderPointerIdRef.current) return;
      const { target, option } = hitTestOrderTarget(e.clientX, e.clientY);
      dispatchOrderEvent({ type: 'pointer-move', target, option });
    };

    const onWindowPointerUp = (e: PointerEvent) => {
      if (!orderCtrlRef.current.pointerDown) return;
      if (e.button !== 0) return;
      if (orderPointerIdRef.current !== null && e.pointerId !== orderPointerIdRef.current) return;
      orderPointerIdRef.current = null;
      const { target, option } = hitTestOrderTarget(e.clientX, e.clientY);
      dispatchOrderEvent({ type: 'pointer-up', target, option });
    };

    const onWindowPointerDownOutside = (e: PointerEvent) => {
      if (orderCtrlRef.current.uiState !== 'fanout-open') return;
      const t = e.target as Node | null;
      if (t && orderWrapRef.current?.contains(t)) return;
      dispatchOrderEvent({ type: 'dismiss-fanout' });
    };

    const onWindowCancel = () => {
      orderPointerIdRef.current = null;
      if (!orderCtrlRef.current.pointerDown && orderCtrlRef.current.uiState === 'idle') return;
      dispatchOrderEvent({ type: 'pointer-cancel-or-blur' });
    };

    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointerdown', onWindowPointerDownOutside, true);
    window.addEventListener('pointercancel', onWindowCancel);
    window.addEventListener('blur', onWindowCancel);
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointerdown', onWindowPointerDownOutside, true);
      window.removeEventListener('pointercancel', onWindowCancel);
      window.removeEventListener('blur', onWindowCancel);
    };
  }, [dispatchOrderEvent, hitTestOrderTarget]);

  // Capture-phase keyboard handler active strictly while the sticky fanout is open.
  // Works identically whether opened by mouse long-press or keyboard (F4 / Arrow):
  //  - Direct quick-select keys: P, 1, T, A, F, ? (or R), D (or 0)
  //  - Two-column menu navigation: ArrowUp/Down/Left/Right, Home, End
  //  - Escape / Tab dismissal and isolation against background shortcuts (?, /, M, type-ahead)
  useEffect(() => {
    if (orderCtrl.uiState !== 'fanout-open') return;

    const onWindowFanoutKeyDown = (e: KeyboardEvent) => {
      if (orderCtrlRef.current.uiState !== 'fanout-open') return;
      if (e.isComposing) return;
      if (
        modalOpenRef.current ||
        document.querySelector('dialog[open], [popover="auto"]:popover-open')
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^F(?:[1-9]|1[0-2])$/.test(e.key)) return;

      // Never hijack focused search, playlist filter, or inline rename text inputs (F13)
      if (
        isTextEntryTarget(e.target as HTMLElement | null) ||
        isTextEntryTarget(document.activeElement as HTMLElement | null)
      ) {
        dispatchOrderEvent({ type: 'dismiss-fanout' });
        return;
      }

      const currentEl = document.activeElement as HTMLElement | null;
      const inFanoutOption = Boolean(currentEl && fanoutRef.current?.contains(currentEl) && currentEl.dataset.orderOption);
      const currentOrder = (inFanoutOption ? currentEl?.dataset.orderOption : undefined) as PlaybackOrder | undefined;
      const visibleRing = document.documentElement.dataset.inputModality === 'keyboard';

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dispatchOrderEvent({ type: 'dismiss-fanout' });
        restoreFanoutOriginFocus(visibleRing);
        return;
      }

      if (e.key === 'Tab') {
        dispatchOrderEvent({ type: 'dismiss-fanout' });
        return;
      }

      const focusMode = (mode: PlaybackOrder) => {
        const btn = fanoutRef.current?.querySelector<HTMLButtonElement>(`[data-order-option="${mode}"]`);
        btn?.focus({ preventScroll: true });
      };

      if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        focusMode(FANOUT_FLAT_MODES[0]!);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        focusMode(FANOUT_FLAT_MODES[FANOUT_FLAT_MODES.length - 1]!);
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        const anchor = currentOrder ?? playbackOrderRef.current;
        const rIdx = FANOUT_REPEAT_MODES.indexOf(anchor);
        const sIdx = FANOUT_SHUFFLE_MODES.indexOf(anchor);
        if (rIdx >= 0) {
          focusMode(FANOUT_SHUFFLE_MODES[Math.min(rIdx, FANOUT_SHUFFLE_MODES.length - 1)]!);
        } else if (sIdx >= 0) {
          focusMode(FANOUT_REPEAT_MODES[Math.min(sIdx, FANOUT_REPEAT_MODES.length - 1)]!);
        } else {
          focusMode(e.key === 'ArrowLeft' ? FANOUT_REPEAT_MODES[0]! : FANOUT_SHUFFLE_MODES[0]!);
        }
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        const anchor = currentOrder ?? playbackOrderRef.current;
        const rIdx = FANOUT_REPEAT_MODES.indexOf(anchor);
        const sIdx = FANOUT_SHUFFLE_MODES.indexOf(anchor);
        if (rIdx >= 0) {
          const col: readonly PlaybackOrder[] = [...FANOUT_REPEAT_MODES, FANOUT_NEUTRAL_MODE];
          focusMode(col[(rIdx + step + col.length) % col.length]!);
        } else if (sIdx >= 0) {
          const col: readonly PlaybackOrder[] = [...FANOUT_SHUFFLE_MODES, FANOUT_NEUTRAL_MODE];
          focusMode(col[(sIdx + step + col.length) % col.length]!);
        } else {
          focusMode(
            step < 0
              ? FANOUT_SHUFFLE_MODES[FANOUT_SHUFFLE_MODES.length - 1]!
              : FANOUT_REPEAT_MODES[0]!,
          );
        }
        return;
      }

      if (e.key === 'Enter' || e.key === ' ') {
        if (inFanoutOption) return; // Native <button> click activates focused option
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          focusMode(playbackOrderRef.current);
        }
        return;
      }

      const matched = matchFanoutOrderKey(e.key);
      if (matched) {
        e.preventDefault();
        e.stopPropagation();
        dispatchOrderEvent({ type: 'click-option', order: matched });
        restoreFanoutOriginFocus(visibleRing);
        return;
      }

      // Isolate the open menu from single-key background shortcuts (e.g. '/', 'm', playlist type-ahead)
      if (e.key.length === 1) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onWindowFocusIn = (e: FocusEvent) => {
      if (orderCtrlRef.current.uiState !== 'fanout-open') return;
      const target = e.target as HTMLElement | null;
      if (target && orderWrapRef.current?.contains(target)) return;
      if (isTextEntryTarget(target)) {
        dispatchOrderEvent({ type: 'dismiss-fanout' });
      }
    };

    window.addEventListener('keydown', onWindowFanoutKeyDown, true);
    document.addEventListener('focusin', onWindowFocusIn, true);
    return () => {
      window.removeEventListener('keydown', onWindowFanoutKeyDown, true);
      document.removeEventListener('focusin', onWindowFocusIn, true);
    };
  }, [orderCtrl.uiState, dispatchOrderEvent, restoreFanoutOriginFocus]);

  // Drop any in-flight drag preview AND release pointer capture when the track changes
  // or playback stops so a trailing 1px move cannot seek the new track (F26).
  useEffect(() => {
    seekCancelledRef.current = true;
    const ptrId = seekPointerIdRef.current;
    seekPointerIdRef.current = null;
    if (ptrId !== null) {
      try {
        const el = seekSliderRef.current;
        if (el?.hasPointerCapture?.(ptrId)) {
          el.releasePointerCapture(ptrId);
        }
      } catch {
        // Ignore capture release errors
      }
    }
    scrubDraftRef.current = null;
    scrubCommittedRef.current = false;
    setScrubValue(null);
  }, [track?.id, playback.status === 'stopped']);

  useEffect(() => {
    setCoverFailed(false);
  }, [track?.id, track?.artworkUrl]);

  const commitSeek = (value: number) => {
    scrubDraftRef.current = null;
    // Trigger bridge.seek first so the bridge synchronously commits the optimistic
    // target before local scrubValue clears in the same Preact render batch.
    void bridge.seek(value);
    setScrubValue(null);
  };

  const releaseVolumePointerCapture = useCallback(() => {
    const pointerId = volumePointerIdRef.current;
    volumePointerIdRef.current = null;
    if (pointerId === null) return;
    try {
      const el = volumeSliderRef.current;
      if (el?.hasPointerCapture?.(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore synthetic/non-captured pointer cleanup
    }
  }, []);

  const finishVolumeDrag = useCallback(() => {
    if (!volumeDragRef.current) return;
    volumeDragRef.current = null;
    volumeDragMutatedRef.current = false;
    releaseVolumePointerCapture();
    setVolumeDrag(null);
  }, [releaseVolumePointerCapture]);

  const cancelVolumeDrag = useCallback(() => {
    const drag = volumeDragRef.current;
    if (!drag) return;
    const didMutate = volumeDragMutatedRef.current;
    volumeDragRef.current = null;
    volumeDragMutatedRef.current = false;
    releaseVolumePointerCapture();
    setVolumeDrag(null);

    // If no setVolume RPC was sent during this drag (e.g. grabbing a muted thumb and
    // pressing Escape without dragging), do NOT send setVolume + toggleMute (avoids
    // an audible unmute blast and mute inversion on silent RPC failure).
    if (!didMutate) return;

    const gen = ++volumeInteractionGenRef.current;
    const restoreOrigin = async () => {
      if (drag.originMuted && drag.originVolume === 0) {
        await bridge.setVolume(0);
      } else if (drag.originMuted && drag.originVolume > 0) {
        await bridge.setVolume(drag.originVolume);
        if (gen !== volumeInteractionGenRef.current) return;
        // Only toggleMute back if host is currently unmuted (never invert mute on failed setVolume)
        if (!playbackRef.current.isMuted) {
          await bridge.toggleMute();
        }
      } else {
        await bridge.setVolume(drag.originVolume);
      }
    };
    void restoreOrigin();
  }, [bridge, releaseVolumePointerCapture]);

  // Global keyboard & pointer safety net while dragging the volume slider:
  // - Escape cancels drag and reverts to pre-drag volume/mute (without unwinding other layers).
  // - Pressing/releasing Shift mid-drag toggles 4x fine mode immediately without value jump.
  // - Window pointerup/blur ensures drag state can never get stuck if capture is lost.
  useEffect(() => {
    if (volumeDrag === null) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (!volumeDragRef.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelVolumeDrag();
      } else if (e.key === 'Shift' && !volumeDragRef.current.fineMode) {
        const next = setVolumeDragFineMode(volumeDragRef.current, true);
        volumeDragRef.current = next;
        setVolumeDrag({ value: next.currentValue, fine: true });
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!volumeDragRef.current) return;
      if (e.key === 'Shift' && volumeDragRef.current.fineMode) {
        const next = setVolumeDragFineMode(volumeDragRef.current, false);
        volumeDragRef.current = next;
        setVolumeDrag({ value: next.currentValue, fine: false });
      }
    };

    const onWindowPointerUp = () => finishVolumeDrag();
    const onWindowBlur = () => finishVolumeDrag();

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowBlur);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowBlur);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [volumeDrag !== null, cancelVolumeDrag, finishVolumeDrag]);

  // Global release safety net: if the pointer is
  // released outside the <input> (or window loses focus) after dragging back to the
  // starting second, browsers omit both element pointerup and change — always clear/commit.
  useEffect(() => {
    if (scrubValue === null) return;
    const finishFromWindow = () => {
      if (scrubDraftRef.current !== null && !scrubCommittedRef.current) {
        scrubCommittedRef.current = true;
        const target = scrubDraftRef.current;
        scrubDraftRef.current = null;
        void bridge.seek(target);
      }
      setScrubValue(null);
    };
    const cancelFromWindow = () => {
      scrubDraftRef.current = null;
      scrubCommittedRef.current = false;
      setScrubValue(null);
    };
    window.addEventListener('pointerup', finishFromWindow);
    window.addEventListener('pointercancel', cancelFromWindow);
    window.addEventListener('blur', cancelFromWindow);
    return () => {
      window.removeEventListener('pointerup', finishFromWindow);
      window.removeEventListener('pointercancel', cancelFromWindow);
      window.removeEventListener('blur', cancelFromWindow);
    };
  }, [scrubValue !== null, bridge]);

  const renderFanoutOption = (mode: PlaybackOrder) => {
    const meta = PLAYBACK_ORDER_META[mode];
    const selected = playback.order === mode;
    const dragHover = orderCtrl.uiState === 'fanout-held' && orderCtrl.hoveredOption === mode;
    return (
      <button
        key={mode}
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        aria-keyshortcuts={meta.fanoutKeys.join(' ')}
        data-order-option={mode}
        data-order-key={meta.fanoutKey}
        data-testid={`order-option-${mode}`}
        className={`sf-order-option ${selected ? 'is-selected' : ''} ${dragHover ? 'is-drag-hover' : ''}`}
        {...tooltipProps('labeled-plain')}
        onClick={(e) => {
          const fromKeyboard = e.detail === 0;
          dispatchOrderEvent({ type: 'click-option', order: mode });
          restoreFanoutOriginFocus(
            fromKeyboard && document.documentElement.dataset.inputModality === 'keyboard',
          );
        }}
      >
        <span className="sf-order-option-check" aria-hidden="true">
          {selected ? '✓' : ''}
        </span>
        <span className="sf-order-option-text">
          <span className="sf-order-option-name">{t(`order.${mode}.short`)}</span>
          <span className="sf-order-option-desc">{t(`order.${mode}.desc`)}</span>
        </span>
        <kbd className="sf-order-option-badge" aria-hidden="true">
          {meta.fanoutKey}
        </kbd>
      </button>
    );
  };

  return (
    <footer className="sf-nowplaying" aria-label={t('nowplaying.barLabel')}>
      <button
        type="button"
        className={`sf-np-track ${track && canJumpToPlaying ? 'is-clickable' : ''}`}
        disabled={!track || !canJumpToPlaying}
        onClick={onJumpToPlaying}
        {...(track && canJumpToPlaying
          ? tooltipProps('labeled-extra', t('nowplaying.jumpTitle'))
          : tooltipProps('labeled-plain'))}
      >
        <div className="sf-np-cover-box">
          {track?.artworkUrl && !coverFailed ? (
            <img
              src={track.artworkUrl}
              alt={t('nowplaying.coverAlt', { name: track.album || track.title })}
              className="sf-np-cover"
              onError={() => setCoverFailed(true)}
            />
          ) : (
            <div className="sf-np-cover-fallback" aria-hidden="true">
              ♪
            </div>
          )}
        </div>
        <div className="sf-np-meta">
          <div className="sf-np-title">
            {track ? track.title : t('nowplaying.ready')}
          </div>
          <div className="sf-np-sub">
            {track
              ? `${track.artist || t('nowplaying.unknownArtist')} · ${track.album || t('nowplaying.single')}`
              : t('nowplaying.readyHint')}
          </div>
          {techInfo && <div className="sf-np-tech">{techInfo}</div>}
        </div>
        {track && canJumpToPlaying && (
          <span className="sf-np-jump-cue" aria-hidden="true">
            <TargetIcon size="0.95em" />
          </span>
        )}
      </button>

      <div className="sf-np-center">
        <div className="sf-transport" role="group" aria-label={t('nowplaying.transportLabel')}>
          <div ref={orderWrapRef} className="sf-order-wrap">
            <button
              ref={orderBtnRef}
              type="button"
              className={`sf-icon-btn sf-order-btn ${orderMeta.active ? 'is-active' : ''} ${
                orderCtrl.uiState === 'arming' ? 'is-arming' : ''
              } ${isFanoutVisible ? 'is-fanout-open' : ''}`}
              data-testid="btn-playback-order"
              data-order={playback.order}
              data-order-glyph={orderMeta.glyph}
              data-order-badge={orderMeta.badge ?? ''}
              data-order-active={orderMeta.active ? 'true' : 'false'}
              data-order-ui-state={orderCtrl.uiState}
              aria-label={orderLabel}
              aria-haspopup="menu"
              aria-expanded={isFanoutVisible}
              aria-controls={isFanoutVisible ? 'sf-order-fanout' : undefined}
              data-tooltip-suppress={orderCtrl.hudVisible || isFanoutVisible ? 'true' : undefined}
              {...tooltipProps('icon-control', t('nowplaying.orderTitle', { label: orderLabel }))}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                orderPointerIdRef.current = e.pointerId;
                if (orderCtrlRef.current.uiState === 'idle') {
                  const active = document.activeElement as HTMLElement | null;
                  fanoutReturnFocusRef.current =
                    active && !orderWrapRef.current?.contains(active) ? active : orderBtnRef.current;
                }
                openedByKeyboardRef.current = false;
                dispatchOrderEvent({ type: 'pointer-down-left-trigger' });
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                dispatchOrderEvent({ type: 'right-click-trigger' });
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'F4') {
                  e.preventDefault();
                  e.stopPropagation();
                  fanoutReturnFocusRef.current = orderBtnRef.current;
                  openedByKeyboardRef.current = true;
                  dispatchOrderEvent({ type: 'keyboard-open-fanout' });
                } else if ((e.key === 'Enter' || e.key === ' ') && e.shiftKey) {
                  e.preventDefault();
                  dispatchOrderEvent({ type: 'keyboard-cycle', delta: -1 });
                }
              }}
              onClick={(e) => {
                if (e.detail === 0) {
                  dispatchOrderEvent({ type: 'keyboard-cycle', delta: e.shiftKey ? -1 : 1 });
                } else {
                  dispatchOrderEvent({ type: 'synthetic-click-trigger' });
                }
              }}
            >
              {orderMeta.glyph === 'shuffle' ? <ShuffleIcon /> : <RepeatIcon />}
              {orderMeta.badge && <span className="sf-mini-badge">{orderMeta.badge}</span>}
            </button>

            {orderCtrl.hudVisible && !isFanoutVisible && (
              <div
                className={`sf-order-hud ${orderMeta.active ? 'is-active' : ''}`}
                role="status"
                aria-live="polite"
                data-testid="order-hud"
                data-order={playback.order}
              >
                <span className="sf-order-hud-dot" aria-hidden="true" />
                <span className="sf-order-hud-label">{orderLabel}</span>
                <span className="sf-order-hud-pips" aria-hidden="true">
                  {PLAYBACK_ORDER_RING.map((m) => (
                    <span
                      key={m}
                      className={`sf-order-hud-pip ${m === playback.order ? 'is-current' : ''} ${
                        m === 'default' ? 'is-hub' : ''
                      }`}
                    />
                  ))}
                </span>
              </div>
            )}

            {isFanoutVisible && (
              <div
                ref={fanoutRef}
                id="sf-order-fanout"
                className={`sf-order-fanout ${orderCtrl.uiState === 'fanout-held' ? 'is-held' : ''}`}
                role="menu"
                aria-label={t('nowplaying.orderMenuLabel')}
                data-testid="order-fanout"
                data-fanout-mode={orderCtrl.uiState}
                onContextMenu={(e) => e.preventDefault()}
              >
                <div className="sf-order-fanout-cols">
                  <div className="sf-order-branch" role="group" aria-label={t('nowplaying.orderBranchRepeat')}>
                    <div className="sf-order-branch-title">
                      <RepeatIcon size="0.95em" />
                      <span>{t('nowplaying.orderBranchRepeat')}</span>
                    </div>
                    {FANOUT_REPEAT_MODES.map(renderFanoutOption)}
                  </div>

                  <div className="sf-order-branch" role="group" aria-label={t('nowplaying.orderBranchShuffle')}>
                    <div className="sf-order-branch-title">
                      <ShuffleIcon size="0.95em" />
                      <span>{t('nowplaying.orderBranchShuffle')}</span>
                    </div>
                    {FANOUT_SHUFFLE_MODES.map(renderFanoutOption)}
                  </div>
                </div>

                <hr className="sf-order-fanout-sep" />

                <div className="sf-order-fanout-footer" role="group" aria-label={t('nowplaying.orderBranchNormal')}>
                  {renderFanoutOption(FANOUT_NEUTRAL_MODE)}
                  <div className="sf-order-fanout-hint" aria-hidden="true">
                    {t('nowplaying.orderHint')}
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="sf-icon-btn"
            aria-label={t('nowplaying.prevLabel')}
            onClick={() => {
              onManualTransport?.();
              void bridge.prev();
            }}
            {...tooltipProps('icon-control', t('nowplaying.prevTitle'))}
          >
            <PrevIcon />
          </button>

          {/* Label changes between Play/Pause -> intentionally no aria-pressed */}
          <button
            type="button"
            className="sf-play-btn"
            aria-label={isPlaying ? t('nowplaying.pause') : t('nowplaying.play')}
            onClick={() => void bridge.playPause()}
            {...tooltipProps('icon-control', isPlaying ? t('nowplaying.pauseTitle') : t('nowplaying.playTitle'))}
          >
            {isPlaying ? <PauseIcon size="1.25em" /> : <PlayIcon size="1.25em" />}
          </button>

          <button
            type="button"
            className="sf-icon-btn"
            aria-label={t('nowplaying.stop')}
            onClick={() => {
              onManualTransport?.();
              void bridge.stop();
            }}
            {...tooltipProps('icon-control', t('nowplaying.stop'))}
          >
            <StopIcon />
          </button>

          <button
            type="button"
            className="sf-icon-btn"
            aria-label={t('nowplaying.nextLabel')}
            onClick={() => {
              onManualTransport?.();
              void bridge.next();
            }}
            {...tooltipProps('icon-control', t('nowplaying.nextTitle'))}
          >
            <NextIcon />
          </button>
        </div>

        <div
          className="sf-seek-row"
          onWheel={(e) => {
            if (!track || playback.duration <= 0) return;
            const rawDelta = extractWheelDelta(e.deltaY, e.deltaX);
            if (rawDelta === 0) return;
            e.preventDefault();
            const step = e.shiftKey ? 15 : 5;
            const delta = rawDelta < 0 ? step : -step;
            const next = Math.max(0, Math.min(playback.duration, effectivePos + delta));
            void bridge.seek(next);
          }}
        >
          <span className="sf-time" aria-label={t('nowplaying.positionLabel')}>
            {formatTime(effectivePos)}
          </span>
          <label htmlFor="sf-seek-slider" className="visually-hidden">
            {t('nowplaying.seekLabel')}
          </label>
          <input
            ref={seekSliderRef}
            id="sf-seek-slider"
            className="sf-range sf-seek-slider"
            type="range"
            min={0}
            max={seekMax}
            step={1}
            value={seekValue}
            disabled={seekDisabled}
            {...tooltipProps('labeled-extra', t('nowplaying.seekRowTitle'))}
            aria-valuetext={
              seekDisabled
                ? t('nowplaying.noPlayback')
                : t('nowplaying.seekValueText', {
                    pos: formatTime(effectivePos),
                    dur: formatTime(playback.duration),
                  })
            }
            style={{ '--slider-progress': `${seekProgressPct}%` }}
            onPointerDown={(e) => {
              seekCancelledRef.current = false;
              scrubCommittedRef.current = false;
              seekPointerIdRef.current = e.pointerId;
              try {
                (e.currentTarget as HTMLInputElement).setPointerCapture?.(e.pointerId);
              } catch {
                // Synthetic/non-captured pointer events fall back to window listener
              }
            }}
            onKeyDown={() => {
              seekCancelledRef.current = false;
            }}
            onInput={(e) => {
              if (seekCancelledRef.current) return;
              scrubCommittedRef.current = false;
              const v = Number((e.currentTarget as HTMLInputElement).value);
              scrubDraftRef.current = v;
              setScrubValue(v);
            }}
            onPointerUp={(e) => {
              if (seekPointerIdRef.current === e.pointerId) {
                seekPointerIdRef.current = null;
              }
              if (seekCancelledRef.current) {
                seekCancelledRef.current = false;
                return;
              }
              if (scrubDraftRef.current !== null && !scrubCommittedRef.current) {
                scrubCommittedRef.current = true;
                commitSeek(scrubDraftRef.current);
              }
            }}
            onPointerCancel={() => {
              seekPointerIdRef.current = null;
              seekCancelledRef.current = true;
              scrubDraftRef.current = null;
              scrubCommittedRef.current = false;
              setScrubValue(null);
            }}
            onChange={(e) => {
              if (seekCancelledRef.current) {
                seekCancelledRef.current = false;
                return;
              }
              if (scrubCommittedRef.current) {
                scrubCommittedRef.current = false;
                return;
              }
              const v = Number((e.currentTarget as HTMLInputElement).value);
              commitSeek(v);
            }}
          />
          <span className="sf-time" aria-label={t('nowplaying.remainingLabel')}>
            −{formatTime(remaining)}
          </span>
        </div>
      </div>

      <div className="sf-np-right">
        {showSpectrum && (
          <SpectrumCanvas bridge={bridge} active={isPlaying && !playback.isMuted} accentColor={accentColor} peakColor={peakColor} />
        )}

        <div
          className="sf-volume-group"
          onWheel={(e) => {
            const rawDelta = extractWheelDelta(e.deltaY, e.deltaX);
            if (rawDelta === 0) return;
            e.preventDefault();
            const base = volumeDragRef.current
              ? volumeDragRef.current.currentValue
              : playback.isMuted
                ? 0
                : playback.volume;
            const next = stepVolumeWheel(base, rawDelta < 0 ? 1 : -1, e.shiftKey);
            volumeInteractionGenRef.current += 1;
            if (volumeDragRef.current) {
              volumeDragMutatedRef.current = true;
              volumeDragRef.current = {
                ...volumeDragRef.current,
                anchorX: volumeDragRef.current.lastClientX,
                anchorValue: next,
                currentFloat: next,
                currentValue: next,
              };
              setVolumeDrag({ value: next, fine: volumeDragRef.current.fineMode });
            }
            void bridge.setVolume(next);
          }}
        >
          <button
            type="button"
            className="sf-icon-btn"
            aria-label={playback.isMuted ? t('nowplaying.unmuteLabel') : t('nowplaying.muteLabel')}
            aria-pressed={playback.isMuted}
            onClick={() => {
              volumeInteractionGenRef.current += 1;
              void bridge.toggleMute();
            }}
            {...tooltipProps('icon-control', playback.isMuted ? t('nowplaying.unmuteTitle') : t('nowplaying.muteTitle'))}
          >
            <VolumeIcon muted={playback.isMuted || effectiveVolume === 0} />
          </button>
          <label htmlFor="sf-volume-slider" className="visually-hidden">
            {t('nowplaying.volumeLabel')}
          </label>
          <input
            ref={volumeSliderRef}
            id="sf-volume-slider"
            className={`sf-range sf-volume-slider ${volumeDrag ? 'is-dragging' : ''} ${
              volumeDrag?.fine ? 'is-fine-drag' : ''
            }`}
            type="range"
            min={0}
            max={100}
            step={1}
            value={effectiveVolume}
            data-fine-drag={volumeDrag?.fine ? 'true' : 'false'}
            {...tooltipProps('labeled-extra', t('nowplaying.volumeGroupTitle'))}
            aria-valuetext={
              playback.isMuted && volumeDrag === null
                ? t('nowplaying.volumeMutedText')
                : t('nowplaying.volumePctText', { volume: effectiveVolume })
            }
            style={{ '--slider-progress': `${volumeProgressPct}%` }}
            onPointerDown={(e) => {
              if (e.button !== 0 || e.pointerType === 'touch') return;
              e.preventDefault();
              const input = e.currentTarget as HTMLInputElement;
              input.focus({ preventScroll: true });
              const rect = input.getBoundingClientRect();
              const rootFontPx =
                parseFloat(getComputedStyle(document.documentElement).fontSize) || 12;
              const thumbWidth = Math.max(12, 0.96 * rootFontPx);
              const isRtl = getComputedStyle(input).direction === 'rtl';
              const drag = beginVolumeDrag({
                clientX: e.clientX,
                rectLeft: rect.left,
                rectWidth: rect.width,
                thumbWidth,
                isRtl,
                currentVolume: playback.volume,
                currentMuted: playback.isMuted,
                shiftKey: e.shiftKey,
              });
              volumeInteractionGenRef.current += 1;
              volumeDragRef.current = drag;
              volumeDragMutatedRef.current = false;
              volumePointerIdRef.current = e.pointerId;
              setVolumeDrag({ value: drag.currentValue, fine: drag.fineMode });
              try {
                input.setPointerCapture?.(e.pointerId);
              } catch {
                // Synthetic/non-captured pointer events fall back to window listener
              }
              const prevDisplayed = playback.isMuted ? 0 : playback.volume;
              if (drag.jumpedOnDown && drag.currentValue !== prevDisplayed) {
                volumeDragMutatedRef.current = true;
                void bridge.setVolume(drag.currentValue);
              }
            }}
            onPointerMove={(e) => {
              const drag = volumeDragRef.current;
              if (!drag) return;
              if (volumePointerIdRef.current !== null && e.pointerId !== volumePointerIdRef.current) {
                return;
              }
              const next = updateVolumeDrag(drag, e.clientX, e.shiftKey);
              const prevVal = drag.currentValue;
              const prevFine = drag.fineMode;
              volumeDragRef.current = next;
              if (next.currentValue !== prevVal || next.fineMode !== prevFine) {
                setVolumeDrag({ value: next.currentValue, fine: next.fineMode });
              }
              if (next.currentValue !== prevVal) {
                volumeDragMutatedRef.current = true;
                void bridge.setVolume(next.currentValue);
              }
            }}
            onPointerUp={(e) => {
              if (volumePointerIdRef.current !== null && e.pointerId !== volumePointerIdRef.current) {
                return;
              }
              finishVolumeDrag();
            }}
            onPointerCancel={() => cancelVolumeDrag()}
            onLostPointerCapture={() => finishVolumeDrag()}
            onInput={(e) => {
              if (volumeDragRef.current) return;
              volumeInteractionGenRef.current += 1;
              void bridge.setVolume(Number((e.currentTarget as HTMLInputElement).value));
            }}
          />
          <span
            className={`sf-volume-pct ${volumeDrag ? 'is-dragging' : ''} ${
              volumeDrag?.fine ? 'is-fine' : ''
            }`}
          >
            {effectiveVolume}%
          </span>
        </div>
      </div>
    </footer>
  );
}
