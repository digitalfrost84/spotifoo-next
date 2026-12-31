import type { AlbumReleaseInfo, AlbumReplayGainInfo, ReleaseMedium, Track } from './types';

const EXPLICIT_VINYL_MEDIA_RE = /\bvinyl\b/i;
const EXPLICIT_SACD_MEDIA_RE = /\bsacd\b/i;
const EXPLICIT_BLURAY_MEDIA_RE = /\bblu-?ray\b/i;
const EXPLICIT_DVD_MEDIA_RE = /\bdvd\b/i;
const EXPLICIT_CD_MEDIA_RE = /\b(cd|cdda|\d+cd|enhanced\s+cd)\b/i;
const EXPLICIT_WEB_MEDIA_RE =
  /\b(web(?:-?dl|\s+store)?|digital(?:\s+media)?|deezer|qobuz|hdtracks|bandcamp|7digital)\b/i;

const VINYL_TEXT_RE =
  /(?:\bvinyl(?:\s*rip)?\b|\bvinylrip\b|\bneedledrop\b|\bpbthal\b|\b\d+\s*x\s*lp\b|\blp[-_\s]rip\b)/i;

const VINYL_COMMENT_RE =
  /(?:\bvinyl(?:\s*rip)?\b|\bneedledrop\b|\bpbthal\b|\brip(?:ped)?\s+by\s+(?:wpw|valeron|thusly)\b|\bturntable\b|\btonearm\b|\bvpi\s+scoutmaster\b|\brega\s+p\d\b|\b\d+xlp\b|\boriginal\s+(?:uk|us|german|de|eu|jp|japan|aus)\s+pressing\b)/i;

const VINYL_CATNO_RE = /^[a-z]{2,8}\s*[-.]?\s*\d{2,6}\s*(?:lp|mlp|2lp|3lp)$/i;

const SACD_TEXT_RE = /\bsacd\b/i;

function extractFourDigitYear(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const match = /^(\d{4})(?:[-/.T\s]|$)/.exec(raw.trim());
  if (!match) return undefined;
  const yearNum = Number.parseInt(match[1]!, 10);
  if (!Number.isFinite(yearNum) || yearNum < 1900 || yearNum > 2100) return undefined;
  return match[1]!;
}

/**
 * Returns a 4-digit original release year only when valid (1900..2100) and
 * distinct from the displayed release year (e.g. 1976 original vs 2006 reissue).
 */
export function resolveOriginalYear(
  rawOriginalDate: string | undefined,
  displayDate: string,
): string | undefined {
  const orig = extractFourDigitYear(rawOriginalDate);
  if (!orig) return undefined;
  const shown = extractFourDigitYear(displayDate);
  if (shown && shown === orig) return undefined;
  return orig;
}

/**
 * Formats a concise hi-res badge (e.g. `24/96`, `24/192`, `24/88.2`, `24/48`)
 * only when the audio exceeds standard Red Book / 16-bit 48 kHz PCM.
 */
export function formatHiResBadge(
  bitDepth: number | undefined,
  sampleRate: number | undefined,
): string | undefined {
  const bd = typeof bitDepth === 'number' && Number.isFinite(bitDepth) ? Math.floor(bitDepth) : 0;
  const sr =
    typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? Math.floor(sampleRate) : 0;
  if (bd <= 16 && sr <= 48000) return undefined;
  if (sr <= 0 && bd <= 16) return undefined;

  if (sr > 0) {
    const khzRaw = sr / 1000;
    const khz = Number.isInteger(khzRaw)
      ? String(khzRaw)
      : khzRaw.toFixed(1).replace(/\.0$/, '');
    return bd > 0 ? `${bd}/${khz}` : `${khz} kHz`;
  }
  return bd > 16 ? `${bd}-bit` : undefined;
}

/**
 * Normalizes `ALBUM DYNAMIC RANGE` / `DR` tags into a compact `DR14` badge.
 */
export function normalizeDynamicRange(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = /^(?:dr\s*)?(\d{1,2})$/i.exec(raw.trim());
  if (!m) return undefined;
  const n = Number.parseInt(m[1]!, 10);
  if (!Number.isFinite(n) || n < 1 || n > 30) return undefined;
  return `DR${n}`;
}

