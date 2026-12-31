import { describe, expect, it, vi } from 'vitest';
import {
  ARTWORK_LARGE_BUCKET,
  ARTWORK_THUMB_BUCKET,
  ArtworkCachePipeline,
  artworkCacheKey,
  buildHttpsArtworkUrl,
  detectImageMimeFromMagic,
  normalizeArtworkPathKey,
  quantizeArtworkSize,
  validateImagePayload,
  type ArtworkFetchResult,
} from '../src/bridge/artworkCache';
import type {
  PersistentArtworkStore,
  PersistentArtworkStoreStats,
  StoredArtworkRecord,
} from '../src/bridge/artworkIdbStore';
import { OnlineArtworkProvider } from '../src/bridge/onlineArtworkProvider';

// Valid minimal synthetic image payloads (magic bytes + padding)
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

/** Deterministic in-memory fake implementing the exact PersistentArtworkStore contract. */
class MemoryPersistentArtworkStore implements PersistentArtworkStore {
  readonly isPersistent = true;
  readonly records = new Map<string, StoredArtworkRecord>();
  getBatchCalls: string[][] = [];
  putCount = 0;
  deletePathCalls: string[][] = [];

  constructor(
    private readonly maxEntries = 100,
    private readonly maxBytes = 10 * 1024 * 1024,
  ) {}

  async getBatch(keys: readonly string[]): Promise<Map<string, StoredArtworkRecord>> {
    this.getBatchCalls.push([...keys]);
    const out = new Map<string, StoredArtworkRecord>();
    for (const k of keys) {
      const rec = this.records.get(k);
      if (rec) out.set(k, rec);
    }
    return out;
  }

