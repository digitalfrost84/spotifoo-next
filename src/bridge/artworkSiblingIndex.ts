import {
  normalizeForComparison,
  resolveOnlineAlbumIdentity,
  stripDiscSuffix,
  type OnlineAlbumIdentity,
  type OnlineArtworkMetadata,
} from '../domain/albumNormalize';
import { stripDiscSubfolder } from '../domain/grouping';
import {
  ARTWORK_LARGE_BUCKET,
  ARTWORK_THUMB_BUCKET,
  GENERIC_NON_ALBUM_TITLES,
  extractArtworkDirectoryKey,
  type ArtworkBucket,
} from './artworkCodec';

const DEFAULT_PATH_INDEX_MAX_ENTRIES = 8_192;
const DEFAULT_SHARED_LOCAL_L1_MAX_ENTRIES = 256;

export interface SharedLocalCoverEntry {
  readonly blob: Blob;
  readonly fingerprint: string;
  readonly scopeKey: string;
  readonly scopeEpoch: number;
  /** Raw track path of the verified local source track (enables native 128->512 upgrade). */
  readonly sourceTrackPath: string;
  readonly sourcePathKey: string;
}

export interface TrackSiblingScopes {
  readonly identity: OnlineAlbumIdentity | null;
  /** Exact playlist album-group scope (`grp:...`) matching `grouping.ts` boundaries 1:1. */
  readonly groupScopeKey: string;
  /** Release-root directory (with `Disc N`/`CD N` subfolders stripped) + normalized album. */
  readonly dirScopeKey: string;
  /** Canonical album key (`mb-rg:...`, `ed:...`, `alb:...`, or `va:...`). */
  readonly albumKey: string;
  /** Secondary text base key bridging MBID-tagged and un-tagged/un-projected sibling tracks. */
  readonly secondaryAlbumKey: string;
}

/**
 * Bounded-LRU bidirectional `pathKey <-> scopeKey` index.
 * Unifies group-scope, directory-scope, and album-scope indexing with automatic
 * cleanup of empty reverse buckets on re-assignment or LRU eviction.
 */
class BoundedScopeIndex {
  private readonly pathToScope = new Map<string, string>();
  private readonly scopeToPaths = new Map<string, Set<string>>();

  constructor(private readonly maxEntries: number) {}

  getScope(pathKey: string): string | undefined {
    return this.pathToScope.get(pathKey);
  }

  getPaths(scopeKey: string): ReadonlySet<string> | undefined {
    return this.scopeToPaths.get(scopeKey);
  }

  set(pathKey: string, scopeKey: string): void {
    if (!scopeKey) return;
    const prev = this.pathToScope.get(pathKey);
    if (prev && prev !== scopeKey) {
      const prevSet = this.scopeToPaths.get(prev);
      if (prevSet) {
        prevSet.delete(pathKey);
        if (prevSet.size === 0) this.scopeToPaths.delete(prev);
      }
    }
    if (this.pathToScope.has(pathKey)) {
      this.pathToScope.delete(pathKey);
    } else if (this.pathToScope.size >= this.maxEntries) {
      const oldestPath = this.pathToScope.keys().next().value;
      if (oldestPath !== undefined) {
        const oldestScope = this.pathToScope.get(oldestPath);
        this.pathToScope.delete(oldestPath);
        if (oldestScope) {
          const s = this.scopeToPaths.get(oldestScope);
          if (s) {
            s.delete(oldestPath);
            if (s.size === 0) this.scopeToPaths.delete(oldestScope);
          }
        }
      }
    }
    this.pathToScope.set(pathKey, scopeKey);
    let set = this.scopeToPaths.get(scopeKey);
    if (!set) {
      set = new Set();
      this.scopeToPaths.set(scopeKey, set);
    }
    set.add(pathKey);
  }

  clear(): void {
    this.pathToScope.clear();
    this.scopeToPaths.clear();
  }
}

/**
 * Bounded sibling-scope index, scope epoch registry, and cross-bucket shared
 * local-cover L1 cache for `ArtworkCachePipeline`.
 *
 * Allows tracks in the same album group, release-root folder (across `Disc 1/`..`Disc N/`),
 * or canonical album to share verified local covers across BOTH `128px` (Album Header)
 * and `512px` (Now Playing / Lyrics / Adaptive Theme) while fencing every scope
 * with monotonic invalidation epochs.
 */