const MAX_ABS_REPLAYGAIN_DB = 40;
const MAX_REPLAYGAIN_PEAK = 10;
const REPLAYGAIN_DB_RE = /^([+-]?\d{1,2}(?:\.\d{1,4})?)(?:\s*db)?$/i;
const REPLAYGAIN_PEAK_RE = /^(\d{1,2}(?:\.\d{1,8})?)$/;

/**
 * Parses a foobar2000 ReplayGain gain string (e.g. `-7.42 dB`, `+1.20 dB`, `−7,42 dB`,
 * `-0.00 dB`) into a finite numeric dB value within `[-40, +40]`.
 * Accepts minor human/locale formatting variations (Unicode minus, comma decimals,
 * optional `dB` suffix) while rejecting corrupt out-of-range values.
 */
export function parseReplayGainDb(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().replace(/\u2212/g, '-').replace(',', '.');
  if (!normalized || normalized === '?') return undefined;
  const m = REPLAYGAIN_DB_RE.exec(normalized);
  if (!m) return undefined;
  const val = Number.parseFloat(m[1]!);
  if (!Number.isFinite(val) || Math.abs(val) > MAX_ABS_REPLAYGAIN_DB) return undefined;
  return Object.is(val, -0) || val === 0 ? 0 : val;
}

/**
 * Parses a linear ReplayGain peak string (e.g. `0.988553`, `1.042180`) into a finite
 * positive amplitude ratio in `(0, 10]`. Rejects zero, negative, and corrupt values.
 */
export function parseReplayGainPeak(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().replace(',', '.');
  if (!normalized || normalized === '?') return undefined;
  const m = REPLAYGAIN_PEAK_RE.exec(normalized);
  if (!m) return undefined;
  const val = Number.parseFloat(m[1]!);
  if (!Number.isFinite(val) || val <= 0 || val > MAX_REPLAYGAIN_PEAK) return undefined;
  return val;
}

/**
 * Formats a dB gain with explicit sign (`+` for positive, typographic `−` for negative,
 * unsigned `0.0` / `0.00` when rounding to zero so `−0.0 dB` never appears).
 */
export function formatSignedDb(db: number, decimals: 1 | 2 = 1): string {
  if (!Number.isFinite(db)) {
    return `${(0).toFixed(decimals)} dB`;
  }
  const factor = decimals === 2 ? 100 : 10;
  const roundedAbs = Math.round(Math.abs(db) * factor) / factor;
  if (roundedAbs === 0) {
    return `${(0).toFixed(decimals)} dB`;
  }
  const absStr = roundedAbs.toFixed(decimals);
  return db < 0 ? `\u2212${absStr} dB` : `+${absStr} dB`;
}

/**
 * Formats a linear ReplayGain peak ratio to 3 decimals (e.g. `0.989`, `1.014`).
 */
export function formatReplayGainPeak(peak: number): string {
  if (!Number.isFinite(peak) || peak <= 0) return '';
  return peak.toFixed(3);
}

/**
 * Aggregates album-level ReplayGain metadata across a contiguous album group `[start, end)`.
 *
 * Honest representation:
 * - Never fabricates an album gain by averaging track gains when album RG is absent.
 * - Reports a compact range (`RG −8.1…−7.4 dB`) when tracks inside a merged multi-disc
 *   album carry distinct per-disc album gains.
 * - Appends coverage (`· 7/8`) whenever only a subset of tracks in the group are tagged.
 */
