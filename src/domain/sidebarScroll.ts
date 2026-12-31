export const SIDEBAR_SCROLL_STORAGE_KEY = 'spotifoo-next:sidebar-scroll-v1';

const MAX_KEY_LENGTH = 128;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface SidebarScrollAnchor {
  /** Exact scrollTop in px at capture time (>= 0). */
  readonly scrollTop: number;
  /** Canonical playlist key (`playlistStorageKey(id, guid)`) of the top visible row, if any. */
  readonly anchorKey: string | null;
  /** Vertical fraction into the anchor row `[0, 0.999]`, for zoom/font-scale stability. */
  readonly offsetRatio: number;
  /** Measured row height in px at capture time (enables zero-drift exact pixel fast-path). */
  readonly capturedRowHeightPx: number;
}

export interface SidebarItemGeometry {
  readonly key: string;
  /** Content-space top coordinate of the item (`itemRect.top - listRect.top + list.scrollTop`). */
  readonly top: number;
  /** Measured outer height of the item in px (> 0). */
  readonly height: number;
}

export const ZERO_SIDEBAR_SCROLL_ANCHOR: SidebarScrollAnchor = Object.freeze({
  scrollTop: 0,
  anchorKey: null,
  offsetRatio: 0,
  capturedRowHeightPx: 0,
});

function asBoundedKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  if (clean.length === 0 || clean.length > MAX_KEY_LENGTH || FORBIDDEN_KEYS.has(clean)) {
    return null;
  }
  return clean.startsWith('id:') ? clean : clean.toUpperCase();
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/**
 * Captures a semantic + pixel anchor for the sidebar playlist list at `scrollTop`.
 * Pure geometry function so it can be unit-tested without a DOM.
 */
export function captureSidebarScrollAnchor(
  scrollTop: number,
  items: readonly SidebarItemGeometry[],
): SidebarScrollAnchor {
  const safeTop = Number.isFinite(scrollTop) && scrollTop > 0 ? Math.round(scrollTop) : 0;
  if (safeTop <= 0 || items.length === 0) {
    return ZERO_SIDEBAR_SCROLL_ANCHOR;
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (!Number.isFinite(item.top) || !Number.isFinite(item.height) || item.height <= 0) {
      continue;
    }
    const bottom = item.top + item.height;
    if (bottom > safeTop) {
      if (safeTop < item.top) {
        // Scroll position sits inside top padding / inter-item gap above the first visible item.
        return {
          scrollTop: safeTop,
          anchorKey: null,
          offsetRatio: 0,
          capturedRowHeightPx: 0,
        };
      }
      const key = asBoundedKey(item.key);
      const offsetRatio = Math.min(0.999, Math.max(0, (safeTop - item.top) / item.height));
      return {
        scrollTop: safeTop,
        anchorKey: key,
        offsetRatio: Math.round(offsetRatio * 1000) / 1000,
        capturedRowHeightPx: Math.round(item.height),
      };
    }
  }

  return {
    scrollTop: safeTop,
    anchorKey: null,
    offsetRatio: 0,
    capturedRowHeightPx: 0,
  };
}

/**
 * Resolves a persisted or saved sidebar scroll anchor against current rendered items.
 * Prefers exact pixel restoration when item geometry is unchanged, re-anchors semantically
 * across zoom/font-scale changes or playlist insertions/deletions, and falls back to
 * clamped `scrollTop` if the anchor playlist was removed.
 */
export function resolveSidebarScrollTarget(
  anchor: SidebarScrollAnchor,
  items: readonly SidebarItemGeometry[],
  maxScroll: number,
): number {
  const safeMax = Number.isFinite(maxScroll) && maxScroll > 0 ? Math.round(maxScroll) : 0;
  if (anchor.scrollTop <= 0 || safeMax <= 0) {
    return 0;
  }

  if (anchor.anchorKey !== null) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.key !== anchor.anchorKey) continue;
      if (!Number.isFinite(item.top) || !Number.isFinite(item.height) || item.height <= 0) {
        break;
      }
      const semanticTop = Math.round(item.top + anchor.offsetRatio * item.height);
      const exactSameGeometry =
        anchor.capturedRowHeightPx > 0 &&
        Math.abs(item.height - anchor.capturedRowHeightPx) <= 1 &&
        Math.abs(semanticTop - anchor.scrollTop) <= 1;
      const desired = exactSameGeometry ? anchor.scrollTop : semanticTop;
      return Math.max(0, Math.min(safeMax, Math.round(desired)));
    }
  }

  return Math.max(0, Math.min(safeMax, Math.round(anchor.scrollTop)));
}

