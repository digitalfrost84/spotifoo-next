import type { PlaylistSummary, Track } from './types';

export type SearchField = 'any' | 'artist' | 'album' | 'title' | 'year' | 'genre' | 'codec';

export interface SearchTerm {
  field: SearchField;
  /** Normalized lowercase value. */
  value: string;
  negated: boolean;
  /** Optional inclusive year range when `field === 'year'` and value matches `YYYY-YYYY`. */
  yearRange?: readonly [number, number];
}

export interface SearchQuery {
  terms: SearchTerm[];
}

const FIELD_ALIASES: Record<string, SearchField> = {
  artist: 'artist',
  album: 'album',
  title: 'title',
  year: 'year',
  date: 'year',
  genre: 'genre',
  codec: 'codec',
};

const YEAR_RANGE_RE = /^(\d{4})-(\d{4})$/;
const FOUR_DIGIT_YEAR_RE = /\b(\d{4})\b/;

function readQuotedSegment(input: string, start: number): { text: string; nextIndex: number } {
  // Assumes input[start] === '"'
  let i = start + 1;
  let out = '';
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '\\' && i + 1 < input.length && (input[i + 1] === '"' || input[i + 1] === '\\')) {
      out += input[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === '"') {
      return { text: out, nextIndex: i + 1 };
    }
    out += ch;
    i++;
  }
  // Gracefully accept unclosed trailing quote while user is typing
  return { text: out, nextIndex: i };
}

function readBareSegment(input: string, start: number): { text: string; nextIndex: number } {
  let i = start;
  while (i < input.length && !/\s/.test(input[i]!)) {
    i++;
  }
  return { text: input.slice(start, i), nextIndex: i };
}

function parseYearRange(value: string): readonly [number, number] | undefined {
  const m = YEAR_RANGE_RE.exec(value);
  if (!m) return undefined;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined;
  return a <= b ? [a, b] : [b, a];
}

/**
 * Pure power-user search query parser.
 *
 * Supports:
 *  - Plain text terms (ANDed, case-insensitive)
 *  - Field filters: `artist:`, `album:`, `title:`, `year:` (plus `genre:`, `codec:`)
 *  - Quoted phrases: `"massive attack"`, `artist:"boards of canada"`
 *  - Negation prefix: `-live`, `-artist:davis`, `-"kind of blue"`, `-year:1998`
 *  - Optional year ranges: `year:1970-1980`
 */
export function parseSearchQuery(raw: string): SearchQuery {
  const terms: SearchTerm[] = [];
  const len = raw.length;
  let i = 0;

  while (i < len) {
    // Skip whitespace
    while (i < len && /\s/.test(raw[i]!)) i++;
    if (i >= len) break;

    let negated = false;
    if (raw[i] === '-') {
      // Only treat leading '-' as negation if followed by a non-whitespace token
      if (i + 1 < len && !/\s/.test(raw[i + 1]!)) {
        negated = true;
        i++;
      } else {
        i++;
        continue;
      }
    }

    if (i >= len) break;

    // Case 1: Quoted plain phrase (e.g. "massive attack" or -"kind of blue")
    if (raw[i] === '"') {
      const { text, nextIndex } = readQuotedSegment(raw, i);
      i = nextIndex;
      const normalized = text.trim().toLowerCase();
      if (normalized.length > 0) {
        terms.push({
          field: 'any',
          value: normalized,
          negated,
        });
      }
      continue;
    }

    // Check if this token begins with a known field prefix (`field:`)
    let colonPos = -1;
    for (let j = i; j < len; j++) {
      const ch = raw[j]!;
      if (/\s/.test(ch) || ch === '"') break;
      if (ch === ':') {
        colonPos = j;
        break;
      }
    }

    const maybeFieldKey =
      colonPos > i ? raw.slice(i, colonPos).toLowerCase() : '';
    const resolvedField = maybeFieldKey ? FIELD_ALIASES[maybeFieldKey] : undefined;

    if (resolvedField !== undefined) {
      i = colonPos + 1;
      if (i >= len || /\s/.test(raw[i]!)) {
        // User is still typing `artist:` with no value yet -> ignore incomplete filter
        continue;
      }

      let value = '';
      if (raw[i] === '"') {
        const seg = readQuotedSegment(raw, i);
        value = seg.text;
        i = seg.nextIndex;
      } else {
        const seg = readBareSegment(raw, i);
        value = seg.text;
        i = seg.nextIndex;
      }

      const normalized = value.trim().toLowerCase();
      if (normalized.length > 0) {
        const yearRange = resolvedField === 'year' ? parseYearRange(normalized) : undefined;
        terms.push({
          field: resolvedField,
          value: normalized,
          negated,
          yearRange,
        });
      }
      continue;
    }

    // Case 3: Plain bare token (may include internal hyphens like `trip-hop`)
    const seg = readBareSegment(raw, i);
    i = seg.nextIndex;
    const normalized = seg.text.trim().toLowerCase();
    if (normalized.length > 0) {
      terms.push({
        field: 'any',
        value: normalized,
        negated,
      });
    }
  }

  return { terms };
}