export class ArtworkSiblingIndex {
  private readonly knownRawPathByKey = new Map<string, string>();
  private readonly groupScopeIndex = new BoundedScopeIndex(DEFAULT_PATH_INDEX_MAX_ENTRIES);
  private readonly dirScopeIndex = new BoundedScopeIndex(DEFAULT_PATH_INDEX_MAX_ENTRIES);
  private readonly albumIndex = new BoundedScopeIndex(DEFAULT_PATH_INDEX_MAX_ENTRIES);
  private readonly secondaryAlbumIndex = new BoundedScopeIndex(DEFAULT_PATH_INDEX_MAX_ENTRIES);
  private readonly groupScopeEpochs = new Map<string, number>();
  private readonly dirScopeEpochs = new Map<string, number>();
  private readonly albumEpochs = new Map<string, number>();
  private readonly l1GroupLocalCovers = new Map<string, SharedLocalCoverEntry>();
  private readonly l1DirLocalCovers = new Map<string, SharedLocalCoverEntry>();
  private readonly l1AlbumLocalCovers = new Map<string, SharedLocalCoverEntry>();

  rememberRawPath(pathKey: string, trackPath: string): void {
    if (!pathKey || !trackPath) return;
    if (this.knownRawPathByKey.has(pathKey)) {
      this.knownRawPathByKey.delete(pathKey);
    } else if (this.knownRawPathByKey.size >= DEFAULT_PATH_INDEX_MAX_ENTRIES) {
      const oldest = this.knownRawPathByKey.keys().next().value;
      if (oldest !== undefined) this.knownRawPathByKey.delete(oldest);
    }
    this.knownRawPathByKey.set(pathKey, trackPath);
  }

  getRawPath(pathKey: string): string {
    return this.knownRawPathByKey.get(pathKey) ?? pathKey;
  }

  indexPathAlbum(pathKey: string, albumKey: string): void {
    this.albumIndex.set(pathKey, albumKey);
  }

  getIndexedGroupScope(pathKey: string): string | undefined {
    return this.groupScopeIndex.getScope(pathKey);
  }

  getIndexedAlbum(pathKey: string): string | undefined {
    return this.albumIndex.getScope(pathKey);
  }

  getIndexedSecondaryAlbum(pathKey: string): string | undefined {
    return this.secondaryAlbumIndex.getScope(pathKey);
  }

  getIndexedDirScope(pathKey: string): string | undefined {
    return this.dirScopeIndex.getScope(pathKey);
  }

  getAlbumPathKeys(albumKey: string): ReadonlySet<string> | undefined {
    return this.albumIndex.getPaths(albumKey);
  }

  currentGroupScopeEpochFor(groupScopeKey: string, globalEpoch: number): number {
    return Math.max(globalEpoch, this.groupScopeEpochs.get(groupScopeKey) ?? 0);
  }

  currentDirScopeEpochFor(dirScopeKey: string, globalEpoch: number): number {
    return Math.max(globalEpoch, this.dirScopeEpochs.get(dirScopeKey) ?? 0);
  }

  currentAlbumEpochFor(albumKey: string, globalEpoch: number): number {
    return Math.max(globalEpoch, this.albumEpochs.get(albumKey) ?? 0);
  }

  invalidateGroupScope(groupScopeKey: string, globalEpoch: number): void {
    this.groupScopeEpochs.set(
      groupScopeKey,
      this.currentGroupScopeEpochFor(groupScopeKey, globalEpoch) + 1,
    );
    this.l1GroupLocalCovers.delete(`${ARTWORK_THUMB_BUCKET}:${groupScopeKey}`);
    this.l1GroupLocalCovers.delete(`${ARTWORK_LARGE_BUCKET}:${groupScopeKey}`);
  }

  invalidateDirScope(dirScopeKey: string, globalEpoch: number): void {
    this.dirScopeEpochs.set(dirScopeKey, this.currentDirScopeEpochFor(dirScopeKey, globalEpoch) + 1);
    this.l1DirLocalCovers.delete(`${ARTWORK_THUMB_BUCKET}:${dirScopeKey}`);
    this.l1DirLocalCovers.delete(`${ARTWORK_LARGE_BUCKET}:${dirScopeKey}`);
  }

