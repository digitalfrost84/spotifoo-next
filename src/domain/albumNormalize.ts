/**
 * Pure, linear-time album/artist normalization, 3-class variant inheritance
 * classification, and match scoring for online cover art lookup.
 *
 * Keeps all text heuristics deterministic, framework-free, and safe against
 * adversarial tag strings (no backtracking regexes on nested groups).
 */

export interface OnlineArtworkMetadata {
  readonly artist: string;
  readonly album: string;
  readonly mbReleaseGroupId?: string;
  readonly mbAlbumId?: string;
}

/**
 * Three-class partition of album release variants relative to their studio base:
 * - `'base'`: canonical work (including distinct works like `(Live)`, `(OST)`, `(EP)`,
 *   `(Demos)`, `(Vol. 2)`, or self-titled color albums like `(Green Album)`).
 * - `'inherited-pressing'`: mastering, format, country, year, disc, or custom
 *   collector bracket tag (`(1985)`, `(MFSL)`, `(SHM-CD)`, `(24-bit)`, `(Remaster)`,
 *   `(Fidelia)`, etc.) that folds directly onto `baseKey` with zero extra lookup.
 * - `'edition-override'`: named special edition (`(Deluxe)`, `(Expanded)`,
 *   `(20th Anniversary)`, `(2018 Remix)`, `(Taylor's Version)`, `(Drumless Edition)`,
 *   etc.) that inherits `baseKey` by default and overrides under `effectiveKey`
 *   only when the catalog provides a distinct cover image.
 */
export type AlbumVariantClass = 'base' | 'inherited-pressing' | 'edition-override';

export interface OnlineAlbumIdentity {
  /** Canonical parent/base key (`alb:artist|||base`, `va:base`, or `mb-rg:uuid`). */
  readonly baseKey: string;
  /** Effective cache/coalescing key (`baseKey` for Class 1/2; `ed:...` or `mb-rel:...` for Class 3). */
  readonly effectiveKey: string;
  /** Optional text-based `alb:...` key when `baseKey` is an MBID, bridging tagged & untagged folders. */
  readonly secondaryBaseKey?: string;
  readonly variantClass: AlbumVariantClass;
  /** Cleaned base album title (Class 2 & Class 3 stripped, Class 1 preserved). */
  readonly baseAlbumTitle: string;
  /** Cleaned edition album title (Class 2 stripped, Class 1 & Class 3 preserved). */
  readonly editionAlbumTitle: string;
  /** Normalized canonical Class 3 edition tokens (e.g. `'deluxe'`, `'2018 remix'`), or `''`. */
  readonly editionSignature: string;
}

export const MIN_ACCEPTABLE_MATCH_SCORE = 75;

/**
 * Upper bound for any tag or catalog string fed into the heuristics below.
 * Real album/artist names stay far below this; capping keeps every scan and
 * regex bounded even for corrupt or adversarial multi-kilobyte tags.
 */
export const MAX_TAG_TEXT_LENGTH = 512;

function clampTagText(text: string): string {
  return text.length > MAX_TAG_TEXT_LENGTH ? text.slice(0, MAX_TAG_TEXT_LENGTH) : text;
}

function isDiscSeparator(ch: string): boolean {
  return ch === ',' || ch === ':' || ch === '-' || /\s/.test(ch);
}

const TRAILING_DISC_MARKER_REGEX = /[\s,:-](disc|disk|cd)\s*\d+(\s*(of|\/)\s*\d+)?$/i;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COMPILATION_ARTISTS = new Set([
  'various',
  'various artist',
  'various artists',
  'va',
  'v/a',
  'v.a.',
  'v. a.',
]);

const GENERIC_ARTISTS = new Set([
  '',
  'unknown',
  'unknown artist',
  ...COMPILATION_ARTISTS,
]);

/** Returns true for generic compilation artist tags (`Various`, `Various Artists`, `VA`, `V/A`, `V.A.`). */
export function isCompilationArtist(artist: string): boolean {
  return COMPILATION_ARTISTS.has(stripArtistParentheticals(artist).toLowerCase());
}

/**
 * Class 1 qualifiers: distinct artistic works that usually carry their own
 * cover art and must NEVER collapse onto the unadorned studio album key.
 */
const PRESERVE_QUALIFIER_PATTERNS: readonly RegExp[] = [
  /\blive\b/i,
  /\bacoustic\b/i,
  /\bunplugged\b/i,
  /\bsoundtrack\b/i,
  /\bost\b/i,
  /\bscore\b/i,
  /\bep\b/i,
  /\bsingle\b/i,
  /\bdemo(s)?\b/i,
  /\bsessions?\b/i,
  /\bsymphonic\b/i,
  /\borchestral\b/i,
  /\binstrumental(s)?\b/i,
  /\btribute\b/i,
  /\bkaraoke\b/i,
  /\bremixes\b/i,
  /\bb-?sides?\b/i,
  /\brarities\b/i,
  /\bouttakes?\b/i,
  /\b(vol\.?|volume|part|pt\.?|act|chapter|book|side|phase)\s*([\divx]+|[a-d])\b/i,
  /\b(blue|green|red|white|black|teal|yellow|orange|grey|gray|brown|pink|purple|silver|gold)\s+album\b/i,
];

/**
 * Class 3 qualifiers: named special/deluxe/anniversary/remix editions that may
 * carry a distinct cover in online catalogs, while inheriting `baseKey` whenever
 * the catalog cover is identical or absent.
 */
