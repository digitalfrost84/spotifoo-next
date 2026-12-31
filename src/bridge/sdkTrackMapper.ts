import fb from 'foo-webview-sdk';
import type { PlaylistTrackPartial, Track as SdkTrack } from 'foo-webview-sdk';
import { clampRating } from '../domain/format';
import { normalizeDisplayDate } from '../domain/grouping';
import type { Track } from '../domain/types';

/**
 * Explicit `playlist.getTracks` field projection (foo_ui_webview2 v2.2+).
 * Narrowing each row to only the columns SpotiFoo Next displays skips heavy
 * host-side fields (`composer`, `comment`, `firstPlayed`, `lastPlayed`, `added`,
 * `artists`, `albumArtists`, `albumId`, `sampleRate`, `channels`, `fileSize`),
 * cutting C++ Title Formatting evaluations and IPC JSON payload size sharply.
 */
export const PLAYLIST_TRACK_FIELDS: string[] = [
  'absolutePath',
  'subsong',
  'title',
  'artist',
  'album',
  'albumArtist',
  'genre',
  'date',
  'trackNumber',
  'discNumber',
  'duration',
  'bitrate',
  'sampleRate',
  'codec',
];

/**
 * Minimal host-evaluated Title Formatting columns:
 * - `playCount`: foo_playcount `%play_count%` statistic (omitted in projected mode).
 * - `tagRating`: file-tag `$meta(rating)` (single System of Record for ratings,
 *   matching `setTrackRating()` and avoiding `foo_playcount` split-brain).
 * - `artist`: conditional fallback ONLY when raw `ARTIST` tag is absent (preserves
 *   foobar2000 CUE `PERFORMER`/`COMPOSER` fallback while emitting empty string for
 *   tagged tracks).
 * All other fields (`title`, `album`, `albumArtist`, `date`) come directly from
 * projected `file_info`; the folder is derived from the path at zero C++ TF cost.
 */
export const PLAYLIST_TRACK_FORMATS: Record<string, string> = {
  playCount: '%play_count%',
  tagRating: '$meta(rating)',
  artist: '$if($meta(artist),,[%artist%])',
  mbReleaseGroupId: '[%musicbrainz_releasegroupid%]',
  mbAlbumId: '[%musicbrainz_albumid%]',
  bitDepth: '[$info(bitspersample)]',
  label:
    '$if3($meta(label),$meta(publisher),$meta(organization),$meta(record label),$meta(discogs_label))',
  catalogNumber:
    '$if3($meta(catalognumber),$meta(catalog),$meta(catno),$meta(labelno),$meta(discogs_catalog))',
  media: '$if3($meta(media),$meta(source),$meta(mediatype),$meta(discogs_format))',
  releaseCountry: '$if3($meta(releasecountry),$meta(country),$meta(discogs_country))',
  originalDate: '$if3($meta(originalyear),$meta(originaldate),$meta(origyear))',
  dynamicRange: '$if3($meta(album dynamic range),$meta(dynamic range),$meta(dr))',
  comment: '$left([$meta(comment)],240)',
  rawDisc: '[$meta(discnumber)]',
  discSubtitle: '$if3($meta(discsubtitle),$meta(setsubtitle),$meta(discname),$meta(part))',
  rawTrack: '[$meta(tracknumber)]',
  replaygainAlbumGain: '[%replaygain_album_gain%]',
  replaygainAlbumPeak: '[%replaygain_album_peak%]',
};

const PACKED_FORMAT_KEYS = [
  'playCount',
  'tagRating',
  'artist',
  'mbReleaseGroupId',
  'mbAlbumId',
  'bitDepth',
  'label',
  'catalogNumber',
  'media',
  'releaseCountry',
  'originalDate',
  'dynamicRange',
  'comment',
  'rawDisc',
  'discSubtitle',
  'rawTrack',
  'replaygainAlbumGain',
  'replaygainAlbumPeak',
] as const;

export const PLAYLIST_TRACK_PACKED_FORMAT_KEY = '_p';

/**
 * Single packed Title Formatting expression joining all `PLAYLIST_TRACK_FORMATS`
 * columns with ASCII Unit Separator (`$char(31)` / `\x1f`). Cuts per-track JSON
 * keys from 18 to 1 and reduces host TF IPC time & payload by ~30%+.
 */
export const PLAYLIST_TRACK_PACKED_FORMATS: Record<string, string> = {
  [PLAYLIST_TRACK_PACKED_FORMAT_KEY]: PACKED_FORMAT_KEYS.map(
    (key) => PLAYLIST_TRACK_FORMATS[key]!,
  ).join('$char(31)'),
};

