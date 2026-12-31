/**
 * Persistent L2 IndexedDB blob store for resized album artwork thumbnails.
 *
 * Design invariants (Engineering Principles §§2–3, §5):
 * - Disposable derived cache: foobar2000 & disk files remain the single System
 *   of Record. Any IDB unavailability, corruption, or quota error degrades
 *   silently to RAM-only operation without throwing.
 * - Steady-state bounds: enforces both `maxEntries` (default 12,000) and
 *   `maxBytes` (default 96 MiB) with hysteresis eviction to 85% via the
 *   `by_lru` index so steady-state inserts never thrash or grow unbounded.
 * - Zero write amplification on hot reads: `getBatch` uses a single `readonly`
 *   transaction for all visible viewport keys (~2–6 ms) and only schedules a
 *   deferred background LRU timestamp touch when `lastAccessedAtMs` is stale
 *   by more than `lruTouchIntervalMs` (default 1 hour).
 * - O(log N) targeted invalidation via the `by_path` index on `metadb:changed`.
 */

export type ArtworkBucket = 128 | 512;

export const ARTWORK_CACHE_SCHEMA_VERSION = 1;
const DEFAULT_IDB_NAME = 'spotifoo-artwork-cache';
const DEFAULT_IDB_STORE_NAME = 'covers';
const DEFAULT_MAX_L2_ENTRIES = 12_000;
const DEFAULT_MAX_L2_BYTES = 96 * 1024 * 1024; // 96 MiB (~10,000–12,000 resized 128px JPEGs)
export const DEFAULT_MAX_SINGLE_BLOB_BYTES = 2 * 1024 * 1024; // 2 MiB ceiling per cover
const DEFAULT_LRU_TOUCH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

export interface StoredArtworkRecord {
  readonly key: string;
  readonly pathKey: string;
  readonly bucket: ArtworkBucket;
  readonly blob: Blob;
  readonly mimeType: string;
  readonly etag: string | null;
  readonly byteSize: number;
  readonly storedAtMs: number;
  readonly lastAccessedAtMs: number;
  readonly schemaVersion: number;
  /** Origin of the cached cover (`'local'` default for pre-existing records). */
  readonly source?: 'local' | 'online';
}

export interface PersistentArtworkStoreStats {
  readonly persistent: boolean;
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
}

export interface PersistentArtworkStore {
  readonly isPersistent: boolean;
  /** Fast primary-key presence check without deserializing stored blobs or touching LRU timestamps. */
  hasKeys?(keys: readonly string[]): Promise<Set<string>>;
  getBatch(keys: readonly string[]): Promise<Map<string, StoredArtworkRecord>>;
  put(record: StoredArtworkRecord): Promise<void>;
  deleteKeys(keys: readonly string[]): Promise<void>;
  deleteByPathKeys(pathKeys: ReadonlySet<string>): Promise<void>;
  deleteBySource?(source: 'local' | 'online'): Promise<void>;
  clear(): Promise<void>;
  getStats(): Promise<PersistentArtworkStoreStats>;
  close(): void;
}

export interface IndexedDbArtworkStoreOptions {
  dbName?: string;
  maxEntries?: number;
  maxBytes?: number;
  maxSingleBlobBytes?: number;
  lruTouchIntervalMs?: number;
  /** Injectable IDBFactory (defaults to `globalThis.indexedDB`). */
  idbFactory?: IDBFactory | null;
  /** Wall-clock ms source for coarse cross-restart LRU ordering & diagnostics. */
  wallNow?: () => number;
}

function isValidStoredRecord(raw: unknown): raw is StoredArtworkRecord {
  if (!raw || typeof raw !== 'object') return false;
  const rec = raw as Partial<StoredArtworkRecord>;
  if (rec.schemaVersion !== ARTWORK_CACHE_SCHEMA_VERSION) return false;
  if (typeof rec.key !== 'string' || rec.key.length === 0) return false;
  if (typeof rec.pathKey !== 'string' || rec.pathKey.length === 0) return false;
  if (rec.bucket !== 128 && rec.bucket !== 512) return false;
  if (typeof rec.mimeType !== 'string' || !rec.mimeType.startsWith('image/')) return false;
  if (typeof rec.byteSize !== 'number' || !Number.isFinite(rec.byteSize) || rec.byteSize <= 0) {
    return false;
  }
  if (!rec.blob || typeof (rec.blob as Blob).size !== 'number' || (rec.blob as Blob).size <= 0) {
    return false;
  }
  return true;
}

