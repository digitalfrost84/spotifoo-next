import { ZERO_ANCHOR, createPixelAnchor, type ViewportAnchor } from './viewPosition';

export const VIEW_POSITION_STORAGE_KEY_V2 = 'spotifoo-next:playlist-scroll-v2';
export const MAX_PERSISTED_PLAYLISTS = 200;

const MAX_KEY_LENGTH = 128;
const MAX_PATH_LENGTH = 1024;
const MAX_GROUP_LENGTH = 512;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Canonical persistent identity key for a playlist.
 *
 * Uses the host-assigned playlist GUID (uppercased) when available so scroll
 * positions survive playlist creation, deletion, and reordering across restarts;
 * falls back to `id:<playlistIndex>` when no GUID is reported.
 */
export function playlistStorageKey(playlistId: number, guid?: string | null): string {
  if (typeof guid === 'string') {
    const clean = guid.trim();
    if (clean.length > 0 && clean.length <= MAX_KEY_LENGTH && !FORBIDDEN_KEYS.has(clean)) {
      return clean.toUpperCase();
    }
  }
  const safeId = Number.isInteger(playlistId) && playlistId >= 0 ? playlistId : 0;
  return `id:${safeId}`;
}

function asBoundedString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > maxLen) return null;
  return value;
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/**
 * Validates and normalizes an untrusted persisted anchor entry.
 * Returns `null` for malformed, zero-scroll/unanchored, or hostile entries.
 */