const EDITION_OVERRIDE_PATTERNS: readonly RegExp[] = [
  /\b(super\s+)?deluxe\b/i,
  /\bexpanded\b/i,
  /\b(\d+(st|nd|rd|th)\s+)?anniversary\b/i,
  /\b(special|collector'?s|limited|platinum|ultimate|definitive|legacy|tour|diamond|centennial|drumless|anthology|archive)\s+(edition|version|release|cut|issue|box(\s*set)?)\b/i,
  /\b(deluxe|expanded|special|collector'?s|limited|anniversary)\s+box(\s*set)?\b/i,
  /\bcollector'?s\b/i,
  /\bdirector'?s\s+cut\b/i,
  /\bredux\b/i,
  /\bre-?record(ed|ing)\b/i,
  /\b\d+\s*(am|pm)\s+(edition|version)\b/i,
  /\b(alternate|alternative|alt\.?|uncensored|censored|banned)\s+(cover|artwork|sleeve|edition|version)\b/i,
  /\b((19|20)\d{2}\s+)?remix\b/i,
  /\b(19|20)\d{2}\s+mix\b/i,
  /\b[a-z]{2,}['’]s\s+version\b/i,
];

/**
 * Known edition / remaster / format markers that can safely be stripped to recover
 * the canonical studio album title (including in unbracketed `- ...` / `: ...` suffixes).
 */
const EDITION_NOISE_PATTERNS: readonly RegExp[] = [
  ...EDITION_OVERRIDE_PATTERNS,
  /\bremaster(ed)?\b/i,
  /\bre-?issue(d)?\b/i,
  /\bre-?release(d)?\b/i,
  /\bstandard\s+(edition|version)\b/i,
  /\binternational\s+(edition|version)\b/i,
  /\b(japan|japanese|uk|us|eu|european|german|australian)\s+(edition|version|release|bonus|press(ing)?|import)\b/i,
  /\bbonus\s+track(s)?\b/i,
  /\bwith\s+bonus\b/i,
  /\bexplicit(\s+version)?\b/i,
  /\bclean(\s+version)?\b/i,
  /\b(mono|stereo)(\s+(mix|version|edition|remaster))?\b/i,
  /\bsacd\b/i,
  /\bshm(-?cd|-?sacd)?\b/i,
  /\bmfsl\b/i,
  /\bmofi\b/i,
  /\bhi-?res\b/i,
  /\b24-?bit\b/i,
  /\b16-?bit\b/i,
  /\bflac\b/i,
  /\bweb(\s+dl|\s+rip)?\b/i,
  /\bvinyl(\s+rip)?\b/i,
  /\b(original\s+)?recording\s+remaster(ed)?\b/i,
  /\b(19|20)\d{2}\s+(mix|remix|remaster(ed)?|edition|version)\b/i,
  /\b(disc|disk|cd)\s*\d+(\s*(of|\/)\s*\d+)?\b/i,
  /\bedition\b/i,
];

const EDITION_SIGNATURE_STOPWORDS = new Set([
  'edition',
  'version',
  'release',
  'issue',
  'remaster',
  'remastered',
  'mix',
  'album',
  'the',
  'and',
  'with',
  'for',
  'from',
  'of',
  'in',
  'explicit',
  'clean',
  'bonus',
  'track',
  'tracks',
  'hi',
  'res',
  'hires',
  'flac',
  'sacd',
  'cd',
  'disc',
  'disk',
  'vinyl',
  'lp',
  'digital',
  'master',
  'stereo',
  'mono',
  'bit',
  'khz',
]);

export function isValidMusicBrainzId(value: string | undefined): value is string {
  if (!value) return false;
  return UUID_REGEX.test(value.trim());
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function foldDiacritics(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

function openToCloseBracket(ch: string): string | null {
  if (ch === '(') return ')';
  if (ch === '[') return ']';
  if (ch === '{') return '}';
  return null;
}

/**
 * Strips trailing or parenthesized/bracketed disc markers (`(Disc 1)`, `[CD2]`,
 * `- Disc 2`) so multi-disc albums share one cover lookup.
 */
export function stripDiscSuffix(album: string): string {
  let out = collapseSpaces(clampTagText(album));
  if (!out) return '';

  out = stripMatchingGroups(out, (inner) =>
    /^(disc|disk|cd)\s*\d+(\s*(of|\/)\s*\d+)?$/i.test(inner.trim()),
  );

  // Single separator char in the regex plus a manual trim of the remaining run keeps
  // this linear (a leading `[\s,:-]+` backtracks quadratically on long separator runs).
  const marker = TRAILING_DISC_MARKER_REGEX.exec(out);
  if (marker) {
    let end = marker.index;
    while (end > 0 && isDiscSeparator(out[end - 1]!)) end -= 1;
    out = out.slice(0, end);
  }
  return collapseSpaces(out);
}

/**
 * For every opening `(`, `[`, or `{` returns the index just past its matching
 * close bracket of the same kind, or `-1` when it is never closed. One pass with
 * a stack per bracket kind, so unbalanced input (e.g. thousands of `(`) stays
 * linear instead of rescanning to the end for every unclosed opener.
 */
function computeBracketEnds(text: string): Int32Array {
  const ends = new Int32Array(text.length).fill(-1);
  const stacks: Record<string, number[]> = { '(': [], '[': [], '{': [] };
  for (let k = 0; k < text.length; k++) {
    const ch = text[k]!;
    if (ch === '(' || ch === '[' || ch === '{') {
      stacks[ch]!.push(k);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const open = ch === ')' ? '(' : ch === ']' ? '[' : '{';
      const start = stacks[open]!.pop();
      if (start !== undefined) ends[start] = k + 1;
    }
  }
  return ends;
}

/**
 * Mirror of `computeBracketEnds`: for every closing `)`, `]`, or `}` returns
 * the index of its matching opener of the same kind, or `-1` when unmatched.
 */
function computeBracketStarts(text: string): Int32Array {
  const starts = new Int32Array(text.length).fill(-1);
  const stacks: Record<string, number[]> = { '(': [], '[': [], '{': [] };
  for (let k = 0; k < text.length; k++) {
    const ch = text[k]!;
    if (ch === '(' || ch === '[' || ch === '{') {
      stacks[ch]!.push(k);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const open = ch === ')' ? '(' : ch === ']' ? '[' : '{';
      const start = stacks[open]!.pop();
      if (start !== undefined) starts[k] = start;
    }
  }
  return starts;
}

/**
 * Linear-time scan that removes top-level `(...)`, `[...]`, and `{...}` segments
 * whose inner content satisfies `shouldStrip`. Avoids backtracking on malformed tags.
 */
function stripMatchingGroups(
  text: string,
  shouldStrip: (inner: string, precedingText: string) => boolean,
): string {
  const ends = computeBracketEnds(text);
  let result = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (openToCloseBracket(ch) !== null) {
      const j = ends[i]!;
      if (j > 0) {
        const inner = text.slice(i + 1, j - 1);
        if (shouldStrip(inner, result)) {
          i = j;
          continue;
        }
        result += text.slice(i, j);
        i = j;
        continue;
      }
    }
    result += ch;
    i += 1;
  }
  return collapseSpaces(result);
}

function isDistinctWorkSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return false;
  for (const keep of PRESERVE_QUALIFIER_PATTERNS) {
    if (keep.test(trimmed)) return true;
  }
  return false;
}

function isEditionOverrideSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed || isDistinctWorkSegment(trimmed)) return false;
  for (const pat of EDITION_OVERRIDE_PATTERNS) {
    if (pat.test(trimmed)) return true;
  }
  return false;
}

function isEditionNoiseSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return true;
  if (isDistinctWorkSegment(trimmed)) return false;
  for (const noise of EDITION_NOISE_PATTERNS) {
    if (noise.test(trimmed)) return true;
  }
  return false;
}