  invalidateAlbum(albumKey: string, globalEpoch: number): void {
    this.albumEpochs.set(albumKey, this.currentAlbumEpochFor(albumKey, globalEpoch) + 1);
    this.l1AlbumLocalCovers.delete(`${ARTWORK_THUMB_BUCKET}:${albumKey}`);
    this.l1AlbumLocalCovers.delete(`${ARTWORK_LARGE_BUCKET}:${albumKey}`);
  }

  resolveTrackSiblingScopes(
    trackPath: string,
    pathKey: string,
    resolveOnlineMetadata?: (trackPath: string) => OnlineArtworkMetadata | null,
    resolveGroupScopeKey?: (trackPath: string) => string | null,
  ): TrackSiblingScopes {
    const rawGroupScope = resolveGroupScopeKey?.(trackPath)?.trim() ?? '';
    const groupScopeKey = rawGroupScope ? `grp:${rawGroupScope}` : '';
    if (groupScopeKey) this.groupScopeIndex.set(pathKey, groupScopeKey);

    if (!resolveOnlineMetadata) {
      return {
        identity: null,
        groupScopeKey,
        dirScopeKey: '',
        albumKey: '',
        secondaryAlbumKey: '',
      };
    }
    const meta = resolveOnlineMetadata(trackPath);
    if (!meta) {
      return {
        identity: null,
        groupScopeKey,
        dirScopeKey: '',
        albumKey: '',
        secondaryAlbumKey: '',
      };
    }
    const rawAlbum = (meta.album || '').trim();
    const rawAlbumLower = rawAlbum.toLowerCase();
    const isGenericAlbum =
      GENERIC_NON_ALBUM_TITLES.has(rawAlbumLower) && !meta.mbReleaseGroupId && !meta.mbAlbumId;
    const identity = resolveOnlineAlbumIdentity(meta);
    const albumKey = !isGenericAlbum ? identity.effectiveKey : '';
    const secondaryAlbumKey =
      !isGenericAlbum &&
      identity.variantClass !== 'edition-override' &&
      identity.secondaryBaseKey &&
      identity.secondaryBaseKey !== albumKey
        ? identity.secondaryBaseKey
        : '';

    let dirScopeKey = '';
    if (!isGenericAlbum && rawAlbum) {
      const rawDir = extractArtworkDirectoryKey(pathKey);
      // Strip physical disc/side subfolders (`/CD1`, `/Disc 6`, `/Side A`) so multi-disc
      // folders of the same release share one release-root scope while keeping separate
      // edition/pressing folders isolated.
      const releaseDir = rawDir ? stripDiscSubfolder(rawDir).replace(/\\/g, '/') : '';
      const normAlbum = normalizeForComparison(stripDiscSuffix(rawAlbum));
      if (releaseDir && normAlbum.length >= 2) {
        dirScopeKey = `dir-alb:${releaseDir}|||${normAlbum}`;
      }
    }

    if (albumKey) this.albumIndex.set(pathKey, albumKey);
    if (secondaryAlbumKey) this.secondaryAlbumIndex.set(pathKey, secondaryAlbumKey);
    if (dirScopeKey) this.dirScopeIndex.set(pathKey, dirScopeKey);
    return { identity, groupScopeKey, dirScopeKey, albumKey, secondaryAlbumKey };
  }