  async put(record: StoredArtworkRecord): Promise<void> {
    this.putCount += 1;
    this.records.set(record.key, record);
    // Enforce LRU bounds deterministically
    while (this.records.size > this.maxEntries || this.totalBytes() > this.maxBytes) {
      let oldestKey: string | undefined;
      let oldestTs = Infinity;
      for (const [k, v] of this.records.entries()) {
        if (k !== record.key && v.lastAccessedAtMs < oldestTs) {
          oldestTs = v.lastAccessedAtMs;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      this.records.delete(oldestKey);
    }
  }

  async deleteKeys(keys: readonly string[]): Promise<void> {
    for (const k of keys) this.records.delete(k);
  }

  async deleteByPathKeys(pathKeys: ReadonlySet<string>): Promise<void> {
    this.deletePathCalls.push(Array.from(pathKeys));
    for (const [k, v] of Array.from(this.records.entries())) {
      if (pathKeys.has(v.pathKey)) {
        this.records.delete(k);
      }
    }
  }

  async clear(): Promise<void> {
    this.records.clear();
  }

  async getStats(): Promise<PersistentArtworkStoreStats> {
    return {
      persistent: true,
      entryCount: this.records.size,
      totalBytes: this.totalBytes(),
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }

  close(): void {}

  private totalBytes(): number {
    let sum = 0;
    for (const v of this.records.values()) sum += v.byteSize;
    return sum;
  }
}

function makeObjectUrlAllocator() {
  let seq = 0;
  const live = new Set<string>();
  const revoked: string[] = [];
  return {
    live,
    revoked,
    createObjectUrl: (_blob: Blob) => {
      const url = `blob:test/${++seq}`;
      live.add(url);
      return url;
    },
    revokeObjectUrl: (url: string) => {
      live.delete(url);
      revoked.push(url);
    },
  };
}

describe('ArtworkCachePipeline — quantization, validation, persistence & priority scheduling', () => {
  it('quantizes zoom/density sizes into stable 128/256 buckets and strips subsong suffixes', () => {
    expect(quantizeArtworkSize(undefined)).toBe(ARTWORK_THUMB_BUCKET);
    expect(quantizeArtworkSize(88)).toBe(128);
    expect(quantizeArtworkSize(128)).toBe(128);
    expect(quantizeArtworkSize(160)).toBe(128);
    expect(quantizeArtworkSize(192)).toBe(ARTWORK_LARGE_BUCKET);
    expect(quantizeArtworkSize(256)).toBe(512);
    expect(quantizeArtworkSize(512)).toBe(512);

    expect(normalizeArtworkPathKey('Z:\\Musik\\Album\\CD1.flac|subsong:3')).toBe(
      'z:\\musik\\album\\cd1.flac',
    );
    expect(artworkCacheKey('Z:\\Musik\\A.flac|subsong:1', 96)).toBe(
      artworkCacheKey('z:\\musik\\a.flac|subsong:7', 128),
    );
    expect(buildHttpsArtworkUrl('Z:\\Musik\\AC DC\\01.flac', 128)).toBe(
      'https://fb2k-routes.invalid/fb2k-artwork/?path=Z%3A%5CMusik%5CAC%20DC%5C01.flac&type=front&maxSize=128',
    );
  });

  it('validates image magic bytes and rejects HTML 200 error pages, empty, corrupt, and oversized payloads', () => {
    expect(detectImageMimeFromMagic(VALID_JPEG)).toBe('image/jpeg');
    expect(detectImageMimeFromMagic(VALID_PNG)).toBe('image/png');
    expect(detectImageMimeFromMagic(VALID_WEBP)).toBe('image/webp');

    expect(validateImagePayload('image/jpeg', VALID_JPEG)).toEqual({
      valid: true,
      mimeType: 'image/jpeg',
    });
    expect(validateImagePayload(null, VALID_PNG)).toEqual({
      valid: true,
      mimeType: 'image/png',
    });

    // Hostile HTTP 200 HTML error page
    const htmlBytes = new TextEncoder().encode('<!DOCTYPE html><html>Error 500</html>');
    expect(validateImagePayload('text/html', htmlBytes).valid).toBe(false);
    expect(validateImagePayload('image/jpeg', htmlBytes).valid).toBe(false);

    // Empty & oversized payloads
    expect(validateImagePayload('image/png', new Uint8Array(0)).valid).toBe(false);
    expect(validateImagePayload('image/png', VALID_PNG, 4).valid).toBe(false);
  });

  it('persists resized blobs in L2 and hydrates an entire viewport in ONE batched read across restarts (0 host fetches)', async () => {
    const sharedStore = new MemoryPersistentArtworkStore();
    const urls1 = makeObjectUrlAllocator();
    const fetchCalls: string[] = [];

    const p1 = new ArtworkCachePipeline({
      store: sharedStore,
      createObjectUrl: urls1.createObjectUrl,
      revokeObjectUrl: urls1.revokeObjectUrl,
      fetchBinary: async (path): Promise<ArtworkFetchResult> => {
        fetchCalls.push(path);
        return { kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg', etag: '"e1"' };
      },
    });

    const albums = ['Z:\\Musik\\A\\01.flac', 'Z:\\Musik\\B\\01.flac', 'Z:\\Musik\\C\\01.flac'];
    const subNotifications: string[] = [];
    for (const a of albums) {
      p1.subscribe(a, 128, () => subNotifications.push(a));
    }

    await p1.syncViewport(albums, [], 128, { deferHostFetch: false });
    await vi.waitFor(() => {
      expect(albums.every((a) => typeof p1.getCached(a, 128) === 'string')).toBe(true);
    });
    expect(fetchCalls).toHaveLength(3);
    expect(sharedStore.records.size).toBe(3);
    expect(subNotifications).toHaveLength(3);

    // Simulate foobar2000 restart: dispose p1 (revoking all L1 blob URLs) and boot p2 against same L2 store
    p1.dispose();
    expect(urls1.live.size).toBe(0);

    sharedStore.getBatchCalls = [];
    const hostFetchesAfterRestart: string[] = [];
    const urls2 = makeObjectUrlAllocator();
    const p2 = new ArtworkCachePipeline({
      store: sharedStore,
      createObjectUrl: urls2.createObjectUrl,
      revokeObjectUrl: urls2.revokeObjectUrl,
      fetchBinary: async (path): Promise<ArtworkFetchResult> => {
        hostFetchesAfterRestart.push(path);
        return { kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' };
      },
    });

    // Even with deferHostFetch=true (mid-scroll!), L2 hydrates ALL 3 albums in 1 batched transaction!
    await p2.syncViewport(albums, [], 128, { deferHostFetch: true });
    expect(sharedStore.getBatchCalls).toHaveLength(1);
    expect(sharedStore.getBatchCalls[0]).toHaveLength(3);
    expect(hostFetchesAfterRestart).toHaveLength(0);
    for (const a of albums) {
      expect(p2.getCached(a, 128)).toMatch(/^blob:test\//);
    }
    const stats = await p2.getStats();
    expect(stats.l2Hits).toBe(3);
    expect(stats.hostFetches).toBe(0);
    p2.dispose();
  });

  it('caps host concurrency at 2, sheds stale offscreen queued covers on bottom->top scroll, and prioritizes critical/visible over prefetch', async () => {
    const store = new MemoryPersistentArtworkStore();
    const urls = makeObjectUrlAllocator();

    let active = 0;
    let peakActive = 0;
    const dispatchedOrder: string[] = [];
    const resolvers = new Map<string, () => void>();

    const pipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 2,
      createObjectUrl: urls.createObjectUrl,
      revokeObjectUrl: urls.revokeObjectUrl,
      fetchBinary: (path) => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        dispatchedOrder.push(path);
        return new Promise<ArtworkFetchResult>((resolve) => {
          resolvers.set(path, () => {
            active -= 1;
            resolve({ kind: 'ok', bytes: VALID_PNG, mimeType: 'image/png' });
          });
        });
      },
    });

    const bottomAlbums = [
      'Z:\\Bottom\\1.flac',
      'Z:\\Bottom\\2.flac',
      'Z:\\Bottom\\3.flac',
      'Z:\\Bottom\\4.flac',
      'Z:\\Bottom\\5.flac',
    ];
    const topAlbums = ['Z:\\Top\\1.flac', 'Z:\\Top\\2.flac'];
    const topOverscan = ['Z:\\TopOverscan\\1.flac'];

    // Start at bottom: 5 visible albums -> only 2 dispatched, 3 wait in JS queue
    await pipeline.syncViewport(bottomAlbums, [], 128, { deferHostFetch: false });
    expect(peakActive).toBe(2);
    expect(dispatchedOrder).toEqual(['Z:\\Bottom\\1.flac', 'Z:\\Bottom\\2.flac']);

    // User flings scrollbar from bottom -> top: stale queued Bottom 3..5 MUST be shed immediately!
    await pipeline.syncViewport(topAlbums, topOverscan, 128, { deferHostFetch: false });

    // Also request a CRITICAL now-playing cover while slots are busy and let its L2 miss enter the host queue
    const nowPlayingPromise = pipeline.getOrLoad('Z:\\NowPlaying\\track.flac', 256, {
      priority: 'critical',
    });
    await new Promise((r) => setTimeout(r, 0));

    // Complete Bottom 1 & Bottom 2 -> next slots MUST dispatch CRITICAL, then Top 1, Top 2, then TopOverscan (NEVER Bottom 3..5!)
    resolvers.get('Z:\\Bottom\\1.flac')!();
    await vi.waitFor(() => expect(dispatchedOrder).toContain('Z:\\NowPlaying\\track.flac'));
    expect(dispatchedOrder[2]).toBe('Z:\\NowPlaying\\track.flac');

    resolvers.get('Z:\\Bottom\\2.flac')!();
    await vi.waitFor(() => expect(dispatchedOrder).toContain('Z:\\Top\\1.flac'));

    resolvers.get('Z:\\NowPlaying\\track.flac')!();
    await nowPlayingPromise;
    await vi.waitFor(() => expect(dispatchedOrder).toContain('Z:\\Top\\2.flac'));

    resolvers.get('Z:\\Top\\1.flac')!();
    await vi.waitFor(() => expect(dispatchedOrder).toContain('Z:\\TopOverscan\\1.flac'));

    resolvers.get('Z:\\Top\\2.flac')!();
    resolvers.get('Z:\\TopOverscan\\1.flac')!();

    expect(peakActive).toBe(2);
    expect(dispatchedOrder).not.toContain('Z:\\Bottom\\3.flac');
    expect(dispatchedOrder).not.toContain('Z:\\Bottom\\4.flac');
    expect(dispatchedOrder).not.toContain('Z:\\Bottom\\5.flac');
    pipeline.dispose();
  });

  it('enforces strict writer fencing so stale in-flight fetches never resurrect covers after metadb invalidation', async () => {
    const store = new MemoryPersistentArtworkStore();
    const urls = makeObjectUrlAllocator();
    let resolveSlow!: (r: ArtworkFetchResult) => void;

    const pipeline = new ArtworkCachePipeline({
      store,
      createObjectUrl: urls.createObjectUrl,
      revokeObjectUrl: urls.revokeObjectUrl,
      fetchBinary: () =>
        new Promise<ArtworkFetchResult>((resolve) => {
          resolveSlow = resolve;
        }),
    });

    const p = pipeline.getOrLoad('Z:\\Musik\\Edited\\01.flac', 128);
    await vi.waitFor(() => expect(resolveSlow).toBeDefined());

    // metadb:changed arrives BEFORE the slow fetch completes
    pipeline.invalidatePaths(['Z:\\Musik\\Edited\\01.flac']);

    // Slow pre-invalidation bytes finally arrive -> MUST be dropped from both L1 and L2!
    resolveSlow({ kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' });
    const result = await p;
    expect(result).toBeNull();
    expect(pipeline.getCached('Z:\\Musik\\Edited\\01.flac', 128)).toBeUndefined();
    expect(store.records.size).toBe(0);
    pipeline.dispose();
  });

  it('isolates the 256px Now-Playing bulkhead from list-thumb LRU evictions and protects active viewport blobs', async () => {
    const store = new MemoryPersistentArtworkStore();
    const urls = makeObjectUrlAllocator();

    const pipeline = new ArtworkCachePipeline({
      store,
      maxL1ListEntries: 16,
      maxL1LargeEntries: 8,
      createObjectUrl: urls.createObjectUrl,
      revokeObjectUrl: urls.revokeObjectUrl,
      fetchBinary: async () => ({ kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' }),
    });

    const npUrl = await pipeline.getOrLoad('Z:\\NowPlaying\\hero.flac', 256);
    expect(npUrl).toMatch(/^blob:test\//);

    // Pin one album in the active viewport, then churn 24 other list albums past the 16-entry L1 cap
    await pipeline.syncViewport(['Z:\\List\\pinned.flac'], [], 128, { deferHostFetch: false });
    await vi.waitFor(() => expect(pipeline.getCached('Z:\\List\\pinned.flac', 128)).toMatch(/^blob:test\//));
    const pinnedUrl = pipeline.getCached('Z:\\List\\pinned.flac', 128)!;

    for (let i = 0; i < 24; i++) {
      await pipeline.getOrLoad(`Z:\\List\\other-${i}.flac`, 128);
    }

    // Now-Playing bulkhead & pinned viewport entry MUST still be live and unrevoked!
    expect(pipeline.getCached('Z:\\NowPlaying\\hero.flac', 256)).toBe(npUrl);
    expect(urls.live.has(npUrl!)).toBe(true);
    expect(pipeline.getCached('Z:\\List\\pinned.flac', 128)).toBe(pinnedUrl);
    expect(urls.live.has(pinnedUrl)).toBe(true);
    expect(urls.revoked.length).toBeGreaterThanOrEqual(8);
    pipeline.dispose();
  });

  it('never caches transient errors or corrupt payloads, uses monotonic-TTL L1 negative cache for 404 (never L2), and falls back cleanly on legacy hosts', async () => {
    const store = new MemoryPersistentArtworkStore();
    const urls = makeObjectUrlAllocator();
    let nowMono = 1_000;
    let attempt = 0;

    const pipeline = new ArtworkCachePipeline({
      store,
      negativeTtlMs: 5_000,
      monoNow: () => nowMono,
      createObjectUrl: urls.createObjectUrl,
      revokeObjectUrl: urls.revokeObjectUrl,
      fetchBinary: async (path): Promise<ArtworkFetchResult> => {
        attempt += 1;
        if (path.includes('transient')) {
          return attempt === 1
            ? { kind: 'transient-error' }
            : { kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' };
        }
        if (path.includes('corrupt')) {
          return { kind: 'ok', bytes: new Uint8Array([1, 2, 3, 4, 5]), mimeType: 'text/html' };
        }
        if (path.includes('missing')) {
          return { kind: 'not-found' };
        }
        return { kind: 'ok', bytes: VALID_PNG, mimeType: 'image/png' };
      },
    });

    // 1. Transient error -> not cached -> next attempt succeeds!
    expect(await pipeline.getOrLoad('Z:\\transient.flac', 128)).toBeNull();
    expect(pipeline.getCached('Z:\\transient.flac', 128)).toBeUndefined();
    expect(await pipeline.getOrLoad('Z:\\transient.flac', 128)).toMatch(/^blob:test\//);

    // 2. Corrupt payload -> not cached in L1 or L2
    expect(await pipeline.getOrLoad('Z:\\corrupt.flac', 128)).toBeNull();
    expect(pipeline.getCached('Z:\\corrupt.flac', 128)).toBeUndefined();
    expect(store.records.has(artworkCacheKey('Z:\\corrupt.flac', 128))).toBe(false);

    // 3. Confirmed 404 -> cached in L1 for monotonic TTL (5000 ms), NEVER stored in L2
    expect(await pipeline.getOrLoad('Z:\\missing.flac', 128)).toBeNull();
    expect(pipeline.getCached('Z:\\missing.flac', 128)).toBeNull();
    expect(store.records.has(artworkCacheKey('Z:\\missing.flac', 128))).toBe(false);

    // Advance monotonic clock past TTL -> negative cache expires cleanly
    nowMono += 6_000;
    expect(pipeline.getCached('Z:\\missing.flac', 128)).toBeUndefined();
    pipeline.dispose();

    // 4. Transport-unavailable error is treated as transient (never cached)
    const errPipeline = new ArtworkCachePipeline({
      store: new MemoryPersistentArtworkStore(),
      fetchBinary: async () => ({ kind: 'transport-unavailable' }),
    });
    const url = await errPipeline.getOrLoad('Z:\\Transient\\01.flac', 120);
    expect(url).toBeNull();
    expect((await errPipeline.getStats()).hostErrors).toBe(1);
    expect(errPipeline.getCached('Z:\\Transient\\01.flac', 120)).toBeUndefined();
    errPipeline.dispose();
  });

  it('starts a fresh fetch after invalidatePaths instead of coalescing onto a stale-epoch inflight promise', async () => {
    const store = new MemoryPersistentArtworkStore();
    let callCount = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let blobSeq = 0;

    const pipeline = new ArtworkCachePipeline({
      store,
      fetchBinary: async () => {
        callCount += 1;
        if (callCount === 1) {
          await firstGate;
          return { kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' };
        }
        return { kind: 'ok', bytes: VALID_PNG, mimeType: 'image/png' };
      },
      createObjectUrl: (b) => `blob:${b.type}-${++blobSeq}`,
      revokeObjectUrl: () => {},
    });

    const track = "Z:\\Tauschordner\\Anthrax - (1991) Attack of the Killer B's [FLAC]\\07 I'm the Man '91.flac";
    // 1. Start initial 256px Now Playing fetch (epoch 1)
    const p1 = pipeline.getOrLoad(track, 512);
    await new Promise((r) => setTimeout(r, 10));
    expect(callCount).toBe(1);

    // 2. metadb:changed invalidates the playing track while fetch #1 is still in flight (epoch -> 2)
    pipeline.invalidatePaths([track]);

    // 3. Post-invalidation refreshPlayback calls getOrLoad -> MUST NOT coalesce onto doomed p1!
    const p2 = pipeline.getOrLoad(track, 512);
    const url2 = await p2;
    expect(callCount).toBe(2);
    expect(url2).toBe('blob:image/png-1');
    expect(pipeline.getCached(track, 512)).toBe('blob:image/png-1');

    // 4. Stale fetch #1 finishes later -> writer fence rejects it without clobbering url2
    releaseFirst();
    const url1 = await p1;
    expect(url1).toBeNull();
    expect(pipeline.getCached(track, 512)).toBe('blob:image/png-1');
    pipeline.dispose();
  });

  it('pre-warms local thumbnails active-playlist-first directly into L2 with zero off-screen L1 blob churn', async () => {
    const store = new MemoryPersistentArtworkStore();
    const fetchOrder: string[] = [];
    let blobAllocs = 0;

    // Pre-seed one cover already in persistent L2
    const cachedKey = artworkCacheKey('Z:\\Music\\Cached\\01.flac', 128);
    await store.put({
      key: cachedKey,
      pathKey: normalizeArtworkPathKey('Z:\\Music\\Cached\\01.flac'),
      bucket: 128,
      blob: new Blob([VALID_JPEG], { type: 'image/jpeg' }),
      mimeType: 'image/jpeg',
      etag: null,
      byteSize: VALID_JPEG.byteLength,
      storedAtMs: 1000,
      lastAccessedAtMs: 1000,
      schemaVersion: 1,
      source: 'local',
    });

    const pipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 1,
      fetchBinary: async (trackPath) => {
        fetchOrder.push(trackPath);
        return { kind: 'ok', bytes: VALID_PNG, mimeType: 'image/png' };
      },
      createObjectUrl: () => `blob:warm-${++blobAllocs}`,
      revokeObjectUrl: () => {},
    });

    const progressLog: Array<{ phase: string; processed: number; total: number; added: number }> = [];
    const outcome = await pipeline.warmLocalThumbnails(
      [
        { trackPath: 'Z:\\Music\\Bg1\\01.flac', isActivePlaylist: false },
        { trackPath: 'Z:\\Music\\Cached\\01.flac|subsong:1', isActivePlaylist: true },
        { trackPath: 'Z:\\Music\\Active1\\01.flac', isActivePlaylist: true },
        { trackPath: 'z:\\music\\active1\\01.flac|subsong:2', isActivePlaylist: false }, // duplicate pathKey
        { trackPath: 'Z:\\Music\\Active2\\01.flac', isActivePlaylist: true },
      ],
      {
        onProgress: (p) =>
          progressLog.push({
            phase: p.phase,
            processed: p.processed,
            total: p.total,
            added: p.added,
          }),
      },
    );

    // Active playlist misses always warm ahead of background playlist misses
    expect(fetchOrder).toEqual([
      'Z:\\Music\\Active1\\01.flac',
      'Z:\\Music\\Active2\\01.flac',
      'Z:\\Music\\Bg1\\01.flac',
    ]);
    expect(outcome.alreadyCached).toBe(1);
    expect(outcome.added).toBe(3);
    expect(outcome.checked).toBe(3);
    expect(outcome.cancelled).toBe(false);
    expect(outcome.entryCount).toBe(4);
    // Off-screen warming must NOT allocate blob: URLs or churn L1 RAM
    expect(blobAllocs).toBe(0);
    // Monotonic determinate progress (0 -> 1 -> 2 -> 3 -> idle)
    expect(progressLog.map((p) => p.processed)).toEqual([0, 1, 2, 3, 3]);
    expect(progressLog[progressLog.length - 1]?.phase).toBe('idle');

    // Subsequent viewport scroll hydrates all 4 from L2 with zero host fetches
    fetchOrder.length = 0;
    await pipeline.syncViewport(
      [
        'Z:\\Music\\Cached\\01.flac',
        'Z:\\Music\\Active1\\01.flac',
        'Z:\\Music\\Active2\\01.flac',
        'Z:\\Music\\Bg1\\01.flac',
      ],
      [],
      128,
      { deferHostFetch: false },
    );
    expect(fetchOrder).toEqual([]);
    expect(blobAllocs).toBe(4);
    pipeline.dispose();
  });

  it('yields worker lanes immediately to visible viewport fetches and caps total concurrency at 2', async () => {
    const store = new MemoryPersistentArtworkStore();
    const order: string[] = [];
    let inflight = 0;
    let peak = 0;
    const gates: Array<() => void> = [];

    const pipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 2,
      fetchBinary: async (trackPath) => {
        inflight += 1;
        if (inflight > peak) peak = inflight;
        order.push(trackPath);
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
        inflight -= 1;
        return { kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' };
      },
      createObjectUrl: () => 'blob:preempt',
      revokeObjectUrl: () => {},
    });

    const warmPromise = pipeline.warmLocalThumbnails(
      Array.from({ length: 5 }, (_, i) => ({
        trackPath: `Z:\\Warm\\W${i + 1}\\01.flac`,
        isActivePlaylist: false,
      })),
    );

    await vi.waitFor(() => {
      expect(gates.length).toBe(2);
    });
    expect(order).toEqual(['Z:\\Warm\\W1\\01.flac', 'Z:\\Warm\\W2\\01.flac']);

    // User scrolls onto a visible uncached row while both lanes are busy warming
    void pipeline.syncViewport(['Z:\\Visible\\Urgent\\01.flac'], [], 128, {
      deferHostFetch: false,
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(peak).toBeLessThanOrEqual(2);

    // Freeing 1 warm lane MUST dispatch the visible viewport row BEFORE Warm W3..W5!
    gates.shift()!();
    await vi.waitFor(() => {
      expect(order).toContain('Z:\\Visible\\Urgent\\01.flac');
    });
    expect(order[2]).toBe('Z:\\Visible\\Urgent\\01.flac');

    while (gates.length > 0) {
      gates.shift()!();
      await new Promise((r) => setTimeout(r, 2));
    }
    const res = await warmPromise;
    expect(res.added).toBe(5);
    expect(peak).toBeLessThanOrEqual(2);
    pipeline.dispose();
  });

  it('skips online network lookups during warming while preserving online fallback on later scroll', async () => {
    const store = new MemoryPersistentArtworkStore();
    const onlineResolve = vi.fn().mockResolvedValue({
      kind: 'ok',
      bytes: VALID_WEBP,
      mimeType: 'image/webp',
      provider: 'itunes',
    });
    let hostProbes = 0;

    const pipeline = new ArtworkCachePipeline({
      store,
      fetchBinary: async () => {
        hostProbes += 1;
        return { kind: 'not-found' };
      },
      onlineProvider: {
        resolve: onlineResolve,
        getRetryAfterMs: () => 0,
        clearNegativeCache: () => {},
        resetCircuitBreaker: () => {},
        dispose: () => {},
      } as never,
      resolveOnlineMetadata: () => ({ artist: 'Porcupine Tree', album: 'In Absentia' }),
      onlineFallbackEnabled: true,
      createObjectUrl: () => 'blob:online-after-warm',
      revokeObjectUrl: () => {},
    });

    const outcome = await pipeline.warmLocalThumbnails([
      { trackPath: 'Z:\\MissingLocal\\01.flac', isActivePlaylist: true },
    ]);
    expect(outcome.missing).toBe(1);
    expect(outcome.added).toBe(0);
    expect(hostProbes).toBe(1);
    // Bulk warming must never fire rate-limited external online lookups
    expect(onlineResolve).not.toHaveBeenCalled();

    // Scrolling onto the album later resolves online without re-probing local disk
    await pipeline.syncViewport(['Z:\\MissingLocal\\01.flac'], [], 128, {
      deferHostFetch: false,
      deferOnlineFetch: false,
    });
    await vi.waitFor(() => {
      expect(pipeline.getCached('Z:\\MissingLocal\\01.flac', 128)).toBe('blob:online-after-warm');
    });
    expect(hostProbes).toBe(1);
    expect(onlineResolve).toHaveBeenCalledTimes(1);
    pipeline.dispose();
  });

  it('aborts in-flight warm fetches on cancelWarm/clear and enforces the L2 self-eviction budget', async () => {
    const store = new MemoryPersistentArtworkStore(10);
    // Budget check on maxEntries=10 -> hysteresisCap=8, bgCeiling=9
    const budgetPipeline = new ArtworkCachePipeline({
      store,
      fetchBinary: async () => ({ kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' }),
    });

    const budgetOutcome = await budgetPipeline.warmLocalThumbnails([
      ...Array.from({ length: 5 }, (_, i) => ({
        trackPath: `Z:\\Active\\A${i}\\01.flac`,
        isActivePlaylist: true,
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        trackPath: `Z:\\Bg\\B${i}\\01.flac`,
        isActivePlaylist: false,
      })),
    ]);
    expect(budgetOutcome.added).toBe(9);
    expect(budgetOutcome.cappedByBudget).toBe(true);
    // Every active-playlist cover survived without LRU self-eviction
    for (let i = 0; i < 5; i++) {
      expect(store.records.has(artworkCacheKey(`Z:\\Active\\A${i}\\01.flac`, 128))).toBe(true);
    }
    budgetPipeline.dispose();

    // Verify instant cancelWarm resolution, post-cancel writer fencing, and honest host-lane accounting
    const cancelStore = new MemoryPersistentArtworkStore();
    let activeHostLanes = 0;
    let peakHostLanes = 0;
    let releaseSlow2!: () => void;
    const slow2Gate = new Promise<void>((r) => {
      releaseSlow2 = r;
    });

    const cancelPipeline = new ArtworkCachePipeline({
      store: cancelStore,
      maxConcurrency: 1,
      fetchBinary: async (trackPath) => {
        activeHostLanes += 1;
        if (activeHostLanes > peakHostLanes) peakHostLanes = activeHostLanes;
        try {
          if (trackPath.includes('Slow2')) {
            await slow2Gate;
          }
          return { kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' };
        } finally {
          activeHostLanes -= 1;
        }
      },
    });

    const run = cancelPipeline.warmLocalThumbnails([
      { trackPath: 'Z:\\Cancel\\Fast1\\01.flac', isActivePlaylist: true },
      { trackPath: 'Z:\\Cancel\\Slow2\\01.flac', isActivePlaylist: true },
      { trackPath: 'Z:\\Cancel\\Never3\\01.flac', isActivePlaylist: true },
    ]);

    await vi.waitFor(() => {
      expect(cancelStore.records.size).toBe(1);
      expect(activeHostLanes).toBe(1); // Slow2 is now inside uncancellable C++ host lane
    });

    // cancelWarm() resolves immediately without waiting for Slow2, while holding the lane semaphore
    cancelPipeline.cancelWarm();
    const cancelledOutcome = await run;
    expect(cancelledOutcome.cancelled).toBe(true);
    expect(cancelledOutcome.added).toBe(1);

    // Starting a new fetch immediately must wait for Slow2's host lane instead of overflowing concurrency
    const nextRun = cancelPipeline.warmLocalThumbnails([
      { trackPath: 'Z:\\Cancel\\After4\\01.flac', isActivePlaylist: true },
    ]);
    await new Promise((r) => setTimeout(r, 10));
    expect(peakHostLanes).toBe(1);

    // Slow2 finishes in C++ -> writer fence drops Slow2 write, lane frees up for After4
    releaseSlow2();
    const nextOutcome = await nextRun;
    expect(nextOutcome.added).toBe(1);
    expect(peakHostLanes).toBe(1);
    expect(cancelStore.records.has(artworkCacheKey('Z:\\Cancel\\Fast1\\01.flac', 128))).toBe(true);
    expect(cancelStore.records.has(artworkCacheKey('Z:\\Cancel\\Slow2\\01.flac', 128))).toBe(false);
    expect(cancelStore.records.has(artworkCacheKey('Z:\\Cancel\\Never3\\01.flac', 128))).toBe(
      false,
    );
    expect(cancelStore.records.has(artworkCacheKey('Z:\\Cancel\\After4\\01.flac', 128))).toBe(true);
    cancelPipeline.dispose();
  });

  it('scrubs stale warm writes when invalidatePaths races across getStats/put awaits', async () => {
    const store = new MemoryPersistentArtworkStore();
    let releaseStats!: () => void;
    const origGetStats = store.getStats.bind(store);
    let statsCalls = 0;
    let interceptedPrePutStats = false;
    store.getStats = async () => {
      statsCalls += 1;
      const res = await origGetStats();
      // Call #1 is Phase 2 planning before startEpoch; call #2 is executeWarmFetch's pre-put check.
      if (statsCalls === 2) {
        interceptedPrePutStats = true;
        await new Promise<void>((resolve) => {
          releaseStats = resolve;
        });
      }
      return res;
    };

    const trackPath = 'Z:\\Race\\Album\\01.flac';
    const key = artworkCacheKey(trackPath, 128);
    const racePipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 1,
      fetchBinary: async () => ({ kind: 'ok', bytes: VALID_JPEG, mimeType: 'image/jpeg' }),
    });

    const warmPromise = racePipeline.warmLocalThumbnails([{ trackPath, isActivePlaylist: true }]);
    await vi.waitFor(() => {
      expect(interceptedPrePutStats).toBe(true);
    });

    // Invalidate while executeWarmFetch is suspended on store.getStats()
    racePipeline.invalidatePaths([trackPath]);
    releaseStats();

    const outcome = await warmPromise;
    expect(outcome.added).toBe(0);
    expect(store.records.has(key)).toBe(false);
    racePipeline.dispose();
  });

  it('notifies subscribers and drains waiting UI tasks when warm fetch gets not-found', async () => {
    const store = new MemoryPersistentArtworkStore();
    let fetchCalls = 0;
    let releaseFetch!: () => void;
    const trackPath = 'Z:\\Missing\\Album\\01.flac';
    const missPipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 1,
      fetchBinary: async () => {
        fetchCalls += 1;
        await new Promise<void>((resolve) => {
          releaseFetch = resolve;
        });
        return { kind: 'not-found' };
      },
    });

    let notifyCount = 0;
    const unsub = missPipeline.subscribe(trackPath, 128, () => {
      notifyCount += 1;
    });

    const warmPromise = missPipeline.warmLocalThumbnails([{ trackPath, isActivePlaylist: true }]);
    await vi.waitFor(() => {
      expect(fetchCalls).toBe(1);
    });

    // UI requests the exact same cover while the warm fetch is already in flight
    const uiRequest = missPipeline.getOrLoad(trackPath, 128, { priority: 'visible' });
    releaseFetch();

    const [outcome, uiUrl] = await Promise.all([warmPromise, uiRequest]);
    expect(outcome.missing).toBe(1);
    expect(uiUrl).toBeNull();
    // Must not re-probe local disk a second time for the same 404
    expect(fetchCalls).toBe(1);
    // Subscribed component must be notified so it leaves the loading placeholder
    expect(notifyCount).toBeGreaterThanOrEqual(1);
    unsub();
    missPipeline.dispose();
  });

  it('shares multi-disc local cover across 128px header and 512px Now Playing, upgrading to native 512px without online fallback or duplicate L2 writes', async () => {
    const store = new MemoryPersistentArtworkStore();
    const DISC1_128 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22, 0x33, 0x44]);
    const DISC1_512 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x55, 0x66, 0x77, 0x88, 0x99]);
    const disc1 = 'Z:\\Music\\Gamma Ray\\Ultimate Collection\\Disc 1\\01 Welcome.flac';
    const disc6 = 'Z:\\Music\\Gamma Ray\\Ultimate Collection\\Disc 6\\02 Razorblade Sigh.flac';
    const fetchLog: string[] = [];

    const pipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 2,
      resolveOnlineMetadata: (p) => {
        if (p === disc1) {
          return {
            artist: 'Gamma Ray',
            album: 'Ultimate Collection',
            mbReleaseGroupId: '11111111-2222-3333-4444-555555555555',
          };
        }
        // Simulate un-enriched currentTrack missing mbReleaseGroupId
        return { artist: 'Gamma Ray', album: 'Ultimate Collection' };
      },
      resolveAlbumSiblingPaths: (p) => (p === disc6 ? [disc1] : [disc6]),
      fetchBinary: async (trackPath, bucket) => {
        fetchLog.push(`${bucket}:${trackPath}`);
        if (trackPath === disc1) {
          return {
            kind: 'ok',
            bytes: bucket === 512 ? DISC1_512 : DISC1_128,
            mimeType: 'image/jpeg',
          };
        }
        return { kind: 'not-found' };
      },
    });

    // 1. Album Header loads Disc 1 at 128px
    const hdrUrl = await pipeline.getOrLoad(disc1, 128, { priority: 'visible' });
    expect(hdrUrl).toBeTruthy();

    // 2. Now Playing requests Disc 6 at 512px: instant preview via cross-bucket 128px + native 512px upgrade
    const instantPreview = pipeline.getCached(disc6, 512);
    expect(instantPreview).toBeTruthy();
    expect(pipeline.needsLocalVerification(disc6, 512)).toBe(true);

    const npUrl = await pipeline.getOrLoad(disc6, 512, { priority: 'critical' });
    expect(npUrl).toBeTruthy();
    expect(npUrl).not.toBe(instantPreview);
    expect(pipeline.needsLocalVerification(disc6, 512)).toBe(false);
    expect(fetchLog).toContain(`512:${disc6}`);
    expect(fetchLog).toContain(`512:${disc1}`);

    // Zero duplicate L2 per-track blob written for the 404 Disc-6 path
    expect(store.records.has(artworkCacheKey(disc1, 512))).toBe(true);
    expect(store.records.has(artworkCacheKey(disc6, 512))).toBe(false);

    pipeline.dispose();
  });

  it('resolves Disc 6 Now Playing via album-group sibling when header is off-screen, preserves own custom cover, refreshes on metadb invalidation, and never deadlocks at concurrency=1', async () => {
    const store = new MemoryPersistentArtworkStore();
    let disc1Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xaa, 0xbb, 0xcc, 0xdd]);
    const DISC2_CUSTOM = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04]);
    const disc1 = 'Z:\\Music\\BoxSet\\CD1\\01 Intro.flac';
    const disc2 = 'Z:\\Music\\BoxSet\\CD2\\01 Custom.flac';
    const disc6 = 'Z:\\Music\\BoxSet\\CD6\\02 Missing.flac';

    const pipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 1, // Strictest possible worker lane cap — proves zero deadlock
      resolveGroupScopeKey: () => 'alb:artist|||boxset',
      resolveOnlineMetadata: () => ({ artist: 'Artist', album: 'BoxSet' }),
      resolveAlbumSiblingPaths: (p) => {
        if (p === disc6) return [disc1, disc2];
        if (p === disc2) return [disc1, disc6];
        return [disc2, disc6];
      },
      fetchBinary: async (trackPath) => {
        if (trackPath === disc1) return { kind: 'ok', bytes: disc1Bytes, mimeType: 'image/jpeg' };
        if (trackPath === disc2) return { kind: 'ok', bytes: DISC2_CUSTOM, mimeType: 'image/jpeg' };
        return { kind: 'not-found' };
      },
    });

    // Off-screen header (disc1 never fetched yet!): disc6 and disc2 resolve concurrently at maxConcurrency=1
    let disc6Notifies = 0;
    const unsub6 = pipeline.subscribe(disc6, 512, () => {
      disc6Notifies += 1;
    });
    const [url6, url2] = await Promise.all([
      pipeline.getOrLoad(disc6, 512, { priority: 'critical' }),
      pipeline.getOrLoad(disc2, 512, { priority: 'critical' }),
    ]);
    expect(url6).toBeTruthy();
    expect(url2).toBeTruthy();
    // disc2 has its own custom per-track cover and MUST NOT be shadowed by disc1
    expect(url2).not.toBe(url6);

    // Mirror: disc1 updated via metadb -> invalidating disc1 evicts disc6's borrowed cover & notifies disc6
    const beforeInvalidationNotifies = disc6Notifies;
    disc1Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xee, 0xff, 0x10, 0x20]);
    pipeline.invalidatePaths([disc1]);
    expect(disc6Notifies).toBeGreaterThan(beforeInvalidationNotifies);
    expect(pipeline.getCached(disc6, 512)).toBeUndefined();

