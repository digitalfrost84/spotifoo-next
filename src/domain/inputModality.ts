const KEYBOARD_MODALITY_NAV_KEYS = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'F6',
  'F10',
]);

const TEXT_ESCAPE_MODALITY_KEYS = new Set(['Tab', 'F6', 'F10']);

export interface KeyboardModalityKeyEvent {
  readonly key: string;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly inTextEntry?: boolean;
}

/**
 * Single authoritative rule for switching global focus-ring modality from
 * `'pointer'` to `'keyboard'`:
 *
 * - Only genuine unmodified keyboard navigation keys (`Tab`, arrow keys,
 *   `Home`/`End`, `PageUp`/`PageDown`, `F6`/`F10`, optionally with `Shift`)
 *   activate keyboard focus rings.
 * - `Escape`, `Enter`, `Space`, typing characters, function keys `F1`–`F5`/
 *   `F7`–`F9`/`F11`–`F12`, and modified shortcut chords (`Ctrl+…`, `Alt+…`,
 *   `Meta+…`) NEVER activate keyboard focus rings on pointer-clicked buttons.
 * - Caret-movement keys inside a text input (`Arrow*`, `Home`, `End`,
 *   `PageUp`/`PageDown`) edit text rather than moving chrome focus; only
 *   `Tab`/`F6`/`F10` transition out of text entry into keyboard modality.
 */
export function shouldActivateKeyboardModality(event: KeyboardModalityKeyEvent): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  if (!KEYBOARD_MODALITY_NAV_KEYS.has(event.key)) return false;
  if (event.inTextEntry && !TEXT_ESCAPE_MODALITY_KEYS.has(event.key)) return false;
  return true;
}