function matchSingleTerm(track: Track, term: SearchTerm): boolean {
  switch (term.field) {
    case 'artist':
      return (
        track.artist.toLowerCase().includes(term.value) ||
        track.albumArtist.toLowerCase().includes(term.value)
      );
    case 'album':
      return track.album.toLowerCase().includes(term.value);
    case 'title':
      return track.title.toLowerCase().includes(term.value);
    case 'genre':
      return track.genre.toLowerCase().includes(term.value);
    case 'codec':
      return track.codec.toLowerCase().includes(term.value);
    case 'year': {
      const dateStr = track.date.toLowerCase();
      const origStr = (track.originalDate ?? '').toLowerCase();
      if (term.yearRange) {
        const [minY, maxY] = term.yearRange;
        const mDate = FOUR_DIGIT_YEAR_RE.exec(dateStr);
        if (mDate) {
          const y = Number(mDate[1]);
          if (y >= minY && y <= maxY) return true;
        }
        const mOrig = FOUR_DIGIT_YEAR_RE.exec(origStr);
        if (mOrig) {
          const y = Number(mOrig[1]);
          if (y >= minY && y <= maxY) return true;
        }
        return false;
      }
      return dateStr.includes(term.value) || origStr.includes(term.value);
    }
    case 'any': {
      const needle = term.value;
      return (
        track.title.toLowerCase().includes(needle) ||
        track.artist.toLowerCase().includes(needle) ||
        track.albumArtist.toLowerCase().includes(needle) ||
        track.album.toLowerCase().includes(needle) ||
        track.genre.toLowerCase().includes(needle) ||
        track.date.toLowerCase().includes(needle) ||
        (track.originalDate !== undefined && track.originalDate.toLowerCase().includes(needle)) ||
        track.codec.toLowerCase().includes(needle) ||
        (track.label !== undefined && track.label.toLowerCase().includes(needle)) ||
        (track.catalogNumber !== undefined && track.catalogNumber.toLowerCase().includes(needle)) ||
        (track.media !== undefined && track.media.toLowerCase().includes(needle))
      );
    }
  }
}

export function matchesSearchQuery(track: Track, query: SearchQuery): boolean {
  for (let i = 0; i < query.terms.length; i++) {
    const term = query.terms[i]!;
    const hit = matchSingleTerm(track, term);
    if (term.negated ? hit : !hit) {
      return false;
    }
  }
  return true;
}

export function hasActiveSearchFilter(rawQuery: string): boolean {
  return parseSearchQuery(rawQuery).terms.length > 0;
}

interface TrackSearchIndex {
  any?: string[];
  artist?: string[];
  album?: string[];
  title?: string[];
  genre?: string[];
  codec?: string[];
  yearDate?: string[];
  yearOrig?: string[];
  yearDateNum?: Int16Array;
  yearOrigNum?: Int16Array;
  lastQuery?: {
    terms: readonly SearchTerm[];
    indices: Int32Array;
  };
}

const trackSearchIndexCache = new WeakMap<readonly Track[], TrackSearchIndex>();

function getTrackSearchIndex(tracks: readonly Track[]): TrackSearchIndex {
  let idx = trackSearchIndexCache.get(tracks);
  if (!idx) {
    idx = {};
    trackSearchIndexCache.set(tracks, idx);
  }
  return idx;
}