/**
 * Removes known edition, remaster, anniversary, and format suffixes from an album
 * title while preserving meaningful release qualifiers like `(Live)` or `(OST)`.
 */
export function stripEditionNoise(album: string): string {
  let out = stripDiscSuffix(album);
  if (!out) return '';

  // 1. Strip parenthesized/bracketed known edition groups
  out = stripMatchingGroups(out, (inner) => isEditionNoiseSegment(inner));

  // 2. Strip trailing dash/colon edition clause (e.g. "Abbey Road - 2019 Mix", "OK Computer: Deluxe Edition")
  const sepIdx = findTrailingEditionSeparator(out);
  if (sepIdx > 0) {
    const head = out.slice(0, sepIdx).trim();
    const tail = out.slice(sepIdx).replace(/^[\s\-–—:]+/, '').trim();
    if (head.length >= 2 && isEditionNoiseSegment(tail)) {
      out = head;
    }
  }

  return collapseSpaces(out);
}

function findTrailingEditionSeparator(text: string): number {
  for (let i = text.length - 1; i >= 2; i--) {
    const ch = text[i];
    if (ch === ':' && text[i + 1] === ' ') {
      return i;
    }
    if ((ch === '-' || ch === '–' || ch === '—') && text[i - 1] === ' ' && text[i + 1] === ' ') {
      return i - 1;
    }
  }
  return -1;
}

/**
 * Normalizes a string into lowercase ASCII alphanumeric tokens for comparison.
 */
export function normalizeForComparison(text: string): string {
  const folded = foldDiacritics(text)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ');
  return collapseSpaces(folded);
}

/**
 * Strips trailing matched parenthetical/bracketed annotations from an artist
 * tag (e.g. collector/mastering notes like `"Kristine (Fidelia)"`,
 * `"Opeth [MFSL]"`, Discogs suffixes like `"Nirvana (2)"`, region tags like
 * `"Suede (UK)"`, or parenthesized features like `"Daft Punk (feat. Pharrell)"`).
 *
 * Preserves leading/middle groups (`"(G)I-DLE"`, `"The (International) Noise Conspiracy"`),
 * unmatched brackets (`"Sunn O)))"`), and prefixes with fewer than 2 normalized
 * ASCII characters (`"!!! (Chk Chk Chk)"`, `"坂本龍一 (Ryuichi Sakamoto)"`).
 */
export function stripArtistParentheticals(artist: string): string {
  const out = collapseSpaces(clampTagText(artist));
  if (!out) return '';

  const starts = computeBracketStarts(out);
  let end = out.length;
  while (end > 0) {
    const ch = out[end - 1]!;
    if (ch !== ')' && ch !== ']' && ch !== '}') break;
    const openIdx = starts[end - 1]!;
    if (openIdx <= 0) break;
    const prefix = out.slice(0, openIdx).trimEnd();
    if (normalizeForComparison(prefix).length < 2) break;
    end = prefix.length;
  }
  return collapseSpaces(out.slice(0, end));
}

/**
 * Normalizes an artist name for matching: strips `feat.`/`ft.` suffixes,
 * trailing bracketed annotations, inverted `, The`, folds diacritics,
 * replaces `&` with `and`, and drops a leading `The `.
 */
