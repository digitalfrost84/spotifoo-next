import {
  resolveOnlineAlbumIdentity,
  type OnlineAlbumIdentity,
  type OnlineArtworkMetadata,
} from '../domain/albumNormalize';
import {
  ARTWORK_CACHE_SCHEMA_VERSION,
  DEFAULT_MAX_SINGLE_BLOB_BYTES,
  type ArtworkBucket,
  type PersistentArtworkStore,
  type StoredArtworkRecord,
} from './artworkIdbStore';
import {
  ALIAS_SENTINEL_GIF_BYTES,
  ARTWORK_LARGE_BUCKET,
  ARTWORK_THUMB_BUCKET,
  IDLE_ARTWORK_WARM_PROGRESS,
  artworkCacheKey,
  buildHttpsArtworkUrl,
  computeArtworkFingerprint,
  computeBlobFingerprintSafe,
  defaultFetchBinary,
  detectImageMimeFromMagic,
  downscaleArtworkBlob,
  normalizeArtworkPathKey,
  onlineAlbumAliasStorageKey,
  onlineAlbumStorageKey,
  quantizeArtworkSize,
  validateImagePayload,
  type ArtworkBinaryFetcher,
  type ArtworkCacheStats,
  type ArtworkFetchResult,
  type ArtworkPriority,
  type ArtworkWarmOutcome,
  type ArtworkWarmProgress,
  type ArtworkWarmTarget,
} from './artworkCodec';
import {
  ArtworkSiblingIndex,
  type SharedLocalCoverEntry,
  type TrackSiblingScopes,
} from './artworkSiblingIndex';
import type { OnlineArtworkProvider } from './onlineArtworkProvider';

export {
  ARTWORK_LARGE_BUCKET,
  ARTWORK_THUMB_BUCKET,
  IDLE_ARTWORK_WARM_PROGRESS,
  artworkCacheKey,
  buildHttpsArtworkUrl,
  detectImageMimeFromMagic,
  normalizeArtworkPathKey,
  onlineAlbumAliasStorageKey,
  onlineAlbumStorageKey,
  quantizeArtworkSize,
  validateImagePayload,
  type ArtworkBinaryFetcher,
  type ArtworkBucket,
  type ArtworkCacheStats,
  type ArtworkFetchResult,
  type ArtworkPriority,
  type ArtworkWarmOutcome,
  type ArtworkWarmProgress,
  type ArtworkWarmTarget,
};

const DEFAULT_L1_LIST_MAX_ENTRIES = 1_200;
const DEFAULT_L1_LARGE_MAX_ENTRIES = 64;
const DEFAULT_ONLINE_ALBUM_L1_MAX_ENTRIES = 128;
const DEFAULT_ONLINE_ALIAS_MAX_ENTRIES = 2_048;
const DEFAULT_ONLINE_QUEUE_MAX_ALBUMS = 32;
const DEFAULT_NEGATIVE_CACHE_MAX_ENTRIES = 4_096;
const DEFAULT_NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min monotonic session TTL
const DEFAULT_HOST_MAX_CONCURRENCY = 2; // Matches foo_ui_webview2's 2 worker lanes
const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_ONLINE_MAX_RETRIES = 2;
const DEFAULT_ONLINE_RETRY_BASE_MS = 1_500;
const MAX_VISIBLE_ONLINE_CONCURRENCY = 1;
const MAX_TOTAL_ONLINE_CONCURRENCY = 2;

export interface ArtworkPipelineOptions {
  /** Persistent L2 store (IndexedDB or in-memory test fake). */
  store: PersistentArtworkStore;
  /** Host binary fetcher (defaults to `fetch` against `https://fb2k-routes.invalid/fb2k-artwork/`). */
  fetchBinary?: ArtworkBinaryFetcher;
  maxL1ListEntries?: number;
  maxL1LargeEntries?: number;
  negativeTtlMs?: number;
  maxConcurrency?: number;
  fetchTimeoutMs?: number;
  maxSingleBlobBytes?: number;
  /** Monotonic clock for session-local TTLs (`performance.now`). */
  monoNow?: () => number;
  /** Wall-clock ms for cross-restart IndexedDB LRU metadata (`Date.now`). */
  wallNow?: () => number;
  /** Injectable object-URL allocator (defaults to `URL.createObjectURL`). */
  createObjectUrl?: (blob: Blob) => string;
  /** Injectable object-URL revoker (defaults to `URL.revokeObjectURL`). */
  revokeObjectUrl?: (url: string) => void;
  /** Optional isolated online artwork fallback provider (runs only after local 404). */
  onlineProvider?: OnlineArtworkProvider;
  /** Resolves normalized album/artist metadata for a track path when online fallback runs. */
  resolveOnlineMetadata?: (trackPath: string) => OnlineArtworkMetadata | null;
  /** Resolves the exact playlist album-group scope key (`grouping.ts`) for a track path. */
  resolveGroupScopeKey?: (trackPath: string) => string | null;
  /** Resolves bounded deduplicated sibling representative track paths in the same album group. */
  resolveAlbumSiblingPaths?: (trackPath: string) => readonly string[];
  /** Initial opt-in state for online fallback (default: `false`). */
  onlineFallbackEnabled?: boolean;
  /** Base retry delay in ms for transient online errors / breaker recovery (default: `1500`). */
  onlineRetryBaseMs?: number;
  /** Optional downscaler turning a 512px online master blob into a 128px list thumbnail blob. */
  downscaleBlob?: (
    blob: Blob,
    targetMaxPx: number,
    sourceMime: string,
  ) => Promise<{ readonly blob: Blob; readonly mimeType: string }>;
}

interface L1Entry {
  readonly url: string;
  readonly pathKey: string;
  readonly bucket: ArtworkBucket;
  readonly isOwnedBlobUrl: boolean;
  readonly epoch: number;
  readonly source: 'local' | 'online';
  /**
   * True when `url` is an optimistic sibling/album preview whose own per-track
   * local host check (`fb2k-artwork`) has not completed yet in this session.
   */
  readonly provisional?: boolean;
  /** Content fingerprint enabling 0-flicker in-place promotion once verified. */
  readonly fingerprint?: string;
  /** Scope key (`grp:...`, `dir-alb:...`, or `alb:...`) when borrowed across sibling rows. */
  readonly borrowedScopeKey?: string;
  /** Normalized pathKey of the verified local source track when borrowed from a sibling. */
  readonly borrowedSourcePathKey?: string;
  /** True when a `512px` entry temporarily renders a `128px` sibling cover pending native `512px` upgrade. */
  readonly upgradingFromThumb?: boolean;
}

interface SharedOnlineAlbumBlobs {
  readonly blob512: Blob;
  readonly blob128: Blob;
  readonly onlineGen: number;
  readonly albumEpoch: number;
  readonly fingerprint512?: string;
}

interface OnlineAlbumTarget {
  readonly key: string;
  readonly pathKey: string;
  readonly bucket: ArtworkBucket;
  readonly startEpoch: number;
}

interface QueuedOnlineAlbumTask {
  readonly albumKey: string;
  readonly identity: OnlineAlbumIdentity;
  readonly meta: OnlineArtworkMetadata;
  readonly targets: Map<string, OnlineAlbumTarget>;
  priority: ArtworkPriority;
  order: number;
  readonly startAlbumEpoch: number;
  readonly startOnlineGen: number;
  readonly attempt: number;
}

interface InflightOnlineAlbumState {
  readonly targets: Map<string, OnlineAlbumTarget>;
  priority: ArtworkPriority;
  lane: 'critical' | 'visible';
  readonly startOnlineGen: number;
  readonly startAlbumEpoch: number;
}

interface PendingOnlineAlbumRetry {
  readonly task: QueuedOnlineAlbumTask;
  readonly retryAtMonoMs: number;
}

interface QueuedHostTask {
  readonly key: string;
  readonly pathKey: string;
  readonly trackPath: string;
  readonly bucket: ArtworkBucket;
  readonly groupScopeKey: string;
  priority: ArtworkPriority;
  order: number;
  readonly disableSiblingFallback?: boolean;
  readonly waiters: Array<(url: string | null) => void>;
}

interface PlannedWarmItem {
  readonly key: string;
  readonly pathKey: string;
  readonly trackPath: string;
  readonly isActivePlaylist: boolean;
}

interface ActiveWarmSession {
  readonly gen: number;
  readonly items: readonly PlannedWarmItem[];
  cursor: number;
  activeWorkers: number;
  processed: number;
  added: number;
  alreadyCached: number;
  checked: number;
  missing: number;
  errors: number;
  cancelled: boolean;
  clearedDuringRun: boolean;
  cappedByBudget: boolean;
  finished: boolean;
  liveEntryCount: number;
  readonly liveTotalBytes: number;
  addedActiveBytes: number;
  readonly bgEntryCeiling: number;
  readonly activeByteCap: number;
  readonly bgByteCeiling: number;
  readonly abortController: AbortController;
  readonly cleanupExternalSignal?: () => void;
  readonly onProgress?: (progress: ArtworkWarmProgress) => void;
  readonly resolve: (outcome: ArtworkWarmOutcome) => void;
}

const PRIORITY_RANK: Record<ArtworkPriority, number> = {
  critical: 0,
  visible: 1,
  prefetch: 2,
};

/**
 * Two-tier, writer-fenced, viewport-prioritized artwork cache & loader pipeline.
 *
 * Guarantees:
 * 1. L1 RAM uses separate bounded bulkheads for list thumbnails (`128px`) and
 *    Now-Playing art (`256px`) so scrolling 10,000 albums never evicts the
 *    currently playing cover or revokes a visible viewport blob URL.
 * 2. Persistent L2 IndexedDB stores only validated positive resized blobs and
 *    hydrates an entire viewport in a single readonly transaction (~3 ms).
 * 3. Host fetches are strictly capped at `maxConcurrency = 2` with client-side
 *    viewport-first scheduling (`critical > visible > prefetch`), immediately
 *    shedding stale off-screen queued requests when the user scrolls bottom->top.
 * 4. Every async write is writer-fenced by per-path + global invalidation epochs.
 * 5. Transient 5xx/timeouts/corrupt payloads are never cached; confirmed 404s
 *    live only in a bounded monotonic-TTL L1 negative cache (never persisted to L2).
 */
export class ArtworkCachePipeline {
  private readonly store: PersistentArtworkStore;
  private readonly fetchBinary: ArtworkBinaryFetcher;
  private readonly maxL1ListEntries: number;
  private readonly maxL1LargeEntries: number;
  private readonly negativeTtlMs: number;
  private readonly maxConcurrency: number;
  private readonly fetchTimeoutMs: number;
  private readonly maxSingleBlobBytes: number;
  private readonly monoNow: () => number;
  private readonly wallNow: () => number;
  private readonly createObjectUrl: (blob: Blob) => string;
  private readonly revokeObjectUrl: (url: string) => void;
  private readonly onlineProvider?: OnlineArtworkProvider;
  private readonly resolveOnlineMetadata?: (trackPath: string) => OnlineArtworkMetadata | null;
  private readonly resolveGroupScopeKey?: (trackPath: string) => string | null;
  private readonly resolveAlbumSiblingPaths?: (trackPath: string) => readonly string[];
  private readonly onlineRetryBaseMs: number;
  private readonly downscaleBlob: (
    blob: Blob,
    targetMaxPx: number,
    sourceMime: string,
  ) => Promise<{ readonly blob: Blob; readonly mimeType: string }>;

  private readonly l1List = new Map<string, L1Entry>();
  private readonly l1Large = new Map<string, L1Entry>();
  private readonly l1OnlineAlbums = new Map<string, SharedOnlineAlbumBlobs>();
  private readonly siblingIndex = new ArtworkSiblingIndex();
  private readonly editionAliasToBase = new Map<string, string>();
  private readonly l2PendingOnlineAlbumReads = new Map<
    string,
    Promise<SharedOnlineAlbumBlobs | null>
  >();
  private readonly l1Negative = new Map<
    string,
    { expiresAtMonoMs: number; epoch: number; pathKey: string; scope: 'local-only' | 'all' }
  >();

  private readonly pathEpochs = new Map<string, number>();
  private readonly inflightGroupScopes = new Map<string, number>();
  private globalEpoch = 1;
  private onlineFallbackEnabled: boolean;
  private onlineGen = 1;
  private onlineDeferActive = false;

  private readonly activeViewportKeys = new Set<string>();
  private lastViewport: {
    visible: readonly string[];
    overscan: readonly string[];
    bucket: ArtworkBucket;
  } | null = null;
  private readonly queuedTasks = new Map<string, QueuedHostTask>();
  private readonly inflightTasks = new Map<string, Promise<string | null>>();
  private readonly queuedOnlineAlbums = new Map<string, QueuedOnlineAlbumTask>();
  private readonly inflightOnlineAlbums = new Map<string, InflightOnlineAlbumState>();
  private readonly pendingOnlineAlbumRetries = new Map<string, PendingOnlineAlbumRetry>();
  private readonly onlineExhaustedKeys = new Set<string>();
  private onlineRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private activeVisibleOnlineFetches = 0;
  private activeCriticalOnlineFetches = 0;
  private readonly l2PendingReads = new Map<string, Promise<string | null | undefined>>();
  private readonly subscribers = new Map<string, Set<() => void>>();

  private activeHostFetches = 0;
  private viewportSeq = 0;
  private disposed = false;
  private warmGen = 1;
  private activeWarmSession: ActiveWarmSession | null = null;

  // Lightweight always-on counters
  private l1Hits = 0;
  private l2Hits = 0;
  private hostFetches = 0;
  private hostErrors = 0;
  private onlineHits = 0;
  private onlineErrors = 0;