function parsePersistedAnchor(raw: unknown): ViewportAnchor | null {
  if (typeof raw === 'number') {
    const px = asNonNegativeInt(raw);
    return px !== null && px > 0 ? createPixelAnchor(px) : null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const obj = raw as Record<string, unknown>;
  const scrollTop = asNonNegativeInt(obj.scrollTop);
  if (scrollTop === null) return null;

  const rowKind = obj.rowKind === 'track' || obj.rowKind === 'group' ? obj.rowKind : null;
  if (scrollTop === 0 && rowKind === null) return null;

  if (rowKind === null) {
    return createPixelAnchor(scrollTop);
  }

  const trackId = rowKind === 'track' ? asBoundedString(obj.trackId, MAX_PATH_LENGTH) : null;
  const playlistIndex = asNonNegativeInt(obj.playlistIndex);
  const groupKey = asBoundedString(obj.groupKey, MAX_GROUP_LENGTH);
  const groupSig = asBoundedString(obj.groupSig, MAX_GROUP_LENGTH);
  const firstTrackPath = asBoundedString(obj.firstTrackPath, MAX_PATH_LENGTH);

  const rawRatio =
    typeof obj.offsetRatio === 'number' && Number.isFinite(obj.offsetRatio)
      ? Math.min(0.999, Math.max(0, obj.offsetRatio))
      : 0;
  const offsetPx = asNonNegativeInt(obj.offsetPx) ?? 0;
  const viewportOffsetPx = asNonNegativeInt(obj.viewportOffsetPx) ?? 0;
  const capturedRowHeightPx = asNonNegativeInt(obj.capturedRowHeightPx) ?? 0;

  // If semantic identifiers are all missing for a declared rowKind, degrade cleanly to pixel anchor
  if (
    rowKind === 'track' &&
    trackId === null &&
    groupKey === null &&
    groupSig === null
  ) {
    return scrollTop > 0 ? createPixelAnchor(scrollTop) : null;
  }
  if (
    rowKind === 'group' &&
    groupKey === null &&
    groupSig === null &&
    firstTrackPath === null &&
    playlistIndex === null
  ) {
    return scrollTop > 0 ? createPixelAnchor(scrollTop) : null;
  }

  return {
    ...ZERO_ANCHOR,
    scrollTop,
    rowKind,
    trackId,
    playlistIndex,
    groupKey,
    groupSig,
    firstTrackPath,
    offsetRatio: rawRatio,
    offsetPx,
    viewportOffsetPx,
    capturedRowHeightPx,
  };
}

/**
 * Parses persisted v2 semantic anchors into a bounded LRU-ordered Map
 * (at most `MAX_PERSISTED_PLAYLISTS` entries).
 */
export function parsePersistedViewPositions(rawV2: unknown): Map<string, ViewportAnchor> {
  const out = new Map<string, ViewportAnchor>();

  const insertBounded = (key: string, anchor: ViewportAnchor) => {
    if (key.length === 0 || key.length > MAX_KEY_LENGTH || FORBIDDEN_KEYS.has(key)) return;
    out.delete(key);
    out.set(key, anchor);
    while (out.size > MAX_PERSISTED_PLAYLISTS) {
      const oldest = out.keys().next().value;
      if (oldest === undefined) break;
      out.delete(oldest);
    }
  };

  if (rawV2 && typeof rawV2 === 'object' && !Array.isArray(rawV2)) {
    const doc = rawV2 as Record<string, unknown>;
    const entriesObj =
      doc.schemaVersion === 2 &&
      doc.entries &&
      typeof doc.entries === 'object' &&
      !Array.isArray(doc.entries)
        ? (doc.entries as Record<string, unknown>)
        : null;

    if (entriesObj) {
      for (const [rawKey, rawAnchor] of Object.entries(entriesObj)) {
        const cleanKey = rawKey.trim();
        if (!cleanKey || cleanKey.length > MAX_KEY_LENGTH || FORBIDDEN_KEYS.has(cleanKey)) {
          continue;
        }
        const normalizedKey = cleanKey.startsWith('id:') ? cleanKey : cleanKey.toUpperCase();
        const anchor = parsePersistedAnchor(rawAnchor);
        if (anchor) {
          insertBounded(normalizedKey, anchor);
        }
      }
    }
  }

  return out;
}

/**
 * Serializes baseline anchors to a compact, bounded v2 JSON payload string.
 * Omits zero-top unanchored entries so returning to the top frees its slot cleanly.
 */
function serializePersistedViewPositions(
  anchorsByKey: ReadonlyMap<string, ViewportAnchor>,
): string {
  const entries: Record<string, ViewportAnchor> = {};
  const valid: Array<[string, ViewportAnchor]> = [];

  for (const [key, anchor] of anchorsByKey.entries()) {
    if (!key || key.length > MAX_KEY_LENGTH || FORBIDDEN_KEYS.has(key)) continue;
    const normalized = parsePersistedAnchor(anchor);
    if (!normalized) continue;
    // Omit top-of-playlist entries (scrollTop === 0) so restarting at top requires zero storage
    if (normalized.scrollTop <= 0) continue;
    valid.push([key, normalized]);
  }

  // Steady State: retain at most the 200 most recently touched playlists
  const bounded = valid.slice(-MAX_PERSISTED_PLAYLISTS);
  for (const [key, anchor] of bounded) {
    entries[key] = anchor;
  }

  return JSON.stringify({
    schemaVersion: 2,
    entries,
  });
}

export function loadPersistedViewPositions(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): Map<string, ViewportAnchor> {
  if (!storage) return new Map();
  let rawV2: unknown = null;

  try {
    const textV2 = storage.getItem(VIEW_POSITION_STORAGE_KEY_V2);
    if (textV2) rawV2 = JSON.parse(textV2);
  } catch {
    rawV2 = null;
  }

  return parsePersistedViewPositions(rawV2);
}

/**
 * Atomically writes the bounded v2 view-position record to `localStorage`.
 * Returns the serialized payload written (or `null` if skipped/failed) so callers
 * can avoid redundant identical writes.
 */
export function savePersistedViewPositions(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  anchorsByKey: ReadonlyMap<string, ViewportAnchor>,
  lastSerialized?: string | null,
): string | null {
  if (!storage) return null;
  const serialized = serializePersistedViewPositions(anchorsByKey);
  if (lastSerialized !== undefined && lastSerialized === serialized) {
    return serialized;
  }
  try {
    storage.setItem(VIEW_POSITION_STORAGE_KEY_V2, serialized);
    return serialized;
  } catch {
    // Storage quota or private-mode failure: keep in-memory state functional
    return null;
  }
}