export function normalizeArtistForComparison(artist: string): string {
  // Collapse whitespace first so `\s+` below only ever matches single spaces (linear).
  const withoutFeat = stripArtistParentheticals(
    collapseSpaces(clampTagText(artist)).replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/i, ''),
  ).replace(/,\s*the$/i, '');
  let norm = normalizeForComparison(withoutFeat);
  if (norm.startsWith('the ') && norm.length > 4) {
    norm = norm.slice(4);
  }
  return norm;
}

/**
 * Fallback normalization: strips any remaining trailing parenthesized/bracketed
 * tags (such as custom source/ripper/mastering notes like `(Fidelia)`, `[MFSL]`,
 * `(1985)`, `(HDtracks)`) while preserving leading title parentheticals like
 * `(What's the Story) Morning Glory?` and Class 1 qualifiers (`Live`, `OST`,
 * `EP`, `Vol. 2`, `(Green Album)`, etc.).
 */
export function stripNonQualifierParentheticals(album: string): string {
  const cleaned = stripEditionNoise(album);
  if (!cleaned) return '';

  const stripped = stripMatchingGroups(cleaned, (inner, preceding) => {
    const trimmed = inner.trim();
    if (!trimmed) return true;
    if (isDistinctWorkSegment(trimmed)) return false;
    // Preserve leading title parentheticals when no album title precedes them
    if (normalizeForComparison(preceding).length < 2) return false;
    return true;
  });

  return normalizeForComparison(stripped).length >= 2 ? stripped : cleaned;
}

/**
 * Fallback normalization: strips leading box-set / anthology / collection
 * prefixes separated by ` - ` / ` – ` / ` — ` / `: ` (e.g.
 * `"Ultimate Collection - Sigh No More"` -> `"Sigh No More"`).
 * Only strips when the leading clause explicitly names a collection/box-set
 * and the remaining album title has at least 2 normalized characters.
 */
