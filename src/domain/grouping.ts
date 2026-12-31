import { resolveAlbumReleaseInfo } from './releaseInfo';
import { filterTracksByQuery } from './search';
import type { DisplayRow, Track } from './types';

export function filterTracks(tracks: readonly Track[], rawQuery: string): Track[] {
  return filterTracksByQuery(tracks, rawQuery);
}

/**
 * Extracts a clean 4-digit display year from ISO timestamps or freeform dates
 * (e.g. `2025-04-23T13:27:21+02:00` -> `2025`), matching foobar2000 `$year(%date%)`.
 */
export function normalizeDisplayDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const isoMatch = /^(\d{4})(?:[-/.T\s]|$)/.exec(trimmed);
  if (isoMatch) return isoMatch[1]!;
  return trimmed.slice(0, 16);
}

function stripSubsongSuffix(trackPath: string): string {
  const idx = trackPath.lastIndexOf('|subsong:');
  if (idx > 0) {
    // Verify suffix after `|subsong:` is all ASCII digits
    const start = idx + 9;
    if (start < trackPath.length) {
      let allDigits = true;
      for (let i = start; i < trackPath.length; i++) {
        const c = trackPath.charCodeAt(i);
        if (c < 48 || c > 57) {
          allDigits = false;
          break;
        }
      }
      if (allDigits) return trackPath.slice(0, idx);
    }
  }
  // Fallback for uppercase/mixed-case `|SUBSONG:`
  if (trackPath.length > 10 && trackPath.indexOf('|') >= 0) {
    return trackPath.replace(/\|subsong:\d+$/i, '');
  }
  return trackPath;
}

/**
 * Normalizes a directory path for case-insensitive grouping comparison on Windows/POSIX.
 */
function extractParentDirectoryPath(trackPath: string): string {
  let clean = stripSubsongSuffix(trackPath);
  let end = clean.length;
  while (end > 0) {
    const ch = clean.charCodeAt(end - 1);
    if (ch === 92 || ch === 47) end--;
    else break;
  }
  if (end !== clean.length) clean = clean.slice(0, end);
  const lastSep = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  if (lastSep <= 0) return '';
  return clean.slice(0, lastSep);
}

export function stripDiscSubfolder(dirPath: string): string {
  // 1. Dedicated disc/side subfolder: `/CD1`, `/Disc 2 - Bonus`, `/CD1 (New Recording)`, `/Side A`
  const strippedSub = dirPath.replace(
    /[\\/](?:(?:cd|disc|disk|lp|vinyl)\s*[-_.]?\s*0*\d+(?:\b[^\\/]*)?|side\s*[-_.]?\s*[a-h](?:\b[^\\/]*)?)$/i,
    '',
  );
  if (strippedSub !== dirPath && strippedSub.length > 0) return strippedSub;

  // 2. Sibling release folders with explicit trailing disc tag:
  //    `Mellon Collie ... CD1` / `Live (Collector's Ed., CD2)`
  const lastSep = Math.max(dirPath.lastIndexOf('\\'), dirPath.lastIndexOf('/'));
  const prefix = lastSep >= 0 ? dirPath.slice(0, lastSep + 1) : '';
  const leaf = lastSep >= 0 ? dirPath.slice(lastSep + 1) : dirPath;
  const { base, discToken } = stripAlbumDiscSuffix(leaf);
  if (discToken && base) {
    return prefix + base;
  }
  return dirPath;
}

/**
 * Strips ONLY explicit physical medium/disc suffixes from an album title
 * (e.g. `(CD 1)`, `[Disc 2]`, `, CD01`, `- Cd 1`, `(Collector's Ed., CD1)`, `(Side A)`).
 *
 * Intentionally NEVER strips work titles like `Part I/II`, `Vol. 1/2`, `Volume III/IV`,
 * `B-Sides`, or `Vinyl Remaster`.
 */