function ensureAnyHaystack(tracks: readonly Track[], idx: TrackSearchIndex): string[] {
  if (idx.any) return idx.any;
  const len = tracks.length;
  const arr = new Array<string>(len);
  let prevArtist = '';
  let prevAlbumArtist = '';
  let prevAlbum = '';
  let prevGenre = '';
  let prevDate = '';
  let prevCodec = '';
  let prevOrig: string | undefined;
  let prevLabel: string | undefined;
  let prevCat: string | undefined;
  let prevMedia: string | undefined;
  let prevTailLower = '';
  let hasPrev = false;

  for (let i = 0; i < len; i++) {
    const t = tracks[i]!;
    if (
      !hasPrev ||
      t.artist !== prevArtist ||
      t.albumArtist !== prevAlbumArtist ||
      t.album !== prevAlbum ||
      t.genre !== prevGenre ||
      t.date !== prevDate ||
      t.codec !== prevCodec ||
      t.originalDate !== prevOrig ||
      t.label !== prevLabel ||
      t.catalogNumber !== prevCat ||
      t.media !== prevMedia
    ) {
      prevArtist = t.artist;
      prevAlbumArtist = t.albumArtist;
      prevAlbum = t.album;
      prevGenre = t.genre;
      prevDate = t.date;
      prevCodec = t.codec;
      prevOrig = t.originalDate;
      prevLabel = t.label;
      prevCat = t.catalogNumber;
      prevMedia = t.media;
      let tail =
        '\x1f' +
        prevArtist +
        '\x1f' +
        prevAlbumArtist +
        '\x1f' +
        prevAlbum +
        '\x1f' +
        prevGenre +
        '\x1f' +
        prevDate +
        '\x1f' +
        prevCodec;
      if (prevOrig) tail += '\x1f' + prevOrig;
      if (prevLabel) tail += '\x1f' + prevLabel;
      if (prevCat) tail += '\x1f' + prevCat;
      if (prevMedia) tail += '\x1f' + prevMedia;
      prevTailLower = tail.toLowerCase();
      hasPrev = true;
    }
    arr[i] = t.title.toLowerCase() + prevTailLower;
  }
  idx.any = arr;
  return arr;
}

function ensureArtistHaystack(tracks: readonly Track[], idx: TrackSearchIndex): string[] {
  if (idx.artist) return idx.artist;
  const len = tracks.length;
  const arr = new Array<string>(len);
  for (let i = 0; i < len; i++) {
    const t = tracks[i]!;
    arr[i] = (t.artist + '\x1f' + t.albumArtist).toLowerCase();
  }
  idx.artist = arr;
  return arr;
}

function ensureSimpleFieldHaystack(
  tracks: readonly Track[],
  idx: TrackSearchIndex,
  field: 'album' | 'title' | 'genre' | 'codec',
): string[] {
  const existing = idx[field];
  if (existing) return existing;
  const len = tracks.length;
  const arr = new Array<string>(len);
  for (let i = 0; i < len; i++) {
    arr[i] = tracks[i]![field].toLowerCase();
  }
  idx[field] = arr;
  return arr;
}

function ensureYearStrings(
  tracks: readonly Track[],
  idx: TrackSearchIndex,
): { date: string[]; orig: string[] } {
  if (idx.yearDate && idx.yearOrig) {
    return { date: idx.yearDate, orig: idx.yearOrig };
  }
  const len = tracks.length;
  const date = new Array<string>(len);
  const orig = new Array<string>(len);
  for (let i = 0; i < len; i++) {
    const t = tracks[i]!;
    date[i] = t.date.toLowerCase();
    orig[i] = t.originalDate ? t.originalDate.toLowerCase() : '';
  }
  idx.yearDate = date;
  idx.yearOrig = orig;
  return { date, orig };
}

function extractFourDigitYearFast(raw: string): number {
  const len = raw.length;
  if (len === 4) {
    const c0 = raw.charCodeAt(0) - 48;
    const c1 = raw.charCodeAt(1) - 48;
    const c2 = raw.charCodeAt(2) - 48;
    const c3 = raw.charCodeAt(3) - 48;
    if (
      c0 >= 0 && c0 <= 9 &&
      c1 >= 0 && c1 <= 9 &&
      c2 >= 0 && c2 <= 9 &&
      c3 >= 0 && c3 <= 9
    ) {
      return c0 * 1000 + c1 * 100 + c2 * 10 + c3;
    }
  }
  if (len < 4) return 0;
  const m = FOUR_DIGIT_YEAR_RE.exec(raw);
  return m ? Number(m[1]) : 0;
}

