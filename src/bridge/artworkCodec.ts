import {
  DEFAULT_MAX_SINGLE_BLOB_BYTES,
  type ArtworkBucket,
} from './artworkIdbStore';

export type { ArtworkBucket };

export const ARTWORK_THUMB_BUCKET: ArtworkBucket = 128;
export const ARTWORK_LARGE_BUCKET: ArtworkBucket = 512;

export type ArtworkPriority = 'critical' | 'visible' | 'prefetch';

export interface ArtworkCacheStats {
  readonly persistent: boolean;
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly l1ListEntries: number;
  readonly l1LargeEntries: number;
  readonly l1Hits: number;
  readonly l2Hits: number;
  readonly hostFetches: number;
  readonly hostErrors: number;
  readonly onlineHits?: number;
  readonly onlineErrors?: number;
}

export interface ArtworkFetchResult {
  readonly kind: 'ok' | 'not-found' | 'transient-error' | 'transport-unavailable';
  readonly bytes?: Uint8Array;
  readonly mimeType?: string;
  readonly etag?: string | null;
}

export type ArtworkBinaryFetcher = (
  trackPath: string,
  bucket: ArtworkBucket,
  signal: AbortSignal,
) => Promise<ArtworkFetchResult>;

export interface ArtworkWarmTarget {
  readonly trackPath: string;
  /** True when this album group belongs to the active playlist (warmed first with hysteresis protection). */
  readonly isActivePlaylist?: boolean;
}

export interface ArtworkWarmProgress {
  readonly active: boolean;
  readonly phase: 'idle' | 'scanning' | 'warming';
  /** Monotonically increasing count of processed uncached targets (`0..total`). */
  readonly processed: number;
  /** Fixed target count for the active `'warming'` phase (`0` while `'idle'` / `'scanning'`). */
  readonly total: number;
  /** Newly persisted local covers in this run. */
  readonly added: number;
  /** Current persistent L2 entry count. */
  readonly entryCount: number;
  /** Current persistent L2 byte size. */
  readonly totalBytes: number;
}

export interface ArtworkWarmOutcome {
  readonly persistent: boolean;
  readonly added: number;
  readonly alreadyCached: number;
  readonly checked: number;
  readonly missing: number;
  readonly errors: number;
  readonly cancelled: boolean;
  readonly cappedByBudget: boolean;
  readonly entryCount: number;
  readonly totalBytes: number;
}

export const IDLE_ARTWORK_WARM_PROGRESS: ArtworkWarmProgress = {
  active: false,
  phase: 'idle',
  processed: 0,
  total: 0,
  added: 0,
  entryCount: 0,
  totalBytes: 0,
};

export const GENERIC_NON_ALBUM_TITLES = new Set([
  '',
  'single',
  'singles',
  'unknown',
  'unknown album',
  '[unknown]',
  'untitled',
  'various',
  'tracks',
]);

// Valid 43-byte 1x1 GIF sentinel allowing tiny persistent `online:alias:<editionKey>`
// pointer records inside schema-v1 `StoredArtworkRecord` without duplicating JPEG blobs.
export const ALIAS_SENTINEL_GIF_BYTES = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
]);

/** Quantizes arbitrary display sizes into 2 stable cache buckets (`128` list / `512` now-playing). */
export function quantizeArtworkSize(maxSize?: number): ArtworkBucket {
  if (typeof maxSize === 'number' && Number.isFinite(maxSize) && maxSize > 160) {
    return ARTWORK_LARGE_BUCKET;
  }
  return ARTWORK_THUMB_BUCKET;
}

/** Strips `|subsong:N` and normalizes Windows/POSIX casing so subsongs share one cover key. */
export function normalizeArtworkPathKey(trackPath: string): string {
  const trimmed = trackPath.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\|subsong:\d+$/i, '').toLowerCase();
}

export function artworkCacheKey(trackPath: string, maxSize?: number): string {
  const bucket = quantizeArtworkSize(maxSize);
  const pathKey = normalizeArtworkPathKey(trackPath);
  return `${bucket}:${pathKey}`;
}

export function onlineAlbumStorageKey(bucket: ArtworkBucket, albumKey: string): string {
  return `online:${bucket}:${albumKey}`;
}

export function onlineAlbumAliasStorageKey(albumKey: string): string {
  return `online:alias:${albumKey}`;
}

/** Extracts the normalized parent folder path from a normalized `pathKey`. */
export function extractArtworkDirectoryKey(pathKey: string): string {
  if (!pathKey) return '';
  const sep = Math.max(pathKey.lastIndexOf('\\'), pathKey.lastIndexOf('/'));
  if (sep <= 0) return '';
  return pathKey.slice(0, sep);
}

/** Fast deterministic dual-hash content fingerprint for byte-level cover deduplication. */
export function computeArtworkFingerprint(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i]!;
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= b + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${bytes.byteLength}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

/** Computes a content fingerprint from a Blob, returning `undefined` if unreadable. */
export async function computeBlobFingerprintSafe(blob: Blob): Promise<string | undefined> {
  if (typeof blob.arrayBuffer !== 'function') return undefined;
  try {
    const buf = await blob.arrayBuffer();
    return computeArtworkFingerprint(new Uint8Array(buf));
  } catch {
    return undefined;
  }
}