export function stripAlbumDiscSuffix(album: string): {
  base: string;
  discToken: string | null;
  isAlphaSide: boolean;
} {
  const raw = album.trim();
  if (!raw) return { base: '', discToken: null, isAlphaSide: false };

  // Fast guard: all three disc/side suffix patterns end with `)`, `]`, or an ASCII digit.
  const lastCode = raw.charCodeAt(raw.length - 1);
  if (lastCode !== 41 && lastCode !== 93 && (lastCode < 48 || lastCode > 57)) {
    return { base: raw, discToken: null, isAlphaSide: false };
  }

  // Pattern A: `(Collector's Ed., CD1)` -> `(Collector's Ed.)`
  const mInner = /(\([^()]*?)\s*,\s*(?:cd|disc|disk)\s*[-_.]?\s*(\d{1,2})\s*\)\s*$/i.exec(raw);
  if (mInner) {
    const base = `${raw.slice(0, mInner.index)}${mInner[1]!.trimEnd()})`.trim();
    const num = Number.parseInt(mInner[2]!, 10);
    if (base && Number.isFinite(num) && num > 0) {
      return { base, discToken: String(num), isAlphaSide: false };
    }
  }

  // Pattern B: `(CD 1)`, `[CD02]`, `(Disc 2)`, `(Side A)`
  const mParen = /\s*[([ ]\s*(cd|disc|disk|side)\s*[-_.]?\s*(\d{1,2}|[a-h])\s*[\])]\s*$/i.exec(raw);
  if (mParen && (raw[mParen.index + mParen[0].search(/[([\]]/)] === '(' || raw[mParen.index + mParen[0].search(/[([\]]/)] === '[')) {
    const kind = mParen[1]!.toLowerCase();
    const tok = mParen[2]!.toUpperCase();
    const isDigit = /^\d+$/.test(tok);
    if ((kind === 'side' && !isDigit) || (kind !== 'side' && isDigit)) {
      const base = raw
        .slice(0, mParen.index)
        .replace(/[\s,–—-]+$/, '')
        .trim();
      if (base) {
        const normTok = isDigit ? String(Number.parseInt(tok, 10)) : tok;
        return { base, discToken: normTok, isAlphaSide: !isDigit };
      }
    }
  }

  // Pattern C: `, CD01`, ` - Cd 1`, ` CD 2`, ` Disc 2`
  const mTrail = /(?:(?:\s*,\s*|\s+[-–—]\s+|\s+))(?:cd|disc|disk)\s*[-_.]?\s*(\d{1,2})\s*$/i.exec(raw);
  if (mTrail) {
    const base = raw
      .slice(0, mTrail.index)
      .replace(/[\s,–—-]+$/, '')
      .trim();
    const num = Number.parseInt(mTrail[1]!, 10);
    if (base && Number.isFinite(num) && num > 0) {
      return { base, discToken: String(num), isAlphaSide: false };
    }
  }

  return { base: raw, discToken: null, isAlphaSide: false };
}

function extractDirectoryLabel(track: Track): string {
  const explicit = track.directory?.trim();
  if (explicit) return explicit;
  const parent = extractParentDirectoryPath(track.path);
  if (!parent) return '';
  const lastSep = Math.max(parent.lastIndexOf('\\'), parent.lastIndexOf('/'));
  return lastSep >= 0 ? parent.slice(lastSep + 1) : parent;
}

function extractFileStem(trackPath: string): string {
  const clean = stripSubsongSuffix(trackPath);
  const lastSep = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  const base = lastSep >= 0 ? clean.slice(lastSep + 1) : clean;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function normKey(value: string): string {
  return value.trim().toLowerCase();
}

interface GroupSignature {
  key: string;
  kind: 'subsong-container' | 'tagged-album' | 'artist-singles' | 'folder-album' | 'standalone-file';
}

export type GroupableTrack = Pick<
  Track,
  | 'id'
  | 'path'
  | 'subsong'
  | 'directory'
  | 'artist'
  | 'albumArtist'
  | 'album'
  | 'date'
  | 'trackNumber'
  | 'discNumber'
  | 'catalogNumber'
  | 'mbAlbumId'
  | 'rawDisc'
  | 'discSubtitle'
  | 'rawTrack'
>;

const groupSignatureCache = new WeakMap<GroupableTrack, GroupSignature>();

function sameParentDirectoryFast(pathA: string, pathB: string): boolean {
  if (pathA === pathB) return true;
  const lenA = pathA.length;
  const lenB = pathB.length;
  if (lenA === 0 || lenB === 0) return false;
  const endA = pathA.charCodeAt(lenA - 1);
  const endB = pathB.charCodeAt(lenB - 1);
  if (endA === 92 || endA === 47 || endB === 92 || endB === 47) return false;
  const sepA = Math.max(pathA.lastIndexOf('\\'), pathA.lastIndexOf('/'));
  const sepB = Math.max(pathB.lastIndexOf('\\'), pathB.lastIndexOf('/'));
  if (sepA <= 0 || sepA !== sepB) return false;
  for (let i = sepA - 1; i >= 0; i--) {
    if (pathA.charCodeAt(i) !== pathB.charCodeAt(i)) return false;
  }
  return true;
}

function sameTaggedAlbumFast(prev: GroupableTrack, next: GroupableTrack): boolean {
  return (
    prev.album !== '' &&
    next.album === prev.album &&
    (prev.subsong ?? 0) === 0 &&
    (next.subsong ?? 0) === 0 &&
    next.albumArtist === prev.albumArtist &&
    (prev.albumArtist !== '' || next.artist === prev.artist) &&
    next.catalogNumber === prev.catalogNumber &&
    next.mbAlbumId === prev.mbAlbumId &&
    next.directory === prev.directory &&
    next.date === prev.date &&
    sameParentDirectoryFast(prev.path, next.path)
  );
}

function computeGroupSignatureCached(track: GroupableTrack): GroupSignature {
  const cached = groupSignatureCache.get(track);
  if (cached) return cached;
  const sig = computeGroupSignature(track);
  groupSignatureCache.set(track, sig);
  return sig;
}

/**
 * Computes a deterministic release-level grouping signature for a track.
 *
 * Level 1 (Album Identity) intentionally excludes `discNumber` and explicit
 * physical disc suffixes (`(CD 1)`, `, CD02`, `(Disc 2)`) so multi-disc/multi-side
 * releases stay under a single album header with slim inline disc dividers,
 * while strictly separating distinct pressings/editions via release root folder,
 * catalog/MusicBrainz ID, and (when suffix-stripped) release year.
 */
function computeGroupSignature(track: GroupableTrack): GroupSignature {
  const rawAlbum = track.album.trim();
  const albumArtist = track.albumArtist.trim();
  const subsong = track.subsong ?? 0;

  // 1. Multi-subsong container (embedded CUE / external .cue / chapterized container):
  //    All consecutive subsongs from the same physical file belong to the same album.
  if (subsong > 0) {
    const basePathKey = normKey(stripSubsongSuffix(track.path));
    if (basePathKey) {
      const albumPart = rawAlbum ? normKey(stripAlbumDiscSuffix(rawAlbum).base) : '__cue__';
      return {
        key: `cue:${basePathKey}|||${albumPart}`,
        kind: 'subsong-container',
      };
    }
  }

  // 2. Tagged album: strip explicit disc suffixes only, include release root folder
  //    (stripping CD1/Disc 2 subfolders) plus explicit catalog/MusicBrainz release ID
  //    so two consecutive editions of the same album never merge while multi-disc sets
  //    of the same release stay unified under one album header.
  if (rawAlbum) {
    const { base: canonicalAlbum, discToken } = stripAlbumDiscSuffix(rawAlbum);
    const parentDir = extractParentDirectoryPath(track.path);
    const releaseRoot = normKey(stripDiscSubfolder(parentDir) || track.directory || '').replace(
      /\\/g,
      '/',
    );
    const releaseId = normKey(track.catalogNumber || track.mbAlbumId || '');
    // Anti-false-merge guard: when a disc suffix was stripped from the album tag,
    // also bind the 4-digit release year so unrelated years never merge.
    const suffixYearGuard = discToken ? normalizeDisplayDate(track.date || '') : '';
    const editionSuffix =
      releaseRoot || releaseId || suffixYearGuard
        ? `|||${releaseRoot}|||${releaseId}${suffixYearGuard ? `|||${suffixYearGuard}` : ''}`
        : '';
    const albumKey = canonicalAlbum.toLowerCase();
    if (albumArtist) {
      return {
        key: `alb:${albumArtist.toLowerCase()}|||${albumKey}${editionSuffix}`,
        kind: 'tagged-album',
      };
    }
    if (releaseRoot) {
      return {
        key: `alb-dir:${releaseRoot}|||${albumKey}${releaseId ? `|||${releaseId}` : ''}${suffixYearGuard ? `|||${suffixYearGuard}` : ''}`,
        kind: 'tagged-album',
      };
    }
    return {
      key: `alb-art:${normKey(track.artist)}|||${albumKey}${releaseId ? `|||${releaseId}` : ''}${suffixYearGuard ? `|||${suffixYearGuard}` : ''}`,
      kind: 'tagged-album',
    };
  }

  // 3. Untagged tracks (no ALBUM tag):
  //    - With artist: group consecutive singles by (artist, folder).
  //    - Without artist/album but with track numbers in a folder: group by folder.
  //    - Completely untagged standalone file (e.g. 55-min single-file FLAC rip):
  //      keep each file as its own group so unrelated albums never merge into one "Single" blob.
  const artist = track.artist.trim();
  const parentDirKey = normKey(extractParentDirectoryPath(track.path) || track.directory || '');
  if (artist) {
    return {
      key: `single:${artist.toLowerCase()}|||${parentDirKey}`,
      kind: 'artist-singles',
    };
  }

  if (track.trackNumber > 0 && parentDirKey) {
    return {
      key: `folder:${parentDirKey}`,
      kind: 'folder-album',
    };
  }

  const basePathKey = normKey(stripSubsongSuffix(track.path));
  return {
    key: `file:${basePathKey || track.id}`,
    kind: 'standalone-file',
  };
}

function resolveGroupHeaderLabels(
  tracks: readonly Track[],
  start: number,
  end: number,
  kind: GroupSignature['kind'],
): { albumArtist: string; album: string; date: string; genre: string } {
  const first = tracks[start]!;
  let singleExplicitAA = '';
  let multipleExplicitAA = false;
  let singleArtist = '';
  let multipleArtist = false;
  let firstAlbum = '';
  let firstDate = '';
  let firstGenre = '';

  for (let idx = start; idx < end; idx++) {
    const t = tracks[idx]!;
    if (!multipleExplicitAA) {
      const aa = t.albumArtist.trim();
      if (aa) {
        if (!singleExplicitAA) singleExplicitAA = aa;
        else if (singleExplicitAA !== aa) multipleExplicitAA = true;
      }
    }
    if (!multipleArtist) {
      const ar = t.artist.trim();
      if (ar) {
        if (!singleArtist) singleArtist = ar;
        else if (singleArtist !== ar) multipleArtist = true;
      }
    }
    if (!firstAlbum) {
      const al = stripAlbumDiscSuffix(t.album).base;
      if (al) firstAlbum = al;
    }
    if (!firstDate) {
      const dt = t.date.trim();
      if (dt) firstDate = normalizeDisplayDate(dt);
    }
    if (!firstGenre) {
      const ge = t.genre.trim();
      if (ge) firstGenre = ge;
    }
  }

  let headerArtist: string;
  if (multipleExplicitAA) {
    headerArtist = 'Various Artists';
  } else if (singleExplicitAA) {
    headerArtist = singleExplicitAA;
  } else if (multipleArtist) {
    headerArtist = 'Various Artists';
  } else if (singleArtist) {
    headerArtist = singleArtist;
  } else {
    headerArtist = extractDirectoryLabel(first) || 'Unknown Artist';
  }

  const count = end - start;
  let headerAlbum: string;
  if (firstAlbum) {
    headerAlbum = firstAlbum;
  } else if (kind === 'subsong-container') {
    headerAlbum = extractFileStem(first.path) || extractDirectoryLabel(first) || 'CUE Album';
  } else if (kind === 'folder-album') {
    headerAlbum = extractDirectoryLabel(first) || 'Album';
  } else if (kind === 'standalone-file') {
    headerAlbum = extractFileStem(first.path) || 'Single';
  } else {
    headerAlbum = count > 1 ? 'Singles' : 'Single';
  }

  return {
    albumArtist: headerArtist,
    album: headerAlbum,
    date: firstDate,
    genre: firstGenre,
  };
}

interface DiscPartition {
  key: string;
  label: string;
  subtitle?: string;
  start: number;
  end: number;
  totalDuration: number;
}

interface TrackDiscSignal {
  key: string;
  label: string;
  subtitle?: string;
  explicit: boolean;
}

const ALPHA_DISC_RE = /^([a-h])$/i;
const NUMERIC_DISC_RE = /^0*(\d{1,2})(?:\s*\/\s*\d{1,2})?$/;
const ALPHA_TRACK_SIDE_RE = /^([a-h])\d{1,2}\b/i;
const ALPHA_FILENAME_SIDE_RE = /^([a-h])\d{1,2}[\s._-]/i;

function extractFileName(trackPath: string): string {
  const clean = stripSubsongSuffix(trackPath);
  const lastSep = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  return lastSep >= 0 ? clean.slice(lastSep + 1) : clean;
}

function startsWithAlphaSidePrefix(str: string, offset: number): boolean {
  if (offset + 1 >= str.length) return false;
  const c0 = str.charCodeAt(offset);
  // 'A'..'H' (65..72) or 'a'..'h' (97..104)
  if (!((c0 >= 65 && c0 <= 72) || (c0 >= 97 && c0 <= 104))) return false;
  const c1 = str.charCodeAt(offset + 1);
  // '0'..'9' (48..57)
  return c1 >= 48 && c1 <= 57;
}

const DISC_1_SIGNAL: TrackDiscSignal = {
  key: 'disc:1',
  label: 'Disc 1',
  explicit: true,
};

const NO_DISC_SIGNAL = Symbol('no-disc-signal');
const trackDiscSignalCache = new WeakMap<Track, TrackDiscSignal | typeof NO_DISC_SIGNAL>();

function computeTrackDiscSignal(track: Track): TrackDiscSignal | null {
  const subtitle = track.discSubtitle?.trim() || undefined;
  const rawDisc = track.rawDisc?.trim() || '';

  // 1. Explicit alpha DISCNUMBER (e.g. `A`, `B`, `C`, `D`) -> honest `Side A`
  if (rawDisc) {
    if (!subtitle && (rawDisc === '1' || rawDisc === '01' || rawDisc === '1/1')) {
      return DISC_1_SIGNAL;
    }
    const mAlpha = ALPHA_DISC_RE.exec(rawDisc);
    if (mAlpha) {
      const side = mAlpha[1]!.toUpperCase();
      return { key: `side:${side}`, label: `Side ${side}`, subtitle, explicit: true };
    }
    const mNum = NUMERIC_DISC_RE.exec(rawDisc);
    if (mNum) {
      const n = Number.parseInt(mNum[1]!, 10);
      if (Number.isFinite(n) && n > 0) {
        return { key: `disc:${n}`, label: `Disc ${n}`, subtitle, explicit: true };
      }
    }
  }

  // 2. Numeric host discNumber
  if (track.discNumber > 0) {
    if (!subtitle && track.discNumber === 1) return DISC_1_SIGNAL;
    return {
      key: `disc:${track.discNumber}`,
      label: `Disc ${track.discNumber}`,
      subtitle,
      explicit: true,
    };
  }

  // 3. Explicit disc suffix stripped from album tag (`(CD 1)`, `, CD02`, `(Side A)`)
  const { discToken, isAlphaSide } = stripAlbumDiscSuffix(track.album);
  if (discToken) {
    return isAlphaSide
      ? { key: `side:${discToken}`, label: `Side ${discToken}`, subtitle, explicit: true }
      : { key: `disc:${discToken}`, label: `Disc ${discToken}`, subtitle, explicit: true };
  }

  // 4. Explicit DISCSUBTITLE without DISCNUMBER (e.g. Opeth `Deliverance` / `Damnation`)
  if (subtitle) {
    return { key: `sub:${subtitle.toLowerCase()}`, label: subtitle, explicit: true };
  }

  // 5. Vinyl side prefix in raw TRACKNUMBER (`A1`, `B1`) or filename (`A1 - ...`, `B1 - ...`)
  const rawTrack = track.rawTrack?.trim() || '';
  if (startsWithAlphaSidePrefix(rawTrack, 0)) {
    const mTrackSide = ALPHA_TRACK_SIDE_RE.exec(rawTrack);
    if (mTrackSide) {
      const side = mTrackSide[1]!.toUpperCase();
      return { key: `side:${side}`, label: `Side ${side}`, explicit: false };
    }
  }
  const p = track.path;
  const lastSep = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  const fnStart = lastSep >= 0 ? lastSep + 1 : 0;
  if (startsWithAlphaSidePrefix(p, fnStart)) {
    const fn = extractFileName(p);
    const mFnSide = ALPHA_FILENAME_SIDE_RE.exec(fn);
    if (mFnSide) {
      const side = mFnSide[1]!.toUpperCase();
      return { key: `side:${side}`, label: `Side ${side}`, explicit: false };
    }
  }

  return null;
}

function resolveTrackDiscSignal(track: Track): TrackDiscSignal | null {
  const cached = trackDiscSignalCache.get(track);
  if (cached !== undefined) {
    return cached === NO_DISC_SIGNAL ? null : cached;
  }
  const sig = computeTrackDiscSignal(track);
  trackDiscSignalCache.set(track, sig ?? NO_DISC_SIGNAL);
  return sig;
}

/**
 * Partitions tracks `[start, end)` inside a single album group into consecutive
 * disc/side sub-runs. Returns `null` when the album has only 1 disc/side and no
 * explicit disc subtitle (zero clutter on standard single-disc albums).
 */
function resolveAlbumDiscPartitions(
  tracks: readonly Track[],
  start: number,
  end: number,
): DiscPartition[] | null {
  if (end - start <= 1) return null;

  // Fast path: standard single-disc albums (all tracks resolve to disc:1 with no subtitle)
  let allDefaultDisc1 = true;
  for (let idx = start; idx < end; idx++) {
    const t = tracks[idx]!;
    if (t.discSubtitle) {
      allDefaultDisc1 = false;
      break;
    }
    const rd = t.rawDisc;
    if (rd === '1' || rd === '01' || rd === '1/1' || (!rd && t.discNumber === 1)) {
      continue;
    }
    const sig = resolveTrackDiscSignal(t);
    if (sig !== null && (sig.key !== 'disc:1' || sig.subtitle)) {
      allDefaultDisc1 = false;
      break;
    }
  }
  if (allDefaultDisc1) return null;

  const runs: DiscPartition[] = [];
  let hasAnySubtitle = false;
  let current: DiscPartition | null = null;

  for (let idx = start; idx < end; idx++) {
    const t = tracks[idx]!;
    const sig = resolveTrackDiscSignal(t);
    const key = sig ? sig.key : 'disc:1';
    const label = sig ? sig.label : 'Disc 1';
    const subtitle = sig?.subtitle;
    if (subtitle && subtitle.toLowerCase() !== label.toLowerCase()) {
      hasAnySubtitle = true;
    }

    if (!current || current.key !== key) {
      current = {
        key,
        label,
        ...(subtitle && subtitle.toLowerCase() !== label.toLowerCase() ? { subtitle } : {}),
        start: idx,
        end: idx + 1,
        totalDuration: t.duration,
      };
      runs.push(current);
    } else {
      current.end = idx + 1;
      current.totalDuration += t.duration;
      if (!current.subtitle && subtitle && subtitle.toLowerCase() !== current.label.toLowerCase()) {
        current.subtitle = subtitle;
        hasAnySubtitle = true;
      }
    }
  }

  if (runs.length < 2 && !hasAnySubtitle) {
    return null;
  }
  return runs;
}

/**
 * WeakMap cache keyed by `tracks` array identity for uncollapsed display rows
 * (the 99% common case when switching back to a cached playlist). Automatically
 * garbage-collected whenever a playlist's `Track[]` array is evicted or replaced.
 */
const displayRowsGroupedCache = new WeakMap<readonly Track[], DisplayRow[]>();
const displayRowsFlatCache = new WeakMap<readonly Track[], DisplayRow[]>();

function buildUncollapsedGroupedRows(tracks: readonly Track[]): DisplayRow[] {
  const cached = displayRowsGroupedCache.get(tracks);
  if (cached) return cached;

  const rows: DisplayRow[] = [];
  const len = tracks.length;
  let runIndex = 0;
  let i = 0;
  let currentSig = len > 0 ? computeGroupSignatureCached(tracks[0]!) : null;

  while (i < len && currentSig !== null) {
    const first = tracks[i]!;
    const sig = currentSig;
    let j = i + 1;
    let totalDuration = first.duration;
    let nextSig: GroupSignature | null = null;
    let prevTrack: Track = first;

    while (j < len) {
      const next = tracks[j]!;
      if (sameTaggedAlbumFast(prevTrack, next)) {
        groupSignatureCache.set(next, sig);
        totalDuration += next.duration;
        prevTrack = next;
        j++;
        continue;
      }
      const candSig = computeGroupSignatureCached(next);
      if (candSig.key !== sig.key) {
        nextSig = candSig;
        break;
      }
      totalDuration += next.duration;
      prevTrack = next;
      j++;
    }

    const labels = resolveGroupHeaderLabels(tracks, i, j, sig.kind);
    const releaseInfo = resolveAlbumReleaseInfo(tracks, i, j, labels.date);
    const groupKey = `g:${runIndex}:${sig.key}`;
    const trackIndices = new Array<number>(j - i);
    for (let k = i; k < j; k++) {
      trackIndices[k - i] = tracks[k]!.playlistIndex;
    }

    rows.push({
      kind: 'group',
      key: groupKey,
      albumArtist: labels.albumArtist,
      album: labels.album,
      date: labels.date,
      genre: labels.genre,
      ...(releaseInfo ? { releaseInfo } : {}),
      trackCount: j - i,
      trackIndices,
      totalDuration,
      collapsed: false,
      firstTrackPath: first.path,
      artworkUrl: first.artworkUrl,
    });

    const discPartitions = resolveAlbumDiscPartitions(tracks, i, j);
    if (discPartitions) {
      let stripe = 0;
      for (let d = 0; d < discPartitions.length; d++) {
        const part = discPartitions[d]!;
        rows.push({
          kind: 'disc',
          key: `d:${groupKey}:${d}:${part.key}`,
          groupKey,
          label: part.label,
          ...(part.subtitle ? { subtitle: part.subtitle } : {}),
          trackCount: part.end - part.start,
          totalDuration: part.totalDuration,
          firstPlaylistIndex: tracks[part.start]!.playlistIndex,
          firstTrackPath: tracks[part.start]!.path,
        });
        for (let k = part.start; k < part.end; k++) {
          const track = tracks[k]!;
          rows.push({
            kind: 'track',
            key: `t:${track.id}:${track.playlistIndex}`,
            track,
            groupKey,
            stripeIndex: stripe++,
          });
        }
      }
    } else {
      for (let k = i; k < j; k++) {
        const track = tracks[k]!;
        rows.push({
          kind: 'track',
          key: `t:${track.id}:${track.playlistIndex}`,
          track,
          groupKey,
          stripeIndex: k - i,
        });
      }
    }

    runIndex++;
    i = j;
    currentSig = nextSig;
  }

  displayRowsGroupedCache.set(tracks, rows);
  return rows;
}

/**
 * Groups consecutive tracks into album headers + track rows while preserving
 * exact playlist order (ELPlaylist / foobar2000 semantics).
 */
export function buildDisplayRows(
  tracks: readonly Track[],
  showGroupHeaders: boolean,
  collapsedGroups: ReadonlySet<string>,
): DisplayRow[] {
  if (!showGroupHeaders) {
    const cached = displayRowsFlatCache.get(tracks);
    if (cached) return cached;

    const rows = new Array<DisplayRow>(tracks.length);
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i]!;
      rows[i] = {
        kind: 'track',
        key: `t:${track.id}:${track.playlistIndex}`,
        track,
        groupKey: 'flat',
        stripeIndex: i,
      };
    }
    displayRowsFlatCache.set(tracks, rows);
    return rows;
  }

  const baseRows = buildUncollapsedGroupedRows(tracks);
  if (collapsedGroups.size === 0) return baseRows;

  // Fast scan: if no active group key is collapsed (e.g. stale keys from another filter),
  // reuse the cached uncollapsed array directly with zero allocations.
  let anyCollapsed = false;
  for (let i = 0; i < baseRows.length; i++) {
    const row = baseRows[i]!;
    if (row.kind === 'group' && collapsedGroups.has(row.key)) {
      anyCollapsed = true;
      break;
    }
  }
  if (!anyCollapsed) return baseRows;

  const filtered: DisplayRow[] = [];
  let hideCurrentGroup = false;
  for (let i = 0; i < baseRows.length; i++) {
    const row = baseRows[i]!;
    if (row.kind === 'group') {
      if (collapsedGroups.has(row.key)) {
        hideCurrentGroup = true;
        filtered.push({ ...row, collapsed: true });
      } else {
        hideCurrentGroup = false;
        filtered.push(row);
      }
    } else if (!hideCurrentGroup) {
      filtered.push(row);
    }
  }
  return filtered;
}

export type ViewMode = 'flat' | 'albums';
export type ViewDepthMode = 'flat' | 'collapsed' | 'expanded';
export type ViewDepthState = ViewDepthMode | 'mixed';

export interface ViewDepthSummary {
  state: ViewDepthState;
  totalGroups: number;
  collapsedCount: number;
  expandedCount: number;
  canCollapseAll: boolean;
  canExpandAll: boolean;
}

export function resolveViewMode(showGroupHeaders: boolean): ViewMode {
  return showGroupHeaders ? 'albums' : 'flat';
}

export function transitionViewMode(
  target: ViewMode,
  collapsedGroups: ReadonlySet<string>,
): { showGroupHeaders: boolean; collapsedGroups: Set<string>; collapsedChanged: boolean } {
  return {
    showGroupHeaders: target === 'albums',
    collapsedGroups: new Set(collapsedGroups),
    collapsedChanged: false,
  };
}

const EMPTY_COLLAPSED_SET: ReadonlySet<string> = new Set();

/**
 * Returns the canonical consecutive-run grouping signature key for `track`,
 * matching `buildDisplayRows` boundary detection 1:1 without allocating row objects.
 */
export function computeTrackGroupKey(track: GroupableTrack): string {
  return computeGroupSignatureCached(track).key;
}

function normalizeTrackPathForSibling(trackPath: string): string {
  const trimmed = trackPath.trim();
  if (!trimmed) return '';
  return stripSubsongSuffix(trimmed).toLowerCase();
}

function resolveGroupableDiscKey(track: GroupableTrack): string {
  const rawDisc = track.rawDisc?.trim() || '';
  if (rawDisc) {
    const mAlpha = ALPHA_DISC_RE.exec(rawDisc);
    if (mAlpha) return `side:${mAlpha[1]!.toUpperCase()}`;
    const mNum = NUMERIC_DISC_RE.exec(rawDisc);
    if (mNum) {
      const n = Number.parseInt(mNum[1]!, 10);
      if (Number.isFinite(n) && n > 0) return `disc:${n}`;
    }
  }
  if (track.discNumber > 0) return `disc:${track.discNumber}`;
  const { discToken, isAlphaSide } = stripAlbumDiscSuffix(track.album);
  if (discToken) return isAlphaSide ? `side:${discToken}` : `disc:${discToken}`;
  const subtitle = track.discSubtitle?.trim();
  if (subtitle) return `sub:${subtitle.toLowerCase()}`;
  return 'disc:1';
}

/**
 * Resolves bounded, deduplicated sibling representative track paths belonging to the
 * exact contiguous album group containing `tracks[targetIndex]` (matching `buildDisplayRows`).
 *
 * Ordering guarantees:
 * 1. `firstTrackPath` (the Album Header representative) ALWAYS comes first when distinct
 *    from `tracks[targetIndex]`.
 * 2. One representative track per distinct parent directory (e.g. `Disc 1/`, `Disc 2/`, ...,
 *    `Disc 6/`) so multi-disc subfolder releases find local art on any disc.
 * 3. One representative track per distinct disc/side signal for flat single-folder
 *    multi-disc releases.
 *
 * Overhead guarantee:
 * - Standard single-disc, single-folder Album Header (`targetIndex === start`): returns `[]`
 *   (zero extra host probes).
 * - Always capped at `maxCandidates` (default `6`).
 */
export function resolveAlbumGroupSiblingPaths(
  tracks: readonly GroupableTrack[],
  targetIndex: number,
  maxCandidates = 6,
): string[] {
  if (targetIndex < 0 || targetIndex >= tracks.length || maxCandidates <= 0) {
    return [];
  }
  const target = tracks[targetIndex]!;
  const targetSigKey = computeGroupSignatureCached(target).key;
  const targetPathKey = normalizeTrackPathForSibling(target.path);
  if (!targetSigKey || !targetPathKey) return [];

  let start = targetIndex;
  while (start > 0 && computeGroupSignatureCached(tracks[start - 1]!).key === targetSigKey) {
    start -= 1;
  }
  let end = targetIndex + 1;
  while (end < tracks.length && computeGroupSignatureCached(tracks[end]!).key === targetSigKey) {
    end += 1;
  }
  if (end - start <= 1) return [];

  const out: string[] = [];
  const seenPaths = new Set<string>([targetPathKey]);
  const seenDirs = new Set<string>();
  const seenDiscs = new Set<string>();

  const targetDir = normKey(extractParentDirectoryPath(target.path)).replace(/\\/g, '/');
  if (targetDir) seenDirs.add(targetDir);
  seenDiscs.add(resolveGroupableDiscKey(target));

  const tryAdd = (t: GroupableTrack): boolean => {
    const pk = normalizeTrackPathForSibling(t.path);
    if (!pk || seenPaths.has(pk)) return false;
    seenPaths.add(pk);
    out.push(t.path);
    const d = normKey(extractParentDirectoryPath(t.path)).replace(/\\/g, '/');
    if (d) seenDirs.add(d);
    seenDiscs.add(resolveGroupableDiscKey(t));
    return true;
  };

  // 1. Always prioritize the Album Header's representative track (`firstTrackPath`)
  const first = tracks[start]!;
  if (start !== targetIndex) {
    tryAdd(first);
  }

  // 2. One representative per distinct parent folder inside this album group (Disc 1/, Disc 2/, ...)
  for (let i = start; i < end && out.length < maxCandidates; i++) {
    const t = tracks[i]!;
    const d = normKey(extractParentDirectoryPath(t.path)).replace(/\\/g, '/');
    if (d && !seenDirs.has(d)) {
      tryAdd(t);
    }
  }

  // 3. One representative per distinct disc/side inside flat multi-disc folders
  for (let i = start; i < end && out.length < maxCandidates; i++) {
    const t = tracks[i]!;
    const dk = resolveGroupableDiscKey(t);
    if (!seenDiscs.has(dk)) {
      tryAdd(t);
    }
  }

  return out;
}

/**
 * Extracts the ordered list of `firstTrackPath`s for all album groups in `tracks`,
 * matching the exact group cover paths requested by `PlaylistView`.
 */
export function extractGroupCoverPaths(tracks: readonly GroupableTrack[]): string[] {
  const out: string[] = [];
  let prevKey: string | null = null;
  let prevTrack: GroupableTrack | null = null;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i]!;
    if (prevTrack && sameTaggedAlbumFast(prevTrack, t)) {
      prevTrack = t;
      continue;
    }
    const key = computeGroupSignatureCached(t).key;
    prevTrack = t;
    if (key !== prevKey) {
      prevKey = key;
      if (t.path) out.push(t.path);
    }
  }
  return out;
}

