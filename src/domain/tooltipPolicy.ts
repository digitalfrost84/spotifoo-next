/**
 * Unified tooltip taxonomy and drift-prevention rules for SpotiFoo Next.
 *
 * Single Renderer Invariant:
 * Raw HTML `title` attributes are globally forbidden on ALL rendered DOM elements
 * (buttons, spans, divs, inputs, separators) so tooltips always render through the
 * unified top-layer `#sf-tooltip` overlay (`popover="manual"`), are Escape-dismissible
 * (WCAG 2.1 SC 1.4.13), and never collide with native OS tooltips.
 *
 * Interactive controls declare one of three categories via `data-tooltip-kind`:
 * - `icon-control`: Icon-only or compact symbol control. MUST provide a non-empty tooltip.
 * - `labeled-extra`: Text-labeled control whose tooltip adds genuinely non-redundant
 *   information (keyboard shortcut, disabled reason, or non-obvious action/metadata).
 *   MUST NOT repeat its visible label or inline `<kbd>` hint.
 * - `labeled-plain`: Self-explanatory text-labeled control (dialog actions, enabled menu
 *   items with inline `<kbd>`, ambient list items, density radios, font cards).
 *   MUST NOT carry a tooltip.
 *
 * Passive single-line ellipsized data leaves (track titles, artists, album names,
 * playlist names, library search cells) opt into overflow-only reveal via
 * `overflowTooltipProps()` (`data-tooltip-overflow="true"`). `TooltipLayer` displays
 * `#sf-tooltip` IF AND ONLY IF the element is genuinely visually truncated
 * (`scrollWidth > clientWidth + OVERFLOW_TOLERANCE_PX`), always after cold dwell
 * (no warm-handoff flicker while scanning lists), and without attaching
 * `aria-describedby` (preventing duplicate screen-reader announcements).
 */

export type TooltipControlKind = 'icon-control' | 'labeled-extra' | 'labeled-plain';

/**
 * Pixel tolerance for fractional DPI rounding (125%/150% Windows scaling) when
 * deciding whether single-line `text-overflow: ellipsis` text is truly truncated.
 * `scrollWidth > clientWidth + 1` avoids false positives on +/-1px subpixel rounding
 * when text fits without ellipsis.
 */
export const OVERFLOW_TOLERANCE_PX = 1;

export interface TooltipButtonAttributes {
  'data-tooltip-kind': TooltipControlKind;
  'data-tooltip'?: string;
}

export interface OverflowTooltipAttributes {
  'data-tooltip-overflow': 'true';
}

export interface TooltipValidationInput {
  kind: string | null | undefined;
  visibleLabel: string;
  tooltip: string | null | undefined;
  nativeTitle: string | null | undefined;
  ariaLabel?: string | null | undefined;
}

export interface TooltipValidationResult {
  ok: boolean;
  reason?: string;
}

export type TooltipTriggerMode = 'none' | 'control' | 'overflow';

export interface TooltipResolutionInput {
  explicitTooltip: string | null | undefined;
  overflowOnly: boolean;
  textContent: string | null | undefined;
  scrollWidth: number;
  clientWidth: number;
  /** When true, the trigger currently owns an active overlay (HUD/menu/popover) and suppresses tooltips. */
  suppressed?: boolean;
}

export interface TooltipResolutionResult {
  mode: TooltipTriggerMode;
  text: string;
  allowWarmHandoff: boolean;
  allowAriaDescribedBy: boolean;
}

/**
 * Returns true strictly when single-line ellipsized text overflows its container
 * beyond fractional-DPI rounding noise (`OVERFLOW_TOLERANCE_PX`).
 */
export function isVisuallyTruncated(scrollWidth: number, clientWidth: number): boolean {
  if (!Number.isFinite(scrollWidth) || !Number.isFinite(clientWidth) || clientWidth <= 0) {
    return false;
  }
  return scrollWidth > clientWidth + OVERFLOW_TOLERANCE_PX;
}

/**
 * Normalize label/tooltip text for redundancy comparison (trim, collapse whitespace,
 * lowercase, strip trailing ellipsis/punctuation).
 */
export function normalizeTooltipText(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[.…:!?]+$/g, '')
    .trim();
}

/**
 * Returns true if `tooltip` merely duplicates `visibleLabel` without adding extra info.
 */
export function isRedundantTooltip(
  visibleLabel: string,
  tooltip: string | null | undefined,
): boolean {
  const normLabel = normalizeTooltipText(visibleLabel);
  const normTip = normalizeTooltipText(tooltip);
  if (!normLabel || !normTip) return false;
  return normLabel === normTip;
}