export const MAX_SURGICAL_METADB_HANDLES = 500;
export const METADB_GET_TRACKS_AT_CHUNK = 250;
export const METADB_FALLBACK_MAX_ROWS = 20;

export interface PendingMetadbBatch {
  handles: Set<string>;
  truncated: boolean;
  hasNonHook: boolean;
  hasHook: boolean;
}

export function cleanFormatValue(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  return trimmed === '?' ? '' : trimmed;
}

/**
 * Checks whether a raw SDK track payload carries an explicit play count
 * (either direct numeric `playCount`, packed `_p` slot 0, or legacy `formats.playCount`).
 */
export function hasExplicitPlayCountFormat(
  raw: Partial<SdkTrack & PlaylistTrackPartial>,
): boolean {
  if ('playCount' in raw && typeof raw.playCount === 'number' && Number.isFinite(raw.playCount)) {
    return true;
  }
  const fmt = raw.formats;
  if (!fmt) return false;
  const packedRaw = fmt[PLAYLIST_TRACK_PACKED_FORMAT_KEY];
  if (typeof packedRaw === 'string') {
    const sep = packedRaw.indexOf('\x1f');
    const slot0 = sep >= 0 ? packedRaw.slice(0, sep) : packedRaw;
    return cleanFormatValue(slot0).length > 0;
  }
  return cleanFormatValue(fmt.playCount).length > 0;
}

