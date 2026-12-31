/**
 * Pure domain logic and bounded localStorage persistence for per-track manual
 * synced-lyrics offset alignment (e.g. live/unplugged versions or vinyl rips
 * whose intro length differs from the matched LRC timestamps).
 *
 * Design invariants:
 * - Single signed offset per track (`effectiveTime = rawLineTime + offsetSec`),
 *   quantized to 0.1 s so displayed and applied values match exactly.
 * - Persisted per canonical track key alongside a deterministic fingerprint of
 *   the raw LRC content, so replacing a mismatched `.lrc` automatically expires
 *   the old manual offset instead of double-shifting fixed lyrics.
 * - Bounded LRU (`MAX_PERSISTED_LYRICS_SYNCS = 500`), zero-offset entries are
 *   pruned cleanly so returning to default leaves zero storage footprint.
 * - Multi-level Undo/Redo stack where Reset (`-> 0`) is itself undoable.
 */

export const LYRICS_SYNC_STORAGE_KEY_V1 = 'spotifoo-next:lyrics-sync-v1';
export const MAX_PERSISTED_LYRICS_SYNCS = 500;
export const MAX_MANUAL_LYRICS_OFFSET_SEC = 3600;
export const MAX_LYRICS_SYNC_HISTORY = 32;

const MAX_TRACK_KEY_LEN = 1024;
const HASH_PATTERN = /^[0-9a-f]{16}$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface PersistedLyricsSyncEntry {
  readonly offsetSec: number;
  readonly lyricsHash: string;
}

export interface LyricsSyncHistory {
  readonly current: number;
  readonly undoStack: readonly number[];
  readonly redoStack: readonly number[];
}

export interface LyricsSyncTransitionResult {
  readonly history: LyricsSyncHistory;
  readonly changed: boolean;
  readonly prevOffset: number;
  readonly nextOffset: number;
}

/**
 * Quantizes a manual sync offset to 0.1 s, clamps to `[-MAX_MANUAL_LYRICS_OFFSET_SEC, +MAX_MANUAL_LYRICS_OFFSET_SEC]`,
 * and normalizes `-0` to `+0`.
 */
