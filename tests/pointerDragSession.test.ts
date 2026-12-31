import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPointerDragSession } from '../src/ui/pointerDragSession';

class MiniClassList {
  private readonly classes = new Set<string>();
  add(c: string): void {
    this.classes.add(c);
  }
  remove(c: string): void {
    this.classes.delete(c);
  }
  contains(c: string): boolean {
    return this.classes.has(c);
  }
}

function makePointerEvent(
  type: string,
  init: { pointerId: number; buttons?: number; clientX?: number },
): PointerEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId });
  Object.defineProperty(ev, 'buttons', { value: init.buttons ?? 1 });
  Object.defineProperty(ev, 'clientX', { value: init.clientX ?? 0 });
  return ev;
}

describe('startPointerDragSession unified drag lifecycle (F3/F18)', () => {
  let winTarget: EventTarget;
  let docTarget: EventTarget & { hidden: boolean; documentElement: { classList: MiniClassList } };
  let origWindow: unknown;
  let origDocument: unknown;

  beforeEach(() => {
    origWindow = (globalThis as Record<string, unknown>).window;
    origDocument = (globalThis as Record<string, unknown>).document;
    winTarget = new EventTarget();
    docTarget = Object.assign(new EventTarget(), {
      hidden: false,
      documentElement: { classList: new MiniClassList() },
    });
    (globalThis as Record<string, unknown>).window = winTarget;
    (globalThis as Record<string, unknown>).document = docTarget;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).window = origWindow;
    (globalThis as Record<string, unknown>).document = origDocument;
  });

  it('filters secondary pointers, cleans up root class on window.blur, and ignores post-teardown events', () => {
    const onMove = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const onFinally = vi.fn();

    const session = startPointerDragSession({
      pointerId: 7,
      rootClass: 'sf-is-reordering',
      activateRootClassImmediately: true,
      onMove,
      onCommit,
      onCancel,
      onFinally,
    });

    expect(docTarget.documentElement.classList.contains('sf-is-reordering')).toBe(true);

    // Secondary pointer events are ignored completely
    winTarget.dispatchEvent(makePointerEvent('pointermove', { pointerId: 99, buttons: 1, clientX: 50 }));
    winTarget.dispatchEvent(makePointerEvent('pointerup', { pointerId: 99, buttons: 0 }));
    expect(onMove).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(session.isActive()).toBe(true);

    // Primary pointer moves cleanly
    winTarget.dispatchEvent(makePointerEvent('pointermove', { pointerId: 7, buttons: 1, clientX: 80 }));
    expect(onMove).toHaveBeenCalledTimes(1);

    // Window blur cancels drag and strips :root class immediately
    winTarget.dispatchEvent(new Event('blur'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onFinally).toHaveBeenCalledTimes(1);
    expect(session.isActive()).toBe(false);
    expect(docTarget.documentElement.classList.contains('sf-is-reordering')).toBe(false);

    // Subsequent events after teardown are strict no-ops
    winTarget.dispatchEvent(makePointerEvent('pointerup', { pointerId: 7, buttons: 0 }));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('auto-cancels when pointermove arrives with e.buttons === 0 (missed pointerup outside WebView2)', () => {
    const onMove = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    const session = startPointerDragSession({
      pointerId: 3,
      rootClass: 'sf-is-resizing-col',
      activateRootClassImmediately: true,
      onButtonsReleased: 'cancel',
      onMove,
      onCommit,
      onCancel,
    });

    winTarget.dispatchEvent(makePointerEvent('pointermove', { pointerId: 3, buttons: 0, clientX: 120 }));
    expect(onMove).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(session.isActive()).toBe(false);
    expect(docTarget.documentElement.classList.contains('sf-is-resizing-col')).toBe(false);
  });

  it('cancels on capture-phase Escape and document visibilitychange(hidden) idempotently', () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();

    const session = startPointerDragSession({
      pointerId: 1,
      rootClass: 'sf-is-reordering',
      activateRootClassImmediately: false,
      onMove: () => {},
      onCommit,
      onCancel,
    });
    session.activateRootClass();
    expect(docTarget.documentElement.classList.contains('sf-is-reordering')).toBe(true);

    const esc = new Event('keydown', { cancelable: true }) as KeyboardEvent;
    Object.defineProperty(esc, 'key', { value: 'Escape' });
    winTarget.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(docTarget.documentElement.classList.contains('sf-is-reordering')).toBe(false);

    // Calling cancel() again is a safe no-op
    session.cancel();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Hidden visibility cancels cleanly too
    const onVisCancel = vi.fn();
    startPointerDragSession({
      pointerId: 2,
      rootClass: 'sf-is-resizing-col',
      activateRootClassImmediately: true,
      onMove: () => {},
      onCommit: () => {},
      onCancel: onVisCancel,
    });
    docTarget.hidden = true;
    docTarget.dispatchEvent(new Event('visibilitychange'));
    expect(onVisCancel).toHaveBeenCalledTimes(1);
    expect(docTarget.documentElement.classList.contains('sf-is-resizing-col')).toBe(false);
  });
});
