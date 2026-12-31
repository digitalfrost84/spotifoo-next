import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  computeSelectPopupPlacement,
  findNextSelectTypeAheadIndex,
} from '../domain/selectPlacement';
import { tooltipProps } from '../domain/tooltipPolicy';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export interface SelectFieldProps {
  readonly id: string;
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (nextValue: string) => void;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly testId?: string;
}

const TYPEAHEAD_RESET_MS = 500;

/**
 * In-DOM W3C ARIA APG Select-Only Combobox (`role="combobox"` + top-layer `popover="manual"`
 * `role="listbox"`).
 *
 * Why this replaces native `<select>` (`appearance: auto`) inside WebView2 Visual Hosting:
 *  1. `foo_ui_webview2` uses `ICoreWebView2CompositionController` (windowless DirectComposition).
 *     Native `<select>` spawns a cross-process `msedgewebview2.exe` `WS_POPUP` HWND; moving the
 *     pointer onto options leaves `MainWindow` (`WM_MOUSELEAVE`) and triggers Windows X-Mouse
 *     (300 ms `SPI_SETACTIVEWINDOWTRACKING`) activation / `WM_SETFOCUS` -> `MoveFocus(PROGRAMMATIC)`,
 *     which invokes Chromium's `CancelPagePopup()` and slams the dropdown shut before selection.
 *  2. Rendering the listbox in-DOM inside the enclosing `<dialog>` keeps all pointer movement
 *     within `MainWindow`, ignores programmatic `MoveFocus` bounces, and themes/scales cleanly
 *     across all 25 palettes and `75%–400%` zoom.
 *  3. Layering & dismissal invariants:
 *     - Stays open across pointer hover, X-Mouse 300 ms focus timers, and programmatic `MoveFocus`.
 *     - `Escape` and outside backdrop clicks unwind strictly 1 layer (closing only the listbox
 *       while shielding `<dialog closedby="any">` via `closedby="closerequest"` latched until
 *       `pointerup`/`pointercancel`).
 *     - Clicking options extending below the `<dialog>` card commits the value, closes the
 *       listbox, restores trigger focus, and keeps `<dialog>` open.
 */