export function resolveAlbumReplayGain(
  tracks: readonly Track[],
  start: number,
  end: number,
): AlbumReplayGainInfo | undefined {
  const totalCount = Math.max(0, end - start);
  if (totalCount === 0) return undefined;

  let taggedCount = 0;
  let minGainDb = Number.POSITIVE_INFINITY;
  let maxGainDb = Number.NEGATIVE_INFINITY;
  let maxPeak = 0;
  let hasPeak = false;

  for (let idx = start; idx < end; idx++) {
    const t = tracks[idx]!;
    const gain = parseReplayGainDb(t.replaygainAlbumGain);
    if (gain !== undefined) {
      taggedCount += 1;
      if (gain < minGainDb) minGainDb = gain;
      if (gain > maxGainDb) maxGainDb = gain;
      const peak = parseReplayGainPeak(t.replaygainAlbumPeak);
      if (peak !== undefined) {
        hasPeak = true;
        if (peak > maxPeak) maxPeak = peak;
      }
    }
  }

  if (taggedCount === 0) return undefined;

  const minLabel = formatSignedDb(minGainDb, 1);
  const maxLabel = formatSignedDb(maxGainDb, 1);
  const isMixed = minLabel !== maxLabel;
  const isPartial = taggedCount < totalCount;

  const gainPart = isMixed
    ? `${minLabel.slice(0, -3)}\u2026${maxLabel}`
    : minLabel;
  const badgeLabel = isPartial
    ? `RG ${gainPart} \u00b7 ${taggedCount}/${totalCount}`
    : `RG ${gainPart}`;

  return {
    badgeLabel,
    minGainDb,
    maxGainDb,
    ...(hasPeak ? { maxPeak } : {}),
    taggedCount,
    totalCount,
    isMixed,
    isPartial,
  };
}

function extractFolderTail(trackPath: string | undefined): string {
  if (!trackPath) return '';
  let end = trackPath.length;
  const pipeIdx = trackPath.lastIndexOf('|');
  if (pipeIdx > 0 && /\|subsong:\d+$/i.test(trackPath.slice(pipeIdx))) {
    end = pipeIdx;
  }
  // Trim trailing slashes
  while (end > 0) {
    const c = trackPath.charCodeAt(end - 1);
    if (c === 92 || c === 47) end--;
    else break;
  }
  // Drop filename segment
  let sep1 = -1;
  for (let i = end - 1; i >= 0; i--) {
    const c = trackPath.charCodeAt(i);
    if (c === 92 || c === 47) {
      sep1 = i;
      break;
    }
  }
  if (sep1 <= 0) return '';
  let d1End = sep1;
  while (d1End > 0) {
    const c = trackPath.charCodeAt(d1End - 1);
    if (c === 92 || c === 47) d1End--;
    else break;
  }
  let sep2 = -1;
  for (let i = d1End - 1; i >= 0; i--) {
    const c = trackPath.charCodeAt(i);
    if (c === 92 || c === 47) {
      sep2 = i;
      break;
    }
  }
  const seg1 = trackPath.slice(sep2 + 1, d1End);
  if (sep2 <= 0) return seg1;
  let d2End = sep2;
  while (d2End > 0) {
    const c = trackPath.charCodeAt(d2End - 1);
    if (c === 92 || c === 47) d2End--;
    else break;
  }
  let sep3 = -1;
  for (let i = d2End - 1; i >= 0; i--) {
    const c = trackPath.charCodeAt(i);
    if (c === 92 || c === 47) {
      sep3 = i;
      break;
    }
  }
  const seg2 = trackPath.slice(sep3 + 1, d2End);
  return seg2 ? `${seg2}/${seg1}` : seg1;
}

/**
 * Detects an informative non-CD release medium (`vinyl`, `sacd`, `bluray`, `dvd`, `web`).
 *
 * Explicit `MEDIA`/`SOURCE` tags always take precedence — in particular, tags like
 * `CD (LP)` (long-play album on CD) are treated as CD (`undefined`) and never
 * misclassified as Vinyl.
 */
export function detectReleaseMedium(input: {
  media?: string;
  album?: string;
  path?: string;
  directory?: string;
  comment?: string;
  catalogNumber?: string;
}): ReleaseMedium | undefined {
  const media = (input.media ?? '').trim();
  if (media) {
    if (EXPLICIT_VINYL_MEDIA_RE.test(media)) return 'vinyl';
    if (EXPLICIT_SACD_MEDIA_RE.test(media)) return 'sacd';
    if (EXPLICIT_BLURAY_MEDIA_RE.test(media)) return 'bluray';
    if (EXPLICIT_DVD_MEDIA_RE.test(media)) return 'dvd';
    if (EXPLICIT_CD_MEDIA_RE.test(media)) return undefined;
    if (EXPLICIT_WEB_MEDIA_RE.test(media)) return 'web';
  }

  const album = (input.album ?? '').trim();
  const folder = input.directory?.trim() || extractFolderTail(input.path);
  const comment = (input.comment ?? '').trim();
  const catno = (input.catalogNumber ?? '').trim();

  if (
    VINYL_TEXT_RE.test(album) ||
    VINYL_TEXT_RE.test(folder) ||
    VINYL_COMMENT_RE.test(comment) ||
    (catno.length > 0 && VINYL_CATNO_RE.test(catno))
  ) {
    return 'vinyl';
  }

  if (SACD_TEXT_RE.test(album) || SACD_TEXT_RE.test(folder)) {
    return 'sacd';
  }

  return undefined;
}