function parseFormatPlayCount(value: string | undefined): number {
  const clean = cleanFormatValue(value);
  if (!clean) return 0;
  const parsed = Number.parseInt(clean, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseFormatRating(value: string | undefined): number {
  const clean = cleanFormatValue(value);
  if (!clean) return 0;
  const parsed = Number.parseInt(clean, 10);
  return Number.isFinite(parsed) ? clampRating(parsed) : 0;
}

export function mapSdkTrack(t: Partial<SdkTrack & PlaylistTrackPartial>, index: number): Track {
  const path = t.absolutePath || t.path || t.handle || `track:${index}`;
  const fmt = t.formats;
  const packedRaw = fmt?.[PLAYLIST_TRACK_PACKED_FORMAT_KEY];
  const packed = typeof packedRaw === 'string' ? packedRaw.split('\x1f') : null;
  const fmtPlayCount = packed !== null ? packed[0] : fmt?.playCount;
  const fmtTagRating = packed !== null ? packed[1] : fmt?.tagRating;
  const fmtArtist = cleanFormatValue(packed !== null ? packed[2] : fmt?.artist);
  const mbReleaseGroupId =
    cleanFormatValue(packed !== null ? packed[3] : fmt?.mbReleaseGroupId) || undefined;
  const mbAlbumId = cleanFormatValue(packed !== null ? packed[4] : fmt?.mbAlbumId) || undefined;
  const rawBitDepth = Number.parseInt(
    cleanFormatValue(packed !== null ? packed[5] : fmt?.bitDepth),
    10,
  );
  const bitDepth = Number.isFinite(rawBitDepth) && rawBitDepth > 0 ? rawBitDepth : undefined;
  const sampleRate =
    typeof t.sampleRate === 'number' && Number.isFinite(t.sampleRate) && t.sampleRate > 0
      ? Math.floor(t.sampleRate)
      : undefined;
  const label = cleanFormatValue(packed !== null ? packed[6] : fmt?.label) || undefined;
  const catalogNumber =
    cleanFormatValue(packed !== null ? packed[7] : fmt?.catalogNumber) || undefined;
  const media = cleanFormatValue(packed !== null ? packed[8] : fmt?.media) || undefined;
  const releaseCountry =
    cleanFormatValue(packed !== null ? packed[9] : fmt?.releaseCountry) || undefined;
  const originalDate =
    cleanFormatValue(packed !== null ? packed[10] : fmt?.originalDate) || undefined;
  const dynamicRange =
    cleanFormatValue(packed !== null ? packed[11] : fmt?.dynamicRange) || undefined;
  const comment = cleanFormatValue(packed !== null ? packed[12] : fmt?.comment) || undefined;
  const rawDisc = cleanFormatValue(packed !== null ? packed[13] : fmt?.rawDisc) || undefined;
  const discSubtitle =
    cleanFormatValue(packed !== null ? packed[14] : fmt?.discSubtitle) || undefined;
  const rawTrack = cleanFormatValue(packed !== null ? packed[15] : fmt?.rawTrack) || undefined;
  const replaygainAlbumGain =
    cleanFormatValue(packed !== null ? packed[16] : fmt?.replaygainAlbumGain) || undefined;
  const replaygainAlbumPeak =
    cleanFormatValue(packed !== null ? packed[17] : fmt?.replaygainAlbumPeak) || undefined;

  const artist = t.artist || fmtArtist || '';
  const rawAlbumArtist = t.albumArtist || '';
  const subsong = typeof t.subsong === 'number' && t.subsong > 0 ? t.subsong : 0;
  const rawPlayCount =
    'playCount' in t && typeof t.playCount === 'number' && Number.isFinite(t.playCount)
      ? Math.max(0, Math.floor(t.playCount))
      : parseFormatPlayCount(fmtPlayCount);
  const hasTagRatingFormat =
    packed !== null ||
    (fmt !== undefined && Object.prototype.hasOwnProperty.call(fmt, 'tagRating'));
  const resolvedRating = hasTagRatingFormat
    ? parseFormatRating(fmtTagRating)
    : clampRating(t.rating ?? 0);

  return {
    id: t.handle || (subsong > 0 ? `${path}|subsong:${subsong}` : path),
    playlistIndex: index,
    path,
    subsong,
    title: t.title || path.split(/[\\/]/).pop() || 'Untitled',
    artist,
    albumArtist: rawAlbumArtist,
    album: t.album || '',
    trackNumber: t.trackNumber ?? 0,
    discNumber: t.discNumber ?? 1,
    date: normalizeDisplayDate(t.date || ''),
    genre: t.genre || '',
    duration: t.duration ?? 0,
    bitrate: t.bitrate ?? 0,
    codec: t.codec || '',
    sampleRate,
    bitDepth,
    rating: resolvedRating,
    playCount: rawPlayCount,
    mbReleaseGroupId,
    mbAlbumId,
    label,
    catalogNumber,
    media,
    releaseCountry,
    originalDate,
    dynamicRange,
    replaygainAlbumGain,
    replaygainAlbumPeak,
    comment,
    rawDisc,
    discSubtitle,
    rawTrack,
  };
}

export function extractProbeHandle(probe: unknown): string {
  if (!probe || typeof probe !== 'object' || !('tracks' in probe)) return '';
  const tracks = (probe as { tracks?: unknown }).tracks;
  if (!Array.isArray(tracks) || tracks.length === 0) return '';
  const first = tracks[0] as { handle?: string; absolutePath?: string; path?: string } | undefined;
  if (!first) return '';
  return first.handle || first.absolutePath || first.path || '';
}

export function trackMatchesHandle(track: Track | undefined, handle: string): boolean {
  if (!track || !handle) return false;
  return track.id === handle || track.path === handle;
}

export function tracksSnapshotsEqual(a: readonly Track[], b: readonly Track[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ta = a[i]!;
    const tb = b[i]!;
    if (
      ta.id !== tb.id ||
      ta.path !== tb.path ||
      ta.subsong !== tb.subsong ||
      ta.title !== tb.title ||
      ta.artist !== tb.artist ||
      ta.album !== tb.album ||
      ta.albumArtist !== tb.albumArtist ||
      ta.duration !== tb.duration ||
      ta.rating !== tb.rating ||
      ta.playCount !== tb.playCount ||
      ta.date !== tb.date ||
      ta.trackNumber !== tb.trackNumber ||
      ta.discNumber !== tb.discNumber ||
      ta.label !== tb.label ||
      ta.catalogNumber !== tb.catalogNumber ||
      ta.media !== tb.media ||
      ta.releaseCountry !== tb.releaseCountry ||
      ta.originalDate !== tb.originalDate ||
      ta.dynamicRange !== tb.dynamicRange ||
      ta.replaygainAlbumGain !== tb.replaygainAlbumGain ||
      ta.replaygainAlbumPeak !== tb.replaygainAlbumPeak ||
      ta.bitDepth !== tb.bitDepth ||
      ta.sampleRate !== tb.sampleRate ||
      ta.rawDisc !== tb.rawDisc ||
      ta.discSubtitle !== tb.discSubtitle ||
      ta.rawTrack !== tb.rawTrack ||
      ta.genre !== tb.genre ||
      ta.codec !== tb.codec ||
      ta.bitrate !== tb.bitrate ||
      ta.mbReleaseGroupId !== tb.mbReleaseGroupId ||
      ta.mbAlbumId !== tb.mbAlbumId ||
      ta.comment !== tb.comment
    ) {
      return false;
    }
  }
  return true;
}

/** Invokes optional v2.3+ raw SDK methods gracefully without crashing on older hosts. */
export async function invokeSdkRaw<T>(
  method: string,
  params?: Record<string, unknown>,
): Promise<T | null> {
  try {
    const invoker = (
      fb as unknown as {
        invoke?: (m: string, p?: Record<string, unknown>) => Promise<unknown>;
      }
    ).invoke;
    if (typeof invoker !== 'function') return null;
    const res = await (params ? invoker(method, params) : invoker(method));
    return (res ?? null) as T | null;
  } catch {
    return null;
  }
}
