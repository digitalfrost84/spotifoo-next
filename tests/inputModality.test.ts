import { describe, expect, it } from 'vitest';
import { shouldActivateKeyboardModality } from '../src/domain/inputModality';

describe('inputModality keyboard focus-ring gate', () => {
  it('never activates keyboard modality on Escape, function shortcuts, or modified chords', () => {
    const blocked: Array<Parameters<typeof shouldActivateKeyboardModality>[0]> = [
      { key: 'Escape' },
      { key: 'Enter' },
      { key: ' ' },
      { key: 'a' },
      { key: 'F1' },
      { key: 'F2' },
      { key: 'F3' },
      { key: 'F4' },
      { key: 'F5' },
      { key: 'F11' },
      { key: 'F12' },
      { key: 'l', ctrlKey: true },
      { key: 'f', ctrlKey: true },
      { key: ',', ctrlKey: true },
      { key: 'Tab', altKey: true },
      { key: 'Tab', metaKey: true },
      { key: 'ArrowLeft', altKey: true },
      { key: 'ArrowDown', ctrlKey: true },
      { key: 'Home', ctrlKey: true },
    ];
    for (const ev of blocked) {
      expect(shouldActivateKeyboardModality(ev), JSON.stringify(ev)).toBe(false);
    }
  });

  it('activates keyboard modality on unmodified navigation keys outside text entry', () => {
    const allowed = [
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
    ];
    for (const key of allowed) {
      expect(shouldActivateKeyboardModality({ key }), key).toBe(true);
    }
  });

  it('keeps pointer modality when editing text with caret keys, while allowing Tab out of inputs', () => {
    for (const key of [
      'ArrowLeft',
      'ArrowRight',
      'ArrowUp',
      'ArrowDown',
      'Home',
      'End',
      'PageUp',
      'PageDown',
    ]) {
      expect(shouldActivateKeyboardModality({ key, inTextEntry: true }), key).toBe(false);
    }
    expect(shouldActivateKeyboardModality({ key: 'Tab', inTextEntry: true })).toBe(true);
    expect(shouldActivateKeyboardModality({ key: 'F6', inTextEntry: true })).toBe(true);
    expect(shouldActivateKeyboardModality({ key: 'F10', inTextEntry: true })).toBe(true);
  });
});