  recordSharedLocalCover(
    bucket: ArtworkBucket,
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
    blob: Blob,
    fingerprint: string,
    sourceTrackPath: string,
    sourcePathKey: string,
    globalEpoch: number,
  ): void {
    // Keep the first verified local cover per (bucket, scope, epoch) stable so a later
    // outlier track carrying custom per-track embedded art updates only itself without
    // polluting sibling rows or causing multi-cover churn across the album.
    if (scopes.groupScopeKey && !this.getValidGroupLocalCover(bucket, scopes.groupScopeKey, globalEpoch)) {
      this.putBoundedSharedLocal(this.l1GroupLocalCovers, `${bucket}:${scopes.groupScopeKey}`, {
        blob,
        fingerprint,
        scopeKey: scopes.groupScopeKey,
        scopeEpoch: this.currentGroupScopeEpochFor(scopes.groupScopeKey, globalEpoch),
        sourceTrackPath,
        sourcePathKey,
      });
    }
    if (scopes.dirScopeKey && !this.getValidDirLocalCover(bucket, scopes.dirScopeKey, globalEpoch)) {
      this.putBoundedSharedLocal(this.l1DirLocalCovers, `${bucket}:${scopes.dirScopeKey}`, {
        blob,
        fingerprint,
        scopeKey: scopes.dirScopeKey,
        scopeEpoch: this.currentDirScopeEpochFor(scopes.dirScopeKey, globalEpoch),
        sourceTrackPath,
        sourcePathKey,
      });
    }
    if (scopes.albumKey && !this.getValidAlbumLocalCover(bucket, scopes.albumKey, globalEpoch)) {
      this.putBoundedSharedLocal(this.l1AlbumLocalCovers, `${bucket}:${scopes.albumKey}`, {
        blob,
        fingerprint,
        scopeKey: scopes.albumKey,
        scopeEpoch: this.currentAlbumEpochFor(scopes.albumKey, globalEpoch),
        sourceTrackPath,
        sourcePathKey,
      });
    }
    if (
      scopes.secondaryAlbumKey &&
      !this.getValidAlbumLocalCover(bucket, scopes.secondaryAlbumKey, globalEpoch)
    ) {
      this.putBoundedSharedLocal(
        this.l1AlbumLocalCovers,
        `${bucket}:${scopes.secondaryAlbumKey}`,
        {
          blob,
          fingerprint,
          scopeKey: scopes.secondaryAlbumKey,
          scopeEpoch: this.currentAlbumEpochFor(scopes.secondaryAlbumKey, globalEpoch),
          sourceTrackPath,
          sourcePathKey,
        },
      );
    }
  }

  findBestSharedLocalCover(
    bucket: ArtworkBucket,
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
    globalEpoch: number,
  ): SharedLocalCoverEntry | null {
    return (
      this.getValidGroupLocalCover(bucket, scopes.groupScopeKey, globalEpoch) ??
      this.getValidDirLocalCover(bucket, scopes.dirScopeKey, globalEpoch) ??
      this.getValidAlbumLocalCover(bucket, scopes.albumKey, globalEpoch) ??
      this.getValidAlbumLocalCover(bucket, scopes.secondaryAlbumKey, globalEpoch)
    );
  }

  /**
   * Cross-bucket local sibling lookup (prefers `512px` over `128px`).
   * Enables `128px` Album Headers and `512px` Now Playing / Adaptive Cover Theme to
   * discover verified local covers discovered on the other bucket (and upgrade `128->512`
   * directly from `entry.sourceTrackPath`).
   */
  findAnyBucketSharedLocalCover(
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
    globalEpoch: number,
  ): { readonly entry: SharedLocalCoverEntry; readonly bucket: ArtworkBucket } | null {
    const large = this.findBestSharedLocalCover(ARTWORK_LARGE_BUCKET, scopes, globalEpoch);
    if (large) return { entry: large, bucket: ARTWORK_LARGE_BUCKET };
    const thumb = this.findBestSharedLocalCover(ARTWORK_THUMB_BUCKET, scopes, globalEpoch);
    if (thumb) return { entry: thumb, bucket: ARTWORK_THUMB_BUCKET };
    return null;
  }

