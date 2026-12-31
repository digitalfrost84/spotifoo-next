import type { Track } from './types';

export interface ParsedLibraryQuery {
  /** Query expression without trailing `SORT [DESCENDING] BY ...` clause (required by `library.query`). */
  filterQuery: string;
  /** Extracted sort pattern if the user wrote an inline `SORT [DESCENDING] BY ...` clause. */
  inlineSort: string;
}

/**
 * Separates an optional foobar2000 trailing `SORT [DESCENDING|ASCENDING] BY <pattern>`
 * clause from the filter query so `library.query` (which forbids inline `SORT BY`)
 * and `playlist.createAutoplaylist` both behave seamlessly.
 */
export function splitSortByClause(rawQuery: string): ParsedLibraryQuery {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { filterQuery: '', inlineSort: '' };
  }

  // Match `SORT [DESCENDING|ASCENDING] BY ...` outside double quotes
  let inQuotes = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (i === 0 || /\s/.test(trimmed[i - 1]!)) {
      const slice = trimmed.slice(i);
      const m = /^SORT(?:\s+(?:DESCENDING|ASCENDING))?\s+BY\s+([\s\S]+)$/i.exec(slice);
      if (m) {
        return {
          filterQuery: trimmed.slice(0, i).trim(),
          inlineSort: (m[1] ?? '').trim(),
        };
      }
    }
  }

  return { filterQuery: trimmed, inlineSort: '' };
}

/**
 * Generates a concise default playlist name from a foobar2000 query string.
 */
export function suggestPlaylistNameFromQuery(rawQuery: string): string {
  const clean = rawQuery.trim().replace(/\s+/g, ' ');
  if (!clean) return 'Neue Autoplaylist';
  const compact = clean
    .replace(/"?\$meta\(\s*([a-z0-9_ ]+?)\s*\)"?/gi, '$1')
    .replace(/%([a-z0-9_ ]+)%/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return compact.length <= 42 ? compact : `${compact.slice(0, 41).trimEnd()}…`;
}

// ── Lightweight foobar2000 query evaluator for browser preview & unit tests ───

function resolveTrackField(track: Track, rawField: string): string | number {
  const unquoted = unquote(rawField);
  const metaMatch = /^\$meta\(\s*([a-z0-9_ ]+?)\s*\)$/i.exec(unquoted);
  const f = (metaMatch ? metaMatch[1]! : unquoted).trim().toLowerCase().replace(/^%|%$/g, '');
  switch (f) {
    case 'rating':
      return track.rating;
    case 'play_count':
    case 'playcount':
      return track.playCount;
    case 'artist':
      return track.artist;
    case 'album artist':
    case 'albumartist':
      return track.albumArtist || track.artist;
    case 'album':
      return track.album;
    case 'title':
      return track.title;
    case 'genre':
      return track.genre;
    case 'date':
    case 'year':
      return track.date;
    case 'codec':
      return track.codec;
    case 'bitrate':
      return track.bitrate;
    case 'tracknumber':
    case 'track':
      return track.trackNumber;
    case 'discnumber':
    case 'disc':
      return track.discNumber;
    case 'length_seconds':
    case 'duration':
      return Math.round(track.duration);
    case 'path':
      return track.path;
    default:
      return '';
  }
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1);
  }
  return t;
}

function splitTopLevelOperator(expr: string, op: 'OR' | 'AND'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let start = 0;
  const opLen = op.length;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      const prevOk = i > 0 && /\s/.test(expr[i - 1]!);
      const nextOk = i + opLen < expr.length && /\s/.test(expr[i + opLen]!);
      if (prevOk && nextOk && expr.slice(i, i + opLen).toUpperCase() === op) {
        parts.push(expr.slice(start, i).trim());
        start = i + opLen;
        i += opLen - 1;
      }
    }
  }
  parts.push(expr.slice(start).trim());
  return parts.filter(Boolean);
}

function stripOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let inQuotes = false;
    let wrapsWhole = true;
    for (let i = 0; i < s.length - 1; i++) {
      const ch = s[i]!;
      if (ch === '"') inQuotes = !inQuotes;
      if (inQuotes) continue;
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (depth === 0) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function evalNode(track: Track, rawExpr: string): boolean {
  const expr = stripOuterParens(rawExpr);
  if (!expr) return true;

  const orParts = splitTopLevelOperator(expr, 'OR');
  if (orParts.length > 1) {
    return orParts.some((part) => evalNode(track, part));
  }

  const andParts = splitTopLevelOperator(expr, 'AND');
  if (andParts.length > 1) {
    return andParts.every((part) => evalNode(track, part));
  }

  if (/^NOT\s+/i.test(expr)) {
    return !evalNode(track, expr.replace(/^NOT\s+/i, ''));
  }

  // `FIELD MISSING` / `FIELD PRESENT`
  const unary = /^("?\$meta\(\s*[a-z0-9_ ]+?\s*\)"?|[%a-z0-9_ ]+?)\s+(MISSING|PRESENT)$/i.exec(expr);
  if (unary) {
    const val = resolveTrackField(track, unary[1]!);
    const present = typeof val === 'number' ? val > 0 : val.trim().length > 0;
    return unary[2]!.toUpperCase() === 'PRESENT' ? present : !present;
  }

  // `FIELD (IS|HAS|EQUAL|GREATER|LESS) VALUE`
  const binary = /^("?\$meta\(\s*[a-z0-9_ ]+?\s*\)"?|[%a-z0-9_ ]+?)\s+(IS|HAS|EQUAL|GREATER|LESS)\s+(.+)$/i.exec(expr);
  if (binary) {
    const fieldVal = resolveTrackField(track, binary[1]!);
    const op = binary[2]!.toUpperCase();
    const targetRaw = unquote(binary[3]!);

    if (op === 'GREATER' || op === 'LESS' || op === 'EQUAL') {
      const leftNum =
        typeof fieldVal === 'number' ? fieldVal : Number.parseFloat(String(fieldVal).replace(/[^\d.-]/g, ''));
      const rightNum = Number.parseFloat(targetRaw);
      if (!Number.isFinite(leftNum) || !Number.isFinite(rightNum)) return false;
      if (op === 'GREATER') return leftNum > rightNum;
      if (op === 'LESS') return leftNum < rightNum;
      return leftNum === rightNum;
    }

    const leftStr = String(fieldVal).toLowerCase();
    const rightStr = targetRaw.toLowerCase();
    if (op === 'IS') return leftStr === rightStr;
    return leftStr.includes(rightStr);
  }

  // Plain text fallback: match across artist / album / title / genre / codec / date
  const needle = unquote(expr).toLowerCase();
  const hay = `${track.artist} ${track.albumArtist} ${track.album} ${track.title} ${track.genre} ${track.date} ${track.codec}`.toLowerCase();
  return hay.includes(needle);
}

/**
 * Evaluates a foobar2000 query syntax subset in memory (for MockBridge preview & unit tests).
 * Live foobar2000 uses the native `library.query` engine.
 */
export function evaluateMockLibraryQuery(
  tracks: readonly Track[],
  rawQuery: string,
): Track[] {
  const { filterQuery } = splitSortByClause(rawQuery);
  if (!filterQuery || filterQuery.toUpperCase() === 'ALL') {
    return [...tracks];
  }
  return tracks.filter((t) => evalNode(t, filterQuery));
}