/**
 * Formats a concise combined release label string (e.g. `Back on Black · Bobv098lp`
 * or `EMI · CP32-5109 · JP`).
 */
export function formatReleaseLabelCatalog(info: AlbumReleaseInfo): string {
  const parts: string[] = [];
  if (info.label) parts.push(info.label);
  if (info.catalogNumber) parts.push(info.catalogNumber);
  if (info.country && info.country.length <= 12) {
    const lowerJoined = parts.join(' ').toLowerCase();
    if (!lowerJoined.includes(info.country.toLowerCase())) {
      parts.push(info.country);
    }
  }
  return parts.join(' · ');
}

export function formatReleaseMediumLabel(medium: ReleaseMedium): string {
  switch (medium) {
    case 'vinyl':
      return 'Vinyl';
    case 'sacd':
      return 'SACD';
    case 'bluray':
      return 'Blu-ray';
    case 'dvd':
      return 'DVD';
    case 'web':
      return 'WEB';
  }
}

/**
 * Aggregates release metadata across a contiguous album group `[start, end)`.
 * Returns `undefined` when no distinguishing release metadata is present.
 */
export function resolveAlbumReleaseInfo(
  tracks: readonly Track[],
  start: number,
  end: number,
  displayDate: string,
): AlbumReleaseInfo | undefined {
  let label = '';
  let catalogNumber = '';
  let media = '';
  let country = '';
  let originalDate = '';
  let dynamicRange = '';
  let comment = '';
  let bitDepth = 0;
  let sampleRate = 0;

  for (let idx = start; idx < end; idx++) {
    const t = tracks[idx]!;
    if (!label && t.label) label = t.label.trim();
    if (!catalogNumber && t.catalogNumber) catalogNumber = t.catalogNumber.trim();
    if (!media && t.media) media = t.media.trim();
    if (!country && t.releaseCountry) country = t.releaseCountry.trim();
    if (!originalDate && t.originalDate) originalDate = t.originalDate.trim();
    if (!dynamicRange && t.dynamicRange) dynamicRange = t.dynamicRange.trim();
    if (!comment && t.comment) comment = t.comment.trim();
    if (typeof t.bitDepth === 'number' && t.bitDepth > bitDepth) bitDepth = t.bitDepth;
    if (typeof t.sampleRate === 'number' && t.sampleRate > sampleRate) sampleRate = t.sampleRate;
  }

  const first = tracks[start]!;
  const medium = detectReleaseMedium({
    media,
    album: first.album,
    path: first.path,
    directory: first.directory,
    comment,
    catalogNumber,
  });
  const hiResLabel = formatHiResBadge(bitDepth, sampleRate);
  const normalizedDr = normalizeDynamicRange(dynamicRange);
  const replayGain = resolveAlbumReplayGain(tracks, start, end);
  const originalYear = resolveOriginalYear(originalDate, displayDate);

  if (
    !medium &&
    !hiResLabel &&
    !label &&
    !catalogNumber &&
    !country &&
    !normalizedDr &&
    !replayGain &&
    !originalYear
  ) {
    return undefined;
  }

  return {
    ...(medium ? { medium } : {}),
    ...(hiResLabel ? { hiResLabel } : {}),
    ...(label ? { label } : {}),
    ...(catalogNumber ? { catalogNumber } : {}),
    ...(country ? { country } : {}),
    ...(normalizedDr ? { dynamicRange: normalizedDr } : {}),
    ...(replayGain ? { replayGain } : {}),
    ...(originalYear ? { originalYear } : {}),
  };
}