  constructor(options: ArtworkPipelineOptions) {
    this.store = options.store;
    this.fetchBinary = options.fetchBinary ?? defaultFetchBinary;
    this.maxL1ListEntries = Math.max(16, Math.floor(options.maxL1ListEntries ?? DEFAULT_L1_LIST_MAX_ENTRIES));
    this.maxL1LargeEntries = Math.max(8, Math.floor(options.maxL1LargeEntries ?? DEFAULT_L1_LARGE_MAX_ENTRIES));
    this.negativeTtlMs = Math.max(1_000, Math.floor(options.negativeTtlMs ?? DEFAULT_NEGATIVE_CACHE_TTL_MS));
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? DEFAULT_HOST_MAX_CONCURRENCY));
    this.fetchTimeoutMs = Math.max(250, Math.floor(options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS));
    this.maxSingleBlobBytes = Math.max(
      32 * 1024,
      Math.floor(options.maxSingleBlobBytes ?? DEFAULT_MAX_SINGLE_BLOB_BYTES),
    );
    this.monoNow =
      options.monoNow ??
      (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
    this.wallNow = options.wallNow ?? (() => Date.now());
    this.createObjectUrl =
      options.createObjectUrl ??
      ((blob: Blob) => {
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          return URL.createObjectURL(blob);
        }
        return '';
      });
    this.revokeObjectUrl =
      options.revokeObjectUrl ??
      ((url: string) => {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore already-revoked URL
          }
        }
      });
    this.onlineProvider = options.onlineProvider;
    this.resolveOnlineMetadata = options.resolveOnlineMetadata;
    this.resolveGroupScopeKey = options.resolveGroupScopeKey;
    this.resolveAlbumSiblingPaths = options.resolveAlbumSiblingPaths;
    this.onlineFallbackEnabled = Boolean(options.onlineFallbackEnabled);
    this.onlineRetryBaseMs = Math.max(
      10,
      Math.floor(options.onlineRetryBaseMs ?? DEFAULT_ONLINE_RETRY_BASE_MS),
    );
    this.downscaleBlob = options.downscaleBlob ?? downscaleArtworkBlob;
  }

  /**
   * Toggles the opt-in online fallback at runtime.
   * Disabling immediately sheds queued online work, fences in-flight online
   * commits, and removes online-sourced covers while preserving all local art.
   */
  setOnlineFallbackEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.onlineFallbackEnabled === next) return;
    this.onlineFallbackEnabled = next;
    this.onlineGen += 1;

    if (!next) {
      this.queuedOnlineAlbums.clear();
      this.inflightOnlineAlbums.clear();
      this.l1OnlineAlbums.clear();
      this.editionAliasToBase.clear();
      this.l2PendingOnlineAlbumReads.clear();
      this.clearOnlineRetries();
      this.onlineExhaustedKeys.clear();
      const touched = new Set<string>();
      for (const pool of [this.l1List, this.l1Large]) {
        for (const [key, entry] of Array.from(pool.entries())) {
          if (entry.source === 'online') {
            const rawTrackPath = this.siblingIndex.getRawPath(entry.pathKey);
            const scopes = this.resolveTrackSiblingScopes(rawTrackPath, entry.pathKey);
            const sharedLocal =
              this.findBestSharedLocalCover(entry.bucket, scopes) ??
              this.findAnyBucketSharedLocalCover(scopes)?.entry ??
              null;
            const replacementUrl = sharedLocal ? this.createObjectUrl(sharedLocal.blob) : '';
            if (sharedLocal && replacementUrl) {
              this.putL1(
                {
                  url: replacementUrl,
                  pathKey: entry.pathKey,
                  bucket: entry.bucket,
                  isOwnedBlobUrl: true,
                  epoch: this.currentEpochFor(entry.pathKey),
                  source: 'local',
                  provisional: Boolean(entry.provisional),
                  fingerprint: sharedLocal.fingerprint,
                  borrowedScopeKey: sharedLocal.scopeKey,
                  borrowedSourcePathKey: sharedLocal.sourcePathKey,
                },
                key,
              );
            } else {
              this.deleteFromL1Pool(pool, key);
            }
            touched.add(key);
          }
        }
      }
      if (this.store.deleteBySource) {
        void this.store.deleteBySource('online');
      }
      for (const key of touched) {
        this.notifyKey(key);
      }
    } else {
      // Clear L1 negative misses so visible locally-missing albums can fall back online
      this.l1Negative.clear();
      this.onlineExhaustedKeys.clear();
      this.onlineProvider?.resetCircuitBreaker();
      if (this.lastViewport && this.lastViewport.visible.length > 0 && !this.disposed) {
        const vp = this.lastViewport;
        queueMicrotask(() => {
          if (!this.disposed) {
            void this.syncViewport(vp.visible, vp.overscan, vp.bucket, { deferHostFetch: false });
          }
        });
      }
    }
  }

  private currentEpochFor(pathKey: string): number {
    return Math.max(this.globalEpoch, this.pathEpochs.get(pathKey) ?? 0);
  }

  private poolFor(bucket: ArtworkBucket): Map<string, L1Entry> {
    return bucket === ARTWORK_LARGE_BUCKET ? this.l1Large : this.l1List;
  }

  private maxEntriesFor(bucket: ArtworkBucket): number {
    return bucket === ARTWORK_LARGE_BUCKET ? this.maxL1LargeEntries : this.maxL1ListEntries;
  }

  /**
   * Returns true when `trackPath` has not yet completed its own per-track local
   * verification in this session (including when currently displaying an
   * optimistic sibling/album preview).
   */
  needsLocalVerification(trackPath: string, maxSize?: number): boolean {
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return false;
    const bucket = quantizeArtworkSize(maxSize);
    return this.needsLocalVerificationByKey(`${bucket}:${pathKey}`, pathKey, bucket);
  }

  /**
   * Synchronous O(1) L1 cache lookup (with 0-ms optimistic sibling/album sharing).
   * - Returns `string` on positive hit (or optimistic sibling preview when known in L1).
   * - Returns `null` on active session negative hit (confirmed 404).
   * - Returns `undefined` on L1 miss (caller should await L2/host resolution).
   */
  getCached(trackPath: string, maxSize?: number): string | null | undefined {
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return null;
    this.rememberRawPath(pathKey, trackPath);
    const bucket = quantizeArtworkSize(maxSize);
    const key = `${bucket}:${pathKey}`;

    const pool = this.poolFor(bucket);
    const entry = pool.get(key);
    if (entry) {
      pool.delete(key);
      pool.set(key, entry);
      this.l1Hits += 1;
      return entry.url;
    }

    const neg = this.l1Negative.get(key);
    if (neg) {
      if (this.monoNow() < neg.expiresAtMonoMs && neg.epoch === this.currentEpochFor(pathKey)) {
        const promoted = this.tryMaterializeProvisionalFromL1(
          key,
          pathKey,
          trackPath,
          bucket,
          false,
        );
        if (promoted !== undefined) {
          this.l1Hits += 1;
          return promoted;
        }
        if (neg.scope === 'local-only' && this.onlineFallbackEnabled) {
          return this.onlineExhaustedKeys.has(key) ? null : undefined;
        }
        this.l1Hits += 1;
        return null;
      }
      this.l1Negative.delete(key);
      this.onlineExhaustedKeys.delete(key);
    }

    const provisionalUrl = this.tryMaterializeProvisionalFromL1(
      key,
      pathKey,
      trackPath,
      bucket,
      false,
    );
    if (provisionalUrl !== undefined) {
      this.l1Hits += 1;
      return provisionalUrl;
    }

    return undefined;
  }

  /** Subscribes to L1 resolution/invalidation updates for a specific `(trackPath, bucket)` key. */
  subscribe(trackPath: string, maxSize: number | undefined, listener: () => void): () => void {
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return () => {};
    this.rememberRawPath(pathKey, trackPath);
    this.resolveTrackSiblingScopes(trackPath, pathKey);
    const key = `${quantizeArtworkSize(maxSize)}:${pathKey}`;
    let set = this.subscribers.get(key);
    if (!set) {
      set = new Set();
      this.subscribers.set(key, set);
    }
    set.add(listener);
    return () => {
      const cur = this.subscribers.get(key);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) {
        this.subscribers.delete(key);
      }
    };
  }

  /** Resolves artwork through L1 -> L2 IndexedDB -> bounded priority host fetch. */
  async getOrLoad(
    trackPath: string,
    maxSize?: number,
    options: { priority?: ArtworkPriority } = {},
  ): Promise<string | null> {
    if (this.disposed) return null;
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return null;
    this.rememberRawPath(pathKey, trackPath);
    const bucket = quantizeArtworkSize(maxSize);
    const key = `${bucket}:${pathKey}`;

    const authL1 = this.peekAuthoritativeL1OrNegative(key, pathKey, bucket);
    if (authL1 !== undefined) {
      if (authL1 !== null) {
        const pool = this.poolFor(bucket);
        const existing = pool.get(key);
        if (existing) {
          pool.delete(key);
          pool.set(key, existing);
        }
      }
      this.l1Hits += 1;
      return authL1;
    }

    const existingInflight = this.inflightTasks.get(key);
    if (existingInflight) return existingInflight;

    const priority: ArtworkPriority =
      options.priority ?? (bucket === ARTWORK_LARGE_BUCKET ? 'critical' : 'visible');

    // If this exact track already has a confirmed local 404 in this epoch, skip
    // re-probing its own file on disk and proceed straight to Phase-2 sibling/online fallback.
    if (this.hasConfirmedLocalMissInBucket(key, pathKey)) {
      const startEpoch = this.currentEpochFor(pathKey);
      const task: QueuedHostTask = {
        key,
        pathKey,
        trackPath,
        bucket,
        groupScopeKey: '',
        priority,
        order: 0,
        waiters: [],
      };
      return this.resolveLocalMissPhase2(task, startEpoch);
    }

    // Check L2 persistent cache before touching the host queue
    const l2Hit = await this.hydrateSingleFromL2(key, pathKey, bucket);
    if (this.disposed) return null;
    if (l2Hit !== undefined) return l2Hit;

    // Re-check authoritative L1 / inflight after L2 await
    const l1After = this.peekAuthoritativeL1OrNegative(key, pathKey, bucket);
    if (l1After !== undefined) return l1After;
    const inflightAfter = this.inflightTasks.get(key);
    if (inflightAfter) return inflightAfter;

    return this.enqueueHostFetch(key, pathKey, trackPath, bucket, priority, 0);
  }

  /**
   * Synchronizes the active viewport with the cache & priority scheduler:
   * 1. Prunes queued off-screen `visible`/`prefetch` host fetches immediately
   *    (never cancels `critical` Now-Playing requests).
   * 2. Hydrates all L1-missing visible + overscan keys from L2 IndexedDB in ONE
   *    readonly transaction — even while actively scrolling (~3 ms, zero host I/O).
   * 3. Unless `deferHostFetch` is true (actively scrolling), schedules remaining
   *    L1+L2 misses top-to-bottom (`visible` before `prefetch`) under concurrency cap 2.
   */
  async syncViewport(
    visiblePaths: readonly string[],
    overscanPaths: readonly string[] = [],
    maxSize?: number,
    options: { deferHostFetch?: boolean; deferOnlineFetch?: boolean } = {},
  ): Promise<void> {
    if (this.disposed) return;
    const bucket = quantizeArtworkSize(maxSize);
    const seq = ++this.viewportSeq;
    const deferOnline = Boolean(options.deferHostFetch || options.deferOnlineFetch);
    this.onlineDeferActive = deferOnline;

    const visibleEntries: Array<{ key: string; pathKey: string; trackPath: string }> = [];
    const overscanEntries: Array<{ key: string; pathKey: string; trackPath: string }> = [];
    const desiredKeys = new Set<string>();
    const visibleKeySet = new Set<string>();

    for (const p of visiblePaths) {
      const pathKey = normalizeArtworkPathKey(p);
      if (!pathKey) continue;
      this.rememberRawPath(pathKey, p);
      this.resolveTrackSiblingScopes(p, pathKey);
      const key = `${bucket}:${pathKey}`;
      if (desiredKeys.has(key)) continue;
      desiredKeys.add(key);
      visibleKeySet.add(key);
      visibleEntries.push({ key, pathKey, trackPath: p });
    }
    for (const p of overscanPaths) {
      const pathKey = normalizeArtworkPathKey(p);
      if (!pathKey) continue;
      this.rememberRawPath(pathKey, p);
      this.resolveTrackSiblingScopes(p, pathKey);
      const key = `${bucket}:${pathKey}`;
      if (desiredKeys.has(key)) continue;
      desiredKeys.add(key);
      overscanEntries.push({ key, pathKey, trackPath: p });
    }

    // Track active viewport keys so L1 LRU eviction never revokes a visible blob URL
    this.activeViewportKeys.clear();
    for (const k of visibleKeySet) {
      this.activeViewportKeys.add(k);
    }
    this.lastViewport = {
      visible: visibleEntries.map((e) => e.trackPath),
      overscan: overscanEntries.map((e) => e.trackPath),
      bucket,
    };

    // Immediately shed queued (not-yet-started) off-screen fetches on scroll!
    for (const [qKey, task] of Array.from(this.queuedTasks.entries())) {
      if (task.priority === 'critical') continue;
      if (!desiredKeys.has(qKey)) {
        this.queuedTasks.delete(qKey);
        for (const resolve of task.waiters) resolve(null);
      } else if (visibleKeySet.has(qKey)) {
        task.priority = 'visible';
      } else {
        task.priority = 'prefetch';
      }
    }

    // Shed queued (unstarted) off-screen online album lookups & retries without aborting in-flight ones
    for (const [aKey, oTask] of Array.from(this.queuedOnlineAlbums.entries())) {
      if (oTask.priority === 'critical') continue;
      for (const tKey of Array.from(oTask.targets.keys())) {
        if (!visibleKeySet.has(tKey)) {
          oTask.targets.delete(tKey);
        }
      }
      if (oTask.targets.size === 0) {
        this.queuedOnlineAlbums.delete(aKey);
      }
    }
    for (const [aKey, retry] of Array.from(this.pendingOnlineAlbumRetries.entries())) {
      if (retry.task.priority === 'critical') continue;
      for (const tKey of Array.from(retry.task.targets.keys())) {
        if (!visibleKeySet.has(tKey)) {
          retry.task.targets.delete(tKey);
        }
      }
      if (retry.task.targets.size === 0) {
        this.pendingOnlineAlbumRetries.delete(aKey);
      }
    }
    const bucketPrefix = `${bucket}:`;
    for (const eKey of Array.from(this.onlineExhaustedKeys)) {
      if (eKey.startsWith(bucketPrefix)) {
        if (!visibleKeySet.has(eKey)) {
          this.onlineExhaustedKeys.delete(eKey);
        }
      } else if ((this.subscribers.get(eKey)?.size ?? 0) === 0) {
        // Also prune orphaned cross-bucket (e.g. 512px Now Playing) exhausted keys once unsubscribed.
        this.onlineExhaustedKeys.delete(eKey);
      }
    }

    // Identify tracks needing L2 hydration or background local verification, while
    // immediately painting 0-ms optimistic previews for any sibling whose album/folder
    // cover is already resident in L1 RAM!
    const missingForL2: Array<{
      key: string;
      pathKey: string;
      trackPath: string;
      priority: ArtworkPriority;
      order: number;
    }> = [];

    visibleEntries.forEach((entry, idx) => {
      this.tryMaterializeProvisionalFromL1(entry.key, entry.pathKey, entry.trackPath, bucket, true);
      if (
        this.peekAuthoritativeL1OrNegative(entry.key, entry.pathKey, bucket) !== undefined
      ) {
        return;
      }
      if (this.hasOnlineProvider() && this.hasActiveLocalOnlyNegative(entry.key, entry.pathKey)) {
        if (!options.deferHostFetch && !this.onlineExhaustedKeys.has(entry.key)) {
          void this.handleLocalMissWithOnline(
            { ...entry, bucket, priority: 'visible', order: idx },
            this.currentEpochFor(entry.pathKey),
            Boolean(options.deferOnlineFetch),
          );
        }
        return;
      }
      missingForL2.push({ ...entry, priority: 'visible', order: idx });
    });
    overscanEntries.forEach((entry, idx) => {
      this.tryMaterializeProvisionalFromL1(entry.key, entry.pathKey, entry.trackPath, bucket, true);
      if (
        this.peekAuthoritativeL1OrNegative(entry.key, entry.pathKey, bucket, true) === undefined
      ) {
        missingForL2.push({ ...entry, priority: 'prefetch', order: idx });
      }
    });

    if (missingForL2.length === 0) return;

    // 1. Single-transaction batched L2 IndexedDB hydration (hydrates BOTH per-track local
    //    records AND deduplicated shared online album records together, even mid-scroll!)
    if (this.store.isPersistent) {
      const epochSnapshot = new Map<string, number>();
      const batchKeys: string[] = [];
      const batchKeySet = new Set<string>();
      const addBatchKey = (k: string) => {
        if (!batchKeySet.has(k)) {
          batchKeySet.add(k);
          batchKeys.push(k);
        }
      };

      const onlineIdentitiesToHydrate = new Map<string, OnlineAlbumIdentity>();
      const startOnlineGen = this.onlineGen;

      for (const item of missingForL2) {
        epochSnapshot.set(item.key, this.currentEpochFor(item.pathKey));
        addBatchKey(item.key);

        if (this.onlineFallbackEnabled && this.resolveOnlineMetadata) {
          const scopes = this.resolveTrackSiblingScopes(item.trackPath, item.pathKey);
          const id = scopes.identity;
          if (id && id.effectiveKey && !this.getValidL1OnlineAlbum(id.effectiveKey)) {
            if (!onlineIdentitiesToHydrate.has(id.effectiveKey)) {
              onlineIdentitiesToHydrate.set(id.effectiveKey, id);
              addBatchKey(onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, id.effectiveKey));
              addBatchKey(onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, id.effectiveKey));
              addBatchKey(onlineAlbumAliasStorageKey(id.effectiveKey));
              if (id.baseKey && id.baseKey !== id.effectiveKey) {
                addBatchKey(onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, id.baseKey));
                addBatchKey(onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, id.baseKey));
              }
              if (
                id.secondaryBaseKey &&
                id.secondaryBaseKey !== id.effectiveKey &&
                id.secondaryBaseKey !== id.baseKey
              ) {
                addBatchKey(onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, id.secondaryBaseKey));
                addBatchKey(onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, id.secondaryBaseKey));
                addBatchKey(onlineAlbumAliasStorageKey(id.secondaryBaseKey));
              }
            }
          }
        }
      }

      const l2Map = await this.store.getBatch(batchKeys);
      if (this.disposed) return;

      // Pass 1a: Hydrate authoritative per-track local L2 hits and index them for sibling sharing
      for (const item of missingForL2) {
        const rec = l2Map.get(item.key);
        if (!rec) continue;
        if (rec.source === 'online' && !this.onlineFallbackEnabled) continue;
        if (epochSnapshot.get(item.key) !== this.currentEpochFor(item.pathKey)) continue;
        if (
          this.peekAuthoritativeL1OrNegative(item.key, item.pathKey, bucket) !== undefined
        ) {
          continue;
        }
        const fp =
          rec.source !== 'online' ? await computeBlobFingerprintSafe(rec.blob) : undefined;
        if (this.disposed) return;
        if (epochSnapshot.get(item.key) !== this.currentEpochFor(item.pathKey)) continue;

        const src: 'local' | 'online' = rec.source === 'online' ? 'online' : 'local';
        if (src === 'local' && fp) {
          const scopes = this.resolveTrackSiblingScopes(item.trackPath, item.pathKey);
          this.recordSharedLocalCover(
            bucket,
            scopes,
            rec.blob,
            fp,
            item.trackPath,
            item.pathKey,
          );
          if (bucket === ARTWORK_LARGE_BUCKET) {
            this.mirrorLargeLocalToThumb(
              scopes,
              rec.blob,
              rec.mimeType,
              fp,
              item.trackPath,
              item.pathKey,
            );
          }
        }

        const pool = this.poolFor(bucket);
        const existing = pool.get(item.key);
        if (
          existing &&
          existing.provisional &&
          existing.epoch === this.currentEpochFor(item.pathKey) &&
          fp &&
          existing.fingerprint === fp
        ) {
          // Flicker-free promotion: reuse the already-painted provisional blob URL!
          this.l2Hits += 1;
          this.promoteProvisionalL1Entry(item.key, existing, src, fp);
          continue;
        }

        const blobUrl = this.createObjectUrl(rec.blob);
        if (!blobUrl) continue;
        this.l2Hits += 1;
        this.putL1(
          {
            url: blobUrl,
            pathKey: item.pathKey,
            bucket,
            isOwnedBlobUrl: true,
            epoch: this.currentEpochFor(item.pathKey),
            source: src,
            provisional: false,
            fingerprint: fp,
          },
          item.key,
        );
        this.notifyKey(item.key);
      }

      // Pass 1b: Hydrate deduplicated shared online album covers from the exact same L2 batch
      if (this.onlineFallbackEnabled && startOnlineGen === this.onlineGen) {
        for (const id of onlineIdentitiesToHydrate.values()) {
          const effKey = id.effectiveKey;
          const direct = await this.hydrateAlbumPairFromBatchMap(
            effKey,
            l2Map,
            startOnlineGen,
            this.currentAlbumEpochFor(effKey),
          );
          if (this.disposed) return;
          if (direct) continue;

          if (id.baseKey && id.baseKey !== effKey) {
            await this.hydrateAlbumPairFromBatchMap(
              id.baseKey,
              l2Map,
              startOnlineGen,
              this.currentAlbumEpochFor(id.baseKey),
            );
            if (this.disposed) return;
          }

          const aliasRec = l2Map.get(onlineAlbumAliasStorageKey(effKey));
          if (
            aliasRec &&
            aliasRec.source === 'online' &&
            typeof aliasRec.etag === 'string' &&
            aliasRec.etag
          ) {
            const targetKey = aliasRec.etag;
            const targetShared =
              this.getValidL1OnlineAlbum(targetKey) ??
              (await this.hydrateAlbumPairFromBatchMap(
                targetKey,
                l2Map,
                startOnlineGen,
                this.currentAlbumEpochFor(targetKey),
              ));
            if (this.disposed) return;
            if (targetShared) {
              this.putEditionAlias(effKey, targetKey, false);
              continue;
            }
          }

          if (
            id.variantClass !== 'edition-override' &&
            id.secondaryBaseKey &&
            id.secondaryBaseKey !== effKey
          ) {
            const secShared = await this.hydrateAlbumPairFromBatchMap(
              id.secondaryBaseKey,
              l2Map,
              startOnlineGen,
              this.currentAlbumEpochFor(id.secondaryBaseKey),
            );
            if (this.disposed) return;
            if (secShared) {
              this.putEditionAlias(effKey, id.secondaryBaseKey, false);
            }
          }
        }
      }

      // Pass 1c: Atomically materialize 0-wave optimistic previews for all sibling rows
      // whose folder/album cover was just hydrated in Pass 1a or Pass 1b (and wake any
      // subscribed cross-bucket siblings such as Now Playing 512px!).
      for (const item of missingForL2) {
        this.tryMaterializeProvisionalFromL1(
          item.key,
          item.pathKey,
          item.trackPath,
          bucket,
          true,
        );
        const entry = this.poolFor(bucket).get(item.key);
        if (entry && !entry.provisional && entry.source === 'local') {
          const scopes = this.resolveTrackSiblingScopes(item.trackPath, item.pathKey);
          this.broadcastSharedCoverToSiblings(scopes, [
            ARTWORK_THUMB_BUCKET,
            ARTWORK_LARGE_BUCKET,
          ]);
        }
      }
    }

    // If a newer viewport update superseded us while awaiting IDB, let the newer call schedule host work
    if (this.disposed || seq !== this.viewportSeq) return;
    if (options.deferHostFetch) return;

    // 2. Schedule remaining unverified paths to host (bounded concurrency = 2, distinct uncovered albums first!)
    const remaining = missingForL2.filter(
      (item) =>
        this.needsLocalVerificationByKey(item.key, item.pathKey, bucket, item.priority === 'prefetch') &&
        !this.inflightTasks.has(item.key),
    );
    if (remaining.length === 0) return;

    for (const item of remaining) {
      void this.enqueueHostFetch(
        item.key,
        item.pathKey,
        item.trackPath,
        bucket,
        item.priority,
        item.order,
        false,
      );
    }
    this.pumpScheduler();
  }

  /**
   * Invalidates specific track paths across L1 (`128` + `256` + negative cache)
   * and L2 IndexedDB, and bumps their writer epochs so in-flight loads cannot
   * resurrect stale artwork.
   */
  invalidatePaths(trackPaths: Iterable<string>): void {
    const normalized = new Set<string>();
    const affectedGroupScopes = new Set<string>();
    const affectedAlbums = new Set<string>();
    const affectedDirScopes = new Set<string>();
    for (const raw of trackPaths) {
      const pk = normalizeArtworkPathKey(raw);
      if (!pk) continue;
      normalized.add(pk);
      const indexedGroup = this.siblingIndex.getIndexedGroupScope(pk);
      if (indexedGroup) affectedGroupScopes.add(indexedGroup);
      const indexedAlbum = this.siblingIndex.getIndexedAlbum(pk);
      if (indexedAlbum) affectedAlbums.add(indexedAlbum);
      const indexedSecondary = this.siblingIndex.getIndexedSecondaryAlbum(pk);
      if (indexedSecondary) affectedAlbums.add(indexedSecondary);
      const indexedDir = this.siblingIndex.getIndexedDirScope(pk);
      if (indexedDir) affectedDirScopes.add(indexedDir);
      const scopes = this.resolveTrackSiblingScopes(raw, pk);
      if (scopes.groupScopeKey) affectedGroupScopes.add(scopes.groupScopeKey);
      if (scopes.dirScopeKey) affectedDirScopes.add(scopes.dirScopeKey);
      if (scopes.secondaryAlbumKey) affectedAlbums.add(scopes.secondaryAlbumKey);
      if (scopes.identity) {
        if (scopes.identity.effectiveKey) affectedAlbums.add(scopes.identity.effectiveKey);
        if (scopes.identity.baseKey) affectedAlbums.add(scopes.identity.baseKey);
        if (scopes.identity.secondaryBaseKey) affectedAlbums.add(scopes.identity.secondaryBaseKey);
      }
    }
    if (normalized.size === 0) return;

    for (const [aliasKey, targetBase] of Array.from(this.editionAliasToBase.entries())) {
      if (affectedAlbums.has(aliasKey) || affectedAlbums.has(targetBase)) {
        affectedAlbums.add(aliasKey);
        affectedAlbums.add(targetBase);
      }
    }

    const touchedKeys = new Set<string>();
    for (const pk of normalized) {
      const nextEp = this.currentEpochFor(pk) + 1;
      this.pathEpochs.set(pk, nextEp);
      for (const bucket of [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET] as const) {
        const key = `${bucket}:${pk}`;
        touchedKeys.add(key);
        this.deleteFromL1Pool(this.poolFor(bucket), key);
        this.l1Negative.delete(key);
        const queued = this.queuedTasks.get(key);
        if (queued) {
          this.queuedTasks.delete(key);
          for (const resolve of queued.waiters) resolve(null);
        }
        this.onlineExhaustedKeys.delete(key);
        // Evict stale-epoch inflight promises so post-invalidation callers start a fresh
        // fetch for the new epoch instead of coalescing onto a doomed writer-fenced promise.
        this.inflightTasks.delete(key);
        this.l2PendingReads.delete(key);
      }
    }

    if (affectedGroupScopes.size > 0) {
      for (const gk of affectedGroupScopes) {
        this.siblingIndex.invalidateGroupScope(gk, this.globalEpoch);
      }
    }

    if (affectedDirScopes.size > 0) {
      for (const dk of affectedDirScopes) {
        this.siblingIndex.invalidateDirScope(dk, this.globalEpoch);
      }
    }

    const aliasSnapshot =
      affectedAlbums.size > 0 || affectedGroupScopes.size > 0 || affectedDirScopes.size > 0
        ? new Map(this.editionAliasToBase)
        : this.editionAliasToBase;

    if (affectedAlbums.size > 0) {
      const onlineKeysToDelete: string[] = [];
      for (const ak of affectedAlbums) {
        this.siblingIndex.invalidateAlbum(ak, this.globalEpoch);
        this.l1OnlineAlbums.delete(ak);
        this.editionAliasToBase.delete(ak);
        this.l2PendingOnlineAlbumReads.delete(ak);
        this.queuedOnlineAlbums.delete(ak);
        this.inflightOnlineAlbums.delete(ak);
        this.pendingOnlineAlbumRetries.delete(ak);
        onlineKeysToDelete.push(
          onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, ak),
          onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, ak),
          onlineAlbumAliasStorageKey(ak),
        );
      }
      void this.store.deleteKeys(onlineKeysToDelete);
    }

    // Evict any sibling entries that borrowed an invalidated folder/group/album cover
    // or directly borrowed from an invalidated source track (e.g. Disc 6 borrowing Disc 1).
    if (affectedGroupScopes.size > 0 || affectedAlbums.size > 0 || affectedDirScopes.size > 0 || normalized.size > 0) {
      for (const pool of [this.l1List, this.l1Large]) {
        for (const [key, entry] of Array.from(pool.entries())) {
          if (
            (entry.borrowedScopeKey &&
              (affectedGroupScopes.has(entry.borrowedScopeKey) ||
                affectedAlbums.has(entry.borrowedScopeKey) ||
                affectedDirScopes.has(entry.borrowedScopeKey))) ||
            (entry.borrowedSourcePathKey && normalized.has(entry.borrowedSourcePathKey))
          ) {
            this.deleteFromL1Pool(pool, key);
            this.l1Negative.delete(key);
            this.onlineExhaustedKeys.delete(key);
            touchedKeys.add(key);
          }
        }
      }

      // Also clear stale negative-cache entries on sibling tracks in affected scopes so
      // newly added local cover art on one disc immediately resolves for sibling discs.
      // Uses `aliasSnapshot` captured BEFORE deleting affected `editionAliasToBase` keys.
      const siblingKeys = new Set<string>();
      for (const gk of affectedGroupScopes) {
        for (const pk of this.siblingIndex.collectSiblingPathKeys(
          { groupScopeKey: gk, dirScopeKey: '', albumKey: '', secondaryAlbumKey: '' },
          aliasSnapshot,
        )) {
          siblingKeys.add(pk);
        }
      }
      for (const dk of affectedDirScopes) {
        for (const pk of this.siblingIndex.collectSiblingPathKeys(
          { groupScopeKey: '', dirScopeKey: dk, albumKey: '', secondaryAlbumKey: '' },
          aliasSnapshot,
        )) {
          siblingKeys.add(pk);
        }
      }
      for (const ak of affectedAlbums) {
        for (const pk of this.siblingIndex.collectSiblingPathKeys(
          { groupScopeKey: '', dirScopeKey: '', albumKey: ak, secondaryAlbumKey: '' },
          aliasSnapshot,
        )) {
          siblingKeys.add(pk);
        }
      }
      for (const pk of siblingKeys) {
        for (const bucket of [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET] as const) {
          const key = `${bucket}:${pk}`;
          if (this.l1Negative.delete(key)) {
            this.onlineExhaustedKeys.delete(key);
            touchedKeys.add(key);
          }
        }
      }
    }

    void this.store.deleteByPathKeys(normalized);
    let invalidatedVisible = false;
    for (const key of touchedKeys) {
      if (this.activeViewportKeys.has(key)) invalidatedVisible = true;
      this.notifyKey(key);
    }
    if (invalidatedVisible && this.lastViewport && !this.disposed) {
      const vp = this.lastViewport;
      queueMicrotask(() => {
        if (!this.disposed) {
          void this.syncViewport(vp.visible, vp.overscan, vp.bucket, { deferHostFetch: false });
        }
      });
    }
  }

  /** Clears ALL L1 RAM and L2 IndexedDB entries and fences every in-flight fetch. */
  async clear(options: { includePersistent?: boolean } = {}): Promise<void> {
    if (this.activeWarmSession) {
      this.activeWarmSession.clearedDuringRun = true;
    }
    this.cancelWarm();
    this.globalEpoch = this.maxRecordedEpoch() + 1;
    this.onlineGen += 1;
    this.pathEpochs.clear();
    this.siblingIndex.clearCachesAndEpochs();

    const touched = new Set<string>(this.subscribers.keys());
    this.clearPool(this.l1List, touched);
    this.clearPool(this.l1Large, touched);
    this.l1OnlineAlbums.clear();
    this.editionAliasToBase.clear();
    this.l2PendingOnlineAlbumReads.clear();
    this.l1Negative.clear();
    this.inflightTasks.clear();
    this.l2PendingReads.clear();
    this.queuedOnlineAlbums.clear();
    this.inflightOnlineAlbums.clear();
    this.clearOnlineRetries();
    this.onlineExhaustedKeys.clear();
    this.onlineProvider?.clearNegativeCache();
    this.onlineProvider?.resetCircuitBreaker();

    for (const task of this.queuedTasks.values()) {
      for (const resolve of task.waiters) resolve(null);
    }
    this.queuedTasks.clear();

    if (options.includePersistent !== false) {
      await this.store.clear();
    }

    for (const key of touched) {
      this.notifyKey(key);
    }
    if (this.lastViewport && this.lastViewport.visible.length > 0 && !this.disposed) {
      const vp = this.lastViewport;
      const hasVisibleSubscriber = vp.visible.some(
        (p) => (this.subscribers.get(`${vp.bucket}:${normalizeArtworkPathKey(p)}`)?.size ?? 0) > 0,
      );
      if (hasVisibleSubscriber) {
        queueMicrotask(() => {
          if (!this.disposed) {
            void this.syncViewport(vp.visible, vp.overscan, vp.bucket, { deferHostFetch: false });
          }
        });
      }
    }
  }

  async getStats(): Promise<ArtworkCacheStats> {
    const l2 = await this.store.getStats();
    return {
      persistent: l2.persistent,
      entryCount: l2.entryCount,
      totalBytes: l2.totalBytes,
      maxEntries: l2.maxEntries,
      maxBytes: l2.maxBytes,
      l1ListEntries: this.l1List.size,
      l1LargeEntries: this.l1Large.size,
      l1Hits: this.l1Hits,
      l2Hits: this.l2Hits,
      hostFetches: this.hostFetches,
      hostErrors: this.hostErrors,
      onlineHits: this.onlineHits,
      onlineErrors: this.onlineErrors,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.cancelWarm();
    this.globalEpoch = this.maxRecordedEpoch() + 1;
    this.onlineGen += 1;
    this.clearPool(this.l1List);
    this.clearPool(this.l1Large);
    this.l1OnlineAlbums.clear();
    this.editionAliasToBase.clear();
    this.l2PendingOnlineAlbumReads.clear();
    this.l1Negative.clear();
    for (const task of this.queuedTasks.values()) {
      for (const resolve of task.waiters) resolve(null);
    }
    this.queuedTasks.clear();
    this.inflightTasks.clear();
    this.inflightGroupScopes.clear();
    this.queuedOnlineAlbums.clear();
    this.inflightOnlineAlbums.clear();
    this.siblingIndex.dispose();
    this.clearOnlineRetries();
    this.onlineExhaustedKeys.clear();
    this.l2PendingReads.clear();
    this.subscribers.clear();
    this.activeViewportKeys.clear();
    this.lastViewport = null;
    this.onlineProvider?.dispose();
    this.store.close();
  }

  private hasOnlineProvider(): boolean {
    return Boolean(this.onlineFallbackEnabled && this.onlineProvider && this.resolveOnlineMetadata);
  }

  private hasActiveLocalOnlyNegative(key: string, pathKey: string): boolean {
    const neg = this.l1Negative.get(key);
    if (!neg) return false;
    if (this.monoNow() >= neg.expiresAtMonoMs || neg.epoch !== this.currentEpochFor(pathKey)) {
      this.l1Negative.delete(key);
      return false;
    }
    return neg.scope === 'local-only';
  }

  private hasConfirmedLocalMissInBucket(key: string, pathKey: string): boolean {
    const neg = this.l1Negative.get(key);
    if (!neg) return false;
    if (this.monoNow() >= neg.expiresAtMonoMs || neg.epoch !== this.currentEpochFor(pathKey)) {
      this.l1Negative.delete(key);
      this.onlineExhaustedKeys.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Returns true if `pathKey` already returned a confirmed local 404 on EITHER
   * bucket in its current epoch (foobar2000 front-cover presence is bucket-invariant).
   */
  private isPathLocallyMissingInAnyBucket(pathKey: string): boolean {
    return (
      this.hasConfirmedLocalMissInBucket(`${ARTWORK_THUMB_BUCKET}:${pathKey}`, pathKey) ||
      this.hasConfirmedLocalMissInBucket(`${ARTWORK_LARGE_BUCKET}:${pathKey}`, pathKey)
    );
  }

  private peekAuthoritativeL1OrNegative(
    key: string,
    pathKey: string,
    bucket: ArtworkBucket,
    allowLocalOnlyHit = false,
  ): string | null | undefined {
    const entry = this.poolFor(bucket).get(key);
    if (entry && !entry.provisional && !entry.upgradingFromThumb) return entry.url;
    const neg = this.l1Negative.get(key);
    if (neg) {
      if (this.monoNow() < neg.expiresAtMonoMs && neg.epoch === this.currentEpochFor(pathKey)) {
        // Never trap a track on a stale negative hit if a sibling local cover is now
        // known in L1 on either bucket (e.g. Disc 1 loaded 128px after Disc 6 missed).
        const rawPath = this.siblingIndex.getRawPath(pathKey);
        const scopes = this.resolveTrackSiblingScopes(rawPath, pathKey);
        if (this.findAnyBucketSharedLocalCover(scopes)) {
          return undefined;
        }
        if (neg.scope === 'local-only' && this.onlineFallbackEnabled && !allowLocalOnlyHit) {
          return this.onlineExhaustedKeys.has(key) ? null : undefined;
        }
        return null;
      }
      this.l1Negative.delete(key);
      this.onlineExhaustedKeys.delete(key);
    }
    return undefined;
  }

  private needsLocalVerificationByKey(
    key: string,
    pathKey: string,
    bucket: ArtworkBucket,
    allowLocalOnlyDone = true,
  ): boolean {
    const entry = this.poolFor(bucket).get(key);
    if (entry?.upgradingFromThumb) return true;
    if (entry && !entry.provisional) return false;
    const neg = this.l1Negative.get(key);
    if (neg) {
      if (this.monoNow() < neg.expiresAtMonoMs && neg.epoch === this.currentEpochFor(pathKey)) {
        if (neg.scope === 'all' || allowLocalOnlyDone) return false;
      } else {
        this.l1Negative.delete(key);
        this.onlineExhaustedKeys.delete(key);
      }
    }
    return true;
  }

  private hydrateSingleFromL2(
    key: string,
    pathKey: string,
    bucket: ArtworkBucket,
  ): Promise<string | null | undefined> {
    if (!this.store.isPersistent) {
      return Promise.resolve(undefined);
    }
    const pending = this.l2PendingReads.get(key);
    if (pending) return pending;

    const startEpoch = this.currentEpochFor(pathKey);
    const p = this.store
      .getBatch([key])
      .then(async (map) => {
        if (this.disposed || startEpoch !== this.currentEpochFor(pathKey)) {
          return undefined;
        }
        const rec = map.get(key);
        if (!rec) return undefined;
        if (rec.source === 'online' && !this.onlineFallbackEnabled) return undefined;
        const pool = this.poolFor(bucket);
        const existing = pool.get(key);
        if (existing && !existing.provisional) return existing.url;

        const fp =
          rec.source !== 'online' ? await computeBlobFingerprintSafe(rec.blob) : undefined;
        if (this.disposed || startEpoch !== this.currentEpochFor(pathKey)) {
          return undefined;
        }

        const src: 'local' | 'online' = rec.source === 'online' ? 'online' : 'local';
        if (src === 'local' && fp) {
          const rawPath = this.siblingIndex.getRawPath(pathKey);
          const scopes = this.resolveTrackSiblingScopes(rawPath, pathKey);
          this.recordSharedLocalCover(bucket, scopes, rec.blob, fp, rawPath, pathKey);
          if (bucket === ARTWORK_LARGE_BUCKET) {
            this.mirrorLargeLocalToThumb(scopes, rec.blob, rec.mimeType, fp, rawPath, pathKey);
          }
          this.broadcastSharedCoverToSiblings(scopes, [
            ARTWORK_THUMB_BUCKET,
            ARTWORK_LARGE_BUCKET,
          ]);
        }

        const curExisting = pool.get(key);
        if (curExisting && !curExisting.provisional) return curExisting.url;
        if (
          curExisting &&
          curExisting.provisional &&
          curExisting.epoch === startEpoch &&
          fp &&
          curExisting.fingerprint === fp
        ) {
          this.l2Hits += 1;
          this.promoteProvisionalL1Entry(key, curExisting, src, fp);
          return curExisting.url;
        }

        const blobUrl = this.createObjectUrl(rec.blob);
        if (!blobUrl) return undefined;
        this.l2Hits += 1;
        this.putL1(
          {
            url: blobUrl,
            pathKey,
            bucket,
            isOwnedBlobUrl: true,
            epoch: startEpoch,
            source: src,
            provisional: false,
            fingerprint: fp,
          },
          key,
        );
        this.notifyKey(key);
        return blobUrl;
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.l2PendingReads.get(key) === p) {
          this.l2PendingReads.delete(key);
        }
      });

    this.l2PendingReads.set(key, p);
    return p;
  }

  private enqueueHostFetch(
    key: string,
    pathKey: string,
    trackPath: string,
    bucket: ArtworkBucket,
    priority: ArtworkPriority,
    order: number,
    pumpImmediate = true,
    disableSiblingFallback = false,
  ): Promise<string | null> {
    const existingInflight = this.inflightTasks.get(key);
    if (existingInflight) return existingInflight;

    const existingQueued = this.queuedTasks.get(key);
    if (existingQueued) {
      if (PRIORITY_RANK[priority] < PRIORITY_RANK[existingQueued.priority]) {
        existingQueued.priority = priority;
        existingQueued.order = order;
      }
      if (pumpImmediate) this.pumpScheduler();
      return new Promise<string | null>((resolve) => {
        existingQueued.waiters.push(resolve);
      });
    }

    const scopes = this.resolveTrackSiblingScopes(trackPath, pathKey);
    const groupScopeKey = scopes.groupScopeKey || scopes.albumKey || scopes.dirScopeKey;

    return new Promise<string | null>((resolve) => {
      const task: QueuedHostTask = {
        key,
        pathKey,
        trackPath,
        bucket,
        groupScopeKey,
        priority,
        order,
        disableSiblingFallback,
        waiters: [resolve],
      };
      this.queuedTasks.set(key, task);
      if (pumpImmediate) this.pumpScheduler();
    });
  }

  /**
   * Cancels any active background local cache warm run immediately, preserving
   * all covers already stored in L2 while keeping `activeHostFetches` accounting
   * truthful for any already-dispatched uncancellable host worker requests.
   */
  cancelWarm(): void {
    this.warmGen += 1;
    const session = this.activeWarmSession;
    if (!session) return;
    session.cancelled = true;
    session.abortController.abort();
    void this.finalizeWarmSession(session);
  }

  /**
   * Pre-warms persistent L2 IndexedDB with local `128px` album thumbnails for `targets`
   * (active playlist targets first, followed by deduplicated background playlists).
   *
   * Safety & responsiveness guarantees:
   * - Strictly lower priority than `critical` (Now-Playing), `visible` (viewport), and
   *   `prefetch` (overscan): yields worker lanes immediately whenever viewport work queues.
   * - Zero L1 RAM / `blob:` URL churn for off-screen covers: writes directly to L2 IndexedDB,
   *   materializing L1 blob URLs only if a warmed row is currently visible or subscribed.
   * - Local-only: never triggers rate-limited external online lookups during bulk warming,
   *   while recording `local-only` negative state on 404 so scrolling still falls back online.
   * - Self-eviction guard: caps active-playlist inserts within the 85% LRU hysteresis floor
   *   and stops background-playlist inserts at 95% entries / 92% bytes so warming never
   *   evicts active-playlist covers it just stored.
   */
  async warmLocalThumbnails(
    targets: readonly ArtworkWarmTarget[],
    options: {
      signal?: AbortSignal;
      onProgress?: (progress: ArtworkWarmProgress) => void;
    } = {},
  ): Promise<ArtworkWarmOutcome> {
    if (this.disposed) {
      return {
        persistent: false,
        added: 0,
        alreadyCached: 0,
        checked: 0,
        missing: 0,
        errors: 0,
        cancelled: true,
        cappedByBudget: false,
        entryCount: 0,
        totalBytes: 0,
      };
    }

    // Cancel any previous pipeline-level warm session so at most one cursor runs at a time
    this.cancelWarm();
    const runGen = ++this.warmGen;

    const initialStats = await this.store.getStats();
    if (!initialStats.persistent || this.disposed || runGen !== this.warmGen) {
      return {
        persistent: initialStats.persistent,
        added: 0,
        alreadyCached: 0,
        checked: 0,
        missing: 0,
        errors: 0,
        cancelled: Boolean(options.signal?.aborted) || this.disposed || runGen !== this.warmGen,
        cappedByBudget: false,
        entryCount: initialStats.entryCount,
        totalBytes: initialStats.totalBytes,
      };
    }

    if (options.signal?.aborted) {
      return {
        persistent: true,
        added: 0,
        alreadyCached: 0,
        checked: 0,
        missing: 0,
        errors: 0,
        cancelled: true,
        cappedByBudget: false,
        entryCount: initialStats.entryCount,
        totalBytes: initialStats.totalBytes,
      };
    }

    // 1. Deduplicate targets by normalized pathKey while keeping active-playlist priority order
    const activeCandidates: PlannedWarmItem[] = [];
    const bgCandidates: PlannedWarmItem[] = [];
    const seenPathKeys = new Set<string>();

    for (const raw of targets) {
      const pathKey = normalizeArtworkPathKey(raw.trackPath);
      if (!pathKey || seenPathKeys.has(pathKey)) continue;
      seenPathKeys.add(pathKey);
      const item: PlannedWarmItem = {
        key: `${ARTWORK_THUMB_BUCKET}:${pathKey}`,
        pathKey,
        trackPath: raw.trackPath,
        isActivePlaylist: Boolean(raw.isActivePlaylist),
      };
      if (item.isActivePlaylist) activeCandidates.push(item);
      else bgCandidates.push(item);
    }

    const orderedCandidates = [...activeCandidates, ...bgCandidates];
    if (orderedCandidates.length === 0) {
      return {
        persistent: true,
        added: 0,
        alreadyCached: 0,
        checked: 0,
        missing: 0,
        errors: 0,
        cancelled: false,
        cappedByBudget: false,
        entryCount: initialStats.entryCount,
        totalBytes: initialStats.totalBytes,
      };
    }

    // 2. Fast L2 key existence scan in 1,000-key readonly batches (zero Blob deserialization)
    const existingL2Keys = new Set<string>();
    const CHECK_CHUNK = 1_000;
    for (let i = 0; i < orderedCandidates.length; i += CHECK_CHUNK) {
      if (this.disposed || runGen !== this.warmGen || options.signal?.aborted) {
        return {
          persistent: true,
          added: 0,
          alreadyCached: 0,
          checked: 0,
          missing: 0,
          errors: 0,
          cancelled: true,
          cappedByBudget: false,
          entryCount: initialStats.entryCount,
          totalBytes: initialStats.totalBytes,
        };
      }
      const sliceKeys = orderedCandidates.slice(i, i + CHECK_CHUNK).map((c) => c.key);
      if (this.store.hasKeys) {
        const hitSet = await this.store.hasKeys(sliceKeys);
        for (const k of hitSet) existingL2Keys.add(k);
      } else {
        const hitMap = await this.store.getBatch(sliceKeys);
        for (const k of hitMap.keys()) existingL2Keys.add(k);
      }
    }

    if (this.disposed || runGen !== this.warmGen || options.signal?.aborted) {
      return {
        persistent: true,
        added: 0,
        alreadyCached: 0,
        checked: 0,
        missing: 0,
        errors: 0,
        cancelled: true,
        cappedByBudget: false,
        entryCount: initialStats.entryCount,
        totalBytes: initialStats.totalBytes,
      };
    }

    // 3. Filter out already-cached L2/L1 hits and active session 404s, then apply L2 thrash budget
    let alreadyCached = 0;
    const uncachedActive: PlannedWarmItem[] = [];
    const uncachedBg: PlannedWarmItem[] = [];
    const nowMono = this.monoNow();

    for (const cand of orderedCandidates) {
      if (existingL2Keys.has(cand.key)) {
        alreadyCached += 1;
        continue;
      }
      const l1Entry = this.l1List.get(cand.key);
      if (l1Entry && !l1Entry.provisional && l1Entry.source === 'local') {
        alreadyCached += 1;
        continue;
      }
      const neg = this.l1Negative.get(cand.key);
      if (neg && nowMono < neg.expiresAtMonoMs && neg.epoch === this.currentEpochFor(cand.pathKey)) {
        continue;
      }
      if (cand.isActivePlaylist) uncachedActive.push(cand);
      else uncachedBg.push(cand);
    }

    const hysteresisEntryCap = Math.max(1, Math.floor(initialStats.maxEntries * 0.85));
    const bgEntryCeiling = Math.max(1, Math.floor(initialStats.maxEntries * 0.95));
    const activeByteCap = Math.max(64 * 1024, Math.floor(initialStats.maxBytes * 0.85));
    const bgByteCeiling = Math.max(64 * 1024, Math.floor(initialStats.maxBytes * 0.92));

    let cappedByBudget = false;
    const plannedItems: PlannedWarmItem[] = [];

    for (const item of uncachedActive) {
      if (plannedItems.length >= hysteresisEntryCap) {
        cappedByBudget = true;
        break;
      }
      plannedItems.push(item);
    }

    const projectedAfterActive = initialStats.entryCount + plannedItems.length;
    const remainingBgSlots =
      initialStats.totalBytes >= bgByteCeiling
        ? 0
        : Math.max(0, bgEntryCeiling - projectedAfterActive);

    if (uncachedBg.length > remainingBgSlots) {
      cappedByBudget = true;
    }
    for (let i = 0; i < Math.min(uncachedBg.length, remainingBgSlots); i++) {
      plannedItems.push(uncachedBg[i]!);
    }

    if (plannedItems.length === 0) {
      return {
        persistent: true,
        added: 0,
        alreadyCached,
        checked: 0,
        missing: 0,
        errors: 0,
        cancelled: false,
        cappedByBudget,
        entryCount: initialStats.entryCount,
        totalBytes: initialStats.totalBytes,
      };
    }

    return new Promise<ArtworkWarmOutcome>((resolve) => {
      const abortController = new AbortController();
      let cleanupExternalSignal: (() => void) | undefined;

      const session: ActiveWarmSession = {
        gen: runGen,
        items: plannedItems,
        cursor: 0,
        activeWorkers: 0,
        processed: 0,
        added: 0,
        alreadyCached,
        checked: 0,
        missing: 0,
        errors: 0,
        cancelled: false,
        clearedDuringRun: false,
        cappedByBudget,
        finished: false,
        liveEntryCount: initialStats.entryCount,
        liveTotalBytes: initialStats.totalBytes,
        addedActiveBytes: 0,
        bgEntryCeiling,
        activeByteCap,
        bgByteCeiling,
        abortController,
        cleanupExternalSignal: undefined,
        onProgress: options.onProgress,
        resolve,
      };

      if (options.signal) {
        const onExtAbort = () => {
          if (this.activeWarmSession === session) {
            this.cancelWarm();
          } else {
            session.cancelled = true;
            abortController.abort();
          }
        };
        if (options.signal.aborted) {
          session.cancelled = true;
          abortController.abort();
        } else {
          options.signal.addEventListener('abort', onExtAbort, { once: true });
          cleanupExternalSignal = () => options.signal?.removeEventListener('abort', onExtAbort);
          (session as { cleanupExternalSignal?: () => void }).cleanupExternalSignal = cleanupExternalSignal;
        }
      }

      if (session.cancelled || this.disposed || runGen !== this.warmGen) {
        cleanupExternalSignal?.();
        resolve({
          persistent: true,
          added: 0,
          alreadyCached,
          checked: 0,
          missing: 0,
          errors: 0,
          cancelled: true,
          cappedByBudget,
          entryCount: initialStats.entryCount,
          totalBytes: initialStats.totalBytes,
        });
        return;
      }

      this.activeWarmSession = session;
      options.onProgress?.(this.snapshotWarmProgress(session));
      this.pumpScheduler();
    });
  }

  private snapshotWarmProgress(session: ActiveWarmSession): ArtworkWarmProgress {
    return {
      active: !session.finished && !session.cancelled,
      phase: !session.finished && !session.cancelled ? 'warming' : 'idle',
      processed: session.processed,
      total: session.items.length,
      added: session.added,
      entryCount: session.liveEntryCount,
      totalBytes: session.liveTotalBytes,
    };
  }

  private async finalizeWarmSession(session: ActiveWarmSession): Promise<void> {
    if (session.finished) return;
    session.finished = true;
    session.cleanupExternalSignal?.();
    const wasActiveSession = this.activeWarmSession === session;
    if (wasActiveSession) {
      this.activeWarmSession = null;
    }

    let entryCount = session.liveEntryCount;
    let totalBytes = session.liveTotalBytes;
    if (!this.disposed) {
      try {
        const finalStats = await this.store.getStats();
        entryCount = finalStats.entryCount;
        totalBytes = finalStats.totalBytes;
      } catch {
        // Keep tracked fallback numbers
      }
    }

    // Do not overwrite progress if a newer warm session has already superseded this one
    if (wasActiveSession || this.activeWarmSession === null) {
      session.onProgress?.({
        ...IDLE_ARTWORK_WARM_PROGRESS,
        processed: session.processed,
        total: session.items.length,
        added: session.added,
        entryCount,
        totalBytes,
      });
    }

    session.resolve({
      persistent: true,
      added: session.added,
      alreadyCached: session.alreadyCached,
      checked: session.checked,
      missing: session.missing,
      errors: session.errors,
      cancelled: session.cancelled,
      cappedByBudget: session.cappedByBudget,
      entryCount,
      totalBytes,
    });
  }

  private startNextWarmTask(session: ActiveWarmSession): void {
    while (
      !this.disposed &&
      !session.cancelled &&
      session.gen === this.warmGen &&
      session.cursor < session.items.length
    ) {
      const item = session.items[session.cursor]!;
      session.cursor += 1;

      const overByteCap = item.isActivePlaylist
        ? session.addedActiveBytes >= session.activeByteCap
        : session.liveTotalBytes >= session.bgByteCeiling;
      if (overByteCap) {
        session.cappedByBudget = true;
        if (!item.isActivePlaylist) {
          // Remaining items are also background items -> stop cleanly at byte budget
          session.cursor = session.items.length;
          break;
        }
        continue;
      }

      // Skip duplicate fetch if viewport already resolved this cover after Phase 1
      const auth = this.peekAuthoritativeL1OrNegative(
        item.key,
        item.pathKey,
        ARTWORK_THUMB_BUCKET,
        true,
      );
      if (auth !== undefined) {
        if (auth !== null) session.alreadyCached += 1;
        else session.missing += 1;
        session.processed += 1;
        session.onProgress?.(this.snapshotWarmProgress(session));
        continue;
      }

      // If an authoritative viewport fetch is already in flight for this exact key,
      // piggyback on its completion instead of issuing a second concurrent host request.
      const existingInflight = this.inflightTasks.get(item.key);
      if (existingInflight) {
        session.activeWorkers += 1;
        void existingInflight
          .then((url) => {
            if (!this.disposed && !session.cancelled && session.gen === this.warmGen) {
              if (url) session.alreadyCached += 1;
              else session.missing += 1;
            }
          })
          .finally(() => {
            session.activeWorkers = Math.max(0, session.activeWorkers - 1);
            if (!this.disposed && !session.cancelled && session.gen === this.warmGen) {
              session.processed += 1;
              session.onProgress?.(this.snapshotWarmProgress(session));
            }
            if (
              session.activeWorkers === 0 &&
              (session.cancelled ||
                this.disposed ||
                session.gen !== this.warmGen ||
                session.cursor >= session.items.length)
            ) {
              void this.finalizeWarmSession(session);
            }
            this.pumpScheduler();
          });
        return;
      }

      this.activeHostFetches += 1;
      session.activeWorkers += 1;
      const startEpoch = this.currentEpochFor(item.pathKey);
      let deferredPhase2: { task: QueuedHostTask; startEpoch: number } | null = null;

      void this.executeWarmFetch(session, item, startEpoch)
        .then((res) => {
          if (res?.phase2Task) {
            deferredPhase2 = { task: res.phase2Task, startEpoch };
          }
        })
        .catch(() => {
          if (!this.disposed && !session.cancelled && session.gen === this.warmGen) {
            this.hostErrors += 1;
            session.errors += 1;
          }
        })
        .finally(() => {
          this.activeHostFetches = Math.max(0, this.activeHostFetches - 1);
          session.activeWorkers = Math.max(0, session.activeWorkers - 1);
          if (!this.disposed && !session.cancelled && session.gen === this.warmGen) {
            session.processed += 1;
            session.onProgress?.(this.snapshotWarmProgress(session));
          }
          if (
            session.activeWorkers === 0 &&
            (session.cancelled ||
              this.disposed ||
              session.gen !== this.warmGen ||
              session.cursor >= session.items.length)
          ) {
            void this.finalizeWarmSession(session);
          }
          this.pumpScheduler();

          // Run Phase-2 sibling probing / online fallback strictly AFTER releasing the host slot
          // so warm 404s obey both the deadlock-free 2-lane DAG and LocalSiblingBeatsOnline.
          if (deferredPhase2 && !this.disposed) {
            const { task: phase2Task, startEpoch: ep } = deferredPhase2;
            void this.resolveLocalMissPhase2(phase2Task, ep).then((url) => {
              for (const resolve of phase2Task.waiters) resolve(url);
            });
          }
        });
      return;
    }

    if (
      session.activeWorkers === 0 &&
      (session.cancelled ||
        this.disposed ||
        session.gen !== this.warmGen ||
        session.cursor >= session.items.length)
    ) {
      void this.finalizeWarmSession(session);
    }
  }

  private async executeWarmFetch(
    session: ActiveWarmSession,
    item: PlannedWarmItem,
    startEpoch: number,
  ): Promise<{ phase2Task?: QueuedHostTask } | void> {
    if (this.disposed || session.cancelled || session.gen !== this.warmGen) return;
    this.hostFetches += 1;

    // Do NOT abort `controller` on `cancelWarm()`: `foo_ui_webview2`'s C++
    // `WebResourceRequested` worker lanes are uncancellable once entered, so
    // aborting JS `fetch` early would decrement `activeHostFetches` while the
    // C++ worker is still busy and allow subsequent requests to exceed 2 lanes.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.fetchTimeoutMs);

    let res: ArtworkFetchResult;
    try {
      res = await this.fetchBinary(item.trackPath, ARTWORK_THUMB_BUCKET, controller.signal);
    } finally {
      clearTimeout(timeoutId);
    }

    if (this.disposed || session.cancelled || session.gen !== this.warmGen) return;
    session.checked += 1;

    if (res.kind === 'ok' && res.bytes) {
      const validated = validateImagePayload(
        res.mimeType ?? null,
        res.bytes,
        this.maxSingleBlobBytes,
      );
      if (!validated.valid) {
        this.hostErrors += 1;
        session.errors += 1;
        return;
      }

      // Strict writer fence: reject commit if key was invalidated while fetch was in flight
      if (startEpoch !== this.currentEpochFor(item.pathKey)) {
        return;
      }

      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const blob = new Blob([copy.buffer], { type: validated.mimeType });

      // Commit-time TOCTOU budget guard for background playlists: concurrent viewport
      // browsing while warm fetches were in flight may have filled L2 up to the ceiling.
      // Re-checking live store stats before `put` guarantees a background warm write
      // never triggers LRU eviction over active-playlist covers.
      const prePutStats = await this.store.getStats();
      if (
        this.disposed ||
        session.cancelled ||
        session.gen !== this.warmGen ||
        startEpoch !== this.currentEpochFor(item.pathKey)
      ) {
        return;
      }
      if (
        !item.isActivePlaylist &&
        (prePutStats.entryCount >= session.bgEntryCeiling ||
          prePutStats.totalBytes + blob.size > session.bgByteCeiling)
      ) {
        session.cappedByBudget = true;
        session.cursor = session.items.length;
        return;
      }
      if (item.isActivePlaylist && session.addedActiveBytes + blob.size > session.activeByteCap) {
        session.cappedByBudget = true;
        return;
      }

      const nowWall = this.wallNow();
      const record: StoredArtworkRecord = {
        key: item.key,
        pathKey: item.pathKey,
        bucket: ARTWORK_THUMB_BUCKET,
        blob,
        mimeType: validated.mimeType,
        etag: res.etag ?? null,
        byteSize: blob.size,
        storedAtMs: nowWall,
        lastAccessedAtMs: nowWall,
        schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
        source: 'local',
      };

      await this.store.put(record);

      // Post-put clear/invalidation fence: if `clear()` or `invalidatePaths()` raced with
      // IndexedDB put, scrub the stale key immediately so L2 never retains pre-invalidation art.
      const invalidatedDuringPut = startEpoch !== this.currentEpochFor(item.pathKey);
      if (
        this.disposed ||
        session.gen !== this.warmGen ||
        session.clearedDuringRun ||
        invalidatedDuringPut
      ) {
        if (session.clearedDuringRun || invalidatedDuringPut) {
          void this.store.deleteKeys([item.key]);
        }
        return;
      }

      session.added += 1;
      session.liveEntryCount = prePutStats.entryCount + 1;
      (session as { liveTotalBytes: number }).liveTotalBytes = prePutStats.totalBytes + blob.size;
      if (item.isActivePlaylist) {
        session.addedActiveBytes += blob.size;
      }

      this.l1Negative.delete(item.key);
      this.onlineExhaustedKeys.delete(item.key);

      // Only allocate L1 RAM blob URLs if the UI is actively displaying or waiting on this row;
      // off-screen warmed covers stay purely in persistent L2 with zero L1 eviction churn.
      const waitingTask = this.queuedTasks.get(item.key);
      const hasUiInterest =
        this.activeViewportKeys.has(item.key) ||
        (this.subscribers.get(item.key)?.size ?? 0) > 0 ||
        waitingTask !== undefined;

      if (hasUiInterest && startEpoch === this.currentEpochFor(item.pathKey)) {
        this.rememberRawPath(item.pathKey, item.trackPath);
        const fp = computeArtworkFingerprint(res.bytes);
        const scopes = this.resolveTrackSiblingScopes(item.trackPath, item.pathKey);
        this.recordSharedLocalCover(
          ARTWORK_THUMB_BUCKET,
          scopes,
          blob,
          fp,
          item.trackPath,
          item.pathKey,
        );

        const existing = this.l1List.get(item.key);
        let finalUrl: string | null = null;
        let urlChanged = true;

        if (
          existing &&
          existing.provisional &&
          existing.epoch === startEpoch &&
          existing.fingerprint === fp
        ) {
          finalUrl = existing.url;
          urlChanged = false;
          this.promoteProvisionalL1Entry(item.key, existing, 'local', fp);
        } else {
          const blobUrl = this.createObjectUrl(blob);
          if (blobUrl) {
            finalUrl = blobUrl;
            this.putL1(
              {
                url: blobUrl,
                pathKey: item.pathKey,
                bucket: ARTWORK_THUMB_BUCKET,
                isOwnedBlobUrl: true,
                epoch: startEpoch,
                source: 'local',
                provisional: false,
                fingerprint: fp,
              },
              item.key,
            );
          }
        }

        if (waitingTask) {
          this.queuedTasks.delete(item.key);
          for (const resolve of waitingTask.waiters) resolve(finalUrl);
        }
        if (finalUrl && urlChanged) {
          this.notifyKey(item.key);
        }
        this.broadcastSharedCoverToSiblings(scopes, [
          ARTWORK_THUMB_BUCKET,
          ARTWORK_LARGE_BUCKET,
        ]);
      }
      return;
    }

    if (res.kind === 'not-found') {
      session.missing += 1;
      if (startEpoch === this.currentEpochFor(item.pathKey)) {
        // Record `local-only` negative when online fallback is enabled so later viewport
        // scrolling still triggers online cover resolution without re-probing local disk.
        const onlineEnabled = this.hasOnlineProvider();
        this.putNegativeL1(item.key, item.pathKey, startEpoch, onlineEnabled ? 'local-only' : 'all');

        const waitingTask = this.queuedTasks.get(item.key);
        const hasUiInterest =
          this.activeViewportKeys.has(item.key) ||
          (this.subscribers.get(item.key)?.size ?? 0) > 0 ||
          waitingTask !== undefined;

        if (hasUiInterest) {
          this.rememberRawPath(item.pathKey, item.trackPath);
          const scopes = this.resolveTrackSiblingScopes(item.trackPath, item.pathKey);
          const sharedLocal =
            this.findBestSharedLocalCover(ARTWORK_THUMB_BUCKET, scopes) ??
            this.findAnyBucketSharedLocalCover(scopes)?.entry ??
            null;
          if (sharedLocal) {
            const existing = this.l1List.get(item.key);
            let borrowedUrl: string | null = null;
            if (
              existing &&
              existing.provisional &&
              existing.epoch === startEpoch &&
              existing.fingerprint === sharedLocal.fingerprint
            ) {
              this.putL1(
                {
                  ...existing,
                  source: 'local',
                  provisional: false,
                  fingerprint: sharedLocal.fingerprint,
                  borrowedScopeKey: sharedLocal.scopeKey,
                  borrowedSourcePathKey: sharedLocal.sourcePathKey,
                },
                item.key,
              );
              borrowedUrl = existing.url;
            } else {
              borrowedUrl = this.createObjectUrl(sharedLocal.blob);
              if (borrowedUrl) {
                this.putL1(
                  {
                    url: borrowedUrl,
                    pathKey: item.pathKey,
                    bucket: ARTWORK_THUMB_BUCKET,
                    isOwnedBlobUrl: true,
                    epoch: startEpoch,
                    source: 'local',
                    provisional: false,
                    fingerprint: sharedLocal.fingerprint,
                    borrowedScopeKey: sharedLocal.scopeKey,
                    borrowedSourcePathKey: sharedLocal.sourcePathKey,
                  },
                  item.key,
                );
                this.notifyKey(item.key);
              }
            }
            if (waitingTask) {
              this.queuedTasks.delete(item.key);
              for (const resolve of waitingTask.waiters) resolve(borrowedUrl);
            }
            return;
          }

          if (waitingTask) {
            this.queuedTasks.delete(item.key);
            // Defer to Phase-2 sibling probing AFTER releasing the warm host worker slot.
            return { phase2Task: waitingTask };
          }
          // Visible / subscribed row without an explicit waitingTask: still probe local album
          // siblings (and online fallback if enabled) after releasing the warm worker slot.
          return {
            phase2Task: {
              key: item.key,
              pathKey: item.pathKey,
              trackPath: item.trackPath,
              bucket: ARTWORK_THUMB_BUCKET,
              groupScopeKey: scopes.groupScopeKey,
              priority: 'visible',
              order: 0,
              waiters: [],
            },
          };
        }
      }
      return;
    }

    this.hostErrors += 1;
    session.errors += 1;
  }

  private pumpScheduler(): void {
    while (!this.disposed && this.activeHostFetches < this.maxConcurrency && this.queuedTasks.size > 0) {
      const next = this.pickNextQueuedTask();
      if (!next) break;
      this.queuedTasks.delete(next.key);
      this.startHostTask(next);
    }
    while (
      !this.disposed &&
      this.activeHostFetches < this.maxConcurrency &&
      this.queuedTasks.size === 0 &&
      this.activeWarmSession !== null &&
      !this.activeWarmSession.cancelled &&
      this.activeWarmSession.cursor < this.activeWarmSession.items.length
    ) {
      this.startNextWarmTask(this.activeWarmSession);
    }
  }

  private taskVisibleSubRank(task: QueuedHostTask): number {
    if (task.priority !== 'visible') return 0;
    if (this.poolFor(task.bucket).has(task.key)) {
      // Tier C: already displaying an optimistic preview; verify quietly in background
      // after all uncovered visible albums have a cover on screen.
      return 2;
    }
    if (task.groupScopeKey && (this.inflightGroupScopes.get(task.groupScopeKey) ?? 0) > 0) {
      // Tier B: sibling track of this exact album/folder is already fetching right now;
      // yield the 2nd worker lane to the next uncovered distinct album.
      return 1;
    }
    // Tier A: uncovered distinct visible album (highest visible priority).
    return 0;
  }

  private pickNextQueuedTask(): QueuedHostTask | null {
    let best: QueuedHostTask | null = null;
    let bestSubRank = 0;
    for (const task of this.queuedTasks.values()) {
      const subRank = this.taskVisibleSubRank(task);
      if (!best) {
        best = task;
        bestSubRank = subRank;
        continue;
      }
      const rankA = PRIORITY_RANK[task.priority];
      const rankB = PRIORITY_RANK[best.priority];
      if (
        rankA < rankB ||
        (rankA === rankB && subRank < bestSubRank) ||
        (rankA === rankB && subRank === bestSubRank && task.order < best.order)
      ) {
        best = task;
        bestSubRank = subRank;
      }
    }
    return best;
  }

  private startHostTask(task: QueuedHostTask): void {
    this.activeHostFetches += 1;
    if (task.groupScopeKey) {
      this.inflightGroupScopes.set(
        task.groupScopeKey,
        (this.inflightGroupScopes.get(task.groupScopeKey) ?? 0) + 1,
      );
    }
    const startEpoch = this.currentEpochFor(task.pathKey);
    let slotReleased = false;
    const releaseSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      this.activeHostFetches = Math.max(0, this.activeHostFetches - 1);
      if (task.groupScopeKey) {
        const cur = (this.inflightGroupScopes.get(task.groupScopeKey) ?? 1) - 1;
        if (cur <= 0) this.inflightGroupScopes.delete(task.groupScopeKey);
        else this.inflightGroupScopes.set(task.groupScopeKey, cur);
      }
      this.pumpScheduler();
    };

    const runPromise = (async (): Promise<string | null> => {
      let phase1:
        | { readonly kind: 'resolved'; readonly url: string | null }
        | { readonly kind: 'not-found' }
        | { readonly kind: 'error' };
      try {
        phase1 = await this.executeHostFetchPhase1(task, startEpoch);
      } finally {
        // Release the host concurrency slot BEFORE Phase-2 sibling/online resolution so
        // sibling probes form a strictly acyclic depth-1 DAG with zero pool deadlock.
        releaseSlot();
      }
      if (phase1.kind === 'resolved') return phase1.url;
      if (phase1.kind === 'not-found') {
        if (task.disableSiblingFallback) return null;
        return await this.resolveLocalMissPhase2(task, startEpoch);
      }
      return null;
    })()
      .catch(() => null)
      .finally(() => {
        releaseSlot();
        if (this.inflightTasks.get(task.key) === runPromise) {
          this.inflightTasks.delete(task.key);
        }
      });

    this.inflightTasks.set(task.key, runPromise);
    void runPromise.then((url) => {
      for (const resolve of task.waiters) {
        resolve(url);
      }
    });
  }

  private async executeHostFetchPhase1(
    task: QueuedHostTask,
    startEpoch: number,
  ): Promise<
    | { readonly kind: 'resolved'; readonly url: string | null }
    | { readonly kind: 'not-found' }
    | { readonly kind: 'error' }
  > {
    if (this.disposed) return { kind: 'resolved', url: null };
    this.hostFetches += 1;

    // Direct HTTPS route with validation + persistent IndexedDB write-through
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.fetchTimeoutMs);
    let res: ArtworkFetchResult;
    try {
      res = await this.fetchBinary(task.trackPath, task.bucket, controller.signal);
    } finally {
      clearTimeout(timeoutId);
    }

    if (this.disposed) return { kind: 'resolved', url: null };

    if (res.kind === 'ok' && res.bytes) {
      const validated = validateImagePayload(
        res.mimeType ?? null,
        res.bytes,
        this.maxSingleBlobBytes,
      );
      if (!validated.valid) {
        this.hostErrors += 1;
        return { kind: 'error' };
      }

      // Strict writer fence: reject commit if key was invalidated while fetch was in flight
      if (startEpoch !== this.currentEpochFor(task.pathKey)) {
        return { kind: 'resolved', url: null };
      }

      const fp = computeArtworkFingerprint(res.bytes);
      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const blob = new Blob([copy.buffer], { type: validated.mimeType });

      const scopes = this.resolveTrackSiblingScopes(task.trackPath, task.pathKey);
      this.recordSharedLocalCover(
        task.bucket,
        scopes,
        blob,
        fp,
        task.trackPath,
        task.pathKey,
      );
      if (task.bucket === ARTWORK_LARGE_BUCKET) {
        this.mirrorLargeLocalToThumb(
          scopes,
          blob,
          validated.mimeType,
          fp,
          task.trackPath,
          task.pathKey,
        );
      }

      this.l1Negative.delete(task.key);
      this.onlineExhaustedKeys.delete(task.key);

      const pool = this.poolFor(task.bucket);
      const existing = pool.get(task.key);
      let finalUrl: string;
      let urlChanged = true;

      if (
        existing &&
        existing.provisional &&
        !existing.upgradingFromThumb &&
        existing.epoch === startEpoch &&
        existing.fingerprint === fp
      ) {
        // Flicker-free in-place promotion: reuse already-rendered provisional blob URL!
        finalUrl = existing.url;
        urlChanged = false;
        this.promoteProvisionalL1Entry(task.key, existing, 'local', fp);
      } else {
        const blobUrl = this.createObjectUrl(blob);
        if (!blobUrl) return { kind: 'resolved', url: null };
        finalUrl = blobUrl;
        this.putL1(
          {
            url: blobUrl,
            pathKey: task.pathKey,
            bucket: task.bucket,
            isOwnedBlobUrl: true,
            epoch: startEpoch,
            source: 'local',
            provisional: false,
            upgradingFromThumb: false,
            fingerprint: fp,
          },
          task.key,
        );
      }

      const nowWall = this.wallNow();
      const record: StoredArtworkRecord = {
        key: task.key,
        pathKey: task.pathKey,
        bucket: task.bucket,
        blob,
        mimeType: validated.mimeType,
        etag: res.etag ?? null,
        byteSize: blob.size,
        storedAtMs: nowWall,
        lastAccessedAtMs: nowWall,
        schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
        source: 'local',
      };
      void this.store.put(record);
      if (urlChanged) {
        this.notifyKey(task.key);
      }

      // Immediately broadcast across BOTH buckets (`128` + `512`) so Album Headers,
      // Now Playing, Lyrics Drawer, and Adaptive Cover Theme stay coherent.
      this.broadcastSharedCoverToSiblings(scopes, [
        ARTWORK_THUMB_BUCKET,
        ARTWORK_LARGE_BUCKET,
      ]);
      return { kind: 'resolved', url: finalUrl };
    }

    if (res.kind === 'not-found') {
      if (startEpoch === this.currentEpochFor(task.pathKey)) {
        // Record confirmed local miss for this track's own file before releasing slot.
        this.putNegativeL1(task.key, task.pathKey, startEpoch, 'local-only');
        void this.store.deleteKeys([task.key]);
      }
      return { kind: 'not-found' };
    }

    // Transient 5xx / timeout / aborted / transport error — never cache!
    this.hostErrors += 1;
    return { kind: 'error' };
  }

  /**
   * Single canonical helper for promoting a provisional L1 entry to a verified cover.
   * Always clears `upgradingFromThumb`, `borrowedScopeKey`, and `borrowedSourcePathKey`
   * so sibling `metadb:changed` invalidations can never evict a track's own verified cover.
   */
  private promoteProvisionalL1Entry(
    key: string,
    existing: L1Entry,
    source: 'local' | 'online',
    fingerprint?: string,
  ): void {
    this.putL1(
      {
        ...existing,
        source,
        provisional: false,
        upgradingFromThumb: false,
        fingerprint: fingerprint ?? existing.fingerprint,
        borrowedScopeKey: undefined,
        borrowedSourcePathKey: undefined,
      },
      key,
    );
  }

  private commitBorrowedLocalCover(
    task: Pick<QueuedHostTask, 'key' | 'pathKey' | 'bucket'>,
    startEpoch: number,
    sharedLocal: SharedLocalCoverEntry,
  ): string | null {
    if (this.disposed || startEpoch !== this.currentEpochFor(task.pathKey)) return null;
    this.putNegativeL1(task.key, task.pathKey, startEpoch, 'local-only');
    const pool = this.poolFor(task.bucket);
    const existing = pool.get(task.key);
    if (
      existing &&
      existing.source === 'local' &&
      !existing.upgradingFromThumb &&
      existing.epoch === startEpoch &&
      existing.fingerprint === sharedLocal.fingerprint
    ) {
      if (existing.provisional) {
        this.putL1(
          {
            ...existing,
            source: 'local',
            provisional: false,
            upgradingFromThumb: false,
            fingerprint: sharedLocal.fingerprint,
            borrowedScopeKey: sharedLocal.scopeKey,
            borrowedSourcePathKey: sharedLocal.sourcePathKey,
          },
          task.key,
        );
      }
      return existing.url;
    }
    const borrowedUrl = this.createObjectUrl(sharedLocal.blob);
    if (!borrowedUrl) return null;
    this.putL1(
      {
        url: borrowedUrl,
        pathKey: task.pathKey,
        bucket: task.bucket,
        isOwnedBlobUrl: true,
        epoch: startEpoch,
        source: 'local',
        provisional: false,
        upgradingFromThumb: false,
        fingerprint: sharedLocal.fingerprint,
        borrowedScopeKey: sharedLocal.scopeKey,
        borrowedSourcePathKey: sharedLocal.sourcePathKey,
      },
      task.key,
    );
    this.notifyKey(task.key);
    return borrowedUrl;
  }

  /**
   * Probes one local sibling candidate (L1 -> L2 -> depth-1 host fetch with
   * `disableSiblingFallback = true`) without re-entering sibling search or online lookup.
   */
  private async probeLocalSiblingCandidate(
    candTrackPath: string,
    bucket: ArtworkBucket,
    priority: ArtworkPriority,
  ): Promise<SharedLocalCoverEntry | null> {
    if (this.disposed) return null;
    const candPathKey = normalizeArtworkPathKey(candTrackPath);
    if (!candPathKey) return null;
    this.rememberRawPath(candPathKey, candTrackPath);
    const candKey = `${bucket}:${candPathKey}`;

    const resolveRecorded = (): SharedLocalCoverEntry | null => {
      const candScopes = this.resolveTrackSiblingScopes(candTrackPath, candPathKey);
      return this.findBestSharedLocalCover(bucket, candScopes);
    };

    // 1. Authoritative local L1 already present on candidate
    const l1 = this.poolFor(bucket).get(candKey);
    if (l1 && !l1.provisional && !l1.upgradingFromThumb && l1.source === 'local') {
      const hit = resolveRecorded();
      if (hit) return hit;
    }

    // Skip host probe if candidate is already confirmed locally missing in either bucket
    if (this.isPathLocallyMissingInAnyBucket(candPathKey)) {
      return null;
    }

    // 2. Check L2 persistent cache for candidate
    const l2Url = await this.hydrateSingleFromL2(candKey, candPathKey, bucket);
    if (this.disposed) return null;
    if (l2Url) {
      const hit = resolveRecorded();
      if (hit) return hit;
    }

    // 3. Depth-1 local-only host fetch for candidate (`disableSiblingFallback = true`)
    const hostUrl = await this.enqueueHostFetch(
      candKey,
      candPathKey,
      candTrackPath,
      bucket,
      priority,
      0,
      true,
      true,
    );
    if (this.disposed || !hostUrl) return null;
    return resolveRecorded();
  }

  /**
   * Phase-2 local-miss resolution (runs AFTER releasing the host worker slot):
   * 1. Same-bucket L1 shared local cover (0 host I/O).
   * 2. Cross-bucket L1 shared local cover (`512->128` downscale, or `128->512` native
   *    upgrade directly from `sourceTrackPath` with graceful `128px` fallback).
   * 3. Bounded album-group sibling representative local probes (`firstTrackPath` +
   *    distinct disc/folder reps) — guarantees Disc 6 finds Disc 1's local cover even
   *    when off-screen, in Flat mode, or on cold boot, and Disc 1 finds Disc 2's cover.
   * 4. Online fallback — ONLY after all local sibling paths returned 404.
   */
  private async resolveLocalMissPhase2(
    task: QueuedHostTask,
    startEpoch: number,
  ): Promise<string | null> {
    if (this.disposed || startEpoch !== this.currentEpochFor(task.pathKey)) {
      return null;
    }

    const scopes = this.resolveTrackSiblingScopes(task.trackPath, task.pathKey);

    // 1. Same-bucket L1 shared local cover
    const sameBucketShared = this.findBestSharedLocalCover(task.bucket, scopes);
    if (sameBucketShared) {
      return this.commitBorrowedLocalCover(task, startEpoch, sameBucketShared);
    }

    // 2. Cross-bucket L1 shared local cover
    const crossBucket = this.findAnyBucketSharedLocalCover(scopes);
    if (crossBucket) {
      if (task.bucket === ARTWORK_THUMB_BUCKET && crossBucket.bucket === ARTWORK_LARGE_BUCKET) {
        const down = await this.downscaleBlob(
          crossBucket.entry.blob,
          ARTWORK_THUMB_BUCKET,
          crossBucket.entry.blob.type || 'image/jpeg',
        );
        if (this.disposed || startEpoch !== this.currentEpochFor(task.pathKey)) return null;
        this.recordSharedLocalCover(
          ARTWORK_THUMB_BUCKET,
          scopes,
          down.blob,
          crossBucket.entry.fingerprint,
          crossBucket.entry.sourceTrackPath,
          crossBucket.entry.sourcePathKey,
        );
        const recorded =
          this.findBestSharedLocalCover(ARTWORK_THUMB_BUCKET, scopes) ?? {
            ...crossBucket.entry,
            blob: down.blob,
          };
        return this.commitBorrowedLocalCover(task, startEpoch, recorded);
      }

      if (task.bucket === ARTWORK_LARGE_BUCKET && crossBucket.bucket === ARTWORK_THUMB_BUCKET) {
        // Upgrade 128px album-header cover to crisp native 512px directly from sourceTrackPath!
        if (
          crossBucket.entry.sourceTrackPath &&
          crossBucket.entry.sourcePathKey !== task.pathKey
        ) {
          const native512 = await this.probeLocalSiblingCandidate(
            crossBucket.entry.sourceTrackPath,
            ARTWORK_LARGE_BUCKET,
            task.priority,
          );
          if (this.disposed || startEpoch !== this.currentEpochFor(task.pathKey)) return null;
          if (native512) {
            // Re-record under requester's scopes as well (bridges cross-playlist / MBID scopes)
            this.recordSharedLocalCover(
              ARTWORK_LARGE_BUCKET,
              scopes,
              native512.blob,
              native512.fingerprint,
              native512.sourceTrackPath,
              native512.sourcePathKey,
            );
            return this.commitBorrowedLocalCover(task, startEpoch, native512);
          }
        }
        // Graceful fallback to verified 128px local cover if 512px host fetch transiently failed
        return this.commitBorrowedLocalCover(task, startEpoch, crossBucket.entry);
      }
    }

    // 3. Album-group sibling local fallback (handles off-screen headers, Flat mode, cold boot,
    //    and mirror multi-disc releases where Disc 1 lacks art while Disc 2..N has local art).
    if (task.priority !== 'prefetch' && this.resolveAlbumSiblingPaths) {
      const candidates = this.resolveAlbumSiblingPaths(task.trackPath);
      for (const candPath of candidates) {
        if (this.disposed || startEpoch !== this.currentEpochFor(task.pathKey)) return null;
        const candPk = normalizeArtworkPathKey(candPath);
        if (!candPk || candPk === task.pathKey) continue;
        const found = await this.probeLocalSiblingCandidate(candPath, task.bucket, task.priority);
        if (this.disposed || startEpoch !== this.currentEpochFor(task.pathKey)) return null;
        if (found) {
          this.recordSharedLocalCover(
            task.bucket,
            scopes,
            found.blob,
            found.fingerprint,
            found.sourceTrackPath,
            found.sourcePathKey,
          );
          if (task.bucket === ARTWORK_LARGE_BUCKET) {
            this.mirrorLargeLocalToThumb(
              scopes,
              found.blob,
              found.blob.type || 'image/jpeg',
              found.fingerprint,
              found.sourceTrackPath,
              found.sourcePathKey,
            );
          }
          const url = this.commitBorrowedLocalCover(task, startEpoch, found);
          this.broadcastSharedCoverToSiblings(scopes, [
            ARTWORK_THUMB_BUCKET,
            ARTWORK_LARGE_BUCKET,
          ]);
          return url;
        }
      }
    }

    if (this.disposed || startEpoch !== this.currentEpochFor(task.pathKey)) return null;

    // 4. Online fallback — ONLY after all local sibling checks returned 404
    if (this.canScheduleOnlineFallback(task)) {
      this.putNegativeL1(task.key, task.pathKey, startEpoch, 'local-only');
      return await this.handleLocalMissWithOnline(
        task,
        startEpoch,
        task.priority !== 'critical' && this.onlineDeferActive,
      );
    }
    if (this.hasOnlineProvider() && task.priority === 'prefetch') {
      this.putNegativeL1(task.key, task.pathKey, startEpoch, 'local-only');
      void this.store.deleteKeys([task.key]);
      const onlinePreview = await this.handleLocalMissWithOnline(task, startEpoch, true);
      if (!onlinePreview) {
        this.deleteFromL1Pool(this.poolFor(task.bucket), task.key);
      }
      return onlinePreview;
    }

    this.putNegativeL1(task.key, task.pathKey, startEpoch, 'all');
    this.deleteFromL1Pool(this.poolFor(task.bucket), task.key);
    void this.store.deleteKeys([task.key]);
    this.notifyKey(task.key);
    return null;
  }

  /**
   * Non-blocking `512px -> 128px` downscale mirror when a local cover first loads
   * on the large bucket (Now Playing), ensuring Album Headers receive a crisp
   * 128px sibling cover without extra host IPC.
   */
  private mirrorLargeLocalToThumb(
    scopes: TrackSiblingScopes,
    blob512: Blob,
    sourceMime: string,
    fingerprint: string,
    sourceTrackPath: string,
    sourcePathKey: string,
  ): void {
    if (this.disposed) return;
    if (this.findBestSharedLocalCover(ARTWORK_THUMB_BUCKET, scopes)) return;
    const startGlobalEpoch = this.globalEpoch;
    const startSourceEpoch = this.currentEpochFor(sourcePathKey);
    void this.downscaleBlob(blob512, ARTWORK_THUMB_BUCKET, sourceMime)
      .then((down) => {
        if (
          this.disposed ||
          startGlobalEpoch !== this.globalEpoch ||
          startSourceEpoch !== this.currentEpochFor(sourcePathKey)
        ) {
          return;
        }
        this.recordSharedLocalCover(
          ARTWORK_THUMB_BUCKET,
          scopes,
          down.blob,
          fingerprint,
          sourceTrackPath,
          sourcePathKey,
        );
        this.broadcastSharedCoverToSiblings(scopes, [ARTWORK_THUMB_BUCKET]);
      })
      .catch(() => {
        // Non-fatal: cross-bucket fallback already serves blob512 directly
      });
  }

  /**
   * Reconciles current-track and visible-header artwork once playlist tracks &
   * full packed metadata hydrate after a cold boot (closes both directions of the
   * cold-boot race: NP missed before tracks loaded, or NP loaded local art before
   * MBID/group scope was known while visible Album Header missed).
   */
  reconcileAfterPlaylistHydration(
    currentTrackPath: string | null,
    bucket: ArtworkBucket = ARTWORK_LARGE_BUCKET,
  ): void {
    if (this.disposed) return;

    if (currentTrackPath) {
      const pathKey = normalizeArtworkPathKey(currentTrackPath);
      if (pathKey) {
        this.rememberRawPath(pathKey, currentTrackPath);
        const scopes = this.resolveTrackSiblingScopes(currentTrackPath, pathKey);
        const key = `${bucket}:${pathKey}`;
        const existing = this.poolFor(bucket).get(key);

        if (existing && !existing.provisional && !existing.upgradingFromThumb && existing.source === 'local') {
          // Direction 2: currentTrack already has a verified local cover loaded before
          // playlist metadata arrived — re-index it under the newly enriched scopes and
          // broadcast to any visible Album Header siblings that missed earlier!
          const shared =
            this.findBestSharedLocalCover(bucket, scopes) ??
            this.findAnyBucketSharedLocalCover(scopes)?.entry ??
            null;
          if (shared) {
            this.recordSharedLocalCover(
              bucket,
              scopes,
              shared.blob,
              shared.fingerprint,
              shared.sourceTrackPath,
              shared.sourcePathKey,
            );
            this.broadcastSharedCoverToSiblings(scopes, [
              ARTWORK_THUMB_BUCKET,
              ARTWORK_LARGE_BUCKET,
            ]);
          } else if (this.store.isPersistent) {
            const startEpoch = this.currentEpochFor(pathKey);
            void this.store
              .getBatch([key])
              .then(async (map) => {
                if (this.disposed || startEpoch !== this.currentEpochFor(pathKey)) return;
                const rec = map.get(key);
                if (!rec || rec.source === 'online') return;
                const fp = existing.fingerprint ?? (await computeBlobFingerprintSafe(rec.blob));
                if (!fp || this.disposed || startEpoch !== this.currentEpochFor(pathKey)) return;
                const freshScopes = this.resolveTrackSiblingScopes(currentTrackPath, pathKey);
                this.recordSharedLocalCover(
                  bucket,
                  freshScopes,
                  rec.blob,
                  fp,
                  currentTrackPath,
                  pathKey,
                );
                if (bucket === ARTWORK_LARGE_BUCKET) {
                  this.mirrorLargeLocalToThumb(
                    freshScopes,
                    rec.blob,
                    rec.mimeType,
                    fp,
                    currentTrackPath,
                    pathKey,
                  );
                }
                this.broadcastSharedCoverToSiblings(freshScopes, [
                  ARTWORK_THUMB_BUCKET,
                  ARTWORK_LARGE_BUCKET,
                ]);
              })
              .catch(() => {});
          }
        } else {
          // Direction 1: currentTrack is missing, negative-cached, provisional, or showing
          // an online cover — re-check now that album group siblings & MBIDs are hydrated!
          const preview = this.tryMaterializeProvisionalFromL1(
            key,
            pathKey,
            currentTrackPath,
            bucket,
            true,
          );
          const refreshed = this.poolFor(bucket).get(key);
          const needsNativeUpgrade = Boolean(refreshed?.upgradingFromThumb);
          const hasLocal = Boolean(
            refreshed && !refreshed.provisional && !refreshed.upgradingFromThumb && refreshed.source === 'local',
          );
          if (!hasLocal) {
            const siblings = this.resolveAlbumSiblingPaths?.(currentTrackPath) ?? [];
            if (needsNativeUpgrade || siblings.length > 0 || (preview && refreshed?.provisional)) {
              const neg = this.l1Negative.get(key);
              if (neg && neg.scope === 'all') {
                this.putNegativeL1(key, pathKey, this.currentEpochFor(pathKey), 'local-only');
              }
              this.onlineExhaustedKeys.delete(key);
              if (refreshed?.source === 'online' || this.hasConfirmedLocalMissInBucket(key, pathKey)) {
                // Track's own file already confirmed 404 locally: run Phase-2 sibling probe
                // directly (works identically with online fallback ON or OFF, 0 redundant disk probe).
                const startEpoch = this.currentEpochFor(pathKey);
                const task: QueuedHostTask = {
                  key,
                  pathKey,
                  trackPath: currentTrackPath,
                  bucket,
                  groupScopeKey: scopes.groupScopeKey || scopes.albumKey || scopes.dirScopeKey,
                  priority: 'critical',
                  order: 0,
                  waiters: [],
                };
                void this.resolveLocalMissPhase2(task, startEpoch);
              } else {
                void this.getOrLoad(currentTrackPath, bucket, { priority: 'critical' });
              }
            }
          }
        }
      }
    }

    // Reconcile any currently visible Album Headers that missed locally before playlist tracks hydrated
    if (this.lastViewport && this.lastViewport.visible.length > 0) {
      const vp = this.lastViewport;
      const toReprobe: string[] = [];
      for (const rawPath of vp.visible) {
        const pk = normalizeArtworkPathKey(rawPath);
        if (!pk) continue;
        const key = `${vp.bucket}:${pk}`;
        const entry = this.poolFor(vp.bucket).get(key);
        if (entry && !entry.provisional && entry.source === 'local') continue;
        this.resolveTrackSiblingScopes(rawPath, pk);
        const promoted = this.tryMaterializeProvisionalFromL1(key, pk, rawPath, vp.bucket, true);
        const after = this.poolFor(vp.bucket).get(key);
        if (after && !after.provisional && after.source === 'local') continue;
        if (promoted && after?.source === 'local') continue;
        const siblings = this.resolveAlbumSiblingPaths?.(rawPath) ?? [];
        if (siblings.length > 0 && (this.hasConfirmedLocalMissInBucket(key, pk) || entry?.source === 'online')) {
          const neg = this.l1Negative.get(key);
          if (neg && neg.scope === 'all') {
            this.putNegativeL1(key, pk, this.currentEpochFor(pk), 'local-only');
          }
          this.onlineExhaustedKeys.delete(key);
          toReprobe.push(rawPath);
        }
      }
      for (const rawPath of toReprobe) {
        const pk = normalizeArtworkPathKey(rawPath);
        if (!pk) continue;
        const key = `${vp.bucket}:${pk}`;
        const scopes = this.resolveTrackSiblingScopes(rawPath, pk);
        const startEpoch = this.currentEpochFor(pk);
        const task: QueuedHostTask = {
          key,
          pathKey: pk,
          trackPath: rawPath,
          bucket: vp.bucket,
          groupScopeKey: scopes.groupScopeKey || scopes.albumKey || scopes.dirScopeKey,
          priority: 'visible',
          order: 0,
          waiters: [],
        };
        void this.resolveLocalMissPhase2(task, startEpoch);
      }
    }
  }

  private currentAlbumEpochFor(albumKey: string): number {
    return this.siblingIndex.currentAlbumEpochFor(albumKey, this.globalEpoch);
  }

  private rememberRawPath(pathKey: string, trackPath: string): void {
    this.siblingIndex.rememberRawPath(pathKey, trackPath);
  }

  private resolveTrackSiblingScopes(trackPath: string, pathKey: string): TrackSiblingScopes {
    return this.siblingIndex.resolveTrackSiblingScopes(
      trackPath,
      pathKey,
      this.resolveOnlineMetadata,
      this.resolveGroupScopeKey,
    );
  }

  private recordSharedLocalCover(
    bucket: ArtworkBucket,
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
    blob: Blob,
    fingerprint: string,
    sourceTrackPath: string,
    sourcePathKey: string,
  ): void {
    this.siblingIndex.recordSharedLocalCover(
      bucket,
      scopes,
      blob,
      fingerprint,
      sourceTrackPath,
      sourcePathKey,
      this.globalEpoch,
    );
  }

  private findBestSharedLocalCover(
    bucket: ArtworkBucket,
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
  ): SharedLocalCoverEntry | null {
    return this.siblingIndex.findBestSharedLocalCover(bucket, scopes, this.globalEpoch);
  }

  private findAnyBucketSharedLocalCover(
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
  ): { readonly entry: SharedLocalCoverEntry; readonly bucket: ArtworkBucket } | null {
    return this.siblingIndex.findAnyBucketSharedLocalCover(scopes, this.globalEpoch);
  }

  /**
   * Materializes or upgrades an optimistic sibling/album cover preview on `(key, pathKey)`
   * whenever a verified local sibling cover (same bucket OR cross-bucket) or cached online
   * album cover is already resident in L1 RAM. Preserves `LocalAlwaysWins` by keeping
   * unprobed tracks marked `provisional: true` so background verification can still detect
   * per-track overrides, and upgrades `source === 'online'` entries to `'local'` whenever
   * a verified local sibling cover becomes available.
   */
  private tryMaterializeProvisionalFromL1(
    key: string,
    pathKey: string,
    trackPath: string,
    bucket: ArtworkBucket,
    notifyIfChanged: boolean,
  ): string | undefined {
    if (this.disposed) return undefined;
    const pool = this.poolFor(bucket);
    const existing = pool.get(key);
    if (existing && !existing.provisional && !existing.upgradingFromThumb && existing.source === 'local') {
      return existing.url;
    }

    const scopes = this.resolveTrackSiblingScopes(trackPath, pathKey);
    if (!scopes.groupScopeKey && !scopes.dirScopeKey && !scopes.albumKey && !scopes.secondaryAlbumKey) {
      return existing?.url;
    }

    const now = this.monoNow();
    const curEpoch = this.currentEpochFor(pathKey);
    const neg = this.l1Negative.get(key);
    const hasConfirmedLocal404 =
      Boolean(neg && now < neg.expiresAtMonoMs && neg.epoch === curEpoch) ||
      Boolean(existing && !existing.provisional && existing.source === 'online');

    // Tier 1a: Verified local cover in the EXACT requested bucket
    const sameBucketLocal = this.findBestSharedLocalCover(bucket, scopes);
    if (sameBucketLocal) {
      if (
        existing &&
        existing.source === 'local' &&
        !existing.upgradingFromThumb &&
        existing.fingerprint === sameBucketLocal.fingerprint
      ) {
        if (existing.provisional && hasConfirmedLocal404) {
          this.putL1(
            {
              ...existing,
              provisional: false,
              upgradingFromThumb: false,
              borrowedScopeKey: sameBucketLocal.scopeKey,
              borrowedSourcePathKey: sameBucketLocal.sourcePathKey,
            },
            key,
          );
        }
        return existing.url;
      }
      const blobUrl = this.createObjectUrl(sameBucketLocal.blob);
      if (!blobUrl) return existing?.url;
      if (neg && neg.scope === 'all') {
        this.putNegativeL1(key, pathKey, curEpoch, 'local-only');
      }
      this.onlineExhaustedKeys.delete(key);
      this.putL1(
        {
          url: blobUrl,
          pathKey,
          bucket,
          isOwnedBlobUrl: true,
          epoch: curEpoch,
          source: 'local',
          provisional: !hasConfirmedLocal404,
          upgradingFromThumb: false,
          fingerprint: sameBucketLocal.fingerprint,
          borrowedScopeKey: sameBucketLocal.scopeKey,
          borrowedSourcePathKey: sameBucketLocal.sourcePathKey,
        },
        key,
      );
      if (notifyIfChanged) this.notifyKey(key);
      return blobUrl;
    }

    // Tier 1b: Cross-bucket verified local cover (512->128 or instant 128->512 preview)
    const crossBucketLocal = this.findAnyBucketSharedLocalCover(scopes);
    if (crossBucketLocal) {
      const sharedLocal = crossBucketLocal.entry;
      const isThumbServingLarge =
        bucket === ARTWORK_LARGE_BUCKET && crossBucketLocal.bucket === ARTWORK_THUMB_BUCKET;
      if (existing && existing.source === 'local' && existing.fingerprint === sharedLocal.fingerprint) {
        if (!isThumbServingLarge && existing.provisional && hasConfirmedLocal404) {
          this.putL1(
            {
              ...existing,
              provisional: false,
              upgradingFromThumb: false,
              borrowedScopeKey: sharedLocal.scopeKey,
              borrowedSourcePathKey: sharedLocal.sourcePathKey,
            },
            key,
          );
        }
        return existing.url;
      }
      const blobUrl = this.createObjectUrl(sharedLocal.blob);
      if (!blobUrl) return existing?.url;
      if (neg && neg.scope === 'all') {
        this.putNegativeL1(key, pathKey, curEpoch, 'local-only');
      }
      this.onlineExhaustedKeys.delete(key);
      this.putL1(
        {
          url: blobUrl,
          pathKey,
          bucket,
          isOwnedBlobUrl: true,
          epoch: curEpoch,
          source: 'local',
          provisional: isThumbServingLarge || !hasConfirmedLocal404,
          upgradingFromThumb: isThumbServingLarge,
          fingerprint: sharedLocal.fingerprint,
          borrowedScopeKey: sharedLocal.scopeKey,
          borrowedSourcePathKey: sharedLocal.sourcePathKey,
        },
        key,
      );
      if (notifyIfChanged) this.notifyKey(key);
      return blobUrl;
    }

    if (existing && !existing.provisional) {
      return existing.url;
    }
    if (neg && now < neg.expiresAtMonoMs && neg.epoch === curEpoch) {
      if (neg.scope === 'all' || !this.onlineFallbackEnabled || this.onlineExhaustedKeys.has(key)) {
        return undefined;
      }
    }

    // Tier 2: Cached shared online album cover (only when online fallback is enabled)
    if (this.onlineFallbackEnabled && scopes.albumKey) {
      const l1Online =
        this.getValidL1OnlineAlbum(scopes.albumKey) ??
        (scopes.identity &&
        scopes.identity.variantClass !== 'edition-override' &&
        scopes.identity.secondaryBaseKey
          ? this.getValidL1OnlineAlbum(scopes.identity.secondaryBaseKey)
          : null);
      if (l1Online) {
        if (existing && existing.provisional && existing.source === 'local') {
          return existing.url;
        }
        const onlineFp = l1Online.fingerprint512
          ? `online:${bucket}:${l1Online.fingerprint512}`
          : undefined;
        if (
          existing &&
          existing.source === 'online' &&
          onlineFp &&
          existing.fingerprint === onlineFp
        ) {
          if (existing.provisional && hasConfirmedLocal404) {
            this.l1Negative.delete(key);
            this.putL1({ ...existing, provisional: false }, key);
          }
          return existing.url;
        }
        const blob = bucket === ARTWORK_LARGE_BUCKET ? l1Online.blob512 : l1Online.blob128;
        const blobUrl = this.createObjectUrl(blob);
        if (!blobUrl) return existing?.url;
        if (hasConfirmedLocal404) {
          this.l1Negative.delete(key);
          this.onlineExhaustedKeys.delete(key);
        }
        this.putL1(
          {
            url: blobUrl,
            pathKey,
            bucket,
            isOwnedBlobUrl: true,
            epoch: curEpoch,
            source: 'online',
            provisional: !hasConfirmedLocal404,
            fingerprint: onlineFp,
            borrowedScopeKey: scopes.albumKey,
          },
          key,
        );
        if (notifyIfChanged) this.notifyKey(key);
        return blobUrl;
      }
    }

    return existing?.url;
  }

  /**
   * Broadcasts a newly discovered local or online album cover to all currently
   * visible or subscribed sibling keys across `buckets`, and triggers a crisp
   * native `512px` upgrade for any subscribed `512px` sibling temporarily backed
   * by a `128px` header thumbnail.
   */
  private broadcastSharedCoverToSiblings(
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
    buckets: readonly ArtworkBucket[],
  ): void {
    if (
      this.disposed ||
      (!scopes.groupScopeKey && !scopes.dirScopeKey && !scopes.albumKey && !scopes.secondaryAlbumKey)
    ) {
      return;
    }
    const siblingPathKeys = this.siblingIndex.collectSiblingPathKeys(
      scopes,
      this.editionAliasToBase,
    );
    if (siblingPathKeys.size === 0) return;

    for (const pk of siblingPathKeys) {
      const rawTrackPath = this.siblingIndex.getRawPath(pk);
      for (const bucket of buckets) {
        const key = `${bucket}:${pk}`;
        const isSubscribed = (this.subscribers.get(key)?.size ?? 0) > 0;
        if (!this.activeViewportKeys.has(key) && !isSubscribed) {
          continue;
        }
        this.tryMaterializeProvisionalFromL1(key, pk, rawTrackPath, bucket, true);
        if (bucket === ARTWORK_LARGE_BUCKET && isSubscribed) {
          const entry = this.poolFor(bucket).get(key);
          if (entry?.upgradingFromThumb && !this.inflightTasks.has(key)) {
            void this.getOrLoad(rawTrackPath, ARTWORK_LARGE_BUCKET, { priority: 'critical' });
          }
        }
      }
    }
  }

  private indexPathAlbum(pathKey: string, albumKey: string): void {
    this.siblingIndex.indexPathAlbum(pathKey, albumKey);
  }

  private putL1OnlineAlbum(albumKey: string, shared: SharedOnlineAlbumBlobs): void {
    if (this.l1OnlineAlbums.has(albumKey)) {
      this.l1OnlineAlbums.delete(albumKey);
    } else if (this.l1OnlineAlbums.size >= DEFAULT_ONLINE_ALBUM_L1_MAX_ENTRIES) {
      const oldest = this.l1OnlineAlbums.keys().next().value;
      if (oldest !== undefined) this.l1OnlineAlbums.delete(oldest);
    }
    this.l1OnlineAlbums.set(albumKey, shared);
  }

  private canScheduleOnlineFallback(task: QueuedHostTask): boolean {
    if (!this.onlineFallbackEnabled || !this.onlineProvider || !this.resolveOnlineMetadata) {
      return false;
    }
    // Load shedding: never issue external network requests for off-screen prefetch rows
    if (task.priority === 'prefetch') {
      return false;
    }
    return true;
  }

  private getValidL1OnlineAlbum(albumKey: string): SharedOnlineAlbumBlobs | null {
    if (!albumKey) return null;
    const resolvedKey = this.editionAliasToBase.get(albumKey) ?? albumKey;
    const entry = this.l1OnlineAlbums.get(resolvedKey);
    if (
      entry &&
      entry.onlineGen === this.onlineGen &&
      entry.albumEpoch === this.currentAlbumEpochFor(resolvedKey)
    ) {
      this.l1OnlineAlbums.delete(resolvedKey);
      this.l1OnlineAlbums.set(resolvedKey, entry);
      return entry;
    }
    return null;
  }

  private putEditionAlias(aliasKey: string, targetBaseKey: string, persistToL2: boolean): void {
    if (!aliasKey || !targetBaseKey || aliasKey === targetBaseKey) return;
    if (this.editionAliasToBase.has(aliasKey)) {
      this.editionAliasToBase.delete(aliasKey);
    } else if (this.editionAliasToBase.size >= DEFAULT_ONLINE_ALIAS_MAX_ENTRIES) {
      const oldest = this.editionAliasToBase.keys().next().value;
      if (oldest !== undefined) this.editionAliasToBase.delete(oldest);
    }
    this.editionAliasToBase.set(aliasKey, targetBaseKey);

    if (persistToL2 && this.store.isPersistent) {
      const nowWall = this.wallNow();
      const sentinelCopy = new Uint8Array(ALIAS_SENTINEL_GIF_BYTES.byteLength);
      sentinelCopy.set(ALIAS_SENTINEL_GIF_BYTES);
      const sentinelBlob = new Blob([sentinelCopy.buffer], { type: 'image/gif' });
      void this.store.put({
        key: onlineAlbumAliasStorageKey(aliasKey),
        pathKey: `online:${aliasKey}`,
        bucket: ARTWORK_THUMB_BUCKET,
        blob: sentinelBlob,
        mimeType: 'image/gif',
        etag: targetBaseKey,
        byteSize: sentinelBlob.size,
        storedAtMs: nowWall,
        lastAccessedAtMs: nowWall,
        schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
        source: 'online',
      });
    }
  }

  private materializeOnlineTarget(
    target: OnlineAlbumTarget,
    shared: SharedOnlineAlbumBlobs,
  ): string | null {
    if (this.disposed || !this.onlineFallbackEnabled) return null;
    if (target.startEpoch !== this.currentEpochFor(target.pathKey)) return null;

    const onlineFp = shared.fingerprint512
      ? `online:${target.bucket}:${shared.fingerprint512}`
      : undefined;
    const existing = this.poolFor(target.bucket).get(target.key);
    if (existing) {
      if (!existing.provisional && existing.source === 'local') return existing.url;
      if (!existing.provisional && existing.source === 'online') return existing.url;
      if (
        existing.provisional &&
        existing.source === 'online' &&
        onlineFp &&
        existing.fingerprint === onlineFp
      ) {
        // Flicker-free promotion: track was already rendering this exact online cover optimistically!
        this.l1Negative.delete(target.key);
        this.onlineExhaustedKeys.delete(target.key);
        this.putL1({ ...existing, provisional: false }, target.key);
        return existing.url;
      }
      if (existing.provisional && existing.source === 'local') {
        // Local sibling cover beats online fallback!
        this.putL1({ ...existing, provisional: false }, target.key);
        return existing.url;
      }
    }

    const blob = target.bucket === ARTWORK_LARGE_BUCKET ? shared.blob512 : shared.blob128;
    const blobUrl = this.createObjectUrl(blob);
    if (!blobUrl) return null;

    this.l1Negative.delete(target.key);
    this.onlineExhaustedKeys.delete(target.key);
    this.putL1(
      {
        url: blobUrl,
        pathKey: target.pathKey,
        bucket: target.bucket,
        isOwnedBlobUrl: true,
        epoch: target.startEpoch,
        source: 'online',
        provisional: false,
        fingerprint: onlineFp,
      },
      target.key,
    );

    // Online blobs are persisted exclusively once per canonical/override album key
    // (`online:512:<albumKey>` & `online:128:<albumKey>`), never duplicated per track path.
    this.notifyKey(target.key);
    return blobUrl;
  }

  private async hydrateAlbumPairFromBatchMap(
    ownerKey: string,
    map: ReadonlyMap<string, StoredArtworkRecord>,
    startGen: number,
    startOwnerEpoch: number,
  ): Promise<SharedOnlineAlbumBlobs | null> {
    if (
      this.disposed ||
      !this.onlineFallbackEnabled ||
      startGen !== this.onlineGen ||
      startOwnerEpoch !== this.currentAlbumEpochFor(ownerKey)
    ) {
      return null;
    }
    const key512 = onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, ownerKey);
    const key128 = onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, ownerKey);
    const rec512 = map.get(key512);
    const rec128 = map.get(key128);
    if (!rec512 || rec512.source !== 'online') {
      return null;
    }

    let blob128: Blob;
    if (rec128 && rec128.source === 'online') {
      blob128 = rec128.blob;
    } else {
      const down = await this.downscaleBlob(rec512.blob, ARTWORK_THUMB_BUCKET, rec512.mimeType);
      if (
        this.disposed ||
        !this.onlineFallbackEnabled ||
        startGen !== this.onlineGen ||
        startOwnerEpoch !== this.currentAlbumEpochFor(ownerKey)
      ) {
        return null;
      }
      blob128 = down.blob;
      const nowWall = this.wallNow();
      void this.store.put({
        key: key128,
        pathKey: `online:${ownerKey}`,
        bucket: ARTWORK_THUMB_BUCKET,
        blob: blob128,
        mimeType: down.mimeType,
        etag: null,
        byteSize: blob128.size,
        storedAtMs: nowWall,
        lastAccessedAtMs: nowWall,
        schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
        source: 'online',
      });
    }

    let fingerprint512: string | undefined = rec512.etag ?? undefined;
    if (!fingerprint512 && typeof rec512.blob.arrayBuffer === 'function') {
      try {
        const buf = await rec512.blob.arrayBuffer();
        fingerprint512 = computeArtworkFingerprint(new Uint8Array(buf));
      } catch {
        fingerprint512 = undefined;
      }
    }

    const shared: SharedOnlineAlbumBlobs = {
      blob512: rec512.blob,
      blob128,
      onlineGen: startGen,
      albumEpoch: startOwnerEpoch,
      fingerprint512,
    };
    this.putL1OnlineAlbum(ownerKey, shared);
    this.l2Hits += 1;
    return shared;
  }

  private loadSharedOnlineAlbumFromL2(
    albumKey: string,
    parentBaseKey?: string,
    secondaryBaseKey?: string,
  ): Promise<SharedOnlineAlbumBlobs | null> {
    if (!this.store.isPersistent) {
      return Promise.resolve(null);
    }
    const existing = this.l2PendingOnlineAlbumReads.get(albumKey);
    if (existing) return existing;

    const startGen = this.onlineGen;
    const startEffEpoch = this.currentAlbumEpochFor(albumKey);
    const hasParent = Boolean(parentBaseKey && parentBaseKey !== albumKey);
    const startBaseEpoch = hasParent ? this.currentAlbumEpochFor(parentBaseKey!) : startEffEpoch;
    const hasSecondary = Boolean(
      secondaryBaseKey && secondaryBaseKey !== albumKey && secondaryBaseKey !== parentBaseKey,
    );
    const startSecEpoch = hasSecondary
      ? this.currentAlbumEpochFor(secondaryBaseKey!)
      : startEffEpoch;

    const keysToFetch: string[] = [
      onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, albumKey),
      onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, albumKey),
      onlineAlbumAliasStorageKey(albumKey),
    ];
    if (hasParent) {
      keysToFetch.push(
        onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, parentBaseKey!),
        onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, parentBaseKey!),
      );
    }
    if (hasSecondary) {
      keysToFetch.push(
        onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, secondaryBaseKey!),
        onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, secondaryBaseKey!),
        onlineAlbumAliasStorageKey(secondaryBaseKey!),
      );
    }

    const p = this.store
      .getBatch(keysToFetch)
      .then(async (map): Promise<SharedOnlineAlbumBlobs | null> => {
        // 1. Direct record on `albumKey` (base album, pressing, or distinct Class 3 override)
        const direct = await this.hydrateAlbumPairFromBatchMap(
          albumKey,
          map,
          startGen,
          startEffEpoch,
        );
        if (direct) return direct;

        // 2. Pre-warm parent `parentBaseKey` into L1 when present in the same transaction
        let prewarmedBase: SharedOnlineAlbumBlobs | null = null;
        if (hasParent) {
          prewarmedBase = await this.hydrateAlbumPairFromBatchMap(
            parentBaseKey!,
            map,
            startGen,
            startBaseEpoch,
          );
        }

        // 3. Persistent 43-byte alias record `online:alias:<albumKey> -> targetKey`
        const aliasRec = map.get(onlineAlbumAliasStorageKey(albumKey));
        if (aliasRec && aliasRec.source === 'online' && typeof aliasRec.etag === 'string' && aliasRec.etag) {
          const targetKey = aliasRec.etag;
          if (hasParent && targetKey === parentBaseKey && prewarmedBase) {
            this.putEditionAlias(albumKey, parentBaseKey!, false);
            return prewarmedBase;
          }
          const targetShared =
            this.getValidL1OnlineAlbum(targetKey) ??
            (await this.hydrateAlbumPairFromBatchMap(
              targetKey,
              map,
              startGen,
              this.currentAlbumEpochFor(targetKey),
            ));
          if (targetShared) {
            this.putEditionAlias(albumKey, targetKey, false);
            return targetShared;
          }
        }

        // 4. Secondary text-key bridge (e.g. MBID-tagged folder sharing with untagged folder)
        if (!hasParent && hasSecondary) {
          const secDirect = await this.hydrateAlbumPairFromBatchMap(
            secondaryBaseKey!,
            map,
            startGen,
            startSecEpoch,
          );
          if (secDirect) {
            this.putEditionAlias(albumKey, secondaryBaseKey!, false);
            return secDirect;
          }
          const secAlias = map.get(onlineAlbumAliasStorageKey(secondaryBaseKey!));
          if (secAlias && secAlias.source === 'online' && typeof secAlias.etag === 'string' && secAlias.etag) {
            const targetShared = this.getValidL1OnlineAlbum(secAlias.etag);
            if (targetShared) {
              this.putEditionAlias(albumKey, secAlias.etag, false);
              return targetShared;
            }
          }
        }

        return null;
      })
      .catch(() => null)
      .finally(() => {
        if (this.l2PendingOnlineAlbumReads.get(albumKey) === p) {
          this.l2PendingOnlineAlbumReads.delete(albumKey);
        }
      });

    this.l2PendingOnlineAlbumReads.set(albumKey, p);
    return p;
  }

  private async handleLocalMissWithOnline(
    task: Pick<QueuedHostTask, 'key' | 'pathKey' | 'trackPath' | 'bucket' | 'priority' | 'order'>,
    startEpoch: number,
    deferNetworkLookup: boolean,
  ): Promise<string | null> {
    if (this.disposed || !this.onlineFallbackEnabled || !this.resolveOnlineMetadata) {
      return null;
    }

    const meta = this.resolveOnlineMetadata(task.trackPath);
    const identity = meta ? resolveOnlineAlbumIdentity(meta) : null;
    const albumKey = identity ? identity.effectiveKey : '';
    if (!meta || !identity || !albumKey) {
      if (task.priority !== 'prefetch') {
        this.putNegativeL1(task.key, task.pathKey, startEpoch, 'all');
        this.notifyKey(task.key);
      }
      return null;
    }

    this.indexPathAlbum(task.pathKey, albumKey);

    const target: OnlineAlbumTarget = {
      key: task.key,
      pathKey: task.pathKey,
      bucket: task.bucket,
      startEpoch,
    };

    // 1. Synchronous L1 shared online-album hit (direct or inherited alias)
    const l1Shared =
      this.getValidL1OnlineAlbum(albumKey) ??
      (identity.variantClass !== 'edition-override' && identity.secondaryBaseKey
        ? this.getValidL1OnlineAlbum(identity.secondaryBaseKey)
        : null);
    if (l1Shared) {
      this.l1Hits += 1;
      const resUrl = this.materializeOnlineTarget(target, l1Shared);
      this.broadcastSharedCoverToSiblings(
        { groupScopeKey: '', dirScopeKey: '', albumKey, secondaryAlbumKey: '' },
        [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET],
      );
      return resUrl;
    }

    // 2. Persistent L2 shared online-album / alias hit across restarts (0 network)
    const l2Shared = await this.loadSharedOnlineAlbumFromL2(
      albumKey,
      identity.baseKey,
      identity.secondaryBaseKey,
    );
    if (this.disposed || !this.onlineFallbackEnabled) return null;
    if (l2Shared) {
      const resUrl = this.materializeOnlineTarget(target, l2Shared);
      this.broadcastSharedCoverToSiblings(
        { groupScopeKey: '', dirScopeKey: '', albumKey, secondaryAlbumKey: '' },
        [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET],
      );
      return resUrl;
    }

    // 3. Defer external network lookup while actively scrolling (pre-dwell) or for overscan prefetch
    if (task.priority === 'prefetch' || (task.priority !== 'critical' && deferNetworkLookup)) {
      return null;
    }

    this.enqueueOnlineAlbumLookup(identity, meta, target, task.priority, task.order);
    return null;
  }

  private enqueueOnlineAlbumLookup(
    identity: OnlineAlbumIdentity,
    meta: OnlineArtworkMetadata,
    target: OnlineAlbumTarget,
    priority: ArtworkPriority,
    order: number,
    attempt = 0,
  ): void {
    if (this.disposed || !this.onlineFallbackEnabled) return;
    const albumKey = identity.effectiveKey;

    this.onlineExhaustedKeys.delete(target.key);

    const curAlbumEpoch = this.currentAlbumEpochFor(albumKey);
    const inflight = this.inflightOnlineAlbums.get(albumKey);
    if (inflight) {
      if (
        inflight.startOnlineGen === this.onlineGen &&
        inflight.startAlbumEpoch === curAlbumEpoch
      ) {
        inflight.targets.set(target.key, target);
        if (PRIORITY_RANK[priority] < PRIORITY_RANK[inflight.priority]) {
          inflight.priority = priority;
          if (priority === 'critical' && inflight.lane === 'visible') {
            inflight.lane = 'critical';
            this.activeVisibleOnlineFetches = Math.max(0, this.activeVisibleOnlineFetches - 1);
            this.activeCriticalOnlineFetches += 1;
            this.pumpOnlineScheduler();
          }
        }
        return;
      }
      // Doomed inflight task from an earlier onlineGen/albumEpoch: detach so the new-epoch
      // caller never attaches to a writer-fenced task that will discard its result.
      this.inflightOnlineAlbums.delete(albumKey);
    }

    const pendingRetry = this.pendingOnlineAlbumRetries.get(albumKey);
    if (pendingRetry) {
      pendingRetry.task.targets.set(target.key, target);
      if (PRIORITY_RANK[priority] < PRIORITY_RANK[pendingRetry.task.priority]) {
        pendingRetry.task.priority = priority;
      }
      return;
    }

    const existingQueued = this.queuedOnlineAlbums.get(albumKey);
    if (existingQueued) {
      existingQueued.targets.set(target.key, target);
      if (PRIORITY_RANK[priority] < PRIORITY_RANK[existingQueued.priority]) {
        existingQueued.priority = priority;
        existingQueued.order = order;
      } else if (priority === existingQueued.priority && order < existingQueued.order) {
        existingQueued.order = order;
      }
      this.pumpOnlineScheduler();
      return;
    }

    // Enforce bounded online queue size by dropping lowest-priority / highest-order non-critical entry
    if (this.queuedOnlineAlbums.size >= DEFAULT_ONLINE_QUEUE_MAX_ALBUMS) {
      let dropAlbumKey: string | null = null;
      let worstOrder = -1;
      for (const [k, cand] of this.queuedOnlineAlbums.entries()) {
        if (cand.priority === 'critical') continue;
        if (dropAlbumKey === null || cand.order >= worstOrder) {
          dropAlbumKey = k;
          worstOrder = cand.order;
        }
      }
      if (dropAlbumKey !== null) {
        this.queuedOnlineAlbums.delete(dropAlbumKey);
      } else if (priority !== 'critical') {
        return;
      }
    }

    const targets = new Map<string, OnlineAlbumTarget>();
    targets.set(target.key, target);
    this.queuedOnlineAlbums.set(albumKey, {
      albumKey,
      identity,
      meta,
      targets,
      priority,
      order,
      startAlbumEpoch: this.currentAlbumEpochFor(albumKey),
      startOnlineGen: this.onlineGen,
      attempt,
    });
    this.pumpOnlineScheduler();
  }

  private clearOnlineRetries(): void {
    this.pendingOnlineAlbumRetries.clear();
    if (this.onlineRetryTimer !== null) {
      clearTimeout(this.onlineRetryTimer);
      this.onlineRetryTimer = null;
    }
  }

  private markOnlineExhausted(key: string): void {
    if (
      this.onlineExhaustedKeys.size >= DEFAULT_NEGATIVE_CACHE_MAX_ENTRIES &&
      !this.onlineExhaustedKeys.has(key)
    ) {
      const oldest = this.onlineExhaustedKeys.keys().next().value;
      if (oldest !== undefined) this.onlineExhaustedKeys.delete(oldest);
    }
    this.onlineExhaustedKeys.add(key);
    this.notifyKey(key);
  }

  private collectAllAlbumTargets(
    albumKey: string,
    explicitTargets: ReadonlyMap<string, OnlineAlbumTarget>,
  ): Map<string, OnlineAlbumTarget> {
    const out = new Map<string, OnlineAlbumTarget>(explicitTargets);
    const knownPaths = this.siblingIndex.getAlbumPathKeys(albumKey);
    if (!knownPaths) return out;

    for (const pk of knownPaths) {
      const ep = this.currentEpochFor(pk);
      for (const bucket of [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET] as const) {
        const key = `${bucket}:${pk}`;
        if (out.has(key)) continue;
        if (!this.hasActiveLocalOnlyNegative(key, pk)) continue;
        if (!this.activeViewportKeys.has(key) && (this.subscribers.get(key)?.size ?? 0) === 0) {
          continue;
        }
        out.set(key, {
          key,
          pathKey: pk,
          bucket,
          startEpoch: ep,
        });
      }
    }
    return out;
  }

  private scheduleOnlineAlbumRetry(
    task: QueuedOnlineAlbumTask,
    inflightState: InflightOnlineAlbumState,
    providerRetryAfterMs?: number,
  ): void {
    if (this.disposed || !this.onlineFallbackEnabled || !this.onlineProvider) return;
    const allTargets = this.collectAllAlbumTargets(task.albumKey, inflightState.targets);

    if (task.attempt >= DEFAULT_ONLINE_MAX_RETRIES) {
      for (const t of allTargets.values()) {
        if (t.startEpoch === this.currentEpochFor(t.pathKey)) {
          this.markOnlineExhausted(t.key);
        }
      }
      return;
    }

    const activeTargets = new Map<string, OnlineAlbumTarget>();
    for (const [tKey, t] of allTargets.entries()) {
      if (t.startEpoch !== this.currentEpochFor(t.pathKey)) continue;
      if (
        inflightState.priority === 'critical' ||
        t.bucket === ARTWORK_LARGE_BUCKET ||
        this.activeViewportKeys.has(tKey)
      ) {
        activeTargets.set(tKey, t);
      }
    }
    if (activeTargets.size === 0) return;
    if (this.pendingOnlineAlbumRetries.has(task.albumKey)) return;

    const backoffDelay = this.onlineRetryBaseMs * Math.pow(2, task.attempt);
    const breakerDelay = this.onlineProvider.getRetryAfterMs();
    const baseDelay = Math.max(backoffDelay, providerRetryAfterMs ?? 0, breakerDelay);
    const jitterMs = Math.floor(
      Math.random() * Math.min(500, Math.max(10, Math.floor(baseDelay * 0.25))),
    );
    const retryAtMonoMs = this.monoNow() + baseDelay + jitterMs;

    this.pendingOnlineAlbumRetries.set(task.albumKey, {
      task: {
        ...task,
        targets: activeTargets,
        priority: inflightState.priority,
        attempt: task.attempt + 1,
      },
      retryAtMonoMs,
    });
    this.armOnlineRetryTimer();
  }

  private armOnlineRetryTimer(): void {
    if (this.onlineRetryTimer !== null) {
      clearTimeout(this.onlineRetryTimer);
      this.onlineRetryTimer = null;
    }
    if (this.disposed || !this.onlineFallbackEnabled || this.pendingOnlineAlbumRetries.size === 0) {
      return;
    }
    let earliest = Number.POSITIVE_INFINITY;
    for (const entry of this.pendingOnlineAlbumRetries.values()) {
      if (entry.retryAtMonoMs < earliest) earliest = entry.retryAtMonoMs;
    }
    const waitMs = Math.max(1, Math.ceil(earliest - this.monoNow()));
    this.onlineRetryTimer = setTimeout(() => {
      this.onlineRetryTimer = null;
      this.flushDueOnlineRetries();
    }, waitMs);
  }

  private flushDueOnlineRetries(): void {
    if (this.disposed || !this.onlineFallbackEnabled) {
      this.clearOnlineRetries();
      return;
    }
    const now = this.monoNow();
    for (const [albumKey, entry] of Array.from(this.pendingOnlineAlbumRetries.entries())) {
      if (entry.retryAtMonoMs > now) continue;
      this.pendingOnlineAlbumRetries.delete(albumKey);
      const t = entry.task;
      if (
        t.startOnlineGen !== this.onlineGen ||
        t.startAlbumEpoch !== this.currentAlbumEpochFor(albumKey)
      ) {
        continue;
      }
      const survivingTargets = new Map<string, OnlineAlbumTarget>();
      for (const [tKey, target] of t.targets.entries()) {
        if (target.startEpoch !== this.currentEpochFor(target.pathKey)) continue;
        if (
          t.priority === 'critical' ||
          target.bucket === ARTWORK_LARGE_BUCKET ||
          this.activeViewportKeys.has(tKey)
        ) {
          survivingTargets.set(tKey, target);
        }
      }
      if (survivingTargets.size === 0) continue;
      this.queuedOnlineAlbums.set(albumKey, { ...t, targets: survivingTargets });
      this.pumpOnlineScheduler();
    }
    this.armOnlineRetryTimer();
  }

  private pumpOnlineScheduler(): void {
    while (!this.disposed && this.onlineFallbackEnabled && this.queuedOnlineAlbums.size > 0) {
      const totalActive = this.activeVisibleOnlineFetches + this.activeCriticalOnlineFetches;
      if (totalActive >= MAX_TOTAL_ONLINE_CONCURRENCY) break;

      let best: QueuedOnlineAlbumTask | null = null;
      for (const candidate of this.queuedOnlineAlbums.values()) {
        const isCrit = candidate.priority === 'critical';
        // Background visible tasks use at most 1 slot, keeping the 2nd slot open
        // for critical Now-Playing transitions.
        if (!isCrit && this.activeVisibleOnlineFetches >= MAX_VISIBLE_ONLINE_CONCURRENCY) {
          continue;
        }
        if (!best) {
          best = candidate;
          continue;
        }
        const rankA = PRIORITY_RANK[candidate.priority];
        const rankB = PRIORITY_RANK[best.priority];
        if (rankA < rankB || (rankA === rankB && candidate.order < best.order)) {
          best = candidate;
        }
      }
      if (!best) break;
      this.queuedOnlineAlbums.delete(best.albumKey);
      this.startOnlineAlbumTask(best);
    }
  }

  private startOnlineAlbumTask(task: QueuedOnlineAlbumTask): void {
    if (!this.onlineProvider) return;
    const lane: 'critical' | 'visible' = task.priority === 'critical' ? 'critical' : 'visible';
    if (lane === 'critical') {
      this.activeCriticalOnlineFetches += 1;
    } else {
      this.activeVisibleOnlineFetches += 1;
    }
    const inflightState: InflightOnlineAlbumState = {
      targets: new Map(task.targets),
      priority: task.priority,
      lane,
      startOnlineGen: task.startOnlineGen,
      startAlbumEpoch: task.startAlbumEpoch,
    };
    this.inflightOnlineAlbums.set(task.albumKey, inflightState);

    void this.executeOnlineAlbumTask(task, inflightState)
      .catch(() => {
        this.onlineErrors += 1;
        if (
          !this.disposed &&
          this.onlineFallbackEnabled &&
          task.startOnlineGen === this.onlineGen &&
          task.startAlbumEpoch === this.currentAlbumEpochFor(task.albumKey)
        ) {
          for (const target of inflightState.targets.values()) {
            if (target.startEpoch === this.currentEpochFor(target.pathKey)) {
              this.markOnlineExhausted(target.key);
            }
          }
        }
      })
      .finally(() => {
        if (inflightState.lane === 'critical') {
          this.activeCriticalOnlineFetches = Math.max(0, this.activeCriticalOnlineFetches - 1);
        } else {
          this.activeVisibleOnlineFetches = Math.max(0, this.activeVisibleOnlineFetches - 1);
        }
        if (this.inflightOnlineAlbums.get(task.albumKey) === inflightState) {
          this.inflightOnlineAlbums.delete(task.albumKey);
        }
        this.pumpOnlineScheduler();
      });
  }

  private async executeOnlineAlbumTask(
    task: QueuedOnlineAlbumTask,
    inflightState: InflightOnlineAlbumState,
  ): Promise<void> {
    if (this.disposed || !this.onlineProvider) return;
    if (
      !this.onlineFallbackEnabled ||
      task.startOnlineGen !== this.onlineGen ||
      task.startAlbumEpoch !== this.currentAlbumEpochFor(task.albumKey)
    ) {
      return;
    }

    const { identity } = task;
    const isEditionCandidate = identity.effectiveKey !== identity.baseKey;

    // If a Class 3 edition's parent `baseKey` is already cached in L1 (or L2),
    // pass `baseAlreadyCached: true` so the provider skips re-downloading identical covers.
    let baseShared: SharedOnlineAlbumBlobs | null = isEditionCandidate
      ? this.getValidL1OnlineAlbum(identity.baseKey)
      : null;
    if (isEditionCandidate && !baseShared) {
      baseShared = await this.loadSharedOnlineAlbumFromL2(identity.baseKey);
      if (
        this.disposed ||
        !this.onlineFallbackEnabled ||
        task.startOnlineGen !== this.onlineGen ||
        task.startAlbumEpoch !== this.currentAlbumEpochFor(task.albumKey)
      ) {
        return;
      }
    }

    // Always resolve the ~500-512px master cover once per canonical/override album
    // and downscale locally for 128px album group headers.
    const res = await this.onlineProvider.resolve(task.meta, ARTWORK_LARGE_BUCKET, {
      priority: inflightState.priority === 'critical' ? 'critical' : 'normal',
      baseAlreadyCached: Boolean(baseShared),
    });
    if (this.disposed) return;

    // Strict writer fence: reject commit if disabled, cleared, or album art invalidated
    if (
      !this.onlineFallbackEnabled ||
      task.startOnlineGen !== this.onlineGen ||
      task.startAlbumEpoch !== this.currentAlbumEpochFor(task.albumKey)
    ) {
      return;
    }

    const targets = this.collectAllAlbumTargets(task.albumKey, inflightState.targets);

    if (res.kind === 'inherited') {
      const inheritedShared =
        this.getValidL1OnlineAlbum(res.targetAlbumKey) ??
        baseShared ??
        (await this.loadSharedOnlineAlbumFromL2(res.targetAlbumKey));
      if (
        this.disposed ||
        !this.onlineFallbackEnabled ||
        task.startOnlineGen !== this.onlineGen ||
        task.startAlbumEpoch !== this.currentAlbumEpochFor(task.albumKey) ||
        !inheritedShared
      ) {
        return;
      }
      this.onlineHits += 1;
      this.putEditionAlias(task.albumKey, res.targetAlbumKey, true);
      const refreshed = this.collectAllAlbumTargets(task.albumKey, targets);
      for (const target of refreshed.values()) {
        this.materializeOnlineTarget(target, inheritedShared);
      }
      this.broadcastSharedCoverToSiblings(
        { groupScopeKey: '', dirScopeKey: '', albumKey: task.albumKey, secondaryAlbumKey: '' },
        [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET],
      );
      return;
    }

    if (res.kind === 'ok') {
      const fp = computeArtworkFingerprint(res.bytes);
      const currentBaseShared = isEditionCandidate
        ? (this.getValidL1OnlineAlbum(identity.baseKey) ?? baseShared)
        : null;

      // Byte-level deduplication: if an edition URL returned identical image bytes to
      // an already-cached `baseKey`, reuse `baseKey` via a 43-byte alias instead of
      // downscaling or writing duplicate blobs to IndexedDB!
      if (
        isEditionCandidate &&
        currentBaseShared &&
        currentBaseShared.fingerprint512 &&
        currentBaseShared.fingerprint512 === fp
      ) {
        this.onlineHits += 1;
        this.putEditionAlias(task.albumKey, identity.baseKey, true);
        const refreshed = this.collectAllAlbumTargets(task.albumKey, targets);
        for (const target of refreshed.values()) {
          this.materializeOnlineTarget(target, currentBaseShared);
        }
        this.broadcastSharedCoverToSiblings(
          { groupScopeKey: '', dirScopeKey: '', albumKey: task.albumKey, secondaryAlbumKey: '' },
          [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET],
        );
        return;
      }

      const ownerKey = res.resolvedAlbumKey || task.albumKey;
      const ownerEpoch = this.currentAlbumEpochFor(ownerKey);

      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const blob512 = new Blob([copy.buffer], { type: res.mimeType });
      const downscaled = await this.downscaleBlob(blob512, ARTWORK_THUMB_BUCKET, res.mimeType);

      if (
        this.disposed ||
        !this.onlineFallbackEnabled ||
        task.startOnlineGen !== this.onlineGen ||
        task.startAlbumEpoch !== this.currentAlbumEpochFor(task.albumKey) ||
        ownerEpoch !== this.currentAlbumEpochFor(ownerKey)
      ) {
        return;
      }

      const shared: SharedOnlineAlbumBlobs = {
        blob512,
        blob128: downscaled.blob,
        onlineGen: task.startOnlineGen,
        albumEpoch: ownerEpoch,
        fingerprint512: fp,
      };
      this.onlineHits += 1;
      this.putL1OnlineAlbum(ownerKey, shared);

      const nowWall = this.wallNow();
      const onlinePathTag = `online:${ownerKey}`;
      void this.store.put({
        key: onlineAlbumStorageKey(ARTWORK_LARGE_BUCKET, ownerKey),
        pathKey: onlinePathTag,
        bucket: ARTWORK_LARGE_BUCKET,
        blob: blob512,
        mimeType: res.mimeType,
        etag: fp,
        byteSize: blob512.size,
        storedAtMs: nowWall,
        lastAccessedAtMs: nowWall,
        schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
        source: 'online',
      });
      void this.store.put({
        key: onlineAlbumStorageKey(ARTWORK_THUMB_BUCKET, ownerKey),
        pathKey: onlinePathTag,
        bucket: ARTWORK_THUMB_BUCKET,
        blob: downscaled.blob,
        mimeType: downscaled.mimeType,
        etag: null,
        byteSize: downscaled.blob.size,
        storedAtMs: nowWall,
        lastAccessedAtMs: nowWall,
        schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
        source: 'online',
      });

      if (ownerKey !== task.albumKey) {
        this.putEditionAlias(task.albumKey, ownerKey, true);
      }
      if (
        ownerKey === identity.baseKey &&
        identity.secondaryBaseKey &&
        identity.secondaryBaseKey !== ownerKey
      ) {
        this.putEditionAlias(identity.secondaryBaseKey, ownerKey, true);
      }

      const refreshedTargets = this.collectAllAlbumTargets(task.albumKey, targets);
      if (ownerKey !== task.albumKey) {
        for (const [k, v] of this.collectAllAlbumTargets(ownerKey, new Map()).entries()) {
          if (!refreshedTargets.has(k)) refreshedTargets.set(k, v);
        }
      }
      for (const target of refreshedTargets.values()) {
        this.materializeOnlineTarget(target, shared);
      }
      this.broadcastSharedCoverToSiblings(
        { groupScopeKey: '', dirScopeKey: '', albumKey: ownerKey, secondaryAlbumKey: '' },
        [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET],
      );
      if (ownerKey !== task.albumKey) {
        this.broadcastSharedCoverToSiblings(
          { groupScopeKey: '', dirScopeKey: '', albumKey: task.albumKey, secondaryAlbumKey: '' },
          [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET],
        );
      }
      return;
    }

    if (res.kind === 'not-found' || res.kind === 'unqueryable') {
      const fallbackBase = isEditionCandidate
        ? (this.getValidL1OnlineAlbum(identity.baseKey) ?? baseShared)
        : null;
      if (res.kind === 'not-found' && isEditionCandidate && fallbackBase) {
        this.putEditionAlias(task.albumKey, identity.baseKey, true);
        for (const target of targets.values()) {
          this.materializeOnlineTarget(target, fallbackBase);
        }
        this.broadcastSharedCoverToSiblings(
          { groupScopeKey: '', dirScopeKey: '', albumKey: task.albumKey, secondaryAlbumKey: '' },
          [ARTWORK_THUMB_BUCKET, ARTWORK_LARGE_BUCKET],
        );
        return;
      }
      for (const target of targets.values()) {
        if (target.startEpoch !== this.currentEpochFor(target.pathKey)) continue;
        const pool = this.poolFor(target.bucket);
        const existing = pool.get(target.key);
        if (existing && existing.source === 'local') continue;
        if (existing) {
          this.deleteFromL1Pool(pool, target.key);
        }
        this.putNegativeL1(target.key, target.pathKey, target.startEpoch, 'all');
        this.notifyKey(target.key);
      }
      return;
    }

    // Static stability for Class 3 editions when offline / rate-limited: if parent
    // `baseKey` is already cached locally, display it in L1 without persisting a
    // permanent L2 alias so a future online session can still check for an override.
    const transientBase = isEditionCandidate
      ? (this.getValidL1OnlineAlbum(identity.baseKey) ?? baseShared)
      : null;
    if (isEditionCandidate && transientBase) {
      for (const target of targets.values()) {
        this.materializeOnlineTarget(target, transientBase);
      }
      return;
    }

    // Transient error or circuit-open: never cache, schedule bounded retry while visible/playing
    this.onlineErrors += 1;
    this.scheduleOnlineAlbumRetry(
      task,
      inflightState,
      res.kind === 'transient-error' ? res.retryAfterMs : undefined,
    );
  }

  private putL1(entry: L1Entry, key: string): void {
    const pool = this.poolFor(entry.bucket);
    const maxEntries = this.maxEntriesFor(entry.bucket);

    const existing = pool.get(key);
    if (existing) {
      pool.delete(key);
      if (existing.isOwnedBlobUrl && existing.url !== entry.url) {
        this.revokeObjectUrl(existing.url);
      }
    } else if (pool.size >= maxEntries) {
      // Evict oldest entry NOT currently pinned in the active viewport
      let victimKey: string | undefined;
      for (const candidateKey of pool.keys()) {
        if (!this.activeViewportKeys.has(candidateKey)) {
          victimKey = candidateKey;
          break;
        }
      }
      if (victimKey === undefined) {
        victimKey = pool.keys().next().value;
      }
      if (victimKey !== undefined) {
        this.deleteFromL1Pool(pool, victimKey);
      }
    }

    pool.set(key, entry);
  }

  private putNegativeL1(
    key: string,
    pathKey: string,
    epoch: number,
    scope: 'local-only' | 'all' = 'all',
  ): void {
    const now = this.monoNow();
    if (this.l1Negative.size >= DEFAULT_NEGATIVE_CACHE_MAX_ENTRIES && !this.l1Negative.has(key)) {
      for (const [k, v] of this.l1Negative.entries()) {
        if (now >= v.expiresAtMonoMs) {
          this.l1Negative.delete(k);
        }
      }
      if (this.l1Negative.size >= DEFAULT_NEGATIVE_CACHE_MAX_ENTRIES) {
        const oldest = this.l1Negative.keys().next().value;
        if (oldest !== undefined) this.l1Negative.delete(oldest);
      }
    }
    this.l1Negative.set(key, {
      expiresAtMonoMs: now + this.negativeTtlMs,
      epoch,
      pathKey,
      scope,
    });
  }

  private deleteFromL1Pool(pool: Map<string, L1Entry>, key: string): void {
    const existing = pool.get(key);
    if (!existing) return;
    pool.delete(key);
    if (existing.isOwnedBlobUrl) {
      this.revokeObjectUrl(existing.url);
    }
  }

  private clearPool(pool: Map<string, L1Entry>, touched?: Set<string>): void {
    for (const [key, entry] of pool.entries()) {
      if (touched) touched.add(key);
      if (entry.isOwnedBlobUrl) {
        this.revokeObjectUrl(entry.url);
      }
    }
    pool.clear();
  }

  private notifyKey(key: string): void {
    const listeners = this.subscribers.get(key);
    if (!listeners || listeners.size === 0) return;
    for (const cb of Array.from(listeners)) {
      try {
        cb();
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private maxRecordedEpoch(): number {
    let max = this.globalEpoch;
    for (const ep of this.pathEpochs.values()) {
      if (ep > max) max = ep;
    }
    return this.siblingIndex.maxRecordedEpoch(max);
  }
}