export function quantizeLyricOffset(offsetSec: number): number {
  if (!Number.isFinite(offsetSec)) return 0;
  const clamped = Math.max(
    -MAX_MANUAL_LYRICS_OFFSET_SEC,
    Math.min(MAX_MANUAL_LYRICS_OFFSET_SEC, offsetSec),
  );
  const rounded = Math.round(clamped * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Computes the manual offset aligning a lyric line (`rawLineTimeSec`) to the
 * captured playback position (`capturedPositionSec`).
 */
export function computeLyricSyncOffset(
  capturedPositionSec: number,
  rawLineTimeSec: number,
): number {
  if (!Number.isFinite(capturedPositionSec) || !Number.isFinite(rawLineTimeSec)) {
    return 0;
  }
  const safePos = Math.max(0, capturedPositionSec);
  const safeLine = Math.max(0, rawLineTimeSec);
  return quantizeLyricOffset(safePos - safeLine);
}

/**
 * Formats a signed sync offset with typographic minus (`−`) and 1 decimal place,
 * e.g. `+19.0 s`, `−4.5 s`, `0.0 s`.
 */
export function formatSignedSyncOffset(offsetSec: number): string {
  const q = quantizeLyricOffset(offsetSec);
  if (q === 0) return '0.0 s';
  const sign = q > 0 ? '+' : '\u2212';
  return `${sign}${Math.abs(q).toFixed(1)} s`;
}

/**
 * Deterministic 64-bit dual-FNV1a hex digest over normalized lyrics text.
 * Used to invalidate a stored manual offset whenever the underlying LRC changes.
 */
export function computeLyricsContentHash(rawLyrics: string): string {
  const normalized = rawLyrics.replace(/\r\n?/g, '\n').trim();
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    h1 ^= code & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code >>> 8) ^ ((code & 0xff) * 31);
    h2 = Math.imul(h2, 0x01000193);
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${hex1}${hex2}`;
}

/**
 * Canonicalizes a lyrics track key for localStorage persistence:
 * trims whitespace, normalizes backslashes to forward slashes, lowercases,
 * preserves `|subsong:N` suffixes, and rejects prototype-pollution keys.
 */
export function normalizeLyricsSyncTrackKey(trackKey: string | null | undefined): string | null {
  if (typeof trackKey !== 'string') return null;
  const trimmed = trackKey.trim();
  if (!trimmed || trimmed.length > MAX_TRACK_KEY_LEN) return null;
  const normalized = trimmed.replace(/\\/g, '/').toLowerCase();
  if (!normalized || FORBIDDEN_KEYS.has(normalized)) return null;
  return normalized;
}

export function createLyricsSyncHistory(initialOffset = 0): LyricsSyncHistory {
  return {
    current: quantizeLyricOffset(initialOffset),
    undoStack: [],
    redoStack: [],
  };
}

export function canUndoLyricsSync(history: LyricsSyncHistory): boolean {
  return history.undoStack.length > 0;
}

export function canRedoLyricsSync(history: LyricsSyncHistory): boolean {
  return history.redoStack.length > 0;
}

export function peekUndoLyricsSyncOffset(history: LyricsSyncHistory): number | null {
  const len = history.undoStack.length;
  return len > 0 ? history.undoStack[len - 1]! : null;
}

export function applyLyricsSyncOffset(
  history: LyricsSyncHistory,
  rawNextOffset: number,
): LyricsSyncTransitionResult {
  const nextOffset = quantizeLyricOffset(rawNextOffset);
  if (nextOffset === history.current) {
    return {
      history,
      changed: false,
      prevOffset: history.current,
      nextOffset: history.current,
    };
  }
  const nextUndo = [...history.undoStack, history.current];
  const boundedUndo =
    nextUndo.length > MAX_LYRICS_SYNC_HISTORY
      ? nextUndo.slice(nextUndo.length - MAX_LYRICS_SYNC_HISTORY)
      : nextUndo;
  return {
    history: {
      current: nextOffset,
      undoStack: boundedUndo,
      redoStack: [],
    },
    changed: true,
    prevOffset: history.current,
    nextOffset,
  };
}

export function resetLyricsSyncOffset(history: LyricsSyncHistory): LyricsSyncTransitionResult {
  return applyLyricsSyncOffset(history, 0);
}

export function undoLyricsSync(history: LyricsSyncHistory): LyricsSyncTransitionResult {
  if (history.undoStack.length === 0) {
    return {
      history,
      changed: false,
      prevOffset: history.current,
      nextOffset: history.current,
    };
  }
  const prevOffset = history.current;
  const restored = history.undoStack[history.undoStack.length - 1]!;
  const nextUndo = history.undoStack.slice(0, -1);
  const nextRedo = [...history.redoStack, prevOffset];
  const boundedRedo =
    nextRedo.length > MAX_LYRICS_SYNC_HISTORY
      ? nextRedo.slice(nextRedo.length - MAX_LYRICS_SYNC_HISTORY)
      : nextRedo;
  return {
    history: {
      current: restored,
      undoStack: nextUndo,
      redoStack: boundedRedo,
    },
    changed: true,
    prevOffset,
    nextOffset: restored,
  };
}

export function redoLyricsSync(history: LyricsSyncHistory): LyricsSyncTransitionResult {
  if (history.redoStack.length === 0) {
    return {
      history,
      changed: false,
      prevOffset: history.current,
      nextOffset: history.current,
    };
  }
  const prevOffset = history.current;
  const restored = history.redoStack[history.redoStack.length - 1]!;
  const nextRedo = history.redoStack.slice(0, -1);
  const nextUndo = [...history.undoStack, prevOffset];
  const boundedUndo =
    nextUndo.length > MAX_LYRICS_SYNC_HISTORY
      ? nextUndo.slice(nextUndo.length - MAX_LYRICS_SYNC_HISTORY)
      : nextUndo;
  return {
    history: {
      current: restored,
      undoStack: boundedUndo,
      redoStack: nextRedo,
    },
    changed: true,
    prevOffset,
    nextOffset: restored,
  };
}

function parseEntry(raw: unknown): PersistedLyricsSyncEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.offsetSec !== 'number' || !Number.isFinite(obj.offsetSec)) return null;
  if (typeof obj.lyricsHash !== 'string' || !HASH_PATTERN.test(obj.lyricsHash)) return null;
  const offsetSec = quantizeLyricOffset(obj.offsetSec);
  if (offsetSec === 0) return null;
  return { offsetSec, lyricsHash: obj.lyricsHash };
}

/**
 * Parses an untrusted v1 localStorage payload into a bounded LRU Map.
 */
export function parsePersistedLyricsSyncs(raw: unknown): Map<string, PersistedLyricsSyncEntry> {
  const out = new Map<string, PersistedLyricsSyncEntry>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const doc = raw as Record<string, unknown>;
  if (
    doc.schemaVersion !== 1 ||
    !doc.entries ||
    typeof doc.entries !== 'object' ||
    Array.isArray(doc.entries)
  ) {
    return out;
  }

  for (const [rawKey, rawEntry] of Object.entries(doc.entries as Record<string, unknown>)) {
    const key = normalizeLyricsSyncTrackKey(rawKey);
    if (!key) continue;
    const entry = parseEntry(rawEntry);
    if (!entry) continue;
    out.delete(key);
    out.set(key, entry);
    while (out.size > MAX_PERSISTED_LYRICS_SYNCS) {
      const oldest = out.keys().next().value;
      if (oldest === undefined) break;
      out.delete(oldest);
    }
  }
  return out;
}

export function loadPersistedLyricsSyncs(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): Map<string, PersistedLyricsSyncEntry> {
  if (!storage) return new Map();
  try {
    const raw = storage.getItem(LYRICS_SYNC_STORAGE_KEY_V1);
    if (!raw) return new Map();
    return parsePersistedLyricsSyncs(JSON.parse(raw));
  } catch {
    return new Map();
  }
}

export function savePersistedLyricsSyncs(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
  entriesByKey: ReadonlyMap<string, PersistedLyricsSyncEntry>,
): boolean {
  if (!storage) return false;
  const valid: Array<[string, PersistedLyricsSyncEntry]> = [];
  for (const [rawKey, rawEntry] of entriesByKey.entries()) {
    const key = normalizeLyricsSyncTrackKey(rawKey);
    if (!key) continue;
    const entry = parseEntry(rawEntry);
    if (!entry) continue;
    valid.push([key, entry]);
  }
  const bounded = valid.slice(-MAX_PERSISTED_LYRICS_SYNCS);
  try {
    if (bounded.length === 0) {
      storage.removeItem(LYRICS_SYNC_STORAGE_KEY_V1);
      return true;
    }
    const entries: Record<string, PersistedLyricsSyncEntry> = {};
    for (const [k, v] of bounded) {
      entries[k] = v;
    }
    storage.setItem(
      LYRICS_SYNC_STORAGE_KEY_V1,
      JSON.stringify({ schemaVersion: 1, entries }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Looks up a stored manual sync offset for `trackKey`, returning `0` whenever
 * absent or when the LRC content fingerprint has changed.
 */
export function lookupPersistedLyricsSyncOffset(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  trackKey: string | null | undefined,
  lyricsHash: string | null | undefined,
): number {
  const key = normalizeLyricsSyncTrackKey(trackKey);
  if (!key || !lyricsHash || !HASH_PATTERN.test(lyricsHash)) return 0;
  const map = loadPersistedLyricsSyncs(storage);
  const entry = map.get(key);
  if (!entry || entry.lyricsHash !== lyricsHash) return 0;
  return entry.offsetSec;
}

/**
 * Atomically updates (or removes when `offsetSec === 0`) a track's persisted
 * manual lyrics sync offset in `localStorage`, refreshing LRU recency.
 */
export function persistLyricsSyncOffset(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined,
  trackKey: string | null | undefined,
  lyricsHash: string | null | undefined,
  offsetSec: number,
): boolean {
  const key = normalizeLyricsSyncTrackKey(trackKey);
  if (!key || !lyricsHash || !HASH_PATTERN.test(lyricsHash)) return false;
  const map = loadPersistedLyricsSyncs(storage);
  const q = quantizeLyricOffset(offsetSec);
  map.delete(key);
  if (q !== 0) {
    map.set(key, { offsetSec: q, lyricsHash });
    while (map.size > MAX_PERSISTED_LYRICS_SYNCS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  return savePersistedLyricsSyncs(storage, map);
}
