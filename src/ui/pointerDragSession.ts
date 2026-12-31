import { useEffect, useRef } from 'preact/hooks';

export interface PointerDragSessionHandle {
  /** Cancels the active drag session idempotently (runs `onCancel` and full cleanup). */
  cancel(): void;
  /** True while the drag session has not yet ended or been cancelled. */
  isActive(): boolean;
  /** Adds the configured `:root` CSS class (idempotent; always removed on cleanup). */
  activateRootClass(): void;
}

export interface PointerDragSessionOptions {
  /** Primary pointer ID captured from the initiating `pointerdown` event. */
  readonly pointerId: number;
  /** Optional element on which to call `setPointerCapture` / `releasePointerCapture`. */
  readonly captureElement?: HTMLElement | null;
  /** Optional CSS class toggled on `document.documentElement` during active drag. */
  readonly rootClass?: string;
  /** Activate `rootClass` immediately on session start (default: false — wait for `activateRootClass()`). */
  readonly activateRootClassImmediately?: boolean;
  /** Behavior when `pointermove` arrives with `e.buttons === 0` (missed `pointerup` outside WebView2). */
  readonly onButtonsReleased?: 'cancel' | 'commit';
  readonly onMove: (e: PointerEvent) => void;
  readonly onCommit: (e?: PointerEvent) => void;
  readonly onCancel: () => void;
  /** Optional cleanup hook invoked unconditionally on both commit and cancel. */
  readonly onFinally?: () => void;
}

/**
 * Shared pointer-drag lifecycle primitive for track reorder, column resize,
 * and sidebar splitter resize.
 *
 * Guarantees across all drag surfaces:
 * - Strict `pointerId` filtering (secondary pointers cannot hijack or end the drag).
 * - Automatic cancellation on `pointercancel`, `window.blur`, `document.visibilitychange`
 *   (hidden), capture-phase `Escape`, and missed `pointerup` (`e.buttons === 0`).
 * - Idempotent teardown that ALWAYS removes listeners, releases pointer capture,
 *   and strips `:root` cursor classes (never leaks `.sf-is-reordering` / `.sf-is-resizing-col`).
 */
export function startPointerDragSession(
  options: PointerDragSessionOptions,
): PointerDragSessionHandle {
  let active = true;
  let rootClassApplied = false;

  const {
    pointerId,
    captureElement,
    rootClass,
    activateRootClassImmediately = false,
    onButtonsReleased = 'cancel',
    onMove,
    onCommit,
    onCancel,
    onFinally,
  } = options;

  const activateRootClass = () => {
    if (!active || !rootClass || rootClassApplied) return;
    document.documentElement.classList.add(rootClass);
    rootClassApplied = true;
  };

  if (captureElement) {
    try {
      captureElement.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic or detached pointer events fall back cleanly to window listeners
    }
  }

  if (activateRootClassImmediately) {
    activateRootClass();
  }

  const teardown = () => {
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', handleUp);
    window.removeEventListener('pointercancel', handleCancelEvent);
    window.removeEventListener('blur', handleAbort);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('keydown', handleKeyDown, true);

    if (rootClass && rootClassApplied) {
      document.documentElement.classList.remove(rootClass);
      rootClassApplied = false;
    }

    if (captureElement) {
      try {
        if (captureElement.hasPointerCapture?.(pointerId)) {
          captureElement.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors on unmounted/detached elements
      }
    }
  };

  const finish = (committed: boolean, upEvent?: PointerEvent) => {
    if (!active) return;
    active = false;
    teardown();
    try {
      if (committed) {
        onCommit(upEvent);
      } else {
        onCancel();
      }
    } finally {
      onFinally?.();
    }
  };

  const handleMove = (e: PointerEvent) => {
    if (!active || e.pointerId !== pointerId) return;
    if (e.buttons === 0) {
      finish(onButtonsReleased === 'commit', e);
      return;
    }
    onMove(e);
  };

  const handleUp = (e: PointerEvent) => {
    if (!active || e.pointerId !== pointerId) return;
    finish(true, e);
  };

  const handleCancelEvent = (e: PointerEvent) => {
    if (!active || e.pointerId !== pointerId) return;
    finish(false);
  };

  const handleAbort = () => {
    finish(false);
  };

  const handleVisibility = () => {
    if (document.hidden) {
      finish(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (!active || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    finish(false);
  };

  window.addEventListener('pointermove', handleMove);
  window.addEventListener('pointerup', handleUp);
  window.addEventListener('pointercancel', handleCancelEvent);
  window.addEventListener('blur', handleAbort);
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('keydown', handleKeyDown, true);

  return {
    cancel: () => finish(false),
    isActive: () => active,
    activateRootClass,
  };
}

/**
 * Holds the active `PointerDragSessionHandle` and guarantees unconditional
 * cancellation and cleanup if the owning component unmounts mid-drag.
 */
export function useActiveDragSessionRef() {
  const sessionRef = useRef<PointerDragSessionHandle | null>(null);

  useEffect(() => {
    return () => {
      sessionRef.current?.cancel();
      sessionRef.current = null;
    };
  }, []);

  return sessionRef;
}
