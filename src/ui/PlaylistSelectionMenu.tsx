import { memo } from 'preact/compat';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { tooltipProps } from '../domain/tooltipPolicy';
import { handleMenuKeyDown } from './apgKeyboard';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CloseIcon,
  MoreHorizontalIcon,
  QueueIcon,
  TrashIcon,
  UndoIcon,
} from './Icons';
import { useI18n } from './I18nContext';

interface PlaylistSelectionMenuProps {
  modalOpen: boolean;
  hasSelection: boolean;
  isFiltered: boolean;
  isSortedView: boolean;
  canApplySort: boolean;
  isApplyingSort: boolean;
  tracksComplete: boolean;
  totalTracksCount: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canEscapeClearSelection: boolean;
  onAddToQueue: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemoveSelected: () => void;
  onClearSelection: () => void;
  onApplySortToPlaylist: () => void;
  onClearSort: () => void;
  onOpenChange?: (open: boolean) => void;
}

export const PlaylistSelectionMenu = memo(function PlaylistSelectionMenu({
  modalOpen,
  hasSelection,
  isFiltered,
  isSortedView,
  canApplySort,
  isApplyingSort,
  tracksComplete,
  totalTracksCount,
  canMoveUp,
  canMoveDown,
  canEscapeClearSelection,
  onAddToQueue,
  onMoveUp,
  onMoveDown,
  onRemoveSelected,
  onClearSelection,
  onApplySortToPlaylist,
  onClearSort,
  onOpenChange,
}: PlaylistSelectionMenuProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pointerOpenRef = useRef(false);
  const enterOnOpenRef = useRef(false);

  useEffect(() => {
    onOpenChange?.(open);
    return () => {
      onOpenChange?.(false);
    };
  }, [open, onOpenChange]);

  useEffect(() => {
    const resetPointerFlag = () => {
      pointerOpenRef.current = false;
    };
    window.addEventListener('pointercancel', resetPointerFlag);
    window.addEventListener('blur', resetPointerFlag);
    return () => {
      window.removeEventListener('pointercancel', resetPointerFlag);
      window.removeEventListener('blur', resetPointerFlag);
    };
  }, []);

  const focusFirstMenuItem = useCallback(() => {
    const first = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    );
    first?.focus({ preventScroll: true });
  }, []);

  const closeMenu = useCallback((restoreFocus: boolean, fromPointer = false) => {
    const popover = popoverRef.current;
    if (restoreFocus && triggerRef.current) {
      try {
        triggerRef.current.focus({
          preventScroll: true,
          ...(fromPointer ? { focusVisible: false } : {}),
        } as FocusOptions);
      } catch {
        triggerRef.current.focus({ preventScroll: true });
      }
    }
    if (popover && popover.matches(':popover-open')) {
      popover.hidePopover();
    }
  }, []);

  const positionPopoverFallback = useCallback(() => {
    if (typeof CSS !== 'undefined' && CSS.supports('position-area: block-end')) return;
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (!trigger || !popover) return;
    const tRect = trigger.getBoundingClientRect();
    const pRect = popover.getBoundingClientRect();
    const pad = 8;
    const gap = 4;
    let left = tRect.right - pRect.width;
    left = Math.max(pad, Math.min(window.innerWidth - pRect.width - pad, left));
    let top = tRect.bottom + gap;
    if (top + pRect.height > window.innerHeight - pad) {
      top = Math.max(pad, tRect.top - pRect.height - gap);
    }
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }, []);

  useEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;
    let settledOpenSeq = 0;
    let currentOpenSeq = 0;

    const settleOpenFocusAndPosition = () => {
      if (!popover.matches(':popover-open')) return;
      if (settledOpenSeq === currentOpenSeq) return;
      settledOpenSeq = currentOpenSeq;
      positionPopoverFallback();
      const shouldEnter = enterOnOpenRef.current || !pointerOpenRef.current;
      pointerOpenRef.current = false;
      enterOnOpenRef.current = false;
      if (shouldEnter) {
        focusFirstMenuItem();
      } else if (triggerRef.current) {
        try {
          triggerRef.current.focus({
            preventScroll: true,
            focusVisible: false,
          } as FocusOptions);
        } catch {
          triggerRef.current.focus({ preventScroll: true });
        }
      }
    };

    const onBeforeToggle = (event: Event) => {
      const toggleEvent = event as Event & { newState?: string };
      const isOpen = toggleEvent.newState === 'open';
      setOpen(isOpen);
      if (isOpen) {
        currentOpenSeq += 1;
        queueMicrotask(settleOpenFocusAndPosition);
      } else {
        pointerOpenRef.current = false;
        enterOnOpenRef.current = false;
      }
    };

    const onToggle = (event: Event) => {
      const toggleEvent = event as Event & { newState?: string };
      const isOpen = toggleEvent.newState === 'open';
      setOpen(isOpen);
      if (isOpen) {
        settleOpenFocusAndPosition();
      } else {
        pointerOpenRef.current = false;
        enterOnOpenRef.current = false;
      }
    };

    popover.addEventListener('beforetoggle', onBeforeToggle);
    popover.addEventListener('toggle', onToggle);
    return () => {
      popover.removeEventListener('beforetoggle', onBeforeToggle);
      popover.removeEventListener('toggle', onToggle);
    };
  }, [focusFirstMenuItem, positionPopoverFallback]);

  useEffect(() => {
    if (!open) return;
    if (modalOpen) {
      closeMenu(false);
      return;
    }
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      closeMenu(false);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [open, modalOpen, closeMenu]);

  const handleTriggerClick = useCallback(
    (event: MouseEvent) => {
      const supportsInvoker =
        typeof HTMLButtonElement !== 'undefined' &&
        'commandForElement' in HTMLButtonElement.prototype;
      if (supportsInvoker) return;
      event.preventDefault();
      const popover = popoverRef.current;
      if (!popover) return;
      if (popover.matches(':popover-open')) {
        closeMenu(true, event.detail > 0);
      } else {
        enterOnOpenRef.current = event.detail === 0;
        const popWithSource = popover as HTMLElement & {
          showPopover: (opts?: { source?: HTMLElement }) => void;
        };
        try {
          popWithSource.showPopover({ source: triggerRef.current ?? undefined });
        } catch {
          popover.showPopover();
        }
      }
    },
    [closeMenu],
  );

  const handleTriggerKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        const popover = popoverRef.current;
        if (!popover) return;
        if (popover.matches(':popover-open')) {
          focusFirstMenuItem();
        } else {
          pointerOpenRef.current = false;
          enterOnOpenRef.current = true;
          triggerRef.current?.click();
        }
        return;
      }
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true, false);
      }
    },
    [open, focusFirstMenuItem, closeMenu],
  );

  return (
    <>
      <button
        ref={triggerRef}
        id="sf-selection-menu-trigger"
        type="button"
        className="sf-chip-btn sf-selection-menu-btn"
        data-testid="btn-selection-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('playlist.selectionMenuLabel')}
        data-tooltip-suppress={open ? 'true' : undefined}
        {...tooltipProps('icon-control', t('playlist.selectionMenuTitle'))}
        {...({
          commandfor: 'sf-selection-menu',
          command: 'toggle-popover',
        } as Record<string, string>)}
        onPointerDown={(e) => {
          e.preventDefault();
          pointerOpenRef.current = true;
        }}
        onPointerCancel={() => {
          pointerOpenRef.current = false;
        }}
        onPointerLeave={(e) => {
          if (e.buttons === 0) pointerOpenRef.current = false;
        }}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
      >
        <MoreHorizontalIcon size="1em" />
      </button>
      <div
        ref={popoverRef}
        id="sf-selection-menu"
        className="sf-menu-popover"
        data-testid="selection-menu-popover"
        {...({ popover: 'auto' } as Record<string, string>)}
      >
        <div
          ref={menuRef}
          className="sf-menu-list"
          role="menu"
          aria-labelledby="sf-selection-menu-trigger"
          data-testid="selection-menu"
          onKeyDown={(e) =>
            handleMenuKeyDown(e, (restore) => closeMenu(restore, false), {
              includeAriaDisabled: true,
            })
          }
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="btn-add-to-queue"
            aria-disabled={!hasSelection}
            {...(hasSelection
              ? tooltipProps('labeled-plain')
              : tooltipProps('labeled-extra', t('playlist.selectionMenuEmptyHint')))}
            onClick={(e) => {
              if (!hasSelection) return;
              onAddToQueue();
              closeMenu(true, e.detail > 0);
            }}
          >
            <span className="sf-menu-item-icon" aria-hidden="true">
              <QueueIcon size="0.95em" />
            </span>
            <span>{t('playlist.addToQueue')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="btn-move-up"
            aria-disabled={!canMoveUp}
            {...(canMoveUp
              ? tooltipProps('labeled-plain')
              : tooltipProps(
                  'labeled-extra',
                  !hasSelection
                    ? t('playlist.selectionMenuEmptyHint')
                    : isFiltered
                      ? t('playlist.moveFilteredDisabled')
                      : isSortedView
                        ? t('playlist.moveSortedDisabled')
                        : t('playlist.moveUpTopTitle'),
                ))}
            onClick={(e) => {
              if (!canMoveUp) return;
              onMoveUp();
              closeMenu(true, e.detail > 0);
            }}
          >
            <span className="sf-menu-item-icon" aria-hidden="true">
              <ArrowUpIcon size="0.95em" />
            </span>
            <span>{t('playlist.moveUp')}</span>
            <span className="sf-menu-hint" aria-hidden="true">
              {t('playlist.kbdMoveUp')}
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="btn-move-down"
            aria-disabled={!canMoveDown}
            {...(canMoveDown
              ? tooltipProps('labeled-plain')
              : tooltipProps(
                  'labeled-extra',
                  !hasSelection
                    ? t('playlist.selectionMenuEmptyHint')
                    : isFiltered
                      ? t('playlist.moveFilteredDisabled')
                      : isSortedView
                        ? t('playlist.moveSortedDisabled')
                        : t('playlist.moveDownBottomTitle'),
                ))}
            onClick={(e) => {
              if (!canMoveDown) return;
              onMoveDown();
              closeMenu(true, e.detail > 0);
            }}
          >
            <span className="sf-menu-item-icon" aria-hidden="true">
              <ArrowDownIcon size="0.95em" />
            </span>
            <span>{t('playlist.moveDown')}</span>
            <span className="sf-menu-hint" aria-hidden="true">
              {t('playlist.kbdMoveDown')}
            </span>
          </button>

          <hr className="sf-menu-sep" />

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item is-danger"
            data-testid="btn-remove-selected"
            aria-disabled={!hasSelection}
            {...tooltipProps(
              'labeled-extra',
              hasSelection
                ? t('playlist.removeSelectedTitle')
                : t('playlist.selectionMenuEmptyHint'),
            )}
            onClick={(e) => {
              if (!hasSelection) return;
              onRemoveSelected();
              closeMenu(true, e.detail > 0);
            }}
          >
            <span className="sf-menu-item-icon" aria-hidden="true">
              <TrashIcon size="0.95em" />
            </span>
            <span>{t('playlist.removeSelected')}</span>
            <span className="sf-menu-hint" aria-hidden="true">
              {t('playlist.kbdRemove')}
            </span>
          </button>

          <hr className="sf-menu-sep" />

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="btn-menu-clear-selection"
            aria-disabled={!hasSelection}
            {...(!hasSelection
              ? tooltipProps('labeled-extra', t('playlist.selectionMenuEmptyHint'))
              : tooltipProps('labeled-plain'))}
            onClick={(e) => {
              if (!hasSelection) return;
              onClearSelection();
              closeMenu(true, e.detail > 0);
            }}
          >
            <span className="sf-menu-item-icon" aria-hidden="true">
              <CloseIcon size="0.9em" />
            </span>
            <span>{t('playlist.clearSelection')}</span>
            {canEscapeClearSelection && (
              <span className="sf-menu-hint" aria-hidden="true">
                {t('playlist.kbdClearSelection')}
              </span>
            )}
          </button>

          <hr className="sf-menu-sep" />

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="btn-apply-sort"
            aria-disabled={!canApplySort}
            {...tooltipProps(
              'labeled-extra',
              canApplySort
                ? t('playlist.applySortTitle')
                : isApplyingSort
                  ? t('playlist.applySortBusyHint')
                  : !isSortedView
                    ? t('playlist.applySortNeedSortHint')
                    : !tracksComplete
                      ? t('playlist.applySortLoadingHint')
                      : totalTracksCount <= 1
                        ? t('playlist.applySortTooFewHint')
                        : t('playlist.applySortNeedSortHint'),
            )}
            onClick={(e) => {
              if (!canApplySort) return;
              onApplySortToPlaylist();
              closeMenu(true, e.detail > 0);
            }}
          >
            <span className="sf-menu-item-icon" aria-hidden="true">
              <CheckIcon size="0.95em" />
            </span>
            <span>{t('playlist.applySortToPlaylist')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="sf-menu-item"
            data-testid="btn-reset-sort"
            aria-disabled={!isSortedView}
            {...(isSortedView
              ? tooltipProps('labeled-extra', t('playlist.resetSortTitle'))
              : tooltipProps('labeled-extra', t('playlist.resetSortDisabledHint')))}
            onClick={(e) => {
              if (!isSortedView) return;
              onClearSort();
              closeMenu(true, e.detail > 0);
            }}
          >
            <span className="sf-menu-item-icon" aria-hidden="true">
              <UndoIcon size="0.95em" />
            </span>
            <span>{t('playlist.resetSortOrder')}</span>
          </button>
        </div>
      </div>
    </>
  );
});