/**
 * Computes the minimal `scrollTop` that makes `targetKey` fully visible inside
 * the sidebar list viewport, preserving display inertia when the item is already
 * fully visible.
 *
 * Returns `null` when `targetKey` is not rendered (e.g. hidden by an active filter)
 * or viewport geometry is unhydrated (`viewportHeight <= 0`).
 */
export function resolveSidebarRevealScrollTop(
  currentScrollTop: number,
  viewportHeight: number,
  items: readonly SidebarItemGeometry[],
  targetKey: string,
  maxScroll: number,
  marginPx = 4,
): number | null {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return null;
  const safeMax = Number.isFinite(maxScroll) && maxScroll > 0 ? Math.round(maxScroll) : 0;
  const safeCurrent =
    Number.isFinite(currentScrollTop) && currentScrollTop > 0
      ? Math.min(safeMax, Math.round(currentScrollTop))
      : 0;

  const item = items.find((entry) => entry.key === targetKey);
  if (!item || !Number.isFinite(item.top) || !Number.isFinite(item.height) || item.height <= 0) {
    return null;
  }

  const itemTop = item.top;
  const itemBottom = item.top + item.height;
  const viewTop = safeCurrent;
  const viewBottom = safeCurrent + viewportHeight;

  // Display inertia: already fully visible -> do not scroll.
  if (itemTop >= viewTop && itemBottom <= viewBottom) {
    return safeCurrent;
  }

  const safeMargin = Math.max(
    0,
    Math.min(marginPx, Math.floor((viewportHeight - item.height) / 2)),
  );

  // Item taller than viewport or above viewport top -> align top edge.
  if (item.height >= viewportHeight || itemTop < viewTop) {
    return Math.max(0, Math.min(safeMax, Math.round(itemTop - safeMargin)));
  }

  // Item below viewport bottom -> align bottom edge.
  return Math.max(0, Math.min(safeMax, Math.round(itemBottom - viewportHeight + safeMargin)));
}

/**
 * Validates and normalizes an untrusted persisted sidebar scroll payload.
 * Returns `null` when absent or malformed.
 */
export function parsePersistedSidebarScroll(raw: unknown): SidebarScrollAnchor | null {
  if (typeof raw === 'number') {
    const px = asNonNegativeInt(raw);
    return px !== null
      ? { scrollTop: px, anchorKey: null, offsetRatio: 0, capturedRowHeightPx: 0 }
      : null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) return null;

  const scrollTop = asNonNegativeInt(obj.scrollTop);
  if (scrollTop === null) return null;
  if (scrollTop <= 0) return ZERO_SIDEBAR_SCROLL_ANCHOR;

  const anchorKey = asBoundedKey(obj.anchorKey);
  const rawRatio =
    typeof obj.offsetRatio === 'number' && Number.isFinite(obj.offsetRatio)
      ? Math.min(0.999, Math.max(0, obj.offsetRatio))
      : 0;
  const capturedRowHeightPx = asNonNegativeInt(obj.capturedRowHeightPx) ?? 0;

  return {
    scrollTop,
    anchorKey,
    offsetRatio: anchorKey ? Math.round(rawRatio * 1000) / 1000 : 0,
    capturedRowHeightPx: anchorKey ? capturedRowHeightPx : 0,
  };
}

function serializePersistedSidebarScroll(anchor: SidebarScrollAnchor): string {
  const normalized = parsePersistedSidebarScroll(anchor) ?? ZERO_SIDEBAR_SCROLL_ANCHOR;
  return JSON.stringify({
    schemaVersion: 1,
    scrollTop: normalized.scrollTop,
    anchorKey: normalized.anchorKey,
    offsetRatio: normalized.offsetRatio,
    capturedRowHeightPx: normalized.capturedRowHeightPx,
  });
}

export function loadPersistedSidebarScroll(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): SidebarScrollAnchor | null {
  if (!storage) return null;
  try {
    const text = storage.getItem(SIDEBAR_SCROLL_STORAGE_KEY);
    if (!text) return null;
    return parsePersistedSidebarScroll(JSON.parse(text));
  } catch {
    return null;
  }
}

export function savePersistedSidebarScroll(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  anchor: SidebarScrollAnchor,
  lastSerialized?: string | null,
): string | null {
  if (!storage) return null;
  const serialized = serializePersistedSidebarScroll(anchor);
  if (lastSerialized !== undefined && lastSerialized === serialized) {
    return serialized;
  }
  try {
    storage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, serialized);
    return serialized;
  } catch {
    return null;
  }
}