class NoopPersistentArtworkStore implements PersistentArtworkStore {
  readonly isPersistent = false;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(maxEntries: number, maxBytes: number) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
  }

  async hasKeys(): Promise<Set<string>> {
    return new Set();
  }

  async getBatch(): Promise<Map<string, StoredArtworkRecord>> {
    return new Map();
  }

  async put(): Promise<void> {}

  async deleteKeys(): Promise<void> {}

  async deleteByPathKeys(): Promise<void> {}

  async deleteBySource(): Promise<void> {}

  async clear(): Promise<void> {}

  async getStats(): Promise<PersistentArtworkStoreStats> {
    return {
      persistent: false,
      entryCount: 0,
      totalBytes: 0,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }

  close(): void {}
}

class IndexedDbArtworkStore implements PersistentArtworkStore {
  private readonly dbName: string;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxSingleBlobBytes: number;
  private readonly lruTouchIntervalMs: number;
  private readonly idbFactory: IDBFactory;
  private readonly wallNow: () => number;

  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private db: IDBDatabase | null = null;
  private disabled = false;
  private closed = false;

  // Approximate in-memory accounting, bootstrapped lazily on first write/stats call
  private statsHydrated = false;
  private statsPromise: Promise<void> | null = null;
  private entryCount = 0;
  private totalBytes = 0;
  private evictionPromise: Promise<void> | null = null;
  private pendingTouchKeys = new Set<string>();
  private touchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: Required<Omit<IndexedDbArtworkStoreOptions, 'idbFactory'>> & { idbFactory: IDBFactory }) {
    this.dbName = options.dbName;
    this.maxEntries = Math.max(16, Math.floor(options.maxEntries));
    this.maxBytes = Math.max(256 * 1024, Math.floor(options.maxBytes));
    this.maxSingleBlobBytes = Math.max(64 * 1024, Math.floor(options.maxSingleBlobBytes));
    this.lruTouchIntervalMs = Math.max(1_000, Math.floor(options.lruTouchIntervalMs));
    this.idbFactory = options.idbFactory;
    this.wallNow = options.wallNow;
  }

  get isPersistent(): boolean {
    return !this.disabled && !this.closed;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (this.disabled || this.closed) return Promise.resolve(null);
    if (this.db) return Promise.resolve(this.db);
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = this.idbFactory.open(this.dbName, ARTWORK_CACHE_SCHEMA_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(DEFAULT_IDB_STORE_NAME)) {
            const store = db.createObjectStore(DEFAULT_IDB_STORE_NAME, { keyPath: 'key' });
            store.createIndex('by_path', 'pathKey', { unique: false });
            store.createIndex('by_lru', 'lastAccessedAtMs', { unique: false });
          } else {
            const tx = req.transaction;
            if (tx) {
              const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
              if (!store.indexNames.contains('by_path')) {
                store.createIndex('by_path', 'pathKey', { unique: false });
              }
              if (!store.indexNames.contains('by_lru')) {
                store.createIndex('by_lru', 'lastAccessedAtMs', { unique: false });
              }
            }
          }
        };
        req.onsuccess = () => {
          const opened = req.result;
          if (this.closed) {
            try {
              opened.close();
            } catch {
              // Ignore close error
            }
            resolve(null);
            return;
          }
          opened.onversionchange = () => {
            try {
              opened.close();
            } catch {
              // Ignore
            }
            this.db = null;
            this.dbPromise = null;
          };
          this.db = opened;
          resolve(opened);
        };
        req.onerror = () => {
          this.disabled = true;
          this.dbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          // Transient lock from another tab/window; degrade gracefully this call
          this.dbPromise = null;
          resolve(null);
        };
      } catch {
        this.disabled = true;
        this.dbPromise = null;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private ensureStatsHydrated(db: IDBDatabase): Promise<void> {
    if (this.statsHydrated) return Promise.resolve();
    if (this.statsPromise) return this.statsPromise;

    this.statsPromise = new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readonly');
        const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
        let count = 0;
        let bytes = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const val = cursor.value as Partial<StoredArtworkRecord> | undefined;
          count += 1;
          if (val && typeof val.byteSize === 'number' && Number.isFinite(val.byteSize) && val.byteSize > 0) {
            bytes += val.byteSize;
          }
          cursor.continue();
        };
        tx.oncomplete = () => {
          this.entryCount = count;
          this.totalBytes = bytes;
          this.statsHydrated = true;
          this.statsPromise = null;
          resolve();
        };
        tx.onerror = () => {
          this.statsPromise = null;
          resolve();
        };
        tx.onabort = () => {
          this.statsPromise = null;
          resolve();
        };
      } catch {
        this.statsPromise = null;
        resolve();
      }
    });

    return this.statsPromise;
  }

  async hasKeys(keys: readonly string[]): Promise<Set<string>> {
    const present = new Set<string>();
    if (keys.length === 0 || !this.isPersistent) return present;

    const db = await this.openDb();
    if (!db || this.closed) return present;

    const uniqueKeys = Array.from(new Set(keys));
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readonly');
        const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
        const supportsGetKey = typeof store.getKey === 'function';

        for (const key of uniqueKeys) {
          const req = supportsGetKey ? store.getKey(key) : store.get(key);
          req.onsuccess = () => {
            if (supportsGetKey) {
              if (req.result !== undefined) present.add(key);
            } else if (isValidStoredRecord(req.result)) {
              present.add(key);
            }
          };
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });

    return present;
  }

  async getBatch(keys: readonly string[]): Promise<Map<string, StoredArtworkRecord>> {
    const out = new Map<string, StoredArtworkRecord>();
    if (keys.length === 0 || !this.isPersistent) return out;

    const db = await this.openDb();
    if (!db || this.closed) return out;

    const uniqueKeys = Array.from(new Set(keys));
    const now = this.wallNow();
    const staleTouch: string[] = [];
    const invalidKeys: string[] = [];

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readonly');
        const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);

        for (const key of uniqueKeys) {
          const req = store.get(key);
          req.onsuccess = () => {
            const raw = req.result;
            if (raw === undefined) return;
            if (isValidStoredRecord(raw)) {
              out.set(key, raw);
              if (now - raw.lastAccessedAtMs >= this.lruTouchIntervalMs) {
                staleTouch.push(key);
              }
            } else {
              invalidKeys.push(key);
            }
          };
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });

    if (invalidKeys.length > 0) {
      void this.deleteKeys(invalidKeys);
    }
    if (staleTouch.length > 0) {
      this.scheduleLruTouch(staleTouch);
    }

    return out;
  }

  async put(record: StoredArtworkRecord): Promise<void> {
    if (!this.isPersistent) return;
    if (!isValidStoredRecord(record)) return;
    if (record.byteSize > this.maxSingleBlobBytes || record.blob.size > this.maxSingleBlobBytes) {
      return;
    }

    const db = await this.openDb();
    if (!db || this.closed) return;

    const writeOnce = async (): Promise<'ok' | 'quota' | 'error'> => {
      return new Promise<'ok' | 'quota' | 'error'>((resolve) => {
        try {
          const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readwrite');
          const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
          const getReq = store.get(record.key);
          let prevBytes = 0;
          let hadPrev = false;

          getReq.onsuccess = () => {
            const prev = getReq.result as Partial<StoredArtworkRecord> | undefined;
            if (prev) {
              hadPrev = true;
              if (typeof prev.byteSize === 'number' && Number.isFinite(prev.byteSize) && prev.byteSize > 0) {
                prevBytes = prev.byteSize;
              }
            }
            store.put(record);
          };

          tx.oncomplete = () => {
            if (this.statsHydrated) {
              if (!hadPrev) this.entryCount += 1;
              this.totalBytes = Math.max(0, this.totalBytes - prevBytes + record.byteSize);
            }
            resolve('ok');
          };
          tx.onerror = () => {
            const name = tx.error?.name ?? '';
            resolve(name === 'QuotaExceededError' ? 'quota' : 'error');
          };
          tx.onabort = () => {
            const name = tx.error?.name ?? '';
            resolve(name === 'QuotaExceededError' ? 'quota' : 'error');
          };
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          resolve(name === 'QuotaExceededError' ? 'quota' : 'error');
        }
      });
    };

    const status = await writeOnce();
    if (status === 'quota') {
      // Emergency 50% prune of actual stored footprint (waiting for any concurrent
      // eviction first) before retrying once and disabling persistent writes on repeat quota failure.
      await this.evictToFraction(db, 0.5, 'emergency');
      const retry = await writeOnce();
      if (retry === 'quota') {
        this.disabled = true;
        return;
      }
    }

    if (status === 'ok') {
      if (!this.statsHydrated) {
        void this.ensureStatsHydrated(db).then(() => {
          if (this.entryCount > this.maxEntries || this.totalBytes > this.maxBytes) {
            void this.evictToFraction(db, 0.85, 'hysteresis');
          }
        });
      } else if (this.entryCount > this.maxEntries || this.totalBytes > this.maxBytes) {
        void this.evictToFraction(db, 0.85, 'hysteresis');
      }
    }
  }

  async deleteKeys(keys: readonly string[]): Promise<void> {
    if (keys.length === 0 || !this.isPersistent) return;
    const db = await this.openDb();
    if (!db || this.closed) return;

    const uniqueKeys = Array.from(new Set(keys));
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
        let deletedCount = 0;
        let deletedBytes = 0;

        for (const key of uniqueKeys) {
          if (this.statsHydrated) {
            const getReq = store.get(key);
            getReq.onsuccess = () => {
              const prev = getReq.result as Partial<StoredArtworkRecord> | undefined;
              if (prev) {
                deletedCount += 1;
                if (typeof prev.byteSize === 'number' && Number.isFinite(prev.byteSize) && prev.byteSize > 0) {
                  deletedBytes += prev.byteSize;
                }
              }
              store.delete(key);
            };
          } else {
            store.delete(key);
          }
        }

        tx.oncomplete = () => {
          if (this.statsHydrated && deletedCount > 0) {
            this.entryCount = Math.max(0, this.entryCount - deletedCount);
            this.totalBytes = Math.max(0, this.totalBytes - deletedBytes);
          }
          resolve();
        };
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async deleteByPathKeys(pathKeys: ReadonlySet<string>): Promise<void> {
    if (pathKeys.size === 0 || !this.isPersistent) return;
    const db = await this.openDb();
    if (!db || this.closed) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
        const byPath = store.index('by_path');
        let deletedCount = 0;
        let deletedBytes = 0;

        for (const pk of pathKeys) {
          const req = byPath.openCursor(IDBKeyRange.only(pk));
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return;
            const prev = cursor.value as Partial<StoredArtworkRecord> | undefined;
            if (this.statsHydrated && prev) {
              deletedCount += 1;
              if (typeof prev.byteSize === 'number' && Number.isFinite(prev.byteSize) && prev.byteSize > 0) {
                deletedBytes += prev.byteSize;
              }
            }
            cursor.delete();
            cursor.continue();
          };
        }

        tx.oncomplete = () => {
          if (this.statsHydrated && deletedCount > 0) {
            this.entryCount = Math.max(0, this.entryCount - deletedCount);
            this.totalBytes = Math.max(0, this.totalBytes - deletedBytes);
          }
          resolve();
        };
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async deleteBySource(source: 'local' | 'online'): Promise<void> {
    if (!this.isPersistent) return;
    const db = await this.openDb();
    if (!db || this.closed) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
        let deletedCount = 0;
        let deletedBytes = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const val = cursor.value as Partial<StoredArtworkRecord> | undefined;
          const recSource = val?.source === 'online' ? 'online' : 'local';
          if (recSource === source) {
            if (this.statsHydrated && val) {
              deletedCount += 1;
              if (typeof val.byteSize === 'number' && Number.isFinite(val.byteSize) && val.byteSize > 0) {
                deletedBytes += val.byteSize;
              }
            }
            cursor.delete();
          }
          cursor.continue();
        };
        tx.oncomplete = () => {
          if (this.statsHydrated && deletedCount > 0) {
            this.entryCount = Math.max(0, this.entryCount - deletedCount);
            this.totalBytes = Math.max(0, this.totalBytes - deletedBytes);
          }
          resolve();
        };
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clear(): Promise<void> {
    this.pendingTouchKeys.clear();
    if (this.touchTimer !== null) {
      clearTimeout(this.touchTimer);
      this.touchTimer = null;
    }
    if (!this.isPersistent) return;
    const db = await this.openDb();
    if (!db || this.closed) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readwrite');
        tx.objectStore(DEFAULT_IDB_STORE_NAME).clear();
        tx.oncomplete = () => {
          this.entryCount = 0;
          this.totalBytes = 0;
          this.statsHydrated = true;
          resolve();
        };
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getStats(): Promise<PersistentArtworkStoreStats> {
    if (!this.isPersistent) {
      return {
        persistent: false,
        entryCount: 0,
        totalBytes: 0,
        maxEntries: this.maxEntries,
        maxBytes: this.maxBytes,
      };
    }
    const db = await this.openDb();
    if (!db || this.closed) {
      return {
        persistent: false,
        entryCount: 0,
        totalBytes: 0,
        maxEntries: this.maxEntries,
        maxBytes: this.maxBytes,
      };
    }
    await this.ensureStatsHydrated(db);
    return {
      persistent: true,
      entryCount: this.entryCount,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }

  close(): void {
    this.closed = true;
    this.pendingTouchKeys.clear();
    if (this.touchTimer !== null) {
      clearTimeout(this.touchTimer);
      this.touchTimer = null;
    }
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore
      }
      this.db = null;
    }
    this.dbPromise = null;
  }

  private scheduleLruTouch(keys: readonly string[]): void {
    for (const k of keys) {
      this.pendingTouchKeys.add(k);
      if (this.pendingTouchKeys.size >= 256) break;
    }
    if (this.touchTimer !== null) return;
    this.touchTimer = setTimeout(() => {
      this.touchTimer = null;
      void this.flushLruTouches();
    }, 1500);
  }

  private async flushLruTouches(): Promise<void> {
    if (this.closed || !this.isPersistent || this.pendingTouchKeys.size === 0) return;
    const keys = Array.from(this.pendingTouchKeys);
    this.pendingTouchKeys.clear();

    const db = await this.openDb();
    if (!db || this.closed) return;
    const now = this.wallNow();

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
        for (const key of keys) {
          const req = store.get(key);
          req.onsuccess = () => {
            const rec = req.result as StoredArtworkRecord | undefined;
            if (rec && isValidStoredRecord(rec)) {
              store.put({ ...rec, lastAccessedAtMs: now });
            }
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async evictToFraction(
    db: IDBDatabase,
    targetFraction: number,
    mode: 'hysteresis' | 'emergency' = 'hysteresis',
  ): Promise<void> {
    if (this.closed) return;
    if (this.evictionPromise) {
      if (mode === 'hysteresis') return;
      // Emergency quota prune waits for an in-flight eviction before pruning actual footprint
      await this.evictionPromise;
      if (this.closed) return;
    }

    const run = (async () => {
      await this.ensureStatsHydrated(db);
      if (this.closed || this.entryCount <= 0) return;

      const capEntries = Math.max(1, Math.floor(this.maxEntries * targetFraction));
      const capBytes = Math.max(64 * 1024, Math.floor(this.maxBytes * targetFraction));
      const targetEntries =
        mode === 'emergency'
          ? Math.min(capEntries, Math.floor(this.entryCount * targetFraction))
          : capEntries;
      const targetBytes =
        mode === 'emergency'
          ? Math.min(capBytes, Math.floor(this.totalBytes * targetFraction))
          : capBytes;

      if (this.entryCount <= targetEntries && this.totalBytes <= targetBytes) {
        return;
      }

      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(DEFAULT_IDB_STORE_NAME, 'readwrite');
          const store = tx.objectStore(DEFAULT_IDB_STORE_NAME);
          const byLru = store.index('by_lru');
          let remainingEntries = this.entryCount;
          let remainingBytes = this.totalBytes;
          let deletedCount = 0;
          let deletedBytes = 0;

          const req = byLru.openCursor(); // ascending by lastAccessedAtMs -> oldest first
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return;
            if (remainingEntries <= targetEntries && remainingBytes <= targetBytes) {
              return;
            }
            const val = cursor.value as Partial<StoredArtworkRecord> | undefined;
            cursor.delete();
            deletedCount += 1;
            remainingEntries = Math.max(0, remainingEntries - 1);
            if (
              val &&
              typeof val.byteSize === 'number' &&
              Number.isFinite(val.byteSize) &&
              val.byteSize > 0
            ) {
              deletedBytes += val.byteSize;
              remainingBytes = Math.max(0, remainingBytes - val.byteSize);
            }
            cursor.continue();
          };
          tx.oncomplete = () => {
            if (this.statsHydrated && deletedCount > 0) {
              this.entryCount = Math.max(0, this.entryCount - deletedCount);
              this.totalBytes = Math.max(0, this.totalBytes - deletedBytes);
            }
            resolve();
          };
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    })();

    this.evictionPromise = run;
    try {
      await run;
    } finally {
      if (this.evictionPromise === run) {
        this.evictionPromise = null;
      }
    }
  }
}

export function createIndexedDbArtworkStore(
  options: IndexedDbArtworkStoreOptions = {},
): PersistentArtworkStore {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_L2_ENTRIES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_L2_BYTES;
  const factory =
    options.idbFactory !== undefined
      ? options.idbFactory
      : typeof globalThis !== 'undefined' && 'indexedDB' in globalThis
        ? globalThis.indexedDB
        : null;

  if (!factory) {
    return new NoopPersistentArtworkStore(maxEntries, maxBytes);
  }

  return new IndexedDbArtworkStore({
    dbName: options.dbName ?? DEFAULT_IDB_NAME,
    maxEntries,
    maxBytes,
    maxSingleBlobBytes: options.maxSingleBlobBytes ?? DEFAULT_MAX_SINGLE_BLOB_BYTES,
    lruTouchIntervalMs: options.lruTouchIntervalMs ?? DEFAULT_LRU_TOUCH_INTERVAL_MS,
    wallNow: options.wallNow ?? (() => Date.now()),
    idbFactory: factory,
  });
}
