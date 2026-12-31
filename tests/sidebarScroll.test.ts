import { describe, expect, it } from 'vitest';
import {
  captureSidebarScrollAnchor,
  loadPersistedSidebarScroll,
  parsePersistedSidebarScroll,
  resolveSidebarRevealScrollTop,
  resolveSidebarScrollTarget,
  savePersistedSidebarScroll,
  SIDEBAR_SCROLL_STORAGE_KEY,
  ZERO_SIDEBAR_SCROLL_ANCHOR,
  type SidebarItemGeometry,
} from '../src/domain/sidebarScroll';

function makeItems(count: number, rowHeight = 32, gap = 2, padTop = 6): SidebarItemGeometry[] {
  const out: SidebarItemGeometry[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      key: `{00000000-0000-0000-0000-${String(i).padStart(12, '0')}}`,
      top: padTop + i * (rowHeight + gap),
      height: rowHeight,
    });
  }
  return out;
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    raw: map,
  };
}

describe('sidebarScroll (domain + storage invariants)', () => {
  it('captures and resolves exact pixel scroll when geometry is unchanged', () => {
    const items = makeItems(40);
    const anchor = captureSidebarScrollAnchor(358, items);
    expect(anchor.scrollTop).toBe(358);
    expect(anchor.anchorKey).toBe(items[10]!.key);
    expect(anchor.capturedRowHeightPx).toBe(32);

    const restored = resolveSidebarScrollTarget(anchor, items, 900);
    expect(restored).toBe(358);
  });

  it('re-anchors semantically to the same playlist when playlists are inserted above or zoom scales rows', () => {
    const baseItems = makeItems(40, 32, 2, 6);
    const targetItem = baseItems[12]!;
    // Scrolled halfway into item #12
    const scrollTop = Math.round(targetItem.top + 16);
    const anchor = captureSidebarScrollAnchor(scrollTop, baseItems);
    expect(anchor.anchorKey).toBe(targetItem.key);

    // Insert 3 new playlists at the top -> item #12 shifts down by 3 * 34 = 102 px
    const shifted = [
      { key: '{NEW-A}', top: 6, height: 32 },
      { key: '{NEW-B}', top: 40, height: 32 },
      { key: '{NEW-C}', top: 74, height: 32 },
      ...baseItems.map((it) => ({ ...it, top: it.top + 102 })),
    ];
    expect(resolveSidebarScrollTarget(anchor, shifted, 1200)).toBe(scrollTop + 102);

    // Zoomed 150%: row height 48, gap 3, padTop 9
    const zoomed = makeItems(40, 48, 3, 9);
    const zoomedItem = zoomed[12]!;
    const expectedZoomed = Math.round(zoomedItem.top + anchor.offsetRatio * zoomedItem.height);
    expect(resolveSidebarScrollTarget(anchor, zoomed, 1800)).toBe(expectedZoomed);
  });

  it('falls back cleanly to clamped scrollTop when the anchor playlist was removed', () => {
    const items = makeItems(30);
    const anchor = captureSidebarScrollAnchor(420, items);
    const withoutAnchor = items.filter((it) => it.key !== anchor.anchorKey);
    expect(resolveSidebarScrollTarget(anchor, withoutAnchor, 600)).toBe(420);
    expect(resolveSidebarScrollTarget(anchor, withoutAnchor, 250)).toBe(250);
  });

  it('persists and loads round-trip via storage, including explicit return to top (0)', () => {
    const storage = createMemoryStorage();
    expect(loadPersistedSidebarScroll(storage)).toBeNull();

    const items = makeItems(40);
    const deep = captureSidebarScrollAnchor(412, items);
    const snap1 = savePersistedSidebarScroll(storage, deep);
    expect(snap1).toBeTruthy();
    expect(storage.raw.has(SIDEBAR_SCROLL_STORAGE_KEY)).toBe(true);
    expect(loadPersistedSidebarScroll(storage)).toEqual(deep);

    // Returning to top persists 0 explicitly so reload restores 0 instead of stale deep scroll
    const snap2 = savePersistedSidebarScroll(storage, ZERO_SIDEBAR_SCROLL_ANCHOR, snap1);
    expect(snap2).not.toBe(snap1);
    expect(loadPersistedSidebarScroll(storage)).toEqual(ZERO_SIDEBAR_SCROLL_ANCHOR);
  });

  it('rejects malformed, hostile, or unknown-schema persisted payloads', () => {
    expect(parsePersistedSidebarScroll(null)).toBeNull();
    expect(parsePersistedSidebarScroll('bad')).toBeNull();
    expect(parsePersistedSidebarScroll({ schemaVersion: 99, scrollTop: 200 })).toBeNull();
    expect(parsePersistedSidebarScroll({ schemaVersion: 1, scrollTop: -10 })).toBeNull();

    const hostile = parsePersistedSidebarScroll({
      schemaVersion: 1,
      scrollTop: 180,
      anchorKey: '__proto__',
      offsetRatio: 5,
    });
    expect(hostile).toEqual({
      scrollTop: 180,
      anchorKey: null,
      offsetRatio: 0,
      capturedRowHeightPx: 0,
    });
  });

  it('reveals off-screen active playlists minimally without jumping already-visible items', () => {
    const items = makeItems(40, 32, 2, 6);
    const viewportHeight = 200;
    const totalHeight = items[items.length - 1]!.top + items[items.length - 1]!.height + 6;
    const maxScroll = totalHeight - viewportHeight;

    // Newly created playlist at the bottom while scrolled at top (0) -> scrolls down to reveal it
    const last = items[items.length - 1]!;
    const revealedBottom = resolveSidebarRevealScrollTop(0, viewportHeight, items, last.key, maxScroll);
    expect(revealedBottom).not.toBeNull();
    expect(revealedBottom!).toBeGreaterThan(0);
    expect(last.top).toBeGreaterThanOrEqual(revealedBottom!);
    expect(last.top + last.height).toBeLessThanOrEqual(revealedBottom! + viewportHeight);

    // Already-visible item inside current viewport -> display inertia (zero jump)
    const visibleItem = items[2]!;
    expect(resolveSidebarRevealScrollTop(0, viewportHeight, items, visibleItem.key, maxScroll)).toBe(0);

    // Switching back to item #0 while scrolled at bottom -> scrolls up to top
    const first = items[0]!;
    const revealedTop = resolveSidebarRevealScrollTop(maxScroll, viewportHeight, items, first.key, maxScroll);
    expect(revealedTop).not.toBeNull();
    expect(first.top).toBeGreaterThanOrEqual(revealedTop!);
    expect(first.top + first.height).toBeLessThanOrEqual(revealedTop! + viewportHeight);

    // Missing / filtered-out key or unhydrated viewport -> returns null safely
    expect(resolveSidebarRevealScrollTop(0, viewportHeight, items, '{MISSING}', maxScroll)).toBeNull();
    expect(resolveSidebarRevealScrollTop(0, 0, items, last.key, maxScroll)).toBeNull();
  });
});
