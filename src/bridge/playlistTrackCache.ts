import type { Track } from '../domain/types';

export interface CachedPlaylistEntry {
  readonly playlistId: number;
  readonly playlistGuid: string | null;
  readonly contentVersion: string | null;
  readonly total: number;
  readonly tracks: Track[];
  /** Monotonic timestamp (`performance.now()`) captured BEFORE the remote fetch began. */
  readonly fetchStartedAtMs: number;
  /** Fencing epoch at fetch start; commits with stale epochs are rejected. */
  readonly epoch: number;
}

export interface PlaylistFetchToken {
  readonly playlistId: number;
  readonly epoch: number;
  readonly startedAtMs: number;
}

export interface PlaylistCacheProbe {
  readonly playlistGuid: string | null;
  readonly contentVersion: string | null;
  readonly total: number;
}

export interface PlaylistTrackCacheOptions {
  /** Maximum distinct playlists held concurrently (LRU eviction). Default: 6. */
  maxPlaylists?: number;
  /** Soft budget of total cached tracks across all playlists. Default: 120,000. */
  maxTotalTracks?: number;
  /** Hard per-playlist ceiling above which caching is skipped to protect RAM. Default: 250,000. */
  hardMaxSinglePlaylistTracks?: number;
  /** Monotonic clock source (defaults to `performance.now`). */
  now?: () => number;
}

/**
 * Bounded, writer-fenced derived read cache for foobar2000 playlists.
 *
 * Invariants (Engineering Principles §§2–3):
 * 1. Single System of Record: foobar2000 owns all playlists; entries are purely
 *    derived read snapshots verified against `(playlistGuid, contentVersion, total)`.
 * 2. Strict writer fencing: every fetch acquires a monotonic `(epoch, startedAtMs)`
 *    token before IPC begins. Any invalidation bumps the epoch, and `commitFetch`
 *    rejects stale epochs or fetches started earlier than an already-stored entry.
 * 3. Bounded working set: LRU eviction enforces both `maxPlaylists` and
 *    `maxTotalTracks`, and skips caching pathological single playlists above
 *    `hardMaxSinglePlaylistTracks`.
 * 4. Never caches errors or incomplete snapshots: callers commit only after all
 *    pages of a consistent `contentVersion` have completed.
 */
export class BoundedPlaylistTrackCache {
  private readonly maxPlaylists: number;
  private readonly maxTotalTracks: number;
  private readonly hardMaxSinglePlaylistTracks: number;
  private readonly now: () => number;

  private readonly entries = new Map<number, CachedPlaylistEntry>();
  private readonly playlistEpochs = new Map<number, number>();
  private globalEpoch = 1;
  private totalTracks = 0;

  constructor(options: PlaylistTrackCacheOptions = {}) {
    this.maxPlaylists = Math.max(1, Math.floor(options.maxPlaylists ?? 6));
    this.maxTotalTracks = Math.max(1_000, Math.floor(options.maxTotalTracks ?? 120_000));
    this.hardMaxSinglePlaylistTracks = Math.max(
      this.maxTotalTracks,
      Math.floor(options.hardMaxSinglePlaylistTracks ?? 250_000),
    );
    this.now = options.now ?? (() => performance.now());
  }

  private currentEpochFor(playlistId: number): number {
    return Math.max(this.globalEpoch, this.playlistEpochs.get(playlistId) ?? 0);
  }

  /** Returns the cached entry without changing LRU recency, or `undefined` on miss. */
  peek(playlistId: number): CachedPlaylistEntry | undefined {
    return this.entries.get(playlistId);
  }

  /** Returns the cached entry (refreshing LRU recency), or `undefined` on miss. */
  get(playlistId: number): CachedPlaylistEntry | undefined {
    const entry = this.entries.get(playlistId);
    if (!entry) return undefined;
    // Refresh LRU order
    this.entries.delete(playlistId);
    this.entries.set(playlistId, entry);
    return entry;
  }

  /**
   * Checks whether a cached entry still matches a lightweight System-of-Record probe.
   * Requires a non-null `contentVersion` on both sides so older hosts without
   * `contentVersion` fail safe (never serve unverified stale data).
   */
  matchesProbe(entry: CachedPlaylistEntry, probe: PlaylistCacheProbe): boolean {
    if (entry.total !== probe.total) return false;
    if (entry.contentVersion === null || probe.contentVersion === null) return false;
    if (entry.contentVersion !== probe.contentVersion) return false;
    if (entry.playlistGuid !== null && probe.playlistGuid !== null && entry.playlistGuid !== probe.playlistGuid) {
      return false;
    }
    return true;
  }

  /** Acquires a fencing token BEFORE starting remote IPC for `playlistId`. */
  beginFetch(playlistId: number): PlaylistFetchToken {
    return {
      playlistId,
      epoch: this.currentEpochFor(playlistId),
      startedAtMs: this.now(),
    };
  }

  /**
   * Returns `true` while no invalidation, patch, or mutation has bumped the playlist
   * epoch since `token` was acquired (i.e. the fetched snapshot is still the newest view).
   */
  isFetchCurrent(token: PlaylistFetchToken): boolean {
    return token.epoch >= this.currentEpochFor(token.playlistId);
  }