function ensureYearNumbers(
  tracks: readonly Track[],
  idx: TrackSearchIndex,
): { dateNum: Int16Array; origNum: Int16Array } {
  if (idx.yearDateNum && idx.yearOrigNum) {
    return { dateNum: idx.yearDateNum, origNum: idx.yearOrigNum };
  }
  const len = tracks.length;
  const dateNum = new Int16Array(len);
  const origNum = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const t = tracks[i]!;
    dateNum[i] = extractFourDigitYearFast(t.date);
    if (t.originalDate) {
      origNum[i] = extractFourDigitYearFast(t.originalDate);
    }
  }
  idx.yearDateNum = dateNum;
  idx.yearOrigNum = origNum;
  return { dateNum, origNum };
}

type PreparedMatcher = (trackPos: number) => boolean;

function prepareTermMatcher(
  tracks: readonly Track[],
  idx: TrackSearchIndex,
  term: SearchTerm,
): PreparedMatcher {
  const needle = term.value;
  switch (term.field) {
    case 'any': {
      const hay = ensureAnyHaystack(tracks, idx);
      return term.negated
        ? (pos) => !hay[pos]!.includes(needle)
        : (pos) => hay[pos]!.includes(needle);
    }
    case 'artist': {
      const hay = ensureArtistHaystack(tracks, idx);
      return term.negated
        ? (pos) => !hay[pos]!.includes(needle)
        : (pos) => hay[pos]!.includes(needle);
    }
    case 'album':
    case 'title':
    case 'genre':
    case 'codec': {
      const hay = ensureSimpleFieldHaystack(tracks, idx, term.field);
      return term.negated
        ? (pos) => !hay[pos]!.includes(needle)
        : (pos) => hay[pos]!.includes(needle);
    }
    case 'year': {
      if (term.yearRange) {
        const [minY, maxY] = term.yearRange;
        const { dateNum, origNum } = ensureYearNumbers(tracks, idx);
        return term.negated
          ? (pos) => {
              const d = dateNum[pos]!;
              if (d >= minY && d <= maxY) return false;
              const o = origNum[pos]!;
              return !(o >= minY && o <= maxY);
            }
          : (pos) => {
              const d = dateNum[pos]!;
              if (d >= minY && d <= maxY) return true;
              const o = origNum[pos]!;
              return o >= minY && o <= maxY;
            };
      }
      const { date, orig } = ensureYearStrings(tracks, idx);
      return term.negated
        ? (pos) => !date[pos]!.includes(needle) && !orig[pos]!.includes(needle)
        : (pos) => date[pos]!.includes(needle) || orig[pos]!.includes(needle);
    }
  }
}

function isQueryNarrowingOf(
  prevTerms: readonly SearchTerm[],
  nextTerms: readonly SearchTerm[],
): boolean {
  if (prevTerms.length === 0 || nextTerms.length < prevTerms.length) return false;
  for (let i = 0; i < prevTerms.length; i++) {
    const pt = prevTerms[i]!;
    let covered = false;
    for (let j = 0; j < nextTerms.length; j++) {
      const nt = nextTerms[j]!;
      if (pt.field !== nt.field || pt.negated !== nt.negated) continue;
      if (pt.yearRange && nt.yearRange) {
        if (
          pt.negated
            ? nt.yearRange[0] <= pt.yearRange[0] && nt.yearRange[1] >= pt.yearRange[1]
            : nt.yearRange[0] >= pt.yearRange[0] && nt.yearRange[1] <= pt.yearRange[1]
        ) {
          covered = true;
          break;
        }
      } else if (!pt.yearRange && !nt.yearRange) {
        if (pt.negated ? pt.value.includes(nt.value) : nt.value.includes(pt.value)) {
          covered = true;
          break;
        }
      }
    }
    if (!covered) return false;
  }
  return true;
}