const BOX_SET_PREFIX_PATTERN =
  /\b(ultimate|complete|original|classic|essential|definitive|collector'?s|studio|album|cd|vinyl|box(\s*set)?|anthology|collection|archives?|chronicles?|legacy|discography|the\s+albums?)\b/i;

function stripLeadingBoxSetClause(text: string): { readonly stripped: string; readonly changed: boolean } {
  for (let i = 2; i < text.length - 2; i++) {
    const ch = text[i];
    let head = '';
    let tail = '';
    if (ch === ':' && text[i + 1] === ' ') {
      head = text.slice(0, i).trim();
      tail = text.slice(i + 2).trim();
    } else if (
      (ch === '-' || ch === '–' || ch === '—') &&
      text[i - 1] === ' ' &&
      text[i + 1] === ' '
    ) {
      head = text.slice(0, i - 1).trim();
      tail = text.slice(i + 2).trim();
    } else {
      continue;
    }
    if (
      head.length >= 4 &&
      BOX_SET_PREFIX_PATTERN.test(head) &&
      normalizeForComparison(tail).length >= 2
    ) {
      return { stripped: collapseSpaces(tail), changed: true };
    }
  }
  return { stripped: text, changed: false };
}

function normalizeEditionSignatureSegments(segments: readonly string[]): string {
  if (segments.length === 0) return '';
  const rawTokens = normalizeForComparison(segments.join(' ')).split(' ').filter(Boolean);
  const kept: string[] = [];
  const seen = new Set<string>();

  for (let idx = 0; idx < rawTokens.length; idx++) {
    const tok = rawTokens[idx]!;
    // Drop pure bit-depth / sample-rate numbers like "24" before "bit" or "96" before "khz"
    const nextTok = rawTokens[idx + 1];
    if ((tok === '16' || tok === '24' || tok === '32') && nextTok === 'bit') {
      continue;
    }
    if (/^\d{2,3}$/.test(tok) && nextTok === 'khz') {
      continue;
    }
    if (EDITION_SIGNATURE_STOPWORDS.has(tok)) {
      // Keep "mix" only when preceded by a 4-digit year (e.g. "2025 mix" -> "2025 mix")
      if (tok === 'mix' && kept.length > 0 && /^(19|20)\d{2}$/.test(kept[kept.length - 1]!)) {
        if (!seen.has(tok)) {
          seen.add(tok);
          kept.push(tok);
        }
      }
      continue;
    }
    if (!seen.has(tok)) {
      seen.add(tok);
      kept.push(tok);
    }
  }

  return kept.join(' ');
}

/**
 * Extracts the normalized Class 3 edition signature from an album title
 * (e.g. `"Rumours (Deluxe Edition) [24-bit]"` -> `"deluxe"`,
 * `"Animals (2018 Remix)"` -> `"2018 remix"`, `"Heritage (Fidelia)"` -> `""`).
 */
export function extractEditionSignature(album: string): string {
  return classifyAlbumTitleParts(album).editionSignature;
}

interface ClassifiedAlbumTitleParts {
  readonly baseAlbumTitle: string;
  readonly editionAlbumTitle: string;
  readonly editionSignature: string;
  readonly variantClass: AlbumVariantClass;
}

function classifyAlbumTitleParts(rawAlbum: string): ClassifiedAlbumTitleParts {
  const trimmedRaw = collapseSpaces(clampTagText(rawAlbum));
  if (!trimmedRaw) {
    return {
      baseAlbumTitle: '',
      editionAlbumTitle: '',
      editionSignature: '',
      variantClass: 'base',
    };
  }

  const discStripped = stripDiscSuffix(trimmedRaw);
  let sawPressingNoise = discStripped !== trimmedRaw;

  const unboxed = stripLeadingBoxSetClause(discStripped);
  if (unboxed.changed) {
    sawPressingNoise = true;
  }
  const working = unboxed.stripped;

  const editionSegments: string[] = [];
  let baseOut = '';
  let editionOut = '';
  let i = 0;
  const ends = computeBracketEnds(working);

  while (i < working.length) {
    const ch = working[i]!;
    if (openToCloseBracket(ch) !== null) {
      const j = ends[i]!;
      if (j > 0) {
        const groupText = working.slice(i, j);
        const inner = working.slice(i + 1, j - 1).trim();
        const hasPrecedingTitle = normalizeForComparison(baseOut).length >= 2;

        if (!inner) {
          sawPressingNoise = true;
          i = j;
          continue;
        }
        if (isDistinctWorkSegment(inner) || (!hasPrecedingTitle && !isEditionNoiseSegment(inner))) {
          // Class 1 distinct work (or leading title parenthetical like "(What's the Story) Morning Glory?")
          baseOut += groupText;
          editionOut += groupText;
          i = j;
          continue;
        }
        if (isEditionOverrideSegment(inner)) {
          // Class 3 special/deluxe/anniversary/remix override candidate
          editionSegments.push(inner);
          editionOut += groupText;
          i = j;
          continue;
        }
        // Class 2 pressing / year / format / remaster / custom note -> folds directly into base
        sawPressingNoise = true;
        i = j;
        continue;
      }
    }
    baseOut += ch;
    editionOut += ch;
    i += 1;
  }

  baseOut = collapseSpaces(baseOut);
  editionOut = collapseSpaces(editionOut);

  // Check trailing unbracketed "- <clause>" or ": <clause>" (e.g. "Abbey Road - Super Deluxe Edition")
  const baseSepIdx = findTrailingEditionSeparator(baseOut);
  if (baseSepIdx > 0) {
    const head = baseOut.slice(0, baseSepIdx).trim();
    const tail = baseOut.slice(baseSepIdx).replace(/^[\s\-–—:]+/, '').trim();
    if (normalizeForComparison(head).length >= 2 && !isDistinctWorkSegment(tail)) {
      if (isEditionOverrideSegment(tail)) {
        editionSegments.push(tail);
        baseOut = head;
      } else if (isEditionNoiseSegment(tail)) {
        sawPressingNoise = true;
        baseOut = head;
        const edSepIdx = findTrailingEditionSeparator(editionOut);
        if (edSepIdx > 0) {
          const edTail = editionOut.slice(edSepIdx).replace(/^[\s\-–—:]+/, '').trim();
          if (!isEditionOverrideSegment(edTail) && isEditionNoiseSegment(edTail)) {
            editionOut = editionOut.slice(0, edSepIdx).trim();
          }
        }
      }
    }
  }

  // Guard against stripping an album whose entire title was a parenthetical/keyword
  if (normalizeForComparison(baseOut).length < 2) {
    return {
      baseAlbumTitle: working,
      editionAlbumTitle: working,
      editionSignature: '',
      variantClass: sawPressingNoise ? 'inherited-pressing' : 'base',
    };
  }

  // Re-check leading box-set prefix if brackets initially obscured it
  const postBox = stripLeadingBoxSetClause(baseOut);
  if (postBox.changed && normalizeForComparison(postBox.stripped).length >= 2) {
    baseOut = postBox.stripped;
    sawPressingNoise = true;
  }

  const editionSignature = normalizeEditionSignatureSegments(editionSegments);
  if (editionSegments.length > 0 && editionSignature.length > 0) {
    return {
      baseAlbumTitle: collapseSpaces(baseOut),
      editionAlbumTitle: collapseSpaces(editionOut) || collapseSpaces(baseOut),
      editionSignature,
      variantClass: 'edition-override',
    };
  }

  return {
    baseAlbumTitle: collapseSpaces(baseOut),
    editionAlbumTitle: collapseSpaces(baseOut),
    editionSignature: '',
    variantClass: sawPressingNoise ? 'inherited-pressing' : 'base',
  };
}

function buildTextBaseKey(rawArtist: string, fullArtist: string, baseAlbumTitle: string): string {
  const normAlbum = normalizeForComparison(baseAlbumTitle);
  if (!normAlbum || normAlbum.length < 2) return '';

  if (GENERIC_ARTISTS.has(rawArtist)) {
    if (COMPILATION_ARTISTS.has(rawArtist) && normAlbum.length >= 5) {
      return `va:${normAlbum}`;
    }
    return '';
  }

  const normArtist = normalizeArtistForComparison(fullArtist);
  if (!normArtist) return '';
  return `alb:${normArtist}|||${normAlbum}`;
}

function buildEditionKeyFromTextBase(textBaseKey: string, editionSignature: string): string {
  if (textBaseKey.startsWith('alb:')) {
    return `ed:${textBaseKey.slice(4)}|||${editionSignature}`;
  }
  if (textBaseKey.startsWith('va:')) {
    return `ed:va|||${textBaseKey.slice(3)}|||${editionSignature}`;
  }
  return `${textBaseKey}|||ed:${editionSignature}`;
}

/**
 * Classifies album metadata into its canonical `baseKey`, `effectiveKey`, and
 * 3-class inheritance tier (`'base'`, `'inherited-pressing'`, `'edition-override'`).
 */
export function resolveOnlineAlbumIdentity(meta: OnlineArtworkMetadata): OnlineAlbumIdentity {
  const parts = classifyAlbumTitleParts(meta.album);
  const cleanedArtist = stripArtistParentheticals(meta.artist);
  const rawArtist = cleanedArtist.toLowerCase();
  const textBaseKey = buildTextBaseKey(rawArtist, cleanedArtist, parts.baseAlbumTitle);

  if (isValidMusicBrainzId(meta.mbReleaseGroupId)) {
    const rgKey = `mb-rg:${meta.mbReleaseGroupId.trim().toLowerCase()}`;
    if (parts.variantClass === 'edition-override') {
      const edKey = isValidMusicBrainzId(meta.mbAlbumId)
        ? `mb-rel:${meta.mbAlbumId.trim().toLowerCase()}`
        : textBaseKey
          ? buildEditionKeyFromTextBase(textBaseKey, parts.editionSignature)
          : `${rgKey}|||ed:${parts.editionSignature}`;
      return {
        baseKey: rgKey,
        effectiveKey: edKey,
        secondaryBaseKey: textBaseKey || undefined,
        variantClass: 'edition-override',
        baseAlbumTitle: parts.baseAlbumTitle,
        editionAlbumTitle: parts.editionAlbumTitle,
        editionSignature: parts.editionSignature,
      };
    }
    return {
      baseKey: rgKey,
      effectiveKey: rgKey,
      secondaryBaseKey: textBaseKey || undefined,
      variantClass: parts.variantClass,
      baseAlbumTitle: parts.baseAlbumTitle,
      editionAlbumTitle: parts.editionAlbumTitle,
      editionSignature: '',
    };
  }

  if (isValidMusicBrainzId(meta.mbAlbumId)) {
    const relKey = `mb-rel:${meta.mbAlbumId.trim().toLowerCase()}`;
    return {
      baseKey: textBaseKey || relKey,
      effectiveKey: relKey,
      variantClass: parts.variantClass,
      baseAlbumTitle: parts.baseAlbumTitle,
      editionAlbumTitle: parts.editionAlbumTitle,
      editionSignature: parts.editionSignature,
    };
  }

  if (!textBaseKey) {
    return {
      baseKey: '',
      effectiveKey: '',
      variantClass: 'base',
      baseAlbumTitle: parts.baseAlbumTitle,
      editionAlbumTitle: parts.editionAlbumTitle,
      editionSignature: '',
    };
  }

  const effectiveKey =
    parts.variantClass === 'edition-override'
      ? buildEditionKeyFromTextBase(textBaseKey, parts.editionSignature)
      : textBaseKey;

  return {
    baseKey: textBaseKey,
    effectiveKey,
    variantClass: parts.variantClass,
    baseAlbumTitle: parts.baseAlbumTitle,
    editionAlbumTitle: parts.editionAlbumTitle,
    editionSignature: parts.editionSignature,
  };
}

/**
 * Builds a stable deduplication key for online artwork lookups:
 * - Class 1 & Class 2 variants return `baseKey` so all discs, remasters, and
 *   custom bracket pressings share one remote lookup and cache entry.
 * - Class 3 edition-override candidates return their distinct `ed:...` key while
 *   inheriting `baseKey` via `resolveOnlineAlbumIdentity`.
 * Returns empty string if metadata is too weak/generic to query safely.
 */
export function canonicalOnlineAlbumKey(meta: OnlineArtworkMetadata): string {
  return resolveOnlineAlbumIdentity(meta).effectiveKey;
}

/**
 * Checks whether a catalog entry matches a requested Class 3 `editionSignature`
 * (e.g., `"deluxe"` matches `"Rumours (Deluxe Edition)"` but NOT `"Rumours (Super Deluxe Edition)"`,
 * and `"super deluxe"` matches `"Rumours (Super Deluxe Edition)"`).
 */
export function doesCandidateMatchEdition(
  requestedEditionSignature: string,
  candidateCollectionName: string,
): boolean {
  if (!requestedEditionSignature) return false;
  const candSig = extractEditionSignature(candidateCollectionName);
  if (!candSig) return false;
  if (candSig === requestedEditionSignature) return true;

  const reqTokens = new Set(requestedEditionSignature.split(' ').filter(Boolean));
  const candTokens = new Set(candSig.split(' ').filter(Boolean));
  if (reqTokens.size === 0 || candTokens.size === 0) return false;

  // Prevent "deluxe" from silently picking "super deluxe" when both exist separately
  if (reqTokens.has('deluxe') !== candTokens.has('deluxe')) return false;
  if (reqTokens.has('super') !== candTokens.has('super')) return false;

  for (const tok of reqTokens) {
    if (!candTokens.has(tok)) return false;
  }
  return true;
}

/**
 * Returns true when a catalog candidate carries a Class 1 distinct-work trait
 * (`Live`, `Demo`, `Karaoke`, `Tribute`, `Instrumental`, `Remixes`) that the
 * queried album lacks, preventing studio albums from matching live/karaoke covers.
 */
function hasConflictingWorkQualifiers(rawQueryAlbum: string, rawCandidateAlbum: string): boolean {
  const queryAlbum = clampTagText(rawQueryAlbum);
  const candidateAlbum = clampTagText(rawCandidateAlbum);
  const qLive = /\b(live|unplugged|concert)\b/i.test(queryAlbum);
  const cLive = /\blive\b/i.test(candidateAlbum);
  if (cLive && !qLive) return true;

  const qAcoustic = /\b(acoustic|unplugged)\b/i.test(queryAlbum);
  const cAcoustic = /\b(acoustic|unplugged)\b/i.test(candidateAlbum);
  if (cAcoustic && !qAcoustic && !qLive) return true;

  const qDemo = /\bdemo(s)?\b/i.test(queryAlbum);
  const cDemo = /\bdemo(s)?\b/i.test(candidateAlbum);
  if (cDemo !== qDemo) return true;

  const qKaraoke = /\b(karaoke|tribute)\b/i.test(queryAlbum);
  const cKaraoke = /\b(karaoke|tribute)\b/i.test(candidateAlbum);
  if (cKaraoke && !qKaraoke) return true;

  const qInstr = /\binstrumental(s)?\b/i.test(queryAlbum);
  const cInstr = /\binstrumental(s)?\b/i.test(candidateAlbum);
  if (cInstr && !qInstr) return true;

  const qRemixes = /\bremixes\b/i.test(queryAlbum);
  const cRemixes = /\bremixes\b/i.test(candidateAlbum);
  if (cRemixes && !qRemixes) return true;

  return false;
}

function tokenOverlapRatio(a: string, b: string): number {
  const setA = new Set(a.split(' ').filter(Boolean));
  const setB = new Set(b.split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const tok of setA) {
    if (setB.has(tok)) shared += 1;
  }
  return shared / Math.max(setA.size, setB.size);
}

const SOUNDTRACK_SUFFIX_REGEX =
  /\b(original\s+(motion\s+picture|tv\s+movie|film|broadway\s+cast)?\s*soundtrack|music\s+from(\s+and\s+inspired\s+by)?\s+the\s+motion\s+picture|motion\s+picture\s+soundtrack|soundtrack|ost)\b/gi;

function stripSoundtrackDescriptor(normalizedAlbum: string): string {
  return collapseSpaces(normalizedAlbum.replace(SOUNDTRACK_SUFFIX_REGEX, ' '));
}

interface ParsedInstallment {
  readonly kind: string;
  readonly num: number;
}

interface CanonicalInstallmentForm {
  readonly canonical: string;
  readonly installments: readonly ParsedInstallment[];
  /** Base title with a single trailing `vol 1` / `part 1` stripped (only when remaining title >= 2 chars). */
  readonly withoutTrailingFirst: string | null;
}

const INSTALLMENT_KIND: Readonly<Record<string, string>> = {
  vol: 'vol',
  volume: 'vol',
  pt: 'part',
  part: 'part',
  book: 'book',
  act: 'act',
  chapter: 'chapter',
  phase: 'phase',
};

const ROMAN_INSTALLMENT: Readonly<Record<string, number>> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
  xi: 11,
  xii: 12,
  xiii: 13,
  xiv: 14,
  xv: 15,
  xvi: 16,
  xvii: 17,
  xviii: 18,
  xix: 19,
  xx: 20,
};