/**
 * Downscales an online master cover (~500-512px) once in memory for 128px album
 * group headers using OffscreenCanvas + createImageBitmap when available,
 * preserving aspect ratio and degrading cleanly to the original blob in
 * non-canvas environments (such as Node unit tests).
 */
export async function downscaleArtworkBlob(
  blob: Blob,
  targetMaxPx: number,
  sourceMime: string,
): Promise<{ readonly blob: Blob; readonly mimeType: string }> {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof OffscreenCanvas === 'undefined' ||
    targetMaxPx <= 0
  ) {
    return { blob, mimeType: sourceMime };
  }
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    const srcW = bmp.width;
    const srcH = bmp.height;
    const maxDim = Math.max(srcW, srcH);
    if (srcW <= 0 || srcH <= 0 || maxDim <= targetMaxPx) {
      return { blob, mimeType: sourceMime };
    }
    const scale = targetMaxPx / maxDim;
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    const canvas = new OffscreenCanvas(dstW, dstH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { blob, mimeType: sourceMime };
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, dstW, dstH);
    const outType =
      sourceMime === 'image/jpeg' || sourceMime === 'image/bmp' ? 'image/jpeg' : 'image/webp';
    const resized = await canvas.convertToBlob({ type: outType, quality: 0.88 });
    if (resized.size > 0 && resized.size < blob.size) {
      return { blob: resized, mimeType: resized.type || outType };
    }
    return { blob, mimeType: sourceMime };
  } catch {
    return { blob, mimeType: sourceMime };
  } finally {
    if (bmp) {
      try {
        bmp.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}

/**
 * Builds the CORS-enabled HTTPS artwork route handled by `foo_ui_webview2` v2.2+
 * (`https://fb2k-routes.invalid/fb2k-artwork/`).
 * Identical extraction + WIC scaling to `fb2k://artwork/`, natively fetchable
 * via `fetch()` so resized blobs can be validated and persisted in IndexedDB.
 */
export function buildHttpsArtworkUrl(
  trackPath: string,
  bucket: ArtworkBucket,
  type = 'front',
): string {
  return `https://fb2k-routes.invalid/fb2k-artwork/?path=${encodeURIComponent(trackPath)}&type=${encodeURIComponent(type)}&maxSize=${bucket}`;
}

/** Detects image MIME type directly from file header magic bytes (defense against HTML/JSON error pages). */
export function detectImageMimeFromMagic(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 4) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  // AVIF / HEIF ISO-BMFF: ....ftyp
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'image/avif';
  }
  return null;
}

/** Validates Content-Type, non-empty size bounds, and magic bytes before caching. */
export function validateImagePayload(
  contentType: string | null,
  bytes: Uint8Array,
  maxBytes = DEFAULT_MAX_SINGLE_BLOB_BYTES,
): { valid: true; mimeType: string } | { valid: false; reason: string } {
  if (bytes.byteLength === 0) {
    return { valid: false, reason: 'empty-payload' };
  }
  if (bytes.byteLength > maxBytes) {
    return { valid: false, reason: 'oversized-payload' };
  }
  const normalizedHeader = contentType ? contentType.split(';')[0]!.trim().toLowerCase() : '';
  if (normalizedHeader && !normalizedHeader.startsWith('image/')) {
    return { valid: false, reason: 'non-image-content-type' };
  }
  const magicMime = detectImageMimeFromMagic(bytes);
  if (!magicMime) {
    return { valid: false, reason: 'invalid-magic-bytes' };
  }
  return {
    valid: true,
    mimeType: normalizedHeader.startsWith('image/') ? normalizedHeader : magicMime,
  };
}

export function defaultFetchBinary(
  trackPath: string,
  bucket: ArtworkBucket,
  signal: AbortSignal,
): Promise<ArtworkFetchResult> {
  if (typeof fetch !== 'function') {
    return Promise.resolve({ kind: 'transport-unavailable' });
  }
  const url = buildHttpsArtworkUrl(trackPath, bucket, 'front');
  return fetch(url, { method: 'GET', mode: 'cors', signal })
    .then(async (res): Promise<ArtworkFetchResult> => {
      // 404/410 = no local artwork; 403 = host refused path (e.g. playlist file outside Media Library).
      // All three are deterministic local misses (never transient), so online fallback / fallback icon can proceed.
      if (res.status === 404 || res.status === 403 || res.status === 410) {
        return { kind: 'not-found' };
      }
      if (!res.ok) {
        return { kind: 'transient-error' };
      }
      const buf = await res.arrayBuffer();
      return {
        kind: 'ok',
        bytes: new Uint8Array(buf),
        mimeType: res.headers.get('content-type') ?? '',
        etag: res.headers.get('etag'),
      };
    })
    .catch((err: unknown): ArtworkFetchResult => {
      if (signal.aborted) {
        return { kind: 'transient-error' };
      }
      if (err instanceof TypeError) {
        return { kind: 'transport-unavailable' };
      }
      return { kind: 'transient-error' };
    });
}