export function filterTracksByQuery(tracks: readonly Track[], rawQuery: string): Track[] {
  const query = parseSearchQuery(rawQuery);
  if (query.terms.length === 0) return tracks as Track[];

  const idx = getTrackSearchIndex(tracks);
  const terms = query.terms;
  const matchers: PreparedMatcher[] = new Array(terms.length);
  for (let i = 0; i < terms.length; i++) {
    matchers[i] = prepareTermMatcher(tracks, idx, terms[i]!);
  }

  const last = idx.lastQuery;
  const candidates = last && isQueryNarrowingOf(last.terms, terms) ? last.indices : null;
  const result: Track[] = [];
  const hitIndicesBuf: number[] = [];

  if (matchers.length === 1) {
    const m0 = matchers[0]!;
    if (candidates) {
      for (let i = 0; i < candidates.length; i++) {
        const pos = candidates[i]!;
        if (m0(pos)) {
          hitIndicesBuf.push(pos);
          result.push(tracks[pos]!);
        }
      }
    } else {
      for (let pos = 0; pos < tracks.length; pos++) {
        if (m0(pos)) {
          hitIndicesBuf.push(pos);
          result.push(tracks[pos]!);
        }
      }
    }
  } else {
    const mLen = matchers.length;
    if (candidates) {
      for (let i = 0; i < candidates.length; i++) {
        const pos = candidates[i]!;
        let ok = true;
        for (let m = 0; m < mLen; m++) {
          if (!matchers[m]!(pos)) {
            ok = false;
            break;
          }
        }
        if (ok) {
          hitIndicesBuf.push(pos);
          result.push(tracks[pos]!);
        }
      }
    } else {
      for (let pos = 0; pos < tracks.length; pos++) {
        let ok = true;
        for (let m = 0; m < mLen; m++) {
          if (!matchers[m]!(pos)) {
            ok = false;
            break;
          }
        }
        if (ok) {
          hitIndicesBuf.push(pos);
          result.push(tracks[pos]!);
        }
      }
    }
  }

  idx.lastQuery = {
    terms,
    indices: Int32Array.from(hitIndicesBuf),
  };
  return result;
}

export interface PlaylistSearchTerm {
  /** Diacritic-folded lowercase value. */
  value: string;
  negated: boolean;
}

export interface PlaylistSearchQuery {
  terms: PlaylistSearchTerm[];
}

function foldForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Pure sidebar playlist search parser.
 *
 * Supports:
 *  - Plain text terms (ANDed, case- and diacritic-insensitive)
 *  - Quoted phrases: `"late night"`
 *  - Negation prefix: `-demo`, `-"perf-test"`
 *  - Literal colons inside playlist names (e.g. `Mix: 2024`) are matched as text
 */
export function parsePlaylistSearchQuery(raw: string): PlaylistSearchQuery {
  const terms: PlaylistSearchTerm[] = [];
  const len = raw.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(raw[i]!)) i++;
    if (i >= len) break;

    let negated = false;
    if (raw[i] === '-') {
      if (i + 1 < len && !/\s/.test(raw[i + 1]!)) {
        negated = true;
        i++;
      } else {
        i++;
        continue;
      }
    }

    if (i >= len) break;

    if (raw[i] === '"') {
      const { text, nextIndex } = readQuotedSegment(raw, i);
      i = nextIndex;
      const normalized = foldForMatch(text.trim());
      if (normalized.length > 0) {
        terms.push({ value: normalized, negated });
      }
      continue;
    }

    const seg = readBareSegment(raw, i);
    i = seg.nextIndex;
    const normalized = foldForMatch(seg.text.trim());
    if (normalized.length > 0) {
      terms.push({ value: normalized, negated });
    }
  }

  return { terms };
}

export function hasActivePlaylistSearchFilter(rawQuery: string): boolean {
  return parsePlaylistSearchQuery(rawQuery).terms.length > 0;
}

function matchesPlaylistSearchQuery(
  playlist: Pick<PlaylistSummary, 'name'>,
  query: PlaylistSearchQuery,
): boolean {
  if (query.terms.length === 0) return true;
  const hay = foldForMatch(playlist.name);
  for (let i = 0; i < query.terms.length; i++) {
    const term = query.terms[i]!;
    const hit = hay.includes(term.value);
    if (term.negated ? hit : !hit) {
      return false;
    }
  }
  return true;
}

export function filterPlaylistsByQuery(
  playlists: readonly PlaylistSummary[],
  rawQuery: string,
): PlaylistSummary[] {
  const query = parsePlaylistSearchQuery(rawQuery);
  if (query.terms.length === 0) return playlists as PlaylistSummary[];

  const result: PlaylistSummary[] = [];
  for (let i = 0; i < playlists.length; i++) {
    const pl = playlists[i]!;
    if (matchesPlaylistSearchQuery(pl, query)) {
      result.push(pl);
    }
  }
  return result;
}