function parseInstallmentNumber(token: string): number | null {
  if (/^\d{1,3}$/.test(token)) {
    const n = Number(token);
    return n >= 1 ? n : null;
  }
  return ROMAN_INSTALLMENT[token] ?? null;
}

/**
 * Linear-time token scan that canonicalizes installment markers (`Volume II` -> `vol 2`,
 * `Pt. 1` -> `part 1`) and extracts any trailing first-volume/part stem so unnumbered
 * original first releases (`Closer to the Music`) match retroactively numbered catalog
 * entries (`Closer to the Music Vol. 1`) without ever matching `Vol. 2+`.
 */
function canonicalizeInstallments(normalizedAlbum: string): CanonicalInstallmentForm {
  const tokens = normalizedAlbum.split(' ').filter(Boolean);
  const outTokens: string[] = [];
  const installments: ParsedInstallment[] = [];
  let lastInstallmentStart = -1;
  let lastInstallmentEnd = -1;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const kind = INSTALLMENT_KIND[tok];
    const nextTok = tokens[i + 1];
    if (kind && nextTok !== undefined) {
      const num = parseInstallmentNumber(nextTok);
      if (num !== null) {
        lastInstallmentStart = outTokens.length;
        outTokens.push(kind, String(num));
        installments.push({ kind, num });
        i += 1;
        // Capture multi-volume pairs like "Vol. 1 & 2" / "Vol. 1 to 2" or trailing "Vol. 1-2"
        const afterTok = tokens[i + 1];
        if ((afterTok === 'and' || afterTok === 'to') && tokens[i + 2] !== undefined) {
          const secondNum = parseInstallmentNumber(tokens[i + 2]!);
          if (secondNum !== null && secondNum !== num) {
            outTokens.push(afterTok, String(secondNum));
            installments.push({ kind, num: secondNum });
            i += 2;
          }
        } else if (afterTok !== undefined && i + 1 === tokens.length - 1) {
          const secondNum = parseInstallmentNumber(afterTok);
          if (secondNum !== null && secondNum > num) {
            outTokens.push(String(secondNum));
            installments.push({ kind, num: secondNum });
            i += 1;
          }
        }
        lastInstallmentEnd = outTokens.length;
        continue;
      }
    }
    outTokens.push(tok);
  }

  const canonical = outTokens.join(' ');
  let withoutTrailingFirst: string | null = null;
  if (
    installments.length === 1 &&
    (installments[0]!.kind === 'vol' || installments[0]!.kind === 'part') &&
    installments[0]!.num === 1 &&
    lastInstallmentEnd === outTokens.length &&
    lastInstallmentStart > 0
  ) {
    const stripped = outTokens.slice(0, lastInstallmentStart).join(' ');
    if (stripped.length >= 2) {
      withoutTrailingFirst = stripped;
    }
  }
  return { canonical, installments, withoutTrailingFirst };
}