/**
 * Build canonical `data-tooltip-*` attributes for an interactive control.
 *
 * Overloads enforce at compile time that:
 * - `'icon-control'` and `'labeled-extra'` require a tooltip string (or `undefined` only
 *   when conditionally suppressed on a dynamic `labeled-extra` control).
 * - `'labeled-plain'` takes no tooltip argument.
 */
export function tooltipProps(kind: 'labeled-plain'): TooltipButtonAttributes;
export function tooltipProps(kind: 'icon-control', text: string): TooltipButtonAttributes;
export function tooltipProps(
  kind: 'labeled-extra',
  text: string | undefined,
): TooltipButtonAttributes;
export function tooltipProps(
  kind: TooltipControlKind,
  text?: string,
): TooltipButtonAttributes {
  if (kind === 'labeled-plain') {
    return { 'data-tooltip-kind': 'labeled-plain' };
  }
  const trimmed = text?.trim();
  return trimmed
    ? { 'data-tooltip-kind': kind, 'data-tooltip': trimmed }
    : { 'data-tooltip-kind': kind };
}

/**
 * Build canonical overflow-only tooltip attribute for passive single-line ellipsized
 * text leaves (track titles, artists, album names, playlist names, library search cells).
 * Never emits a tooltip unless `isVisuallyTruncated(scrollWidth, clientWidth)` is true.
 */
export function overflowTooltipProps(): OverflowTooltipAttributes {
  return { 'data-tooltip-overflow': 'true' };
}

/**
 * Pure runtime resolution rule used by `TooltipLayer`.
 */
export function resolveTooltipDecision(input: TooltipResolutionInput): TooltipResolutionResult {
  if (input.suppressed) {
    return {
      mode: 'none',
      text: '',
      allowWarmHandoff: false,
      allowAriaDescribedBy: false,
    };
  }
  const explicit = (input.explicitTooltip ?? '').trim();
  if (explicit) {
    return {
      mode: 'control',
      text: explicit,
      allowWarmHandoff: true,
      allowAriaDescribedBy: true,
    };
  }
  if (input.overflowOnly && isVisuallyTruncated(input.scrollWidth, input.clientWidth)) {
    const text = (input.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text) {
      return {
        mode: 'overflow',
        text,
        allowWarmHandoff: false,
        allowAriaDescribedBy: false,
      };
    }
  }
  return {
    mode: 'none',
    text: '',
    allowWarmHandoff: false,
    allowAriaDescribedBy: false,
  };
}

export function isTooltipControlKind(value: string | null | undefined): value is TooltipControlKind {
  return value === 'icon-control' || value === 'labeled-extra' || value === 'labeled-plain';
}

/**
 * Validate a rendered `<button>` against the tooltip policy.
 * Used by both unit tests and live Playwright DOM audits.
 */
export function validateControlTooltip(input: TooltipValidationInput): TooltipValidationResult {
  const nativeTitle = (input.nativeTitle ?? '').trim();
  if (nativeTitle.length > 0) {
    return {
      ok: false,
      reason: `Raw HTML title="${nativeTitle}" is forbidden; use tooltipProps() or overflowTooltipProps()`,
    };
  }

  if (!isTooltipControlKind(input.kind)) {
    return {
      ok: false,
      reason: `Missing or invalid data-tooltip-kind="${input.kind ?? ''}"`,
    };
  }

  const label = input.visibleLabel.replace(/\s+/g, ' ').trim();
  const tooltip = (input.tooltip ?? '').trim();
  const ariaLabel = (input.ariaLabel ?? '').trim();

  if (input.kind === 'icon-control') {
    if (!tooltip) {
      return { ok: false, reason: 'icon-control button is missing data-tooltip' };
    }
    if (!label && !ariaLabel) {
      return { ok: false, reason: 'icon-control button without visible text is missing aria-label' };
    }
    return { ok: true };
  }

  if (input.kind === 'labeled-extra') {
    if (!label) {
      return {
        ok: false,
        reason: 'labeled-extra button has no visible text (should be icon-control)',
      };
    }
    if (!tooltip) {
      return { ok: false, reason: 'labeled-extra button is missing data-tooltip' };
    }
    if (isRedundantTooltip(label, tooltip)) {
      return {
        ok: false,
        reason: `labeled-extra tooltip "${tooltip}" redundantly repeats visible label "${label}"`,
      };
    }
    return { ok: true };
  }

  // labeled-plain
  if (!label) {
    return {
      ok: false,
      reason: 'labeled-plain button has no visible text (icon-only buttons must be icon-control)',
    };
  }
  if (tooltip) {
    return {
      ok: false,
      reason: `labeled-plain button must not carry data-tooltip="${tooltip}"`,
    };
  }
  return { ok: true };
}
