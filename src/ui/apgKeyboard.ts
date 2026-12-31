/**
 * W3C ARIA Authoring Practices Guide (APG) keyboard navigation helpers for
 * composite widgets: radiogroup (roving tabindex + arrow selection), toolbar
 * (roving tabindex + arrow movement across aria-disabled items), and menu.
 */

function isButtonEnabled(el: HTMLButtonElement): boolean {
  return !el.disabled && el.getAttribute('aria-disabled') !== 'true';
}

/**
 * Handles ArrowLeft/ArrowRight/ArrowUp/ArrowDown/Home/End inside a `role="radiogroup"`.
 * Moves focus to the next/previous enabled `[role="radio"]` (wrapping around) and
 * activates it immediately per W3C APG Radio Group pattern.
 */
export function handleRadiogroupKeyDown(event: KeyboardEvent): void {
  const key = event.key;
  if (
    key !== 'ArrowRight' &&
    key !== 'ArrowDown' &&
    key !== 'ArrowLeft' &&
    key !== 'ArrowUp' &&
    key !== 'Home' &&
    key !== 'End'
  ) {
    return;
  }

  const group = event.currentTarget as HTMLElement | null;
  if (!group) return;

  const radios = Array.from(
    group.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ).filter(isButtonEnabled);
  if (radios.length === 0) return;

  const active = document.activeElement as HTMLButtonElement | null;
  const currentIdx = active ? radios.indexOf(active) : -1;
  if (currentIdx < 0) return;

  let nextIdx = currentIdx;
  if (key === 'ArrowRight' || key === 'ArrowDown') {
    nextIdx = (currentIdx + 1) % radios.length;
  } else if (key === 'ArrowLeft' || key === 'ArrowUp') {
    nextIdx = (currentIdx - 1 + radios.length) % radios.length;
  } else if (key === 'Home') {
    nextIdx = 0;
  } else if (key === 'End') {
    nextIdx = radios.length - 1;
  }

  event.preventDefault();
  event.stopPropagation();

  const nextEl = radios[nextIdx];
  if (!nextEl) return;
  nextEl.focus();
  if (nextEl.getAttribute('aria-checked') !== 'true') {
    nextEl.click();
  }
}

/**
 * Handles ArrowDown/ArrowUp/Home/End/Escape/Tab inside a `role="menu"`.
 * When `includeAriaDisabled` is true, `aria-disabled="true"` items remain
 * arrow-focusable so keyboard users can discover state-dependent actions.
 */
export function handleMenuKeyDown(
  event: KeyboardEvent,
  onClose: (restoreFocus: boolean) => void,
  options?: { includeAriaDisabled?: boolean },
): void {
  const key = event.key;
  if (key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    onClose(true);
    return;
  }
  if (key === 'Tab') {
    onClose(false);
    return;
  }
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') {
    return;
  }

  const menu = event.currentTarget as HTMLElement | null;
  if (!menu) return;

  const includeAriaDisabled = Boolean(options?.includeAriaDisabled);
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
  ).filter((btn) => (includeAriaDisabled ? !btn.disabled : isButtonEnabled(btn)));
  if (items.length === 0) return;

  const active = document.activeElement as HTMLButtonElement | null;
  const currentIdx = active ? items.indexOf(active) : -1;

  let nextIdx = 0;
  if (key === 'ArrowDown') {
    nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
  } else if (key === 'ArrowUp') {
    nextIdx = currentIdx < 0 ? items.length - 1 : (currentIdx - 1 + items.length) % items.length;
  } else if (key === 'Home') {
    nextIdx = 0;
  } else if (key === 'End') {
    nextIdx = items.length - 1;
  }

  event.preventDefault();
  event.stopPropagation();
  items[nextIdx]?.focus();
}