  collectSiblingPathKeys(
    scopes: Pick<TrackSiblingScopes, 'groupScopeKey' | 'dirScopeKey' | 'albumKey' | 'secondaryAlbumKey'>,
    editionAliasToBase: ReadonlyMap<string, string>,
  ): Set<string> {
    const out = new Set<string>();
    const addSet = (s: ReadonlySet<string> | undefined) => {
      if (!s) return;
      for (const pk of s) out.add(pk);
    };
    if (scopes.groupScopeKey) {
      addSet(this.groupScopeIndex.getPaths(scopes.groupScopeKey));
    }
    if (scopes.dirScopeKey) {
      addSet(this.dirScopeIndex.getPaths(scopes.dirScopeKey));
    }
    const albumKeys = [scopes.albumKey, scopes.secondaryAlbumKey].filter(Boolean);
    for (const ak of albumKeys) {
      addSet(this.albumIndex.getPaths(ak));
      addSet(this.secondaryAlbumIndex.getPaths(ak));
      for (const [aliasKey, targetBase] of editionAliasToBase.entries()) {
        if (targetBase === ak) {
          addSet(this.albumIndex.getPaths(aliasKey));
          addSet(this.secondaryAlbumIndex.getPaths(aliasKey));
        }
      }
    }
    return out;
  }

  maxRecordedEpoch(floor: number): number {
    let max = floor;
    for (const ep of this.groupScopeEpochs.values()) {
      if (ep > max) max = ep;
    }
    for (const ep of this.albumEpochs.values()) {
      if (ep > max) max = ep;
    }
    for (const ep of this.dirScopeEpochs.values()) {
      if (ep > max) max = ep;
    }
    return max;
  }

  clearCachesAndEpochs(): void {
    this.groupScopeEpochs.clear();
    this.albumEpochs.clear();
    this.dirScopeEpochs.clear();
    this.l1GroupLocalCovers.clear();
    this.l1DirLocalCovers.clear();
    this.l1AlbumLocalCovers.clear();
  }

  dispose(): void {
    this.clearCachesAndEpochs();
    this.groupScopeIndex.clear();
    this.albumIndex.clear();
    this.secondaryAlbumIndex.clear();
    this.dirScopeIndex.clear();
    this.knownRawPathByKey.clear();
  }

  private putBoundedSharedLocal(
    map: Map<string, SharedLocalCoverEntry>,
    mapKey: string,
    entry: SharedLocalCoverEntry,
  ): void {
    if (map.has(mapKey)) {
      map.delete(mapKey);
    } else if (map.size >= DEFAULT_SHARED_LOCAL_L1_MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(mapKey, entry);
  }

  private getValidGroupLocalCover(
    bucket: ArtworkBucket,
    groupScopeKey: string,
    globalEpoch: number,
  ): SharedLocalCoverEntry | null {
    if (!groupScopeKey) return null;
    const mapKey = `${bucket}:${groupScopeKey}`;
    const entry = this.l1GroupLocalCovers.get(mapKey);
    if (!entry) return null;
    if (entry.scopeEpoch !== this.currentGroupScopeEpochFor(groupScopeKey, globalEpoch)) {
      this.l1GroupLocalCovers.delete(mapKey);
      return null;
    }
    this.l1GroupLocalCovers.delete(mapKey);
    this.l1GroupLocalCovers.set(mapKey, entry);
    return entry;
  }

  private getValidDirLocalCover(
    bucket: ArtworkBucket,
    dirScopeKey: string,
    globalEpoch: number,
  ): SharedLocalCoverEntry | null {
    if (!dirScopeKey) return null;
    const mapKey = `${bucket}:${dirScopeKey}`;
    const entry = this.l1DirLocalCovers.get(mapKey);
    if (!entry) return null;
    if (entry.scopeEpoch !== this.currentDirScopeEpochFor(dirScopeKey, globalEpoch)) {
      this.l1DirLocalCovers.delete(mapKey);
      return null;
    }
    this.l1DirLocalCovers.delete(mapKey);
    this.l1DirLocalCovers.set(mapKey, entry);
    return entry;
  }

  private getValidAlbumLocalCover(
    bucket: ArtworkBucket,
    albumKey: string,
    globalEpoch: number,
  ): SharedLocalCoverEntry | null {
    if (!albumKey) return null;
    const mapKey = `${bucket}:${albumKey}`;
    const entry = this.l1AlbumLocalCovers.get(mapKey);
    if (!entry) return null;
    if (entry.scopeEpoch !== this.currentAlbumEpochFor(albumKey, globalEpoch)) {
      this.l1AlbumLocalCovers.delete(mapKey);
      return null;
    }
    this.l1AlbumLocalCovers.delete(mapKey);
    this.l1AlbumLocalCovers.set(mapKey, entry);
    return entry;
  }
}