/**
 * Extracts all album group keys for `tracks` even when flat mode (`showGroupHeaders=false`)
 * is currently active, reusing the WeakMap-cached grouped display rows.
 */
export function extractGroupKeys(tracks: readonly Track[]): string[] {
  const grouped = buildDisplayRows(tracks, true, EMPTY_COLLAPSED_SET);
  const keys: string[] = [];
  for (let i = 0; i < grouped.length; i++) {
    const row = grouped[i]!;
    if (row.kind === 'group') {
      keys.push(row.key);
    }
  }
  return keys;
}

/**
 * Classifies the current playlist view depth strictly over `visibleGroupKeys`
 * (unaffected by stale or off-filter collapsed keys).
 */
export function resolveViewDepth(
  showGroupHeaders: boolean,
  visibleGroupKeys: readonly string[],
  collapsedGroups: ReadonlySet<string>,
): ViewDepthSummary {
  const totalGroups = visibleGroupKeys.length;
  if (!showGroupHeaders) {
    return {
      state: 'flat',
      totalGroups,
      collapsedCount: 0,
      expandedCount: totalGroups,
      canCollapseAll: false,
      canExpandAll: false,
    };
  }
  let collapsedCount = 0;
  for (let i = 0; i < totalGroups; i++) {
    if (collapsedGroups.has(visibleGroupKeys[i]!)) collapsedCount++;
  }
  const expandedCount = totalGroups - collapsedCount;
  const canCollapseAll = totalGroups > 0 && collapsedCount < totalGroups;
  const canExpandAll = totalGroups > 0 && collapsedCount > 0;
  if (totalGroups === 0 || collapsedCount === 0) {
    return {
      state: 'expanded',
      totalGroups,
      collapsedCount: 0,
      expandedCount: totalGroups,
      canCollapseAll,
      canExpandAll,
    };
  }
  if (collapsedCount === totalGroups) {
    return {
      state: 'collapsed',
      totalGroups,
      collapsedCount,
      expandedCount: 0,
      canCollapseAll,
      canExpandAll,
    };
  }
  return {
    state: 'mixed',
    totalGroups,
    collapsedCount,
    expandedCount,
    canCollapseAll,
    canExpandAll,
  };
}