export function SelectField({
  id,
  value,
  options,
  onChange,
  disabled = false,
  className = '',
  testId,
}: SelectFieldProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  openRef.current = open;

  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const selectedOption = options[selectedIndex] ?? options[0];

  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const typeAheadBufRef = useRef('');
  const typeAheadLastAtRef = useRef(0);
  const shieldCleanupRef = useRef<(() => void) | null>(null);
  const shieldedDialogRef = useRef<HTMLDialogElement | null>(null);
  const restoreTimerRef = useRef<number | null>(null);

  const listboxId = `${id}-listbox`;
  const getOptionId = (idx: number) => `${id}-opt-${idx}`;

  const syncDialogShield = useCallback((shieldActive: boolean, deferRestoreUntilPointerUp = false) => {
    const dialog = triggerRef.current?.closest('dialog') ?? shieldedDialogRef.current;
    if (!dialog) return;

    if (shieldCleanupRef.current) {
      shieldCleanupRef.current();
      shieldCleanupRef.current = null;
    }
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }

    if (shieldActive) {
      shieldedDialogRef.current = dialog;
      dialog.dataset.selectOpen = 'true';
      dialog.setAttribute('closedby', 'closerequest');
      return;
    }

    const restoreNow = () => {
      restoreTimerRef.current = null;
      shieldedDialogRef.current = null;
      // Only restore if no other SelectField inside this dialog is currently open
      const anyStillOpen = Boolean(
        dialog.querySelector('[data-sf-select-listbox][data-open="true"]'),
      );
      if (!anyStillOpen) {
        delete dialog.dataset.selectOpen;
        dialog.setAttribute('closedby', 'any');
      }
    };

    if (!deferRestoreUntilPointerUp) {
      restoreNow();
      return;
    }

    // Keep data-select-open="true" & closedby="closerequest" latched until the current
    // outside pointerdown->pointerup gesture completes so neither Preact VDOM re-renders
    // nor Chromium's C++ HTMLDialogElement light-dismiss can collapse the parent dialog
    // on the same click that dismissed this dropdown.
    shieldedDialogRef.current = dialog;
    dialog.dataset.selectOpen = 'true';
    dialog.setAttribute('closedby', 'closerequest');
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('mouseup', finish, true);
      window.removeEventListener('click', finish, true);
      window.clearTimeout(fallbackTimer);
      shieldCleanupRef.current = null;
      restoreTimerRef.current = window.setTimeout(restoreNow, 0);
    };
    const fallbackTimer = window.setTimeout(finish, 400);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('mouseup', finish, true);
    window.addEventListener('click', finish, true);
    shieldCleanupRef.current = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('mouseup', finish, true);
      window.removeEventListener('click', finish, true);
      window.clearTimeout(fallbackTimer);
    };
  }, []);

  const closeMenu = useCallback(
    (opts?: { restoreFocus?: boolean; deferShieldRestore?: boolean }) => {
      if (!openRef.current) return;
      openRef.current = false;
      setOpen(false);
      typeAheadBufRef.current = '';

      const lb = listboxRef.current;
      if (lb) {
        lb.dataset.open = 'false';
        if (typeof lb.hidePopover === 'function') {
          try {
            if (lb.matches(':popover-open')) lb.hidePopover();
          } catch {
            // Ignore if already hidden or detached
          }
        } else {
          lb.hidden = true;
        }
      }

      syncDialogShield(false, Boolean(opts?.deferShieldRestore));

      if (opts?.restoreFocus) {
        triggerRef.current?.focus({ preventScroll: true });
      }
    },
    [syncDialogShield],
  );

  const updatePlacement = useCallback(() => {
    const trig = triggerRef.current;
    const lb = listboxRef.current;
    if (!trig || !lb) return;

    const trigRect = trig.getBoundingClientRect();

    // Measure true border-box intrinsic dimensions (`width: max-content`, `maxHeight: none`,
    // non-scrolling, unclipped labels) via `getBoundingClientRect()` so top/bottom borders
    // and fractional DPI glyph widths are included without spawning a 2 px border-box scrollbar.
    lb.dataset.measuring = 'true';
    lb.dataset.scrollable = 'false';
    lb.style.width = 'max-content';
    lb.style.maxWidth = 'none';
    lb.style.maxHeight = 'none';

    const measuredRect = lb.getBoundingClientRect();
    const naturalBorderBoxW = Math.max(trigRect.width, Math.ceil(measuredRect.width) + 1);
    const naturalBorderBoxH = Math.ceil(measuredRect.height) || 180;
    delete lb.dataset.measuring;

    let containerRightEdge: number | undefined;
    const dialogBody = trig.closest<HTMLElement>('.sf-dialog-body');
    if (dialogBody) {
      const bodyRect = dialogBody.getBoundingClientRect();
      const bodyStyle = window.getComputedStyle(dialogBody);
      const padRight = parseFloat(bodyStyle.paddingRight || '0') || 0;
      containerRightEdge = bodyRect.left + dialogBody.clientWidth - padRight;
    }

    const pos = computeSelectPopupPlacement(
      window.innerWidth,
      window.innerHeight,
      {
        left: trigRect.left,
        top: trigRect.top,
        width: trigRect.width,
        height: trigRect.height,
      },
      naturalBorderBoxW,
      naturalBorderBoxH,
      containerRightEdge,
    );

    lb.dataset.placement = pos.placement;
    lb.dataset.scrollable = pos.scrollable ? 'true' : 'false';
    lb.style.left = `${pos.left}px`;
    lb.style.top = `${pos.top}px`;
    lb.style.width = `${pos.width}px`;
    lb.style.maxHeight = pos.scrollable ? `${pos.maxHeight}px` : 'none';
  }, []);

  const scrollOptionIntoView = useCallback((idx: number) => {
    const lb = listboxRef.current;
    if (!lb) return;
    const optEl = lb.querySelector<HTMLElement>(`[data-option-index="${idx}"]`);
    optEl?.scrollIntoView({ block: 'nearest' });
  }, []);

  const openMenu = useCallback(
    (initialIdx?: number) => {
      if (disabled || options.length === 0) return;
      const targetIdx =
        initialIdx !== undefined && initialIdx >= 0 && initialIdx < options.length
          ? initialIdx
          : selectedIndex;
      setActiveIndex(targetIdx);
      activeIndexRef.current = targetIdx;
      openRef.current = true;
      setOpen(true);
      syncDialogShield(true, false);
    },
    [disabled, options.length, selectedIndex, syncDialogShield],
  );

  const commitOption = useCallback(
    (idx: number, fromPointer: boolean) => {
      const opt = options[idx];
      if (!opt) return;
      closeMenu({ restoreFocus: !fromPointer, deferShieldRestore: false });
      if (fromPointer) {
        triggerRef.current?.focus({ preventScroll: true });
      }
      if (opt.value !== value) {
        onChange(opt.value);
      }
    },
    [closeMenu, onChange, options, value],
  );

  // Synchronously promote listbox into top layer & position before paint whenever `open` flips true
  useLayoutEffect(() => {
    const lb = listboxRef.current;
    if (!lb) return;

    if (!open) {
      lb.dataset.open = 'false';
      if (typeof lb.hidePopover === 'function') {
        try {
          if (lb.matches(':popover-open')) lb.hidePopover();
        } catch {
          // Ignore
        }
      } else {
        lb.hidden = true;
      }
      return;
    }

    lb.dataset.open = 'true';
    if (typeof lb.showPopover === 'function') {
      try {
        if (!lb.matches(':popover-open')) lb.showPopover();
      } catch {
        lb.hidden = false;
      }
    } else {
      lb.hidden = false;
    }

    updatePlacement();
    scrollOptionIntoView(activeIndexRef.current);
  }, [open, options.length, scrollOptionIntoView, updatePlacement]);

  // Synchronously wire outside pointerdown, Escape capture (1-layer unwind), parent scroll/resize,
  // and parent dialog close via `useLayoutEffect` so zero microtask/animation-frame gap exists
  // after opening the dropdown.
  useLayoutEffect(() => {
    if (!open) return;

    const dialog = triggerRef.current?.closest('dialog');

    const onWindowPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || listboxRef.current?.contains(target)) {
        return;
      }
      const clickedDialogBackdrop = dialog !== null && target === dialog;
      closeMenu({ restoreFocus: false, deferShieldRestore: clickedDialogBackdrop });
    };

    const onWindowKeyDownCapture = (e: KeyboardEvent) => {
      if (!openRef.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu({ restoreFocus: true, deferShieldRestore: false });
      }
    };

    const onDialogCancelCapture = (e: Event) => {
      if (!openRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      closeMenu({ restoreFocus: true, deferShieldRestore: false });
    };

    const onDialogClose = () => {
      if (openRef.current) {
        closeMenu({ restoreFocus: false, deferShieldRestore: false });
      }
    };

    const onReposition = (e: Event) => {
      // Scrolling inside the listbox itself must never trigger layout thrashing or close
      if (e.target instanceof Node && listboxRef.current?.contains(e.target)) {
        return;
      }
      updatePlacement();
    };

    window.addEventListener('pointerdown', onWindowPointerDown, true);
    window.addEventListener('keydown', onWindowKeyDownCapture, true);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    dialog?.addEventListener('cancel', onDialogCancelCapture, true);
    dialog?.addEventListener('close', onDialogClose);

    return () => {
      window.removeEventListener('pointerdown', onWindowPointerDown, true);
      window.removeEventListener('keydown', onWindowKeyDownCapture, true);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
      dialog?.removeEventListener('cancel', onDialogCancelCapture, true);
      dialog?.removeEventListener('close', onDialogClose);
    };
  }, [closeMenu, open, updatePlacement]);

  // Clean up any deferred shield timer and ALWAYS restore dialog closedby on unmount
  useEffect(() => {
    return () => {
      const lb = listboxRef.current;
      if (lb) {
        lb.dataset.open = 'false';
      }
      if (shieldCleanupRef.current) {
        shieldCleanupRef.current();
        shieldCleanupRef.current = null;
      }
      if (restoreTimerRef.current !== null) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      syncDialogShield(false, false);
    };
  }, [syncDialogShield]);

  // Clamp activeIndex cleanly if options list shrinks while mounted/open
  useEffect(() => {
    if (options.length === 0) {
      if (openRef.current) {
        closeMenu({ restoreFocus: false, deferShieldRestore: false });
      }
      setActiveIndex(0);
      activeIndexRef.current = 0;
      return;
    }
    if (activeIndexRef.current >= options.length) {
      const clamped = Math.max(0, options.length - 1);
      setActiveIndex(clamped);
      activeIndexRef.current = clamped;
    }
  }, [options.length, closeMenu]);

  // Close automatically if control becomes disabled while open
  useEffect(() => {
    if (disabled && open) {
      closeMenu({ restoreFocus: false, deferShieldRestore: false });
    }
  }, [closeMenu, disabled, open]);

  const moveActive = (nextIdx: number) => {
    if (options.length === 0) return;
    const clamped = Math.max(0, Math.min(options.length - 1, nextIdx));
    setActiveIndex(clamped);
    activeIndexRef.current = clamped;
    scrollOptionIntoView(clamped);
  };

  const handleTriggerKeyDown = (e: KeyboardEvent) => {
    if (disabled || options.length === 0) return;

    if (e.key === 'Tab') {
      if (openRef.current) {
        closeMenu({ restoreFocus: false, deferShieldRestore: false });
      }
      return;
    }

    if (e.altKey && e.key === 'ArrowDown') {
      e.preventDefault();
      if (!openRef.current) openMenu(selectedIndex);
      return;
    }

    if (e.altKey && e.key === 'ArrowUp') {
      if (openRef.current) {
        e.preventDefault();
        commitOption(activeIndexRef.current, false);
      }
      return;
    }

    if (!openRef.current) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openMenu(selectedIndex);
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        openMenu(0);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        openMenu(options.length - 1);
        return;
      }
    } else {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveActive(activeIndexRef.current + 1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveActive(activeIndexRef.current - 1);
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        moveActive(0);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        moveActive(options.length - 1);
        return;
      }
      if (e.key === 'PageDown') {
        e.preventDefault();
        moveActive(activeIndexRef.current + 10);
        return;
      }
      if (e.key === 'PageUp') {
        e.preventDefault();
        moveActive(activeIndexRef.current - 10);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        commitOption(activeIndexRef.current, false);
        return;
      }
    }

    // Printable character type-ahead (works both while open and while closed)
    if (
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key !== ' '
    ) {
      const now = Date.now();
      const withinWindow = now - typeAheadLastAtRef.current < TYPEAHEAD_RESET_MS;
      typeAheadLastAtRef.current = now;
      const nextBuf = withinWindow ? typeAheadBufRef.current + e.key : e.key;
      typeAheadBufRef.current = nextBuf;

      const allSameChar =
        nextBuf.length > 1 &&
        nextBuf.split('').every((c) => c.toLowerCase() === e.key.toLowerCase());
      const query = allSameChar ? e.key : nextBuf;
      const baseIdx = openRef.current ? activeIndexRef.current : selectedIndex;
      const matchIdx = findNextSelectTypeAheadIndex(
        options.map((o) => o.label),
        baseIdx,
        query,
        !withinWindow || allSameChar,
      );

      if (matchIdx >= 0) {
        e.preventDefault();
        if (openRef.current) {
          moveActive(matchIdx);
        } else {
          const matched = options[matchIdx];
          if (matched && matched.value !== value) {
            onChange(matched.value);
          }
        }
      }
    }
  };

  return (
    <div className={`sf-select-wrap ${className}`.trim()}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        data-testid={testId}
        data-value={value}
        data-open={open ? 'true' : 'false'}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={open && options.length > 0 ? getOptionId(activeIndex) : undefined}
        disabled={disabled}
        className={`sf-select sf-select-trigger ${open ? 'is-open' : ''}`}
        {...tooltipProps('labeled-plain')}
        onClick={() => {
          if (openRef.current) {
            closeMenu({ restoreFocus: false, deferShieldRestore: false });
          } else {
            openMenu(selectedIndex);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="sf-select-trigger-label">{selectedOption?.label ?? ''}</span>
        <svg
          className="sf-select-chevron"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.5 4.5L6 8L9.5 4.5"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>

      <div
        ref={listboxRef}
        id={listboxId}
        role="listbox"
        tabIndex={-1}
        aria-labelledby={id}
        data-testid={testId ? `${testId}-listbox` : undefined}
        data-sf-select-listbox="true"
        data-open={open ? 'true' : 'false'}
        className="sf-select-listbox"
        {...({ popover: 'manual' } as Record<string, string>)}
        onPointerDown={(e) => {
          // Keep DOM focus on the combobox trigger while clicking or scrolling options
          e.preventDefault();
        }}
      >
        {options.map((opt, idx) => {
          const isSelected = opt.value === value;
          const isActive = open && idx === activeIndex;
          return (
            <div
              key={opt.value}
              id={getOptionId(idx)}
              role="option"
              aria-selected={isSelected}
              data-option-index={idx}
              data-option-value={opt.value}
              data-sf-select-option={opt.value}
              className={`sf-select-option ${isSelected ? 'is-selected' : ''} ${
                isActive ? 'is-active' : ''
              }`}
              onPointerMove={() => {
                if (activeIndexRef.current !== idx) {
                  setActiveIndex(idx);
                  activeIndexRef.current = idx;
                }
              }}
              onClick={() => commitOption(idx, true)}
            >
              <span className="sf-select-option-check" aria-hidden="true">
                {isSelected ? '✓' : ''}
              </span>
              <span className="sf-select-option-label">{opt.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
