import { useEffect, useRef } from 'preact/hooks';
import {
  normalizeTooltipText,
  resolveTooltipDecision,
  type TooltipResolutionResult,
} from '../domain/tooltipPolicy';

const SHOW_DELAY_COLD_MS = 380;
const SHOW_DELAY_WARM_MS = 60;
const HIDE_DELAY_MS = 100;
const WARM_WINDOW_MS = 500;
const VIEWPORT_MARGIN_PX = 8;
const TRIGGER_GAP_PX = 8;
const TOOLTIP_ID = 'sf-tooltip';
const TRIGGER_SELECTOR = '[data-tooltip], [data-tooltip-overflow="true"]';
const tooltipDismissedEvents = new WeakSet<KeyboardEvent>();

/**
 * Returns `true` when `TooltipLayer` hid an open tooltip during the capture phase
 * of this exact `KeyboardEvent` (`Escape`). Scoped per-event via `WeakSet` so Blink's
 * inter-listener microtask checkpoint can never clear it prematurely.
 */
export function wasTooltipDismissedByEvent(event: KeyboardEvent): boolean {
  return tooltipDismissedEvents.has(event);
}

function evaluateTrigger(el: HTMLElement): TooltipResolutionResult {
  return resolveTooltipDecision({
    explicitTooltip: el.getAttribute('data-tooltip'),
    overflowOnly: el.getAttribute('data-tooltip-overflow') === 'true',
    textContent: el.textContent,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    suppressed: el.getAttribute('data-tooltip-suppress') === 'true',
  });
}

/**
 * Unified top-layer tooltip overlay for all `[data-tooltip]` controls and
 * overflow-only `[data-tooltip-overflow="true"]` passive text leaves.
 *
 * - Uses `popover="manual"` (when supported) so tooltips paint in the browser top layer
 *   above dialogs/menus without light-dismissing open `popover="auto"` popovers.
 * - Interactive controls open on pointer hover (cold delay + fast warm handoff across
 *   adjacent toolbar icons) and keyboard `:focus-visible`.
 * - Overflow-only passive text leaves open strictly when visually truncated
 *   (`scrollWidth > clientWidth + 1`), always after cold dwell (never fast warm-handoff
 *   list flicker), and never attach `aria-describedby` (avoiding double screen-reader
 *   announcements of text already present in the DOM).
 * - Hoverable, persistent until leave/blur/action/typing, and `Escape`-dismissible.
 */
