/**
 * Pure, linear-time LRC parser and O(log N) active-line lookup for synced lyrics.
 *
 * Designed to handle untrusted tags and sidecar files safely:
 * - Bounded input caps (max chars and max lines) prevent UI freezes on malformed files.
 * - Single-pass character scanning avoids catastrophic regex backtracking.
 * - Supports standard `[mm:ss]`, `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss:xx]` tags,
 *   multiple timestamps per line, `[offset:±ms]` metadata, and strips inline
 *   enhanced-LRC word timestamps (`<mm:ss.xx>`) cleanly for line-level display.
 */

export interface SyncedLyricLine {
  /** Timestamp in seconds (>= 0), sorted ascending across the array. */
  readonly timeSec: number;
  /** Display text for this line (empty string marks an instrumental pause/break). */
  readonly text: string;
}

export interface ParsedLyrics {
  readonly synced: boolean;
  readonly lines: readonly SyncedLyricLine[];
  readonly plainText: string;
}

export const MAX_LYRICS_CHARS = 512_000;
export const MAX_LYRICS_LINES = 10_000;
const MAX_OFFSET_MS = 30_000;

/**
 * Default sync tolerance (seconds). Kept at `0` so lines activate at their
 * exact LRC timestamp when driven by sub-second `PlaybackClock` readings.
 */
const LYRICS_SYNC_TOLERANCE_SEC = 0;

const METADATA_TAG_KEYS = new Set([
  'ar',
  'ti',
  'al',
  'au',
  'lr',
  'length',
  'by',
  're',
  'tool',
  've',
  'offset',
]);

/**
 * Parse a single LRC timestamp body (inside `[...]`), e.g. `01:23.45`, `01:23.456`,
 * `01:23`, `01:23:45`. Returns seconds or `null` if not a valid timestamp.
 */
function parseTimestampBody(body: string): number | null {
  const len = body.length;
  if (len < 4 || len > 16) return null;

  let i = 0;
  let minDigits = 0;
  let minutes = 0;
  while (i < len) {
    const code = body.charCodeAt(i);
    if (code < 48 || code > 57) break;
    minutes = minutes * 10 + (code - 48);
    minDigits++;
    i++;
    if (minDigits > 4) return null;
  }
  if (minDigits === 0 || i >= len || body.charCodeAt(i) !== 58 /* ':' */) {
    return null;
  }
  i++; // skip ':'

  let secDigits = 0;
  let seconds = 0;
  while (i < len) {
    const code = body.charCodeAt(i);
    if (code < 48 || code > 57) break;
    seconds = seconds * 10 + (code - 48);
    secDigits++;
    i++;
    if (secDigits > 2) return null;
  }
  if (secDigits === 0 || seconds >= 60) return null;

  let frac = 0;
  if (i < len) {
    const sep = body.charCodeAt(i);
    if (sep !== 46 /* '.' */ && sep !== 58 /* ':' */) return null;
    i++;
    let fracDigits = 0;
    let fracVal = 0;
    let scale = 1;
    while (i < len) {
      const code = body.charCodeAt(i);
      if (code < 48 || code > 57) return null;
      if (fracDigits < 3) {
        fracVal = fracVal * 10 + (code - 48);
        scale *= 10;
      }
      fracDigits++;
      i++;
      if (fracDigits > 6) return null;
    }
    if (fracDigits === 0) return null;
    frac = fracVal / scale;
  }

  return minutes * 60 + seconds + frac;
}

/**
 * Strip inline enhanced-LRC word timestamps like `<00:32.45>` in a single linear pass.
 */
function stripInlineWordTimestamps(text: string): string {
  if (!text.includes('<')) return text;
  let out = '';
  let i = 0;
  const len = text.length;
  while (i < len) {
    if (text.charCodeAt(i) === 60 /* '<' */) {
      const close = text.indexOf('>', i + 1);
      if (close !== -1 && close - i <= 18) {
        const inner = text.slice(i + 1, close);
        if (parseTimestampBody(inner) !== null) {
          i = close + 1;
          continue;
        }
      }
    }
    out += text[i];
    i++;
  }
  return out;
}

/**
 * Parse raw lyrics text into either synced LRC lines or plain text.
 * Never throws; invalid or empty inputs degrade cleanly to unsynced plain text.
 */