/**
 * Computes the next `showGroupHeaders` + `collapsedGroups` state for the
 * 3-stage view-depth switch (`Liste` | `Alben` | `Offen`).
 * Switching to `collapsed` or `expanded` updates only `visibleGroupKeys` so
 * off-filter collapsed state stays intact when a search filter is active.
 */
export function transitionViewDepth(
  target: ViewDepthMode,
  visibleGroupKeys: readonly string[],
  collapsedGroups: ReadonlySet<string>,
): { showGroupHeaders: boolean; collapsedGroups: Set<string>; collapsedChanged: boolean } {
  if (target === 'flat') {
    return {
      showGroupHeaders: false,
      collapsedGroups: new Set(collapsedGroups),
      collapsedChanged: false,
    };
  }
  const next = new Set(collapsedGroups);
  let collapsedChanged = false;
  if (target === 'collapsed') {
    for (let i = 0; i < visibleGroupKeys.length; i++) {
      const key = visibleGroupKeys[i]!;
      if (!next.has(key)) {
        next.add(key);
        collapsedChanged = true;
      }
    }
    return { showGroupHeaders: true, collapsedGroups: next, collapsedChanged };
  }
  for (let i = 0; i < visibleGroupKeys.length; i++) {
    const key = visibleGroupKeys[i]!;
    if (next.has(key)) {
      next.delete(key);
      collapsedChanged = true;
    }
  }
  return { showGroupHeaders: true, collapsedGroups: next, collapsedChanged };
}