    const refreshedUrl6 = await pipeline.getOrLoad(disc6, 512, { priority: 'critical' });
    expect(refreshedUrl6).toBeTruthy();
    expect(refreshedUrl6).not.toBe(url6);

    unsub6();
    pipeline.dispose();
  });

  it('propagates local cover from Disc 6 (512px) back to a 404 Album Header (128px) on the same multi-disc album', async () => {
    const store = new MemoryPersistentArtworkStore();
    const DISC6_ART = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x77, 0x88, 0x99, 0xaa]);
    const disc1 = 'Z:\\Music\\MirrorSet\\Disc 1\\01.flac';
    const disc6 = 'Z:\\Music\\MirrorSet\\Disc 6\\01.flac';

    const pipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 2,
      resolveOnlineMetadata: () => ({ artist: 'Mirror Band', album: 'Mirror Set' }),
      resolveAlbumSiblingPaths: (p) => (p === disc1 ? [disc6] : [disc1]),
      fetchBinary: async (trackPath) => {
        if (trackPath === disc6) return { kind: 'ok', bytes: DISC6_ART, mimeType: 'image/jpeg' };
        return { kind: 'not-found' };
      },
    });

    // Header (disc1, 128px) has local 404 -> falls back to multi-disc sibling disc6 locally
    const hdrUrl = await pipeline.getOrLoad(disc1, 128, { priority: 'visible' });
    expect(hdrUrl).toBeTruthy();

    pipeline.dispose();
  });

  it('routes warm-fetch 404 waitingTask through Phase-2 local sibling probing before online fallback (F17)', async () => {
    const store = new MemoryPersistentArtworkStore();
    const DISC2_ART = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x31, 0x32, 0x33, 0x34]);
    const ONLINE_ART = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x91, 0x92, 0x93, 0x94]);
    const disc1 = 'Z:\\Music\\WarmMulti\\Disc 1\\01.flac';
    const disc2 = 'Z:\\Music\\WarmMulti\\Disc 2\\01.flac';

    let releaseWarm!: () => void;
    let onlineCalls = 0;
    const warmOnlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async () => {
        onlineCalls += 1;
        return new Response(ONLINE_ART, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const warmPipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 1,
      onlineProvider: warmOnlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({ artist: 'Warm Band', album: 'Warm Set' }),
      resolveAlbumSiblingPaths: (p) => (p === disc1 ? [disc2] : [disc1]),
      fetchBinary: async (trackPath) => {
        if (trackPath === disc1) {
          await new Promise<void>((r) => { releaseWarm = r; });
          return { kind: 'not-found' };
        }
        if (trackPath === disc2) {
          return { kind: 'ok', bytes: DISC2_ART, mimeType: 'image/jpeg' };
        }
        return { kind: 'not-found' };
      },
    });

    const warmP = warmPipeline.warmLocalThumbnails([{ trackPath: disc1, isActivePlaylist: true }]);
    await vi.waitFor(() => expect(typeof releaseWarm).toBe('function'));
    const uiP = warmPipeline.getOrLoad(disc1, 128, { priority: 'visible' });
    // Let uiP finish its L2 miss check and register as waitingTask behind the warm slot
    await new Promise((r) => setTimeout(r, 10));
    releaseWarm();
    const [, resolvedUrl] = await Promise.all([warmP, uiP]);
    expect(resolvedUrl).toBeTruthy();
    expect(onlineCalls).toBe(0);
    warmPipeline.dispose();
  });

  it('detaches doomed inflightOnlineAlbums on clear() so new-epoch lookups resolve cleanly (F17)', async () => {
    const ONLINE_ART = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x91, 0x92, 0x93, 0x94]);
    let releaseFirstOnline!: () => void;
    let onlineAttempt = 0;
    const clearOnlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('coverartarchive.org')) {
          onlineAttempt += 1;
          if (onlineAttempt === 1) {
            await new Promise<void>((r) => { releaseFirstOnline = r; });
          }
          return new Response(ONLINE_ART, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch,
    });
    const clearPipeline = new ArtworkCachePipeline({
      store: new MemoryPersistentArtworkStore(),
      onlineProvider: clearOnlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({
        artist: 'Clear Band',
        album: 'Clear Album',
        mbReleaseGroupId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      }),
      fetchBinary: async () => ({ kind: 'not-found' }),
    });
    const track = 'Z:\\Music\\ClearBand\\01.flac';
    await clearPipeline.syncViewport([track], [], 128, { deferHostFetch: false, deferOnlineFetch: false });
    await vi.waitFor(() => expect(typeof releaseFirstOnline).toBe('function'));
    await clearPipeline.clear({ includePersistent: true });
    await clearPipeline.syncViewport([track], [], 128, { deferHostFetch: false, deferOnlineFetch: false });
    releaseFirstOnline();
    await vi.waitFor(() => expect(clearPipeline.getCached(track, 128)).toBeTruthy());
    clearPipeline.dispose();
  });

  it('clears borrowedSourcePathKey on L2 promotion so sibling invalidation cannot evict own verified cover (F17)', async () => {
    const promoStore = new MemoryPersistentArtworkStore();
    const SHARED_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x41, 0x42, 0x43, 0x44]);
    const ownTrack = 'Z:\\Music\\PromoAlbum\\02.flac';
    const sibTrack = 'Z:\\Music\\PromoAlbum\\01.flac';
    await promoStore.put({
      key: artworkCacheKey(ownTrack, 128),
      pathKey: ownTrack.toLowerCase(),
      bucket: 128,
      blob: new Blob([SHARED_BYTES], { type: 'image/jpeg' }),
      mimeType: 'image/jpeg',
      etag: null,
      byteSize: SHARED_BYTES.byteLength,
      storedAtMs: Date.now(),
      lastAccessedAtMs: Date.now(),
      schemaVersion: 1,
      source: 'local',
    });
    const promoPipeline = new ArtworkCachePipeline({
      store: promoStore,
      resolveOnlineMetadata: () => ({ artist: 'Promo Band', album: 'Promo Album' }),
      fetchBinary: async (p) =>
        p === sibTrack || p === ownTrack
          ? { kind: 'ok', bytes: SHARED_BYTES, mimeType: 'image/jpeg' }
          : { kind: 'not-found' },
    });
    await promoPipeline.getOrLoad(sibTrack, 128, { priority: 'visible' });
    // ownTrack gets provisional borrowed preview from sibTrack, then promotes from L2
    expect(promoPipeline.getCached(ownTrack, 128)).toBeTruthy();
    await promoPipeline.syncViewport([ownTrack], [], 128, { deferHostFetch: true });
    // Invalidating sibTrack MUST NOT evict ownTrack's own verified local cover!
    promoPipeline.invalidatePaths([sibTrack]);
    expect(promoPipeline.getCached(ownTrack, 128)).toBeTruthy();
    promoPipeline.dispose();
  });
});