function hasConflictingInstallments(
  qInst: readonly ParsedInstallment[],
  cInst: readonly ParsedInstallment[],
): boolean {
  if (qInst.length === 0 && cInst.length === 0) return false;
  if (qInst.length === 0) {
    return !(
      cInst.length === 1 &&
      (cInst[0]!.kind === 'vol' || cInst[0]!.kind === 'part') &&
      cInst[0]!.num === 1
    );
  }
  if (cInst.length === 0) {
    return !(
      qInst.length === 1 &&
      (qInst[0]!.kind === 'vol' || qInst[0]!.kind === 'part') &&
      qInst[0]!.num === 1
    );
  }
  if (qInst.length !== cInst.length) return true;
  for (let i = 0; i < qInst.length; i++) {
    if (qInst[i]!.kind !== cInst[i]!.kind || qInst[i]!.num !== cInst[i]!.num) {
      return true;
    }
  }
  return false;
}

function isImplicitFirstInstallmentMatch(
  qForm: CanonicalInstallmentForm,
  cForm: CanonicalInstallmentForm,
): boolean {
  return (
    (cForm.withoutTrailingFirst !== null && cForm.withoutTrailingFirst === qForm.canonical) ||
    (qForm.withoutTrailingFirst !== null && qForm.withoutTrailingFirst === cForm.canonical)
  );
}

