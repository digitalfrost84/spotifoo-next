import { describe, expect, it } from 'vitest';
import {
  SELECT_CLASSIC_SCROLLBAR_RESERVE_PX,
  SELECT_TRIGGER_GAP_PX,
  SELECT_VIEWPORT_MARGIN_PX,
  computeSelectPopupPlacement,
  findNextSelectTypeAheadIndex,
} from '../src/domain/selectPlacement';
import { isNativeActionTarget } from '../src/domain/shortcuts';

describe('computeSelectPopupPlacement', () => {
  it('places listbox below trigger with scrollable=false when all options fit naturally', () => {
    const pos = computeSelectPopupPlacement(
      1366,
      860,
      { left: 728, top: 94, width: 204, height: 28 },
      220,
      192,
    );
    expect(pos.placement).toBe('bottom');
    expect(pos.scrollable).toBe(false);
    expect(pos.top).toBe(94 + 28 + SELECT_TRIGGER_GAP_PX);
    expect(pos.left).toBe(728);
    expect(pos.width).toBe(220);
    expect(pos.maxHeight).toBe(192);
  });

  it('aligns wider listbox right edge to enclosing dialog content edge without overlapping dialog scrollbar', () => {
    const pos = computeSelectPopupPlacement(
      1366,
      860,
      { left: 729, top: 94, width: 204, height: 28 },
      238,
      178,
      933, // right padding edge of .sf-dialog-body (729 + 204 = 933)
    );
    expect(pos.scrollable).toBe(false);
    expect(pos.width).toBe(238);
    expect(pos.left + pos.width).toBe(933);
    expect(pos.left).toBe(695);
  });

  it('flips listbox upward when trigger sits near bottom of viewport', () => {
    const pos = computeSelectPopupPlacement(
      960,
      600,
      { left: 520, top: 530, width: 210, height: 30 },
      210,
      200,
    );
    expect(pos.placement).toBe('top');
    expect(pos.scrollable).toBe(false);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(530 - SELECT_TRIGGER_GAP_PX);
    expect(pos.top).toBeGreaterThanOrEqual(SELECT_VIEWPORT_MARGIN_PX);
  });

  it('sets scrollable=true, caps maxHeight, and reserves classic scrollbar width when options exceed viewport', () => {
    const pos = computeSelectPopupPlacement(
      640,
      520,
      { left: 300, top: 120, width: 180, height: 32 },
      220,
      900,
    );
    expect(pos.scrollable).toBe(true);
    expect(pos.width).toBe(220 + SELECT_CLASSIC_SCROLLBAR_RESERVE_PX);
    expect(pos.left).toBeGreaterThanOrEqual(SELECT_VIEWPORT_MARGIN_PX);
    expect(pos.left + pos.width).toBeLessThanOrEqual(640 - SELECT_VIEWPORT_MARGIN_PX);
    expect(pos.top).toBeGreaterThanOrEqual(SELECT_VIEWPORT_MARGIN_PX);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(520 - SELECT_VIEWPORT_MARGIN_PX);
  });
});

describe('findNextSelectTypeAheadIndex & ARIA combobox target classification', () => {
  const labels = [
    'Automatic (System · English)',
    'English (English)',
    'Deutsch (German)',
    'Español (Spanish)',
    'Русский (Russian)',
    '简体中文 (Simplified Chinese)',
  ];

  it('cycles repeated single-letter presses and matches multi-char prefixes', () => {
    const firstE = findNextSelectTypeAheadIndex(labels, 0, 'e', true);
    expect(firstE).toBe(1); // English
    const secondE = findNextSelectTypeAheadIndex(labels, firstE, 'e', true);
    expect(secondE).toBe(3); // Español
    expect(findNextSelectTypeAheadIndex(labels, 0, 'es', false)).toBe(3);
    expect(findNextSelectTypeAheadIndex(labels, 0, 'ру', true)).toBe(4);
    expect(findNextSelectTypeAheadIndex(labels, 0, '简', true)).toBe(5);
    expect(findNextSelectTypeAheadIndex(labels, 0, 'zzz', true)).toBe(-1);
  });

  it('classifies ARIA combobox as native action target while keeping playlist listbox free for Space play/pause', () => {
    expect(
      isNativeActionTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'role' ? 'combobox' : null),
      }),
    ).toBe(true);
    expect(
      isNativeActionTarget({
        tagName: 'DIV',
        getAttribute: (name: string) => (name === 'role' ? 'listbox' : null),
      }),
    ).toBe(false);
  });
});