export function parseLyrics(raw: string): ParsedLyrics {
  const bounded = raw.length > MAX_LYRICS_CHARS ? raw.slice(0, MAX_LYRICS_CHARS) : raw;
  const normalized = bounded.replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const lineLimit = Math.min(rawLines.length, MAX_LYRICS_LINES);

  let offsetMs = 0;
  const timed: Array<{ timeSec: number; text: string; order: number }> = [];
  let order = 0;

  for (let idx = 0; idx < lineLimit; idx++) {
    const line = rawLines[idx] ?? '';
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Scan leading `[...]` tags in a single linear pass.
    let pos = 0;
    const timestamps: number[] = [];
    let isOnlyMetadata = false;

    while (pos < trimmed.length && trimmed.charCodeAt(pos) === 91 /* '[' */) {
      const close = trimmed.indexOf(']', pos + 1);
      if (close === -1) break;
      const inside = trimmed.slice(pos + 1, close).trim();
      const ts = parseTimestampBody(inside);
      if (ts !== null) {
        timestamps.push(ts);
        pos = close + 1;
        while (pos < trimmed.length && trimmed.charCodeAt(pos) === 32) pos++;
        continue;
      }

      // Check for `[offset:±ms]` or other LRC metadata headers like `[ar:Artist]`.
      const colonIdx = inside.indexOf(':');
      if (colonIdx > 0 && timestamps.length === 0) {
        const key = inside.slice(0, colonIdx).trim().toLowerCase();
        if (METADATA_TAG_KEYS.has(key)) {
          if (key === 'offset') {
            const val = Number.parseInt(inside.slice(colonIdx + 1).trim(), 10);
            if (Number.isFinite(val)) {
              offsetMs = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, val));
            }
          }
          isOnlyMetadata = close === trimmed.length - 1;
          pos = close + 1;
          break;
        }
      }
      break;
    }

    if (timestamps.length === 0) {
      // Non-timestamped line: ignore pure metadata headers when synced lines exist.
      if (isOnlyMetadata) continue;
      continue;
    }

    const bodyText = stripInlineWordTimestamps(trimmed.slice(pos)).trim();
    for (const ts of timestamps) {
      timed.push({ timeSec: ts, text: bodyText, order: order++ });
    }
  }

  const hasSpokenLine = timed.some((entry) => entry.text.length > 0);
  if (!hasSpokenLine) {
    return {
      synced: false,
      lines: [],
      plainText: normalized.trim(),
    };
  }

  // Per LRC specification, positive `[offset:+ms]` shifts lyrics earlier (subtracted from timestamp).
  const offsetSec = offsetMs / 1000;
  const shifted = timed.map((entry) => ({
    timeSec: Math.max(0, entry.timeSec - offsetSec),
    text: entry.text,
    order: entry.order,
  }));

  shifted.sort((a, b) => (a.timeSec !== b.timeSec ? a.timeSec - b.timeSec : a.order - b.order));

  const lines: SyncedLyricLine[] = shifted.map(({ timeSec, text }) => ({ timeSec, text }));
  return {
    synced: true,
    lines,
    plainText: normalized.trim(),
  };
}

/**
 * Computes the effective playback timestamp (seconds) of a synced lyric line
 * after applying a manual per-track sync `offsetSec`, clamped to `[0, maxDurationSec]`.
 */
export function resolveEffectiveLyricTimeSec(
  rawTimeSec: number,
  offsetSec = 0,
  maxDurationSec?: number,
): number {
  const safeRaw = Number.isFinite(rawTimeSec) && rawTimeSec > 0 ? rawTimeSec : 0;
  const safeOffset = Number.isFinite(offsetSec) ? offsetSec : 0;
  const shifted = Math.max(0, safeRaw + safeOffset);
  if (
    typeof maxDurationSec === 'number' &&
    Number.isFinite(maxDurationSec) &&
    maxDurationSec > 0
  ) {
    return Math.min(maxDurationSec, shifted);
  }
  return shifted;
}

/**
 * O(log N) binary search for the active lyric line at `positionSec`, optionally
 * shifted by a manual per-track sync `offsetSec` (positive delays lyrics later,
 * matching live intros; negative advances lyrics earlier).
 * Returns the index of the last line with `timeSec + offsetSec <= positionSec + toleranceSec`,
 * or `-1` when playback is before the first shifted line or `lines` is empty.
 */
export function findActiveLyricIndex(
  lines: readonly SyncedLyricLine[],
  positionSec: number,
  toleranceSec = LYRICS_SYNC_TOLERANCE_SEC,
  offsetSec = 0,
): number {
  const n = lines.length;
  if (n === 0 || !Number.isFinite(positionSec)) return -1;

  const safeOffset = Number.isFinite(offsetSec) ? offsetSec : 0;
  const target = Math.max(0, positionSec) - safeOffset + Math.max(0, toleranceSec);
  if (target < 0 || lines[0]!.timeSec > target) return -1;

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lines[mid]!.timeSec <= target) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}