/**
 * Scores how well a remote catalog entry matches the requested album (0..100).
 * Rejects artist mismatches, conflicting Class 1 work traits, and conflicting
 * volume/part numbers strictly so unrelated, live/karaoke, or Vol. 2+ releases
 * never overwrite the requested album cover.
 */
export function scoreAlbumMatch(
  rawQuery: { readonly artist: string; readonly album: string },
  rawCandidate: { readonly artistName: string; readonly collectionName: string },
): number {
  const query = { artist: clampTagText(rawQuery.artist), album: clampTagText(rawQuery.album) };
  const candidate = {
    artistName: clampTagText(rawCandidate.artistName),
    collectionName: clampTagText(rawCandidate.collectionName),
  };
  if (hasConflictingWorkQualifiers(query.album, candidate.collectionName)) {
    return 0;
  }

  const isCompilation = isCompilationArtist(query.artist);

  const qArtist = normalizeArtistForComparison(query.artist);
  const cArtist = normalizeArtistForComparison(candidate.artistName);

  let artistScore = 0;
  if (isCompilation) {
    artistScore = cArtist.includes('various') || cArtist === '' ? 40 : 30;
  } else {
    if (!qArtist || !cArtist) return 0;
    if (qArtist === cArtist) {
      artistScore = 50;
    } else if (cArtist.includes(qArtist) || qArtist.includes(cArtist)) {
      artistScore = 40;
    } else {
      const overlap = tokenOverlapRatio(qArtist, cArtist);
      if (overlap >= 0.75) artistScore = 35;
      else return 0; // Hard artist mismatch
    }
  }

  const qIdentity = classifyAlbumTitleParts(query.album);
  const cIdentity = classifyAlbumTitleParts(candidate.collectionName);

  const qAlbumRaw = normalizeForComparison(stripDiscSuffix(query.album));
  const qAlbumClean = normalizeForComparison(qIdentity.baseAlbumTitle);
  const cAlbumRaw = normalizeForComparison(stripDiscSuffix(candidate.collectionName));
  const cAlbumClean = normalizeForComparison(cIdentity.baseAlbumTitle);

  if (!qAlbumClean || !cAlbumClean) return 0;

  const qCleanForm = canonicalizeInstallments(qAlbumClean);
  const cCleanForm = canonicalizeInstallments(cAlbumClean);
  if (hasConflictingInstallments(qCleanForm.installments, cCleanForm.installments)) {
    return 0;
  }

  const qBaseForm = canonicalizeInstallments(stripSoundtrackDescriptor(qAlbumClean));
  const cBaseForm = canonicalizeInstallments(stripSoundtrackDescriptor(cAlbumClean));

  let albumScore = 0;
  if (qAlbumRaw === cAlbumRaw) {
    albumScore = 50;
  } else if (qCleanForm.canonical === cCleanForm.canonical) {
    albumScore = 47;
  } else if (qBaseForm.canonical.length >= 2 && qBaseForm.canonical === cBaseForm.canonical) {
    albumScore = 46;
  } else if (
    isImplicitFirstInstallmentMatch(qCleanForm, cCleanForm) ||
    (qBaseForm.canonical.length >= 2 && isImplicitFirstInstallmentMatch(qBaseForm, cBaseForm))
  ) {
    albumScore = 45;
  } else if (
    cCleanForm.canonical.startsWith(`${qCleanForm.canonical} `) ||
    qCleanForm.canonical.startsWith(`${cCleanForm.canonical} `)
  ) {
    albumScore = 36;
  } else {
    const overlap = tokenOverlapRatio(qCleanForm.canonical, cCleanForm.canonical);
    if (overlap >= 0.8) albumScore = 34;
    else if (overlap >= 0.6 && !isCompilation) albumScore = 25;
    else return 0;
  }

  // Demote standalone "- Single" entries when querying a non-single album title
  if (
    /[\s\-–—:(]single[\s)\]]*$/i.test(candidate.collectionName) &&
    !/\bsingle\b/i.test(query.album)
  ) {
    albumScore = Math.max(0, albumScore - 8);
  }

  const total = artistScore + albumScore;
  if (isCompilation && albumScore < 45) return 0;
  return total;
}
