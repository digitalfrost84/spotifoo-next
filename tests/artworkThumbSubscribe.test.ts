import { describe, expect, it, vi } from 'vitest';
import {
  ARTWORK_LARGE_BUCKET,
  ARTWORK_THUMB_BUCKET,
  ArtworkCachePipeline,
  type ArtworkFetchResult,
} from '../src/bridge/artworkCache';
import {
  ARTWORK_CACHE_SCHEMA_VERSION,
  type PersistentArtworkStore,
  type PersistentArtworkStoreStats,
  type StoredArtworkRecord,
} from '../src/bridge/artworkIdbStore';
import { subscribeArtworkWithSnapshot } from '../src/ui/PlaylistRowViews';

const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

class MemoryStore implements PersistentArtworkStore {
  readonly isPersistent = true;
  readonly records = new Map<string, StoredArtworkRecord>();

  async getBatch(keys: readonly string[]): Promise<Map<string, StoredArtworkRecord>> {
    const out = new Map<string, StoredArtworkRecord>();
    for (const k of keys) {
      const rec = this.records.get(k);
      if (rec) out.set(k, rec);
    }
    return out;
  }

  async put(record: StoredArtworkRecord): Promise<void> {
    this.records.set(record.key, record);
  }

  async deleteKeys(keys: readonly string[]): Promise<void> {
    for (const k of keys) this.records.delete(k);
  }

  async deleteByPathKeys(pathKeys: ReadonlySet<string>): Promise<void> {
    for (const [k, rec] of Array.from(this.records.entries())) {
      if (pathKeys.has(rec.pathKey)) this.records.delete(k);
    }
  }

  async deleteBySource(source: 'local' | 'online'): Promise<void> {
    for (const [k, rec] of Array.from(this.records.entries())) {
      if (rec.source === source) this.records.delete(k);
    }
  }

  async clear(): Promise<void> {
    this.records.clear();
  }

  async getStats(): Promise<PersistentArtworkStoreStats> {
    let totalBytes = 0;
    for (const rec of this.records.values()) totalBytes += rec.byteSize;
    return {
      persistent: true,
      entryCount: this.records.size,
      totalBytes,
      maxEntries: 100,
      maxBytes: 10 * 1024 * 1024,
    };
  }

  async getAllKeys(): Promise<Set<string>> {
    return new Set(this.records.keys());
  }

  async close(): Promise<void> {}
}

describe('subscribeArtworkWithSnapshot (AlbumCoverThumb render-to-effect race)', () => {
  it('re-notifies immediately when L1 resolves between render and useEffect subscribe (online L2 hit)', async () => {
    const store = new MemoryStore();
    const albumKey = 'alb:meat loaf|||bat out of hell ii back into hell';
    const blob128 = new Blob([VALID_JPEG], { type: 'image/jpeg' });
    const blob512 = new Blob([VALID_JPEG, new Uint8Array([0x01])], { type: 'image/jpeg' });
    const now = Date.now();
    await store.put({
      key: `online:128:${albumKey}`,
      pathKey: `online:${albumKey}`,
      bucket: ARTWORK_THUMB_BUCKET,
      blob: blob128,
      mimeType: 'image/jpeg',
      etag: 'etag-128',
      byteSize: blob128.size,
      storedAtMs: now,
      lastAccessedAtMs: now,
      schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
      source: 'online',
    });
    await store.put({
      key: `online:512:${albumKey}`,
      pathKey: `online:${albumKey}`,
      bucket: ARTWORK_LARGE_BUCKET,
      blob: blob512,
      mimeType: 'image/jpeg',
      etag: 'etag-512',
      byteSize: blob512.size,
      storedAtMs: now,
      lastAccessedAtMs: now,
      schemaVersion: ARTWORK_CACHE_SCHEMA_VERSION,
      source: 'online',
    });

    let seq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
      createObjectUrl: () => `blob:test-${++seq}`,
      revokeObjectUrl: () => {},
      onlineFallbackEnabled: true,
      onlineProvider: {
        lookupCover: async () => {
          throw new Error('Should hydrate from L2 online cache without network lookup');
        },
        dispose: () => {},
      } as never,
      resolveOnlineMetadata: () => ({
        artist: 'Meat Loaf',
        album: 'Bat Out Of Hell II - Back Into Hell (Fidelia)',
      }),
    });

    const trackPath =
      'G:\\Remasters\\BatOutOfHell_onefile\\Meat Loaf - Bat Out Of Hell II - Back Into Hell_48_Fidelia1_EQ.flac';

    // 1. Render reads undefined (component paints loading skeleton)
    const renderedUrl = pipeline.getCached(trackPath, ARTWORK_THUMB_BUCKET);
    expect(renderedUrl).toBeUndefined();

    // 2. Before Preact's async useEffect runs, viewport sync + 512px Now-Playing resolve L1
    //    and emit notifyKey() into 0 listeners (the lost-wakeup window).
    await pipeline.syncViewport([trackPath], [], ARTWORK_THUMB_BUCKET);
    const largeUrl = await pipeline.getOrLoad(trackPath, ARTWORK_LARGE_BUCKET);
    expect(largeUrl).toMatch(/^blob:test-/);
    expect(pipeline.getCached(trackPath, ARTWORK_THUMB_BUCKET)).toMatch(/^blob:test-/);

    // 3. Component's useEffect now subscribes; snapshot reconciliation must wake it immediately.
    const onChange = vi.fn();
    const unsub = subscribeArtworkWithSnapshot(
      {
        subscribeArtwork: (p, maxSize, listener) => pipeline.subscribe(p, maxSize, listener),
        getCachedArtworkUrl: (p, maxSize) => pipeline.getCached(p, maxSize),
      },
      trackPath,
      renderedUrl,
      onChange,
    );

    expect(onChange).toHaveBeenCalledTimes(1);
    unsub?.();
    pipeline.dispose();
  });

  it('wakes when a cover transitions undefined -> null or provisional -> final before subscribe', () => {
    let cached: string | null | undefined = undefined;
    let activeListener: (() => void) | null = null;
    const triggerActive = () => {
      activeListener?.();
    };
    const bridge = {
      subscribeArtwork: (_path: string, _maxSize: number | undefined, listener: () => void) => {
        activeListener = listener;
        return () => {
          activeListener = null;
        };
      },
      getCachedArtworkUrl: () => cached,
    };

    // Case A: undefined -> null (404 fallback arrived before subscribe)
    cached = null;
    const onFallback = vi.fn();
    const unsubA = subscribeArtworkWithSnapshot(bridge, 'C:\\a.flac', undefined, onFallback);
    expect(onFallback).toHaveBeenCalledTimes(1);
    unsubA?.();

    // Case B: provisional URL replaced before subscribe
    cached = 'blob:final';
    const onUpgrade = vi.fn();
    const unsubB = subscribeArtworkWithSnapshot(bridge, 'C:\\a.flac', 'blob:provisional', onUpgrade);
    expect(onUpgrade).toHaveBeenCalledTimes(1);
    // Subsequent live notifications still flow through subscription
    triggerActive();
    expect(onUpgrade).toHaveBeenCalledTimes(2);
    unsubB?.();
    expect(activeListener).toBeNull();

    // Case C: unchanged snapshot does NOT trigger redundant re-render
    cached = 'blob:final';
    const onStable = vi.fn();
    const unsubC = subscribeArtworkWithSnapshot(bridge, 'C:\\a.flac', 'blob:final', onStable);
    expect(onStable).not.toHaveBeenCalled();
    unsubC?.();
  });
});