export function TooltipLayer() {
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tipEl = tipRef.current;
    if (!tipEl) return;

    const supportsPopover = typeof tipEl.showPopover === 'function';
    let activeTrigger: HTMLElement | null = null;
    let activeMode: 'none' | 'control' | 'overflow' = 'none';
    let pendingTrigger: HTMLElement | null = null;
    let suppressedTrigger: HTMLElement | null = null;
    let showTimer: number | null = null;
    let hideTimer: number | null = null;
    let lastClosedAt = 0;
    let pointerOverTooltip = false;
    let isVisible = false;
    let ownedDescribedBy: HTMLElement | null = null;
    let triggerAttrObserver: MutationObserver | null = null;

    const disconnectTriggerObserver = () => {
      if (triggerAttrObserver) {
        triggerAttrObserver.disconnect();
        triggerAttrObserver = null;
      }
    };

    const clearShowTimer = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
      pendingTrigger = null;
    };

    const clearHideTimer = () => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };

    const detachAriaDescribedBy = () => {
      if (!ownedDescribedBy) return;
      const existing = ownedDescribedBy.getAttribute('aria-describedby') || '';
      const filtered = existing
        .split(/\s+/)
        .filter((token) => token && token !== TOOLTIP_ID)
        .join(' ');
      if (filtered) {
        ownedDescribedBy.setAttribute('aria-describedby', filtered);
      } else {
        ownedDescribedBy.removeAttribute('aria-describedby');
      }
      ownedDescribedBy = null;
    };

    const attachAriaDescribedByIfUseful = (
      trigger: HTMLElement,
      decision: TooltipResolutionResult,
    ) => {
      detachAriaDescribedBy();
      if (!decision.allowAriaDescribedBy) {
        return;
      }
      const accessibleName =
        trigger.getAttribute('aria-label') || trigger.textContent || '';
      if (normalizeTooltipText(accessibleName) === normalizeTooltipText(decision.text)) {
        return;
      }
      const existing = trigger.getAttribute('aria-describedby') || '';
      const tokens = existing.split(/\s+/).filter(Boolean);
      if (!tokens.includes(TOOLTIP_ID)) {
        tokens.push(TOOLTIP_ID);
        trigger.setAttribute('aria-describedby', tokens.join(' '));
        ownedDescribedBy = trigger;
      }
    };

    const positionTooltip = (trigger: HTMLElement) => {
      const rect = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const tipRect = tipEl.getBoundingClientRect();
      const tipW = tipRect.width || 160;
      const tipH = tipRect.height || 28;

      // Prefer below for top-half chrome (TopBar, Playlist header), above for bottom chrome
      const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN_PX;
      const spaceAbove = rect.top - VIEWPORT_MARGIN_PX;
      const preferBelow = rect.top < vh * 0.5;

      let placement: 'bottom' | 'top';
      if (preferBelow) {
        placement = spaceBelow >= tipH + TRIGGER_GAP_PX || spaceBelow >= spaceAbove ? 'bottom' : 'top';
      } else {
        placement = spaceAbove >= tipH + TRIGGER_GAP_PX || spaceAbove >= spaceBelow ? 'top' : 'bottom';
      }

      const rawTop =
        placement === 'bottom'
          ? rect.bottom + TRIGGER_GAP_PX
          : rect.top - tipH - TRIGGER_GAP_PX;
      const top = Math.max(
        VIEWPORT_MARGIN_PX,
        Math.min(rawTop, vh - tipH - VIEWPORT_MARGIN_PX),
      );

      const centerX = rect.left + rect.width / 2;
      const rawLeft = centerX - tipW / 2;
      const left = Math.max(
        VIEWPORT_MARGIN_PX,
        Math.min(rawLeft, vw - tipW - VIEWPORT_MARGIN_PX),
      );

      tipEl.dataset.placement = placement;
      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };

    const hideNow = (recordWarm = true) => {
      clearShowTimer();
      clearHideTimer();
      disconnectTriggerObserver();
      detachAriaDescribedBy();
      // Always clear pointerOverTooltip so Escape/scroll while hovering the tooltip
      // can never strand the next tooltip open permanently (F14).
      pointerOverTooltip = false;
      const prevMode = activeMode;
      activeTrigger = null;
      activeMode = 'none';
      if (!isVisible) return;
      isVisible = false;
      if (recordWarm && prevMode === 'control') {
        lastClosedAt = Date.now();
      } else if (!recordWarm || prevMode === 'overflow') {
        lastClosedAt = 0;
      }
      tipEl.classList.remove('is-visible');
      delete tipEl.dataset.sourceMode;
      if (supportsPopover) {
        try {
          if (tipEl.matches(':popover-open')) {
            tipEl.hidePopover();
          }
        } catch {
          // Ignore if already closed or disconnected
        }
      } else {
        tipEl.hidden = true;
      }
    };

    const showFor = (trigger: HTMLElement) => {
      clearShowTimer();
      clearHideTimer();
      if (
        !trigger.isConnected ||
        document.querySelector('[data-sf-select-listbox][data-open="true"]')
      ) {
        hideNow(false);
        return;
      }
      const decision = evaluateTrigger(trigger);
      if (decision.mode === 'none' || !decision.text) {
        hideNow(false);
        return;
      }

      activeTrigger = trigger;
      activeMode = decision.mode;
      tipEl.textContent = decision.text;
      tipEl.dataset.sourceMode = decision.mode;
      attachAriaDescribedByIfUseful(trigger, decision);

      if (supportsPopover) {
        try {
          // Always re-promote to top of top-layer so tooltip stays above newly opened dialogs
          if (tipEl.matches(':popover-open')) {
            tipEl.hidePopover();
          }
          tipEl.showPopover();
        } catch {
          tipEl.hidden = false;
        }
      } else {
        tipEl.hidden = false;
      }

      positionTooltip(trigger);
      tipEl.classList.add('is-visible');
      isVisible = true;

      disconnectTriggerObserver();
      if (typeof MutationObserver === 'function') {
        triggerAttrObserver = new MutationObserver(() => {
          if (!activeTrigger || !activeTrigger.isConnected) {
            hideNow(false);
            return;
          }
          const updated = evaluateTrigger(activeTrigger);
          if (updated.mode === 'none' || !updated.text) {
            hideNow(false);
          } else if (tipEl.textContent !== updated.text) {
            tipEl.textContent = updated.text;
            positionTooltip(activeTrigger);
          }
        });
        triggerAttrObserver.observe(trigger, {
          attributes: true,
          attributeFilter: ['data-tooltip-suppress', 'data-tooltip'],
        });
      }
    };

    const scheduleShow = (trigger: HTMLElement, immediate = false) => {
      clearHideTimer();
      const decision = evaluateTrigger(trigger);
      if (decision.mode === 'none' || !decision.text) {
        if (isVisible) scheduleHide();
        return;
      }

      if (activeTrigger === trigger && isVisible) {
        if (tipEl.textContent !== decision.text) {
          showFor(trigger);
        }
        return;
      }

      // When moving from an open tooltip onto a cold-dwell overflow trigger (or between
      // two overflow cells), hide the previous tooltip immediately so it never lingers
      // pointing at the wrong element during the 380ms cold wait.
      const wasControlWarm =
        (isVisible && activeMode === 'control') ||
        (lastClosedAt > 0 && Date.now() - lastClosedAt < WARM_WINDOW_MS);

      if (isVisible && activeTrigger !== trigger && !decision.allowWarmHandoff) {
        hideNow(false);
      }

      clearShowTimer();
      const isWarm = decision.allowWarmHandoff && wasControlWarm;
      const delay = immediate ? 0 : isWarm ? SHOW_DELAY_WARM_MS : SHOW_DELAY_COLD_MS;
      pendingTrigger = trigger;
      if (delay === 0) {
        showFor(trigger);
      } else {
        showTimer = window.setTimeout(() => {
          showTimer = null;
          if (pendingTrigger === trigger) {
            showFor(trigger);
          }
        }, delay);
      }
    };

    const scheduleHide = () => {
      clearShowTimer();
      clearHideTimer();
      if (!isVisible) return;
      hideTimer = window.setTimeout(() => {
        hideTimer = null;
        if (!pointerOverTooltip) {
          hideNow(true);
        }
      }, HIDE_DELAY_MS);
    };

    const findTooltipTrigger = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      const el = target.closest<HTMLElement>(TRIGGER_SELECTOR);
      if (!el) return null;
      const decision = evaluateTrigger(el);
      if (decision.mode === 'none') return null;
      return el;
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (
        suppressedTrigger &&
        event.target instanceof Node &&
        !suppressedTrigger.contains(event.target)
      ) {
        suppressedTrigger = null;
      }
      if (document.querySelector('[data-sf-select-listbox][data-open="true"]')) {
        if (isVisible) hideNow(false);
        return;
      }
      if (event.target instanceof Node && tipEl.contains(event.target)) {
        pointerOverTooltip = true;
        clearHideTimer();
        return;
      }
      const trigger = findTooltipTrigger(event.target);
      if (trigger) {
        if (trigger === suppressedTrigger) {
          return;
        }
        scheduleShow(trigger, false);
      } else if (isVisible || pendingTrigger) {
        scheduleHide();
      }
    };

    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const related = event.relatedTarget as Node | null;
      if (
        suppressedTrigger &&
        event.target instanceof Node &&
        suppressedTrigger.contains(event.target) &&
        (!related || !suppressedTrigger.contains(related))
      ) {
        suppressedTrigger = null;
      }
      if (event.target instanceof Node && tipEl.contains(event.target)) {
        if (!related || !tipEl.contains(related)) {
          pointerOverTooltip = false;
          if (!activeTrigger || !related || !activeTrigger.contains(related)) {
            scheduleHide();
          }
        }
        return;
      }
      const fromTrigger =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(TRIGGER_SELECTOR)
          : null;
      if (!fromTrigger) return;
      if (related && (fromTrigger.contains(related) || tipEl.contains(related))) {
        return;
      }
      if (pendingTrigger === fromTrigger || activeTrigger === fromTrigger) {
        scheduleHide();
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      if (document.querySelector('[data-sf-select-listbox][data-open="true"]')) {
        hideNow(false);
        return;
      }
      const trigger = findTooltipTrigger(event.target);
      if (!trigger) {
        if (isVisible) hideNow(false);
        return;
      }
      // Show on genuine keyboard focus-visible; mouse clicks or WebView2 Alt+Tab reactivation
      // must never leave a stray tooltip open.
      if (document.documentElement.dataset.inputModality !== 'keyboard') {
        return;
      }
      suppressedTrigger = null;
      let focusVisible = false;
      try {
        focusVisible = trigger.matches(':focus-visible');
      } catch {
        focusVisible = true;
      }
      if (focusVisible) {
        scheduleShow(trigger, false);
      }
    };

    const onFocusOut = (event: FocusEvent) => {
      const trigger =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(TRIGGER_SELECTOR)
          : null;
      if (trigger && (activeTrigger === trigger || pendingTrigger === trigger)) {
        hideNow(false);
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      suppressedTrigger =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(TRIGGER_SELECTOR)
          : null;
      hideNow(false);
    };

    const onInput = (event: Event) => {
      if (isVisible && activeTrigger && event.target === activeTrigger) {
        hideNow(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isVisible) {
        // Hide the manual tooltip immediately WITHOUT calling stopPropagation() or
        // preventDefault(), so active UI layers (dialogs, auto-popovers, menus, search
        // filters, Lyrics/Queue drawers, selection) unwind on the very first Escape
        // press — even while hovering "Close lyrics view (Esc)".
        tooltipDismissedEvents.add(event);
        hideNow(false);
      }
    };

    const onViewportChange = () => {
      suppressedTrigger = null;
      // Unconditionally call hideNow(false) so pending cold-dwell showTimers are also cancelled.
      hideNow(false);
    };

    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerout', onPointerOut, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('input', onInput, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('blur', onViewportChange);

    return () => {
      hideNow(false);
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerout', onPointerOut, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('blur', onViewportChange);
    };
  }, []);

  return (
    <div
      ref={tipRef}
      id={TOOLTIP_ID}
      className="sf-tooltip"
      role="tooltip"
      data-testid="sf-tooltip"
      {...({ popover: 'manual' } as Record<string, string>)}
    />
  );
}