  /**
   * Commits a complete, validated playlist snapshot if and only if its fencing
   * token is still current (no invalidation and no fresher write has landed).
   * Returns `true` if committed, `false` if fenced/rejected.
   */
  commitFetch(
    token: PlaylistFetchToken,
    data: {
      playlistGuid: string | null;
      contentVersion: string | null;
      total: number;
      tracks: Track[];
    },
  ): boolean {
    // Never cache mismatched/incomplete payloads or oversized single playlists
    if (data.tracks.length !== data.total) return false;
    if (data.tracks.length > this.hardMaxSinglePlaylistTracks) return false;

    const currentEpoch = this.currentEpochFor(token.playlistId);
    if (token.epoch < currentEpoch) return false;

    const existing = this.entries.get(token.playlistId);
    if (existing && existing.fetchStartedAtMs >= token.startedAtMs && existing.epoch >= token.epoch) {
      return false;
    }

    if (existing) {
      this.totalTracks -= existing.tracks.length;
      this.entries.delete(token.playlistId);
    }

    const entry: CachedPlaylistEntry = {
      playlistId: token.playlistId,
      playlistGuid: data.playlistGuid,
      contentVersion: data.contentVersion,
      total: data.total,
      tracks: data.tracks,
      fetchStartedAtMs: token.startedAtMs,
      epoch: token.epoch,
    };

    this.entries.set(token.playlistId, entry);
    this.totalTracks += entry.tracks.length;
    this.evictToBounds(token.playlistId);
    return true;
  }

  /**
   * Applies an in-place immutable track array replacement (e.g. surgical `metadb:changed`
   * patch) without bumping `contentVersion`, preserving cache freshness, LRU order,
   * and fencing older in-flight fetches. When `expectedEpoch` is provided, rejects
   * the patch if the playlist was invalidated or updated while the patch was in flight.
   */
  patchCachedTracks(playlistId: number, nextTracks: Track[], expectedEpoch?: number): boolean {
    const existing = this.entries.get(playlistId);
    if (!existing || nextTracks.length !== existing.total) return false;
    const currentEpoch = this.currentEpochFor(playlistId);
    if (
      expectedEpoch !== undefined &&
      (existing.epoch !== expectedEpoch || currentEpoch !== expectedEpoch)
    ) {
      return false;
    }
    const nextEpoch = currentEpoch + 1;
    this.playlistEpochs.set(playlistId, nextEpoch);
    this.totalTracks = this.totalTracks - existing.tracks.length + nextTracks.length;
    this.entries.set(playlistId, {
      ...existing,
      tracks: nextTracks,
      fetchStartedAtMs: this.now(),
      epoch: nextEpoch,
    });
    return true;
  }

  /**
   * Commits an in-place structural mutation (e.g. reorder or remove) whose new
   * authoritative `contentVersion` was returned by foobar2000. Updates `tracks`,
   * `total`, and `contentVersion` atomically and bumps the playlist epoch to
   * fence any older in-flight full fetches.
   */
  commitMutation(
    playlistId: number,
    data: {
      tracks: Track[];
      contentVersion: string;
      expectedEpoch: number;
    },
  ): boolean {
    const existing = this.entries.get(playlistId);
    if (!existing) return false;
    if (!data.contentVersion || data.tracks.length > this.hardMaxSinglePlaylistTracks) {
      return false;
    }
    const currentEpoch = this.currentEpochFor(playlistId);
    if (existing.epoch !== data.expectedEpoch || currentEpoch !== data.expectedEpoch) {
      return false;
    }
    const nextEpoch = currentEpoch + 1;
    this.playlistEpochs.set(playlistId, nextEpoch);
    this.totalTracks = this.totalTracks - existing.tracks.length + data.tracks.length;
    this.entries.delete(playlistId);
    this.entries.set(playlistId, {
      ...existing,
      tracks: data.tracks,
      total: data.tracks.length,
      contentVersion: data.contentVersion,
      fetchStartedAtMs: this.now(),
      epoch: nextEpoch,
    });
    this.evictToBounds(playlistId);
    return true;
  }

  /** Invalidates a single playlist and fences any in-flight fetches for it. */
  invalidatePlaylist(playlistId: number): void {
    const nextEpoch = this.currentEpochFor(playlistId) + 1;
    this.playlistEpochs.set(playlistId, nextEpoch);
    const existing = this.entries.get(playlistId);
    if (existing) {
      this.totalTracks -= existing.tracks.length;
      this.entries.delete(playlistId);
    }
  }

  /** Invalidates all cached playlists (e.g. playlist list reordered/removed) and fences all in-flight fetches. */
  invalidateAll(): void {
    this.globalEpoch = Math.max(this.globalEpoch, this.maxRecordedEpoch()) + 1;
    this.playlistEpochs.clear();
    this.entries.clear();
    this.totalTracks = 0;
  }

  /** Iterates over currently cached entries (read-only snapshot). */
  values(): IterableIterator<CachedPlaylistEntry> {
    return this.entries.values();
  }

  get playlistCount(): number {
    return this.entries.size;
  }

  get cachedTrackCount(): number {
    return this.totalTracks;
  }

  private maxRecordedEpoch(): number {
    let max = this.globalEpoch;
    for (const ep of this.playlistEpochs.values()) {
      if (ep > max) max = ep;
    }
    return max;
  }

  private evictToBounds(protectedPlaylistId: number): void {
    while (
      this.entries.size > this.maxPlaylists ||
      (this.totalTracks > this.maxTotalTracks && this.entries.size > 1)
    ) {
      let victimKey: number | undefined;
      for (const key of this.entries.keys()) {
        if (key !== protectedPlaylistId) {
          victimKey = key;
          break;
        }
      }
      if (victimKey === undefined) break;
      const victim = this.entries.get(victimKey);
      if (victim) {
        this.totalTracks -= victim.tracks.length;
      }
      this.entries.delete(victimKey);
    }
  }
}
