import fb from 'foo-webview-sdk';
import type { FBEventName, FBEventPayloadMap, PlaylistTrackPartial, Track as SdkTrack } from 'foo-webview-sdk';
import type { OnlineArtworkMetadata } from '../domain/albumNormalize';
import { clampRating } from '../domain/format';
import {
  computeTrackGroupKey,
  extractGroupCoverPaths,
  resolveAlbumGroupSiblingPaths,
} from '../domain/grouping';
import { getActiveTranslator } from '../domain/i18n';
import { startupPerf } from '../domain/startupPerf';
import {
  createIndexedDbPlaylistStore,
  type PersistentPlaylistStore,
  type StoredPlaylistSnapshot,
} from './playlistIdbStore';
import {
  ORDER_TO_FB2K_INDEX,
  fb2kIndexToOrder,
  stepPlaybackOrder,
} from '../domain/playbackOrder';
import {
  playlistHistoryKey,
  prunePlaylistHistory,
  recordActivePlaylist,
  removePlaylistFromHistory,
  resolvePlaylistCloseMruTarget,
} from '../domain/playlistHistory';
import {
  applyRemoveToTracks,
  applyReorderToTracks,
  computeQueueMoveOrder,
  extractContiguousBlockMove,
  isValidPermutation,
} from '../domain/playlistOps';
import { SeekFence, clampPlaybackPosition } from '../domain/seekFence';
import { VolumeFence, clampVolume } from '../domain/volumeSlider';
import { getHostReservedKeys } from '../domain/shortcuts';
import type {
  ActionResult,
  DropResult,
  HostUiInfo,
  LibraryQueryResult,
  PlaybackOrder,
  PlaybackState,
  PlaylistSummary,
  QueueEntry,
  QueueState,
  SpectrumFrame,
  Track,
  WindowChromeState,
} from '../domain/types';
import {
  ARTWORK_LARGE_BUCKET,
  ARTWORK_THUMB_BUCKET,
  ArtworkCachePipeline,
  IDLE_ARTWORK_WARM_PROGRESS,
  normalizeArtworkPathKey,
  type ArtworkBinaryFetcher,
  type ArtworkCacheStats,
  type ArtworkWarmProgress,
  type ArtworkWarmTarget,
} from './artworkCache';
import { createIndexedDbArtworkStore, type PersistentArtworkStore } from './artworkIdbStore';
import { createHostOnlineFetch } from './hostFetch';
import { OnlineArtworkProvider } from './onlineArtworkProvider';
import { OnlineLyricsProvider, type OnlineLyricsQuery } from './onlineLyricsProvider';
import { BoundedPlaylistTrackCache } from './playlistTrackCache';
import {
  MAX_SURGICAL_METADB_HANDLES,
  METADB_FALLBACK_MAX_ROWS,
  METADB_GET_TRACKS_AT_CHUNK,
  PLAYLIST_TRACK_FIELDS,
  PLAYLIST_TRACK_PACKED_FORMATS,
  extractProbeHandle,
  hasExplicitPlayCountFormat,
  mapSdkTrack,
  trackMatchesHandle,
  tracksSnapshotsEqual,
  type PendingMetadbBatch,
} from './sdkTrackMapper';
import {
  hostCopyTracksToClipboard,
  hostCreateAutoplaylist,
  hostCreatePlaylistFromLibraryQuery,
  hostGetLyrics,
  hostGetUiInfo,
  hostHandleExternalDrop,
  hostHasDragFiles,
  hostOpenFilesDialog,
  hostOpenFolderDialog,
  hostOpenTemplatesFolder,
  hostPasteFromClipboard,
  hostQueryLibrary,
  hostSetUiModule,
  hostSetWebViewTemplate,
  hostShowMainMenu,
  hostShowNativeLibrarySearch,
  hostShowPreferences,
  hostShowTrackProperties,
  hostSubscribeSpectrum,
} from './webview2HostActions';
import type {
  BridgeListeners,
  PlaybackClockHandle,
  PlayerBridge,
  TrackContextMenuContext,
} from './types';

export interface WebView2BridgeOptions {
  /** Override persistent L2 artwork store (primarily for deterministic tests). */
  artworkStore?: PersistentArtworkStore;
  /** Override persistent L2 playlist track snapshot store (primarily for deterministic tests). */
  playlistStore?: PersistentPlaylistStore;
  /** Override host artwork binary fetcher (primarily for deterministic tests). */
  artworkFetcher?: ArtworkBinaryFetcher;
  /** Override blob URL allocator (primarily for deterministic tests). */
  createObjectUrl?: (blob: Blob) => string;
  /** Override blob URL revoker (primarily for deterministic tests). */
  revokeObjectUrl?: (url: string) => void;
  /** Override online HTTP fetch transport (defaults to WinHTTP `fb.http.fetch` with browser fallback). */
  onlineFetch?: typeof fetch;
}

const MAX_TRAY_TOOLTIP_LENGTH = 127;
const DEFAULT_TRAY_TOOLTIP = 'SpotiFoo Next';
const MAX_PENDING_TRACK_CHANGE_RETRIES = 3;
const MAX_HANDLED_DROP_SESSIONS = 32;

function formatTrayTooltip(playback: PlaybackState): string {
  if (playback.status === 'stopped' || !playback.currentTrack) {
    return DEFAULT_TRAY_TOOLTIP;
  }
  const artist = playback.currentTrack.artist.trim();
  const title = playback.currentTrack.title.trim();
  const raw = artist && title ? `${artist} — ${title}` : title || artist || DEFAULT_TRAY_TOOLTIP;
  if (raw.length <= MAX_TRAY_TOOLTIP_LENGTH) return raw;
  return `${raw.slice(0, MAX_TRAY_TOOLTIP_LENGTH - 1)}…`;
}

/**
 * Live adapter for NereaFantasia/foo_ui_webview2 (v2.2+ / v2.3+ / v2.4+).
 *
 * Uses paginated playlist reads, two-tier RAM + persistent IndexedDB artwork
 * caching with bounded viewport-first scheduling, and event-driven updates.
 */
export class WebView2Bridge implements PlayerBridge {
  readonly mode = 'webview2' as const;
  supportsWindowControls = false;

  private listeners: BridgeListeners | null = null;
  private disposed = false;
  private unsubscribers: (() => void)[] = [];
  private artworkPipeline: ArtworkCachePipeline;
  private playlistStore: PersistentPlaylistStore;
  private onlineLyricsProvider: OnlineLyricsProvider;
  private onlineLyricsEnabled = true;
  private activeLyricsAbort: AbortController | null = null;
  private activePlaybackClocks = new Set<PlaybackClockHandle>();
  private trayCreated = false;
  private lastTrayTooltip = '';
  private trackMetaByPath = new Map<string, OnlineArtworkMetadata>();
  private currentTrackArtUnsub: (() => void) | null = null;
  private currentTrackArtPathKey = '';
  private warmProgress: ArtworkWarmProgress = IDLE_ARTWORK_WARM_PROGRESS;
  private warmProgressListeners = new Set<(progress: ArtworkWarmProgress) => void>();
  private activeWarmRun: { promise: Promise<ActionResult>; abort: AbortController } | null = null;
  private playlistCache = new BoundedPlaylistTrackCache({ maxPlaylists: 6, maxTotalTracks: 120_000 });
  private seekFence = new SeekFence();
  private volumeFence = new VolumeFence();
  private volumeFlushPromise: Promise<void> | null = null;
  private queuedVolumeTarget: number | null = null;
  private volumeWriteGen = 0;
  private metadbRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingMetadb: PendingMetadbBatch | null = null;
  private metadbFlushing = false;
  private playlistLoadGen = 0;
  private playlistSelectGen = 0;
  private playlistListGen = 0;
  private playbackRefreshGen = 0;
  private queueRefreshGen = 0;
  private playbackHydrated = false;
  private hasPendingTrackChange = false;
  private pendingTrackChangeRetries = 0;
  private pendingTrackChangeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private trackChangeSeq = 0;
  private statusEventEpoch = 0;
  private orderEventEpoch = 0;
  private cursorFollowEventEpoch = 0;
  private playbackFollowEventEpoch = 0;
  private cursorSyncInFlight = false;
  private cursorSyncDrainPromise: Promise<void> | null = null;
  private cursorSyncPlaylistEpoch = 0;
  private lastCursorSyncSelectionOk = false;
  private lastCursorSyncPlaylistId: number | null = null;
  private pendingCursorSync: {
    playlistId: number;
    focusTrackIndex: number | null;
    selectedTrackIndices: number[];
    totalTracksCount: number;
    epoch: number;
  } | null = null;
  private pendingSelfActivations = new Set<{ playlistId: number }>();
  private removingPlaylistInFlight = false;
  private playlistStructuralQueue: Promise<unknown> = Promise.resolve();
  private queueMutationQueue: Promise<unknown> = Promise.resolve();
  private displayedPlaylistId: number | null = null;
  private displayedTracks: readonly Track[] = [];
  private displayedTracksIsPartial = false;
  private displayedTrackByPathKey: Map<string, Track> | null = null;
  private displayedTrackIndexByPathKey: Map<string, number> | null = null;
  private playlistMutationQueues = new Map<number, Promise<unknown>>();
  private pendingPlaylistMutations = new Map<
    number,
    { count: number; deferredVersions: Set<string>; sawVersionlessEvent: boolean }
  >();
  private playlistHistory: readonly string[] = [];
  private windowGeomQueue: Promise<void> = Promise.resolve();
  private supportsTrackFieldProjection = true;
  private supportsGetTracksAt = true;
  private supportsMoveTracks = true;
  private handledDropSessionIds = new Set<string>();
  private initializing = false;
  private bootUserSelectedPlaylistId: number | null = null;
  private activePlaylistId = 0;
  private playlists: PlaylistSummary[] = [];
  private queue: QueueState = { items: [], count: 0 };
  private queueContentVersion: string | undefined = undefined;
  private windowState: WindowChromeState = {
    isMaximized: false,
    isFocused: true,
    isFullscreen: false,
  };
  private playback: PlaybackState = {
    status: 'stopped',
    position: 0,
    duration: 0,
    volume: 100,
    isMuted: false,
    order: 'default',
    cursorFollowsPlayback: false,
    playbackFollowsCursor: false,
    trackChangeSeq: 0,
    playingPlaylistId: null,
    playingTrackIndex: null,
    currentTrack: null,
  };

  constructor(options: WebView2BridgeOptions = {}) {
    const onlineFetch = options.onlineFetch ?? createHostOnlineFetch();
    this.playlistStore = options.playlistStore ?? createIndexedDbPlaylistStore();
    this.onlineLyricsProvider = new OnlineLyricsProvider({ fetchImpl: onlineFetch });
    this.artworkPipeline = new ArtworkCachePipeline({
      store: options.artworkStore ?? createIndexedDbArtworkStore(),
      fetchBinary: options.artworkFetcher,
      createObjectUrl: options.createObjectUrl,
      revokeObjectUrl: options.revokeObjectUrl,
      onlineProvider: new OnlineArtworkProvider({ fetchImpl: onlineFetch }),
      resolveOnlineMetadata: (trackPath) => this.resolveOnlineMetadata(trackPath),
      resolveGroupScopeKey: (trackPath) => this.resolveGroupScopeKey(trackPath),
      resolveAlbumSiblingPaths: (trackPath) => this.resolveAlbumSiblingPaths(trackPath),
      onlineFallbackEnabled: true,
    });
  }

  private rememberTrackMetadata(track: Track): void {
    const pathKey = normalizeArtworkPathKey(track.path);
    if (!pathKey) return;
    const artist = (track.albumArtist || track.artist || '').trim();
    const album = (track.album || '').trim();
    const existing = this.trackMetaByPath.get(pathKey);
    const mbReleaseGroupId = track.mbReleaseGroupId ?? existing?.mbReleaseGroupId;
    const mbAlbumId = track.mbAlbumId ?? existing?.mbAlbumId;
    if (!album && !mbReleaseGroupId && !mbAlbumId) return;
    if (this.trackMetaByPath.size >= 8_000 && !existing) {
      const oldest = this.trackMetaByPath.keys().next().value;
      if (oldest !== undefined) this.trackMetaByPath.delete(oldest);
    }
    this.trackMetaByPath.set(pathKey, {
      artist: artist || existing?.artist || '',
      album: album || existing?.album || '',
      mbReleaseGroupId,
      mbAlbumId,
    });
  }

  private ensureDisplayedTrackMaps(): void {
    if (this.displayedTrackByPathKey && this.displayedTrackIndexByPathKey) return;
    const byTrack = new Map<string, Track>();
    const byIdx = new Map<string, number>();
    for (let i = 0; i < this.displayedTracks.length; i++) {
      const t = this.displayedTracks[i]!;
      const pk = normalizeArtworkPathKey(t.path);
      if (pk && !byTrack.has(pk)) {
        byTrack.set(pk, t);
        byIdx.set(pk, i);
      }
    }
    this.displayedTrackByPathKey = byTrack;
    this.displayedTrackIndexByPathKey = byIdx;
  }

  private locateTrackInPlaylists(
    trackPath: string,
    hintPlaylistId?: number | null,
    hintIndex?: number | null,
  ): { tracks: readonly Track[]; index: number; track: Track } | null {
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return null;

    // 1. O(1) exact hit using located (playlistId, index) hint
    if (
      typeof hintPlaylistId === 'number' &&
      typeof hintIndex === 'number' &&
      hintIndex >= 0
    ) {
      if (hintPlaylistId === this.displayedPlaylistId && hintIndex < this.displayedTracks.length) {
        const cand = this.displayedTracks[hintIndex];
        if (cand && normalizeArtworkPathKey(cand.path) === pathKey) {
          return { tracks: this.displayedTracks, index: hintIndex, track: cand };
        }
      }
      const cached = this.playlistCache.peek(hintPlaylistId);
      if (cached && hintIndex < cached.tracks.length) {
        const cand = cached.tracks[hintIndex];
        if (cand && normalizeArtworkPathKey(cand.path) === pathKey) {
          return { tracks: cached.tracks, index: hintIndex, track: cand };
        }
      }
    }

    // 2. O(1) lookup across currently displayed tracks
    if (this.displayedTracks.length > 0) {
      this.ensureDisplayedTrackMaps();
      const idx = this.displayedTrackIndexByPathKey?.get(pathKey);
      if (idx !== undefined) {
        const track = this.displayedTracks[idx];
        if (track) return { tracks: this.displayedTracks, index: idx, track };
      }
    }

    // 3. Fallback scan across cached playlists (active playlist first)
    const activeEntry = this.playlistCache.peek(this.activePlaylistId);
    if (activeEntry) {
      for (let i = 0; i < activeEntry.tracks.length; i++) {
        const t = activeEntry.tracks[i]!;
        if (normalizeArtworkPathKey(t.path) === pathKey) {
          return { tracks: activeEntry.tracks, index: i, track: t };
        }
      }
    }
    for (const entry of this.playlistCache.values()) {
      if (entry.playlistId === this.activePlaylistId) continue;
      for (let i = 0; i < entry.tracks.length; i++) {
        const t = entry.tracks[i]!;
        if (normalizeArtworkPathKey(t.path) === pathKey) {
          return { tracks: entry.tracks, index: i, track: t };
        }
      }
    }
    return null;
  }

  /**
   * Enriches a live `currentTrack` (returned by `fb.player.getCurrentTrack()` or
   * `playback:trackChanged` without packed Title Formatting fields) with the full
   * playlist metadata (`mbReleaseGroupId`, `mbAlbumId`, `catalogNumber`, `rawDisc`,
   * `discSubtitle`, etc.) so Album Header and Now Playing compute identical sibling
   * and grouping keys.
   */
  private enrichCurrentTrackFromPlaylists(
    track: Track,
    playingPlaylistId: number | null,
    playingTrackIndex: number | null,
  ): Track {
    const loc = this.locateTrackInPlaylists(track.path, playingPlaylistId, playingTrackIndex);
    if (!loc) return track;
    const ref = loc.track;
    return {
      ...track,
      albumArtist: track.albumArtist || ref.albumArtist,
      album: track.album || ref.album,
      artist: track.artist || ref.artist,
      date: track.date || ref.date,
      genre: track.genre || ref.genre,
      discNumber: track.discNumber || ref.discNumber,
      mbReleaseGroupId: track.mbReleaseGroupId ?? ref.mbReleaseGroupId,
      mbAlbumId: track.mbAlbumId ?? ref.mbAlbumId,
      label: track.label ?? ref.label,
      catalogNumber: track.catalogNumber ?? ref.catalogNumber,
      media: track.media ?? ref.media,
      releaseCountry: track.releaseCountry ?? ref.releaseCountry,
      originalDate: track.originalDate ?? ref.originalDate,
      dynamicRange: track.dynamicRange ?? ref.dynamicRange,
      replaygainAlbumGain: track.replaygainAlbumGain ?? ref.replaygainAlbumGain,
      replaygainAlbumPeak: track.replaygainAlbumPeak ?? ref.replaygainAlbumPeak,
      bitDepth: track.bitDepth ?? ref.bitDepth,
      sampleRate: track.sampleRate ?? ref.sampleRate,
      comment: track.comment ?? ref.comment,
      rawDisc: track.rawDisc ?? ref.rawDisc,
      discSubtitle: track.discSubtitle ?? ref.discSubtitle,
      rawTrack: track.rawTrack ?? ref.rawTrack,
    };
  }

  private resolveGroupScopeKey(trackPath: string): string | null {
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return null;
    const cur = this.playback.currentTrack;
    const isCur = Boolean(cur && normalizeArtworkPathKey(cur.path) === pathKey);
    const loc = this.locateTrackInPlaylists(
      trackPath,
      isCur ? this.playback.playingPlaylistId : null,
      isCur ? this.playback.playingTrackIndex : null,
    );
    const target = loc?.track ?? (isCur ? cur : null);
    if (!target) return null;
    return computeTrackGroupKey(target) || null;
  }

  private resolveAlbumSiblingPaths(trackPath: string): readonly string[] {
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return [];
    const cur = this.playback.currentTrack;
    const isCur = Boolean(cur && normalizeArtworkPathKey(cur.path) === pathKey);

    // 1. Primary lookup in the track's own located playlist
    const primary = this.locateTrackInPlaylists(
      trackPath,
      isCur ? this.playback.playingPlaylistId : null,
      isCur ? this.playback.playingTrackIndex : null,
    );
    if (primary) {
      const sibs = resolveAlbumGroupSiblingPaths(primary.tracks, primary.index, 6);
      if (sibs.length > 0) return sibs;
    }

    // 2. Cross-playlist lookup (e.g. playing a single Disc-6 track from a "Rating 4 & 5"
    //    favorites playlist while the full 6-disc album lives in the main "Default" playlist)
    const targetTrack = primary?.track ?? (isCur ? cur : null);
    const targetGroupKey = targetTrack ? computeTrackGroupKey(targetTrack) : '';
    const candidateLists: Array<readonly Track[]> = [];
    if (this.displayedTracks.length > 0 && primary?.tracks !== this.displayedTracks) {
      candidateLists.push(this.displayedTracks);
    }
    for (const entry of this.playlistCache.values()) {
      if (entry.tracks !== primary?.tracks && entry.tracks !== this.displayedTracks) {
        candidateLists.push(entry.tracks);
      }
    }

    for (const list of candidateLists) {
      // Exact track path match in another playlist
      let matchIdx = -1;
      if (list === this.displayedTracks) {
        this.ensureDisplayedTrackMaps();
        matchIdx = this.displayedTrackIndexByPathKey?.get(pathKey) ?? -1;
      } else {
        for (let i = 0; i < list.length; i++) {
          if (normalizeArtworkPathKey(list[i]!.path) === pathKey) {
            matchIdx = i;
            break;
          }
        }
      }
      if (matchIdx >= 0) {
        const sibs = resolveAlbumGroupSiblingPaths(list, matchIdx, 6);
        if (sibs.length > 0) return sibs;
      }

      // Same album group match in another playlist (even if this exact track isn't in it)
      if (targetGroupKey) {
        for (let i = 0; i < list.length; i++) {
          const t = list[i]!;
          if (computeTrackGroupKey(t) === targetGroupKey) {
            const sibs = resolveAlbumGroupSiblingPaths(list, i, 6);
            const tPk = normalizeArtworkPathKey(t.path);
            if (tPk && tPk !== pathKey) {
              return [t.path, ...sibs.filter((p) => normalizeArtworkPathKey(p) !== pathKey)].slice(0, 6);
            }
            if (sibs.length > 0) return sibs;
            break;
          }
        }
      }
    }
    return [];
  }

  private resolveOnlineMetadata(trackPath: string): OnlineArtworkMetadata | null {
    const pathKey = normalizeArtworkPathKey(trackPath);
    if (!pathKey) return null;
    const cur = this.playback.currentTrack;
    const curMatches = Boolean(cur && normalizeArtworkPathKey(cur.path) === pathKey);
    const cached = this.trackMetaByPath.get(pathKey);

    // Ensure playlist metadata (which carries packed MBIDs) is consulted even when
    // `curMatches` is true, so un-projected `getCurrentTrack()` responses never shadow MBIDs.
    let playlistHit: Track | undefined;
    if (!cached?.mbReleaseGroupId || !cached?.mbAlbumId) {
      const loc = this.locateTrackInPlaylists(
        trackPath,
        curMatches ? this.playback.playingPlaylistId : null,
        curMatches ? this.playback.playingTrackIndex : null,
      );
      if (loc) {
        playlistHit = loc.track;
        this.rememberTrackMetadata(playlistHit);
      }
    }

    const latestCached = this.trackMetaByPath.get(pathKey) ?? cached;
    if (curMatches && cur) {
      return {
        artist: (cur.albumArtist || cur.artist || latestCached?.artist || '').trim(),
        album: (cur.album || latestCached?.album || '').trim(),
        mbReleaseGroupId: cur.mbReleaseGroupId ?? latestCached?.mbReleaseGroupId,
        mbAlbumId: cur.mbAlbumId ?? latestCached?.mbAlbumId,
      };
    }
    if (latestCached) return latestCached;
    if (playlistHit) {
      return {
        artist: (playlistHit.albumArtist || playlistHit.artist || '').trim(),
        album: (playlistHit.album || '').trim(),
        mbReleaseGroupId: playlistHit.mbReleaseGroupId,
        mbAlbumId: playlistHit.mbAlbumId,
      };
    }
    return null;
  }

  async init(listeners: BridgeListeners) {
    this.disposed = false;
    this.initializing = true;
    this.bootUserSelectedPlaylistId = null;
    this.playbackHydrated = false;
    this.listeners = listeners;
    const initStart = performance.now();

    try {
    // Warm up IndexedDB in Chromium's background thread while Wave 1 IPC runs
    this.playlistStore.warmup();

    let hostActiveResolved = false;
    let optimisticSnap: StoredPlaylistSnapshot | null = null;
    let optimisticEmitted = false;

    // Optimistic L2 Boot (parallel with Wave 1 IPC):
    // foobar2000's first `fb.playlist.*` IPC can block ~300 ms during cold playlist init.
    // Reading the last persisted snapshot from IndexedDB (~25 ms, zero host IPC) lets us
    // paint the full playlist + sidebar immediately and reconcile against SoR once ready.
    const optimisticBootPromise = (async () => {
      if (!this.playlistStore.isPersistent) return null;
      const optStart = performance.now();
      try {
        const snap = await this.playlistStore.getLatest();
        startupPerf.recordPhase('l2Optimistic', optStart, performance.now(), {
          status: snap ? 'hit' : 'miss',
          tracks: snap?.total ?? 0,
          playlists: snap?.playlists?.length ?? 0,
        });
        if (!snap || this.disposed || hostActiveResolved || this.bootUserSelectedPlaylistId !== null) {
          return snap;
        }
        optimisticSnap = snap;
        if (snap.playlists && snap.playlists.length > 0 && this.playlists.length === 0) {
          this.playlists = [...snap.playlists];
          this.listeners?.onPlaylistsChange([...this.playlists]);
        }
        const optPlId = typeof snap.playlistId === 'number' ? snap.playlistId : this.activePlaylistId;
        this.activePlaylistId = optPlId;
        this.emitActivePlaylistTracks(optPlId, [...snap.tracks], {
          isPartial: false,
          totalTracks: snap.total,
          playlistGuid: snap.playlistGuid,
        });
        optimisticEmitted = true;
        return snap;
      } catch {
        startupPerf.recordPhase('l2Optimistic', optStart, performance.now(), {
          status: 'error',
        });
        return null;
      }
    })();

    // Wave 1 (parallel): window chrome, reserved host shortcuts, playback state, and active playlist index.
    // Deliberately avoids blocking active-playlist tracks behind `fb.playlist.getAll()`.
    const reservedKeysPromise = (async () => {
      const keyboardApi = (fb as { keyboard?: { setReservedKeys?: (keys: string[]) => Promise<{ success?: boolean; error?: string }> } }).keyboard;
      if (typeof keyboardApi?.setReservedKeys !== 'function') return;
      const keys = getHostReservedKeys();
      try {
        const res = await keyboardApi.setReservedKeys(keys);
        if (res && res.success === false) {
          // Defensive fallback: if a host build rejects any punctuation key with INVALID_PARAMS,
          // reserve the core alphanumeric/function keys so F1-F11, Ctrl+F, etc. still stay with the page.
          const coreKeys = keys.filter((k) => /^(?:(?:Ctrl|Alt|Shift)\+)*(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Tab|Enter|Space|Up|Down|Left|Right)$/i.test(k));
          await keyboardApi.setReservedKeys(coreKeys).catch(() => {});
        }
      } catch {
        // Pre-v2.2.0 host or unsupported API — non-fatal
      }
    })();

    const uiMetaPromise = (async () => {
      const uiMetaStart = performance.now();
      try {
        const [modeRes, winRes] = await Promise.all([fb.ui.getMode(), fb.ui.getState()]);
        if (this.disposed) return;
        if (modeRes.success && 'mode' in modeRes) {
          this.supportsWindowControls = modeRes.mode === 'standalone';
        }
        if (winRes.success && 'maximized' in winRes) {
          this.windowState = {
            isMaximized: Boolean(winRes.maximized),
            isFocused: Boolean(winRes.focused),
            isFullscreen: Boolean(winRes.fullscreen),
          };
        }
        if (this.supportsWindowControls && !this.disposed) {
          const trayApi = (
            fb as unknown as {
              tray?: {
                create?: (opts?: { tooltip?: string }) => Promise<{ success?: boolean }>;
                destroy?: () => Promise<unknown>;
              };
            }
          ).tray;
          if (typeof trayApi?.create === 'function') {
            const initialTooltip = formatTrayTooltip(this.playback);
            const trayRes = await trayApi.create({ tooltip: initialTooltip }).catch(() => null);
            if (trayRes?.success) {
              if (this.disposed) {
                // Bridge was disposed while tray creation was in flight — destroy immediately so no native icon leaks.
                if (typeof trayApi.destroy === 'function') {
                  void trayApi.destroy().catch(() => {});
                }
              } else {
                this.trayCreated = true;
                this.lastTrayTooltip = initialTooltip;
                this.syncTrayTooltip();
              }
            }
          }
        }
      } catch {
        this.supportsWindowControls = false;
      }
      startupPerf.recordPhase('uiMeta', uiMetaStart);
    })();

    // Boot IPC can reject (channel exception/timeout on a cold host start). Each wave
    // degrades to its current state so init still resolves and events get wired.
    const playbackPromise = (async () => {
      const pbStart = performance.now();
      try {
        await this.refreshPlayback();
        startupPerf.recordPhase('playback', pbStart);
      } catch {
        startupPerf.recordPhase('playback', pbStart, performance.now(), { status: 'error' });
      }
    })();

    const activeIdxPromise = (async () => {
      const actStart = performance.now();
      let idx = 0;
      try {
        const activeRes = await fb.playlist.getActive();
        if (activeRes.success && 'index' in activeRes && typeof activeRes.index === 'number') {
          idx = Math.max(0, activeRes.index);
        }
      } catch {
        // Fallback to playlist 0
      }
      startupPerf.recordPhase('activeIdx', actStart, performance.now(), { idx });
      return idx;
    })();

    // Launch sidebar playlist list + queue IPC in parallel with Wave 1 (never blocking
    // active-playlist track hydration, while eliminating a redundant second `getActive()`
    // RPC and removing serial sidebar latency after `activeIdx`).
    const plStart = performance.now();
    const playlistsRawPromise = Promise.all([
      fb.playlist.getAll().catch(() => null),
      fb.playlist.getPlaying().catch(() => null),
    ]);

    const queuePromise = (async () => {
      const qStart = performance.now();
      await this.refreshQueue();
      startupPerf.recordPhase('queue', qStart, performance.now(), {
        count: this.queue.count,
      });
    })();

    // Start authoritative active playlist validation as soon as host reports active index.
    // Honor any explicit user playlist switch that happened while optimistic L2 was on screen.
    const activeIdx = await activeIdxPromise;
    hostActiveResolved = true;
    const userSelectedDuringBoot = this.bootUserSelectedPlaylistId;
    const targetActiveIdx = userSelectedDuringBoot !== null ? userSelectedDuringBoot : activeIdx;
    this.activePlaylistId = targetActiveIdx;
    const resolvedOptSnap = (await optimisticBootPromise) ?? optimisticSnap;

    const sidebarPromise = Promise.all([
      (async () => {
        try {
          const [allRes, playingRes] = await playlistsRawPromise;
          if (this.disposed || this.bootUserSelectedPlaylistId !== null) {
            startupPerf.recordPhase('playlists', plStart, performance.now(), {
              count: this.playlists.length,
              skipped: 'user-selected',
            });
            return;
          }
          this.applyPlaylistsSnapshot(allRes, playingRes, this.activePlaylistId);
          startupPerf.recordPhase('playlists', plStart, performance.now(), {
            count: this.playlists.length,
          });
        } catch {
          startupPerf.recordPhase('playlists', plStart, performance.now(), { status: 'error' });
        }
      })(),
      queuePromise,
    ]).then(() => undefined);

    let pendingReconcile: {
      playlistId: number;
      gen: number;
      playlistGuid: string;
      expectedVersion: string;
      baseline: readonly Track[];
    } | null = null;

    const alreadyEmittedOptimistic =
      optimisticEmitted &&
      userSelectedDuringBoot === null &&
      resolvedOptSnap !== null &&
      (resolvedOptSnap.playlistId ?? 0) === targetActiveIdx;
    let tracks: Track[];
    try {
      tracks = await this.syncActivePlaylistTracks(this.activePlaylistId, {
        allowCacheHit: true,
        allowPersistentCache: true,
        optimisticSnapshot: resolvedOptSnap,
        alreadyEmittedOptimistic,
        onNeedsBackgroundReconcile: (req) => {
          pendingReconcile = req;
        },
      });
    } catch {
      // Keep the optimistic L2 paint if it belongs to this playlist; otherwise start empty.
      tracks = alreadyEmittedOptimistic && resolvedOptSnap ? [...resolvedOptSnap.tracks] : [];
    }

    await Promise.all([reservedKeysPromise, uiMetaPromise, playbackPromise, sidebarPromise]);
    if (this.disposed) {
      return {
        playback: { ...this.playback },
        playlists: [...this.playlists],
        activePlaylistId: this.activePlaylistId,
        tracks: [],
        queue: { items: [...this.queue.items], count: this.queue.count },
        windowState: { ...this.windowState },
      };
    }
    this.wireEvents();

    // Refresh persisted boot metadata (playlistId + sidebar summaries) alongside active snapshot
    if (this.playlistStore.isPersistent) {
      const cached = this.playlistCache.get(this.activePlaylistId);
      if (cached && cached.playlistGuid && cached.contentVersion && cached.tracks.length > 0) {
        void this.playlistStore.put({
          playlistGuid: cached.playlistGuid,
          playlistId: this.activePlaylistId,
          contentVersion: cached.contentVersion,
          total: cached.tracks.length,
          tracks: cached.tracks,
          playlists: this.playlists.length > 0 ? [...this.playlists] : undefined,
          savedAtMs: Date.now(),
        });
      }
    }

    startupPerf.recordPhase('bridgeInit', initStart, performance.now(), {
      playlists: this.playlists.length,
      tracks: tracks.length,
    });

    // If L2 served a cross-restart snapshot (ephemeral contentVersion changed on host restart
    // while 3-point SoR spot-check matched), reconcile silently in the background without
    // blocking bridgeReady or UI interaction.
    if (pendingReconcile) {
      const req = pendingReconcile;
      void this.reconcilePlaylistInBackground(req);
    }

    const finalTracks =
      this.bootUserSelectedPlaylistId !== null
        ? (this.playlistCache.get(this.activePlaylistId)?.tracks ?? tracks)
        : tracks;

    return {
      playback: { ...this.playback },
      playlists: [...this.playlists],
      activePlaylistId: this.activePlaylistId,
      tracks: finalTracks,
      queue: { items: [...this.queue.items], count: this.queue.count },
      windowState: { ...this.windowState },
    };
    } finally {
      this.initializing = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.playbackHydrated = false;
    this.playlistLoadGen += 1;
    this.playlistSelectGen += 1;
    this.playlistListGen += 1;
    this.playbackRefreshGen += 1;
    this.queueRefreshGen += 1;
    this.cursorSyncPlaylistEpoch += 1;
    this.pendingCursorSync = null;
    this.lastCursorSyncSelectionOk = false;
    this.lastCursorSyncPlaylistId = null;
    this.pendingSelfActivations.clear();
    this.hasPendingTrackChange = false;
    this.pendingTrackChangeRetries = 0;
    if (this.pendingTrackChangeRetryTimer !== null) {
      clearTimeout(this.pendingTrackChangeRetryTimer);
      this.pendingTrackChangeRetryTimer = null;
    }
    if (this.metadbRefreshTimer !== null) {
      clearTimeout(this.metadbRefreshTimer);
      this.metadbRefreshTimer = null;
    }
    this.pendingMetadb = null;
    this.metadbFlushing = false;
    this.displayedPlaylistId = null;
    this.displayedTracks = [];
    this.displayedTracksIsPartial = false;
    this.displayedTrackByPathKey = null;
    this.displayedTrackIndexByPathKey = null;
    this.playlistMutationQueues.clear();
    this.pendingPlaylistMutations.clear();
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
        // Ignore teardown errors
      }
    }
    this.unsubscribers = [];
    this.seekFence.reset(0, 0);
    this.volumeWriteGen += 1;
    this.queuedVolumeTarget = null;
    this.volumeFence.clear();
    if (this.currentTrackArtUnsub) {
      this.currentTrackArtUnsub();
      this.currentTrackArtUnsub = null;
    }
    this.currentTrackArtPathKey = '';
    if (this.trayCreated) {
      this.trayCreated = false;
      this.lastTrayTooltip = '';
      const trayApi = (
        fb as unknown as { tray?: { destroy?: () => Promise<unknown> } }
      ).tray;
      if (typeof trayApi?.destroy === 'function') {
        void trayApi.destroy().catch(() => {});
      }
    }
    this.cancelArtworkWarm();
    this.warmProgressListeners.clear();
    this.artworkPipeline.dispose();
    this.playlistStore.close();
    this.activeLyricsAbort?.abort();
    this.activeLyricsAbort = null;
    for (const clock of [...this.activePlaybackClocks]) {
      try {
        clock.dispose();
      } catch {
        // Ignore teardown errors
      }
    }
    this.activePlaybackClocks.clear();
    this.onlineLyricsProvider.dispose();
    this.trackMetaByPath.clear();
    this.playlistCache.invalidateAll();
    this.listeners = null;
  }

  async playPause(): Promise<void> {
    await fb.player.toggle();
  }

  async stop(): Promise<void> {
    await fb.player.stop();
  }

  async next(): Promise<void> {
    await fb.player.next();
  }

  async prev(): Promise<void> {
    await fb.player.prev();
  }

  async seek(seconds: number): Promise<void> {
    const duration = this.playback.duration;
    const clamped = clampPlaybackPosition(seconds, duration);
    const { epoch, position } = this.seekFence.beginSeek(clamped, duration, performance.now());

    // Read-your-own-writes: emit optimistic seek target synchronously before IPC awaits
    this.playback = { ...this.playback, position };
    this.listeners?.onPlaybackChange({ ...this.playback });

    try {
      const res = await fb.player.seek(clamped);
      if (res.success) {
        const actual =
          typeof res.actualPosition === 'number' && Number.isFinite(res.actualPosition)
            ? res.actualPosition
            : clamped;
        const resolved = this.seekFence.onSeekRpcResult(epoch, true, actual, this.playback.duration);
        if (resolved !== null && resolved !== this.playback.position) {
          this.playback = { ...this.playback, position: resolved };
          this.listeners?.onPlaybackChange({ ...this.playback });
        }
      } else {
        const fallback = this.seekFence.onSeekRpcResult(epoch, false, clamped, this.playback.duration);
        if (fallback !== null) {
          this.playback = { ...this.playback, position: fallback };
          this.listeners?.onPlaybackChange({ ...this.playback });
        }
      }
    } catch {
      const fallback = this.seekFence.onSeekRpcResult(epoch, false, clamped, this.playback.duration);
      if (fallback !== null) {
        this.playback = { ...this.playback, position: fallback };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }
    }
  }

  async setVolume(volume: number): Promise<void> {
    const target = clampVolume(volume);
    const optimistic = this.volumeFence.beginSet(target, performance.now());
    if (
      optimistic.volume !== this.playback.volume ||
      optimistic.isMuted !== this.playback.isMuted
    ) {
      this.playback = {
        ...this.playback,
        volume: optimistic.volume,
        isMuted: optimistic.isMuted,
      };
      this.listeners?.onPlaybackChange({ ...this.playback });
    }

    this.queuedVolumeTarget = target;
    if (!this.volumeFlushPromise) {
      this.volumeFlushPromise = this.flushQueuedVolume().finally(() => {
        this.volumeFlushPromise = null;
      });
    }
    await this.volumeFlushPromise;
  }

  private async flushQueuedVolume(): Promise<void> {
    while (!this.disposed && this.queuedVolumeTarget !== null) {
      const next = this.queuedVolumeTarget;
      this.queuedVolumeTarget = null;
      const gen = this.volumeWriteGen;
      let ok = true;
      try {
        const res = await fb.player.setVolume(next);
        if (res && typeof res === 'object' && 'success' in res && res.success === false) {
          ok = false;
        }
      } catch {
        ok = false;
      }
      if (this.disposed) {
        return;
      }
      if (gen !== this.volumeWriteGen) {
        // A toggleMute() superseded this in-flight write: skip stale rollback,
        // but keep draining if a newer queuedVolumeTarget arrived afterwards.
        continue;
      }
      const stillQueued = this.queuedVolumeTarget !== null;
      const rollback = this.volumeFence.onRpcFinished(ok, performance.now(), stillQueued);
      if (rollback && !stillQueued) {
        this.playback = {
          ...this.playback,
          volume: rollback.volume,
          isMuted: rollback.isMuted,
        };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }
    }
  }

  async toggleMute(): Promise<void> {
    this.volumeWriteGen += 1;
    this.queuedVolumeTarget = null;
    this.volumeFence.clear();
    await fb.player.toggleMute();
  }

  async cycleOrder(direction: 1 | -1 = 1): Promise<void> {
    await this.setOrder(stepPlaybackOrder(this.playback.order, direction));
  }

  async setOrder(order: PlaybackOrder): Promise<void> {
    this.orderEventEpoch += 1;
    await fb.player.setOrder(ORDER_TO_FB2K_INDEX[order]);
    if (this.disposed) return;
    this.playback = { ...this.playback, order };
    this.listeners?.onPlaybackChange({ ...this.playback });
  }

  async setCursorFollowsPlayback(enabled: boolean): Promise<void> {
    const next = Boolean(enabled);
    try {
      const cfg = (
        fb as unknown as {
          config?: {
            setCursorFollowPlayback?: (val: boolean) => Promise<{ success?: boolean }>;
          };
        }
      ).config;
      if (typeof cfg?.setCursorFollowPlayback !== 'function') return;
      const res = await cfg.setCursorFollowPlayback(next);
      if (res && res.success !== false) {
        this.cursorFollowEventEpoch += 1;
        this.playback = { ...this.playback, cursorFollowsPlayback: next };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }
    } catch {
      // Ignore if host config API is unavailable
    }
  }

  async setPlaybackFollowsCursor(enabled: boolean): Promise<void> {
    const next = Boolean(enabled);
    try {
      const cfg = (
        fb as unknown as {
          config?: {
            setPlaybackFollowCursor?: (val: boolean) => Promise<{ success?: boolean }>;
          };
        }
      ).config;
      if (typeof cfg?.setPlaybackFollowCursor !== 'function') return;
      const res = await cfg.setPlaybackFollowCursor(next);
      if (res && res.success !== false) {
        this.playbackFollowEventEpoch += 1;
        this.playback = { ...this.playback, playbackFollowsCursor: next };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }
    } catch {
      // Ignore if host config API is unavailable
    }
  }

  async syncPlaylistCursor(
    playlistId: number,
    focusTrackIndex: number | null,
    selectedTrackIndices: number[],
    totalTracksCount = 0,
  ): Promise<void> {
    if (this.disposed || !Number.isInteger(playlistId) || playlistId < 0) return;
    const normalizedFocus =
      focusTrackIndex !== null && Number.isInteger(focusTrackIndex) && focusTrackIndex >= 0
        ? focusTrackIndex
        : null;
    const cleanSelection = Array.from(
      new Set(selectedTrackIndices.filter((i) => Number.isInteger(i) && i >= 0)),
    ).sort((a, b) => a - b);

    this.pendingCursorSync = {
      playlistId,
      focusTrackIndex: normalizedFocus,
      selectedTrackIndices: cleanSelection,
      totalTracksCount: Math.max(0, Math.floor(totalTracksCount)),
      epoch: this.cursorSyncPlaylistEpoch,
    };

    if (!this.cursorSyncDrainPromise) {
      this.cursorSyncDrainPromise = this.drainPendingCursorSync().finally(() => {
        this.cursorSyncDrainPromise = null;
      });
    }
    await this.cursorSyncDrainPromise;
  }

  private async drainPendingCursorSync(): Promise<void> {
    if (this.cursorSyncInFlight) return;
    this.cursorSyncInFlight = true;
    const isOk = (res: unknown): boolean =>
      !res ||
      typeof res !== 'object' ||
      !('success' in res) ||
      (res as { success?: unknown }).success !== false;
    try {
      while (!this.disposed && this.pendingCursorSync !== null) {
        const job = this.pendingCursorSync;
        this.pendingCursorSync = null;
        if (job.epoch !== this.cursorSyncPlaylistEpoch) continue;

        const plApi = fb.playlist as unknown as {
          setFocused?: (pl: number, index: number) => Promise<unknown>;
          focusTrack?: (pl: number, index: number) => Promise<unknown>;
          setSelection?: (pl: number, indices: number[], clearOthers?: boolean) => Promise<unknown>;
          selectAll?: (pl: number) => Promise<unknown>;
          deselectAll?: (pl: number) => Promise<unknown>;
        };

        // Push focused track FIRST so foobar2000's "Playback follows cursor" sees the
        // user's cursor immediately with lowest latency (even moments before track EOF).
        const focusArg = job.focusTrackIndex ?? -1;
        try {
          if (typeof plApi.setFocused === 'function') {
            await plApi.setFocused(job.playlistId, focusArg);
          } else if (typeof plApi.focusTrack === 'function') {
            await plApi.focusTrack(job.playlistId, focusArg);
          }
        } catch {
          // Ignore transient host focus sync errors
        }

        if (this.disposed || job.epoch !== this.cursorSyncPlaylistEpoch) {
          this.lastCursorSyncSelectionOk = false;
          continue;
        }

        // Sync playlist selection with O(1) fast paths for empty and full-playlist selections.
        // Never use host `selectAll` while a progressive load is still partial or when the
        // caller's totalTracksCount is smaller than the host playlist's known trackCount.
        const knownHostCount =
          this.playlists.find((p) => p.id === job.playlistId)?.trackCount ?? 0;
        const canUseSelectAllFastPath =
          job.totalTracksCount > 0 &&
          job.selectedTrackIndices.length >= job.totalTracksCount &&
          !(job.playlistId === this.displayedPlaylistId && this.displayedTracksIsPartial) &&
          (knownHostCount <= 0 || job.selectedTrackIndices.length >= knownHostCount);

        let selectionOk = false;
        try {
          if (job.selectedTrackIndices.length === 0) {
            if (typeof plApi.deselectAll === 'function') {
              selectionOk = isOk(await plApi.deselectAll(job.playlistId));
            } else if (typeof plApi.setSelection === 'function') {
              selectionOk = isOk(await plApi.setSelection(job.playlistId, [], true));
            }
          } else if (canUseSelectAllFastPath && typeof plApi.selectAll === 'function') {
            selectionOk = isOk(await plApi.selectAll(job.playlistId));
          } else if (typeof plApi.setSelection === 'function') {
            selectionOk = isOk(await plApi.setSelection(job.playlistId, job.selectedTrackIndices, true));
          }
        } catch {
          selectionOk = false;
        }
        if (!this.disposed && job.epoch === this.cursorSyncPlaylistEpoch) {
          this.lastCursorSyncSelectionOk = selectionOk;
          this.lastCursorSyncPlaylistId = job.playlistId;
        }
      }
    } finally {
      this.cursorSyncInFlight = false;
    }
  }

  private invalidateCursorSyncEpoch(): void {
    this.cursorSyncPlaylistEpoch += 1;
    this.pendingCursorSync = null;
    this.lastCursorSyncSelectionOk = false;
    this.lastCursorSyncPlaylistId = null;
  }

  private beginSelfActivation(playlistId: number): { playlistId: number } {
    const token = { playlistId };
    this.pendingSelfActivations.add(token);
    return token;
  }

  private endSelfActivation(token: { playlistId: number }): void {
    this.pendingSelfActivations.delete(token);
  }

  private consumeSelfActivation(playlistId: number): boolean {
    for (const token of this.pendingSelfActivations) {
      if (token.playlistId === playlistId) {
        this.pendingSelfActivations.delete(token);
        return true;
      }
    }
    return false;
  }

  private runSerializedQueueMutation<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queueMutationQueue.then(work, work);
    this.queueMutationQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private runSerializedPlaylistStructuralOp<T>(work: () => Promise<T>): Promise<T> {
    const next = this.playlistStructuralQueue.then(work, work);
    this.playlistStructuralQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async selectPlaylist(playlistId: number): Promise<Track[]> {
    const selectGen = ++this.playlistSelectGen;
    if (this.initializing) {
      this.bootUserSelectedPlaylistId = playlistId;
    }
    this.invalidateCursorSyncEpoch();
    this.activePlaylistId = playlistId;
    const cached = this.playlistCache.get(playlistId);
    if (cached) {
      // Optimistically show verified cached snapshot immediately; background SoR
      // probe below confirms `(playlistGuid, contentVersion, total)` in <1 ms.
      this.emitActivePlaylistTracks(playlistId, cached.tracks, {
        isPartial: false,
        totalTracks: cached.tracks.length,
        ...(cached.playlistGuid ? { playlistGuid: cached.playlistGuid } : {}),
      });
    }
    const actToken = this.beginSelfActivation(playlistId);
    try {
      await fb.playlist.setActive(playlistId);
    } finally {
      this.endSelfActivation(actToken);
    }
    if (this.disposed || selectGen !== this.playlistSelectGen) {
      return this.playlistCache.get(this.activePlaylistId)?.tracks ?? [];
    }
    await this.refreshPlaylists();
    if (this.disposed || selectGen !== this.playlistSelectGen) {
      return this.playlistCache.get(this.activePlaylistId)?.tracks ?? [];
    }
    return this.syncActivePlaylistTracks(playlistId, {
      allowCacheHit: true,
      alreadyEmittedCache: Boolean(cached),
    });
  }

  async playTrack(playlistId: number, trackIndex: number): Promise<void> {
    await fb.playlist.playTrack(playlistId, trackIndex);
  }

  async setTrackRating(track: Track, rating: number): Promise<void> {
    const clamped = clampRating(rating);
    // Write RATING tag via handle (preserving `|subsong:N` for CUE tracks).
    try {
      await fb.metadata.write(track.id || track.path, { RATING: clamped > 0 ? String(clamped) : '' });
    } catch {
      // Non-writable stream or read-only file: leave unchanged
    }
  }

  async addToQueue(playlistId: number, trackIndices: number[]): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const clean = trackIndices.filter((i) => Number.isInteger(i) && i >= 0);
    if (clean.length === 0) {
      return { ok: false, count: 0, message: tr.t('bridge.noTracksSelected') };
    }
    return this.runSerializedQueueMutation(async () => {
      try {
        const res = await fb.queue.add({ playlist: playlistId, tracks: clean });
        if (!res.success) {
          return {
            ok: false,
            count: 0,
            message: tr.t('bridge.queueFailed', { error: res.error || res.code }),
          };
        }
        await this.refreshQueue();
        return {
          ok: true,
          count: res.addedCount,
          message: tr.plural(res.addedCount, 'bridge.queueAddedOne', 'bridge.queueAddedOther', {
            total: tr.formatNumber(res.queueCount),
          }),
        };
      } catch (err) {
        return {
          ok: false,
          count: 0,
          message: tr.t('bridge.queueError', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  async removeFromQueue(queueIndex: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    if (!Number.isInteger(queueIndex) || queueIndex < 0) {
      return { ok: false, count: 0, message: tr.t('bridge.queueInvalidPos') };
    }
    return this.runSerializedQueueMutation(async () => {
      try {
        const res = await fb.queue.remove(queueIndex, this.queueContentVersion);
        if (!res.success) {
          await this.refreshQueue();
          return {
            ok: false,
            count: 0,
            message:
              res.code === 'STALE_TARGET'
                ? tr.t('bridge.queueStale')
                : tr.t('bridge.queueRemoveFailed', { error: res.error || res.code }),
          };
        }
        // Keep queueContentVersion coupled atomically to queue.items: refreshQueue() updates both together.
        await this.refreshQueue();
        return { ok: true, count: 1, message: tr.t('bridge.queueRemoved') };
      } catch (err) {
        return {
          ok: false,
          count: 0,
          message: tr.t('bridge.queueError', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  async moveQueueItem(fromIndex: number, toIndex: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const order = computeQueueMoveOrder(this.queue.items.length, fromIndex, toIndex);
    if (!order) {
      return { ok: false, message: tr.t('bridge.queueInvalidPos') };
    }
    return this.runSerializedQueueMutation(async () => {
      const liveOrder = computeQueueMoveOrder(this.queue.items.length, fromIndex, toIndex);
      if (!liveOrder) {
        return { ok: false, message: tr.t('bridge.queueInvalidPos') };
      }
      try {
        const res =
          toIndex === 0 && fromIndex > 0 && typeof fb.queue.moveToTop === 'function'
            ? await fb.queue.moveToTop(fromIndex, this.queueContentVersion)
            : await fb.queue.setContents(
                liveOrder.map((queueIndex) => ({ queueIndex })),
                this.queueContentVersion,
              );
        if (!res.success) {
          await this.refreshQueue();
          return {
            ok: false,
            message:
              res.code === 'STALE_TARGET'
                ? tr.t('bridge.queueStale')
                : tr.t('bridge.queueReorderFailed', { error: res.error || res.code }),
          };
        }
        // Keep queueContentVersion coupled atomically to queue.items: refreshQueue() updates both together.
        await this.refreshQueue();
        return { ok: true, message: '' };
      } catch (err) {
        return {
          ok: false,
          message: tr.t('bridge.queueError', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  async clearQueue(): Promise<ActionResult> {
    const tr = getActiveTranslator();
    return this.runSerializedQueueMutation(async () => {
      try {
        const res = await fb.queue.clear();
        if (!res.success) {
          return {
            ok: false,
            message: tr.t('bridge.queueClearFailed', { error: res.error || res.code }),
          };
        }
        await this.refreshQueue();
        return { ok: true, message: tr.t('bridge.queueCleared') };
      } catch (err) {
        return {
          ok: false,
          message: tr.t('bridge.queueError', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  private emitActivePlaylistTracks(
    playlistId: number,
    tracks: Track[],
    meta?: { isPartial?: boolean; totalTracks?: number; playlistGuid?: string },
  ): void {
    this.displayedPlaylistId = playlistId;
    this.displayedTracks = tracks;
    this.displayedTracksIsPartial = meta?.isPartial === true;
    this.displayedTrackByPathKey = null;
    this.displayedTrackIndexByPathKey = null;
    this.listeners?.onActivePlaylistTracksChange(playlistId, tracks, meta);

    // Cold-boot / playlist-switch reconciliation: enrich `currentTrack` with newly
    // available packed playlist metadata (MBIDs, catalogNumber, rawDisc) and reconcile
    // cross-surface multi-disc artwork in both directions (NP <-> Album Header).
    if (!this.disposed && tracks.length > 0) {
      const cur = this.playback.currentTrack;
      if (cur) {
        const enriched = this.enrichCurrentTrackFromPlaylists(
          cur,
          this.playback.playingPlaylistId,
          this.playback.playingTrackIndex,
        );
        if (
          enriched.mbReleaseGroupId !== cur.mbReleaseGroupId ||
          enriched.mbAlbumId !== cur.mbAlbumId ||
          enriched.catalogNumber !== cur.catalogNumber ||
          enriched.albumArtist !== cur.albumArtist
        ) {
          this.playback = { ...this.playback, currentTrack: enriched };
          this.rememberTrackMetadata(enriched);
        }
      }
      this.artworkPipeline.reconcileAfterPlaylistHydration(
        this.playback.currentTrack?.path ?? null,
        ARTWORK_LARGE_BUCKET,
      );
    }
  }

  private runSerializedPlaylistMutation<T>(
    playlistId: number,
    work: () => Promise<T>,
  ): Promise<T> {
    const prev = this.playlistMutationQueues.get(playlistId) ?? Promise.resolve();
    const next = prev.then(work, work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.playlistMutationQueues.set(playlistId, settled);
    void settled.then(() => {
      if (this.playlistMutationQueues.get(playlistId) === settled) {
        this.playlistMutationQueues.delete(playlistId);
      }
    });
    return next;
  }

  private beginSelfPlaylistMutation(playlistId: number): void {
    const existing = this.pendingPlaylistMutations.get(playlistId);
    if (existing) {
      existing.count += 1;
    } else {
      this.pendingPlaylistMutations.set(playlistId, {
        count: 1,
        deferredVersions: new Set<string>(),
        sawVersionlessEvent: false,
      });
    }
  }

  private endSelfPlaylistMutation(playlistId: number): {
    deferredVersions: Set<string>;
    sawVersionlessEvent: boolean;
  } {
    const state = this.pendingPlaylistMutations.get(playlistId);
    if (!state) {
      return { deferredVersions: new Set<string>(), sawVersionlessEvent: false };
    }
    state.count -= 1;
    if (state.count > 0) {
      return { deferredVersions: new Set<string>(), sawVersionlessEvent: false };
    }
    this.pendingPlaylistMutations.delete(playlistId);
    return {
      deferredVersions: state.deferredVersions,
      sawVersionlessEvent: state.sawVersionlessEvent,
    };
  }

  private hasUnexpectedDeferredEvent(
    drained: { deferredVersions: Set<string>; sawVersionlessEvent: boolean },
    appliedVersion?: string | null,
  ): boolean {
    if (drained.sawVersionlessEvent) return true;
    for (const ver of drained.deferredVersions) {
      if (!appliedVersion || ver !== appliedVersion) return true;
    }
    return false;
  }

  private async reconcileDeferredPlaylistEvents(
    playlistId: number,
    drained: { deferredVersions: Set<string>; sawVersionlessEvent: boolean },
    appliedVersion?: string | null,
    options: { refreshPlaylists?: boolean } = {},
  ): Promise<boolean> {
    if (this.disposed || !this.hasUnexpectedDeferredEvent(drained, appliedVersion)) {
      return false;
    }
    this.playlistCache.invalidatePlaylist(playlistId);
    if (options.refreshPlaylists) {
      await this.refreshPlaylists();
    }
    if (!this.disposed && playlistId === this.activePlaylistId) {
      await this.syncActivePlaylistTracks(playlistId, {
        preserveCurrentUntilComplete: true,
      });
    }
    if (!this.disposed) {
      await this.refreshPlayback();
    }
    return true;
  }

  async reorderTracks(playlistId: number, order: number[]): Promise<ActionResult> {
    const tr = getActiveTranslator();
    if (!isValidPermutation(order, order.length) || order.length === 0) {
      return { ok: false, message: tr.t('bridge.reorderInvalid') };
    }
    return this.runSerializedPlaylistMutation(playlistId, async () => {
      const cached = this.playlistCache.peek(playlistId);
      const expectedVersion = cached?.contentVersion ?? undefined;
      const expectedEpoch = cached?.epoch;
      const blockMove = extractContiguousBlockMove(order);

      this.beginSelfPlaylistMutation(playlistId);
      let drained: { deferredVersions: Set<string>; sawVersionlessEvent: boolean } | null = null;
      const finishSelfMutation = () => {
        if (!drained) {
          drained = this.endSelfPlaylistMutation(playlistId);
        }
        return drained;
      };
      try {
        let res:
          | { success: true; contentVersion?: string }
          | { success: false; error?: string; code?: string };

        if (
          blockMove &&
          this.supportsMoveTracks &&
          typeof fb.playlist.moveTracks === 'function'
        ) {
          const moveRes = await fb.playlist.moveTracks(
            playlistId,
            blockMove.indices,
            blockMove.delta,
            expectedVersion,
          );
          if (!moveRes.success && moveRes.code === 'NOT_SUPPORTED') {
            this.supportsMoveTracks = false;
            res = await fb.playlist.reorder(playlistId, order, expectedVersion);
          } else {
            res = moveRes;
          }
        } else {
          res = await fb.playlist.reorder(playlistId, order, expectedVersion);
        }

        const drainedEvents = finishSelfMutation();

        if (!res.success) {
          if (res.code === 'STALE_TARGET') {
            this.playlistCache.invalidatePlaylist(playlistId);
            if (playlistId === this.activePlaylistId) {
              await this.syncActivePlaylistTracks(playlistId, {
                preserveCurrentUntilComplete: true,
              });
            }
            await this.refreshPlayback();
          } else {
            await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
              refreshPlaylists: true,
            });
          }
          const reason =
            res.code === 'LOCKED' ? tr.t('bridge.playlistLocked') : (res.error || res.code || '');
          return {
            ok: false,
            message: tr.t('bridge.reorderFailed', { error: reason }),
          };
        }

        const newVersion =
          'contentVersion' in res &&
          typeof res.contentVersion === 'string' &&
          res.contentVersion.length > 0
            ? res.contentVersion
            : null;

        if (
          cached &&
          newVersion !== null &&
          expectedEpoch !== undefined &&
          cached.tracks.length === order.length
        ) {
          const playingIdx =
            this.playback.playingPlaylistId === playlistId
              ? this.playback.playingTrackIndex
              : null;
          const local = applyReorderToTracks(cached.tracks, order, playingIdx);
          if (
            local.applied &&
            this.playlistCache.commitMutation(playlistId, {
              tracks: local.tracks,
              contentVersion: newVersion,
              expectedEpoch,
            })
          ) {
            if (this.playback.playingPlaylistId === playlistId) {
              this.playback = {
                ...this.playback,
                playingTrackIndex: local.nextPlayingTrackIndex,
              };
              this.listeners?.onPlaybackChange({ ...this.playback });
            }
            if (playlistId === this.activePlaylistId) {
              this.emitActivePlaylistTracks(playlistId, local.tracks, {
                isPartial: false,
                totalTracks: local.tracks.length,
              });
            }
            await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, newVersion);
            return { ok: true, message: tr.t('bridge.reorderDone') };
          }
        }

        this.playlistCache.invalidatePlaylist(playlistId);
        if (playlistId === this.activePlaylistId) {
          await this.syncActivePlaylistTracks(playlistId, {
            preserveCurrentUntilComplete: true,
          });
        }
        await this.refreshPlayback();
        return { ok: true, message: tr.t('bridge.reorderDone') };
      } catch (err) {
        const drainedEvents = finishSelfMutation();
        await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
          refreshPlaylists: true,
        });
        return {
          ok: false,
          message: tr.t('bridge.reorderFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  async removeTracks(playlistId: number, trackIndices: number[]): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const clean = Array.from(
      new Set(trackIndices.filter((i) => Number.isInteger(i) && i >= 0)),
    ).sort((a, b) => a - b);
    if (clean.length === 0) {
      return { ok: false, count: 0, message: tr.t('bridge.noTracksSelected') };
    }
    return this.runSerializedPlaylistMutation(playlistId, async () => {
      const cached = this.playlistCache.peek(playlistId);
      const expectedVersion = cached?.contentVersion ?? undefined;
      const expectedEpoch = cached?.epoch;

      this.beginSelfPlaylistMutation(playlistId);
      let drained: { deferredVersions: Set<string>; sawVersionlessEvent: boolean } | null = null;
      const finishSelfMutation = () => {
        if (!drained) {
          drained = this.endSelfPlaylistMutation(playlistId);
        }
        return drained;
      };
      try {
        const res = await fb.playlist.removeTracks(playlistId, clean, expectedVersion);
        const drainedEvents = finishSelfMutation();

        if (!res.success) {
          if (res.code === 'STALE_TARGET') {
            this.playlistCache.invalidatePlaylist(playlistId);
            if (playlistId === this.activePlaylistId) {
              await this.syncActivePlaylistTracks(playlistId, {
                preserveCurrentUntilComplete: true,
              });
            }
            await this.refreshPlayback();
          } else {
            await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
              refreshPlaylists: true,
            });
          }
          const reason =
            res.code === 'LOCKED' ? tr.t('bridge.playlistLocked') : (res.error || res.code);
          return {
            ok: false,
            count: 0,
            message: tr.t('bridge.removeFailed', { error: reason }),
          };
        }

        const newVersion =
          'contentVersion' in res &&
          typeof res.contentVersion === 'string' &&
          res.contentVersion.length > 0
            ? res.contentVersion
            : null;

        if (cached && newVersion !== null && expectedEpoch !== undefined) {
          const playingIdx =
            this.playback.playingPlaylistId === playlistId
              ? this.playback.playingTrackIndex
              : null;
          const local = applyRemoveToTracks(cached.tracks, clean, playingIdx);
          if (
            local.changed &&
            this.playlistCache.commitMutation(playlistId, {
              tracks: local.tracks,
              contentVersion: newVersion,
              expectedEpoch,
            })
          ) {
            this.playlists = this.playlists.map((p) =>
              p.id === playlistId ? { ...p, trackCount: local.tracks.length } : p,
            );
            this.listeners?.onPlaylistsChange([...this.playlists]);

            if (this.playback.playingPlaylistId === playlistId) {
              this.playback = {
                ...this.playback,
                playingTrackIndex: local.nextPlayingTrackIndex,
              };
              this.listeners?.onPlaybackChange({ ...this.playback });
            }
            if (playlistId === this.activePlaylistId) {
              this.emitActivePlaylistTracks(playlistId, local.tracks, {
                isPartial: false,
                totalTracks: local.tracks.length,
              });
            }
            await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, newVersion, {
              refreshPlaylists: true,
            });
            return {
              ok: true,
              count: clean.length,
              message: tr.plural(
                clean.length,
                'bridge.removedTracksUndoOne',
                'bridge.removedTracksUndoOther',
              ),
            };
          }
        }

        await this.refreshPlaylists();
        this.playlistCache.invalidatePlaylist(playlistId);
        if (playlistId === this.activePlaylistId) {
          await this.syncActivePlaylistTracks(playlistId, {
            preserveCurrentUntilComplete: true,
          });
        }
        await this.refreshPlayback();
        return {
          ok: true,
          count: clean.length,
          message: tr.plural(
            clean.length,
            'bridge.removedTracksUndoOne',
            'bridge.removedTracksUndoOther',
          ),
        };
      } catch (err) {
        const drainedEvents = finishSelfMutation();
        await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
          refreshPlaylists: true,
        });
        return {
          ok: false,
          count: 0,
          message: tr.t('bridge.removeFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  async undoPlaylist(playlistId: number): Promise<ActionResult> {
    return this.runSerializedPlaylistMutation(playlistId, async () => {
      this.beginSelfPlaylistMutation(playlistId);
      let drained: { deferredVersions: Set<string>; sawVersionlessEvent: boolean } | null = null;
      const finishSelfMutation = () => {
        if (!drained) {
          drained = this.endSelfPlaylistMutation(playlistId);
        }
        return drained;
      };
      try {
        const res = await fb.playlist.undo(playlistId);
        const drainedEvents = finishSelfMutation();
        if (!res.success) {
          await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
            refreshPlaylists: true,
          });
          return { ok: false, message: '' };
        }
        await this.refreshPlaylists();
        this.playlistCache.invalidatePlaylist(playlistId);
        if (playlistId === this.activePlaylistId) {
          await this.syncActivePlaylistTracks(playlistId, {
            preserveCurrentUntilComplete: true,
          });
        }
        await this.refreshPlayback();
        return { ok: true, message: getActiveTranslator().t('bridge.undoDone') };
      } catch {
        const drainedEvents = finishSelfMutation();
        await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
          refreshPlaylists: true,
        });
        return { ok: false, message: '' };
      }
    });
  }

  async redoPlaylist(playlistId: number): Promise<ActionResult> {
    return this.runSerializedPlaylistMutation(playlistId, async () => {
      this.beginSelfPlaylistMutation(playlistId);
      let drained: { deferredVersions: Set<string>; sawVersionlessEvent: boolean } | null = null;
      const finishSelfMutation = () => {
        if (!drained) {
          drained = this.endSelfPlaylistMutation(playlistId);
        }
        return drained;
      };
      try {
        const res = await fb.playlist.redo(playlistId);
        const drainedEvents = finishSelfMutation();
        if (!res.success) {
          await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
            refreshPlaylists: true,
          });
          return { ok: false, message: '' };
        }
        await this.refreshPlaylists();
        this.playlistCache.invalidatePlaylist(playlistId);
        if (playlistId === this.activePlaylistId) {
          await this.syncActivePlaylistTracks(playlistId, {
            preserveCurrentUntilComplete: true,
          });
        }
        await this.refreshPlayback();
        return { ok: true, message: getActiveTranslator().t('bridge.redoDone') };
      } catch {
        const drainedEvents = finishSelfMutation();
        await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
          refreshPlaylists: true,
        });
        return { ok: false, message: '' };
      }
    });
  }

  async showTrackContextMenu(
    handles: string[],
    clientX: number,
    clientY: number,
    context?: TrackContextMenuContext,
  ): Promise<void> {
    const x = Math.round(clientX);
    const y = Math.round(clientY);
    const cleanIndices =
      context &&
      Number.isInteger(context.playlistId) &&
      context.playlistId >= 0 &&
      context.playlistId === this.activePlaylistId
        ? Array.from(
            new Set(context.trackIndices.filter((i) => Number.isInteger(i) && i >= 0)),
          ).sort((a, b) => a - b)
        : [];

    if (cleanIndices.length === 0 && handles.length === 0) return;

    // Fast zero-disk-I/O path: sync the active playlist selection in RAM and open
    // `mode: 'selection'`, which reads foobar2000's existing in-memory metadb handles
    // directly instead of running per-track PathSecurity + filesystem canonicalization
    // (which linearly amplifies into multi-second stalls on NAS/SMB albums).
    if (context && cleanIndices.length > 0) {
      const epochBefore = this.cursorSyncPlaylistEpoch;
      const focusIndex =
        context.focusTrackIndex !== undefined
          ? context.focusTrackIndex
          : (cleanIndices[0] ?? null);
      await this.syncPlaylistCursor(
        context.playlistId,
        focusIndex,
        cleanIndices,
        context.totalTracksCount ?? 0,
      );
      if (this.disposed || epochBefore !== this.cursorSyncPlaylistEpoch) {
        return;
      }
      if (this.lastCursorSyncSelectionOk && this.lastCursorSyncPlaylistId === context.playlistId) {
        try {
          const res = await fb.menu.showNativePopup({
            mode: 'selection',
            x,
            y,
          });
          if (!res || typeof res !== 'object' || !('success' in res) || res.success !== false) {
            return;
          }
        } catch {
          // Fall back to handles below if host rejects mode: 'selection'
        }
      }
    }

    if (handles.length === 0) return;
    try {
      await fb.menu.showNativePopup({
        mode: 'handles',
        handles,
        x,
        y,
      });
    } catch {
      // Ignore if host menu API is unavailable
    }
  }

  async createPlaylist(name?: string): Promise<ActionResult> {
    const tr = getActiveTranslator();
    return this.runSerializedPlaylistStructuralOp(async () => {
      const label = (
        name?.trim() || tr.t('bridge.newPlaylistDefault', { n: this.playlists.length + 1 })
      ).slice(0, 120);
      try {
        const res = await fb.playlist.create(label);
        if (!res.success) {
          return {
            ok: false,
            message: tr.t('bridge.playlistCreateFailed', { error: res.error || res.code }),
          };
        }
        if ('index' in res && typeof res.index === 'number' && res.index >= 0) {
          this.invalidateCursorSyncEpoch();
          const actToken = this.beginSelfActivation(res.index);
          try {
            await fb.playlist.setActive(res.index);
          } finally {
            this.endSelfActivation(actToken);
          }
        }
        await this.refreshPlaylists();
        await this.syncActivePlaylistTracks(this.activePlaylistId);
        return { ok: true, message: tr.t('bridge.playlistCreated', { name: label }) };
      } catch (err) {
        return {
          ok: false,
          message: tr.t('bridge.playlistCreateFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  async renamePlaylist(playlistId: number, name: string): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const clean = name.trim().slice(0, 120);
    if (!clean) {
      return { ok: false, message: tr.t('bridge.nameEmpty') };
    }
    try {
      const res = await fb.playlist.rename(playlistId, clean);
      if (!res.success) {
        return {
          ok: false,
          message: tr.t('bridge.playlistRenameFailed', { error: res.error || res.code }),
        };
      }
      await this.refreshPlaylists();
      return { ok: true, message: tr.t('bridge.playlistRenamed', { name: clean }) };
    } catch (err) {
      return {
        ok: false,
        message: tr.t('bridge.playlistRenameFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      };
    }
  }

  async removePlaylist(playlistId: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    return this.runSerializedPlaylistStructuralOp(async () => {
      if (this.playlists.length <= 1) {
        return { ok: false, message: tr.t('bridge.playlistKeepLast') };
      }
      const targetSummary = this.playlists.find((p) => p.id === playlistId);
      const targetName = targetSummary?.name ?? 'Playlist';
      const targetGuid =
        targetSummary?.guid ?? this.playlistCache.peek(playlistId)?.playlistGuid ?? null;
      const isClosingActive = playlistId === this.activePlaylistId;
      const mruTarget = isClosingActive
        ? resolvePlaylistCloseMruTarget(this.playlistHistory, this.playlists, playlistId)
        : null;
      const mruTargetKey = mruTarget ? playlistHistoryKey(mruTarget) : null;
      const previousActiveId = this.activePlaylistId;

      let switchedBeforeRemove = false;
      try {
        // Switch to MRU playlist BEFORE removing so foobar2000 never flashes the
        // bottom/neighbor playlist and removes an inactive playlist cleanly.
        if (mruTarget !== null) {
          this.invalidateCursorSyncEpoch();
          const actToken = this.beginSelfActivation(mruTarget.id);
          try {
            const activateRes = await fb.playlist.setActive(mruTarget.id);
            switchedBeforeRemove = activateRes?.success !== false;
          } finally {
            this.endSelfActivation(actToken);
          }
        }

        this.removingPlaylistInFlight = true;
        let res;
        try {
          res = await fb.playlist.remove(playlistId);
          if (res.success && targetSummary) {
            this.playlistHistory = removePlaylistFromHistory(
              this.playlistHistory,
              targetSummary,
              true,
            );
          }
        } finally {
          this.removingPlaylistInFlight = false;
        }

        if (!res.success) {
          if (switchedBeforeRemove) {
            const rollbackToken = this.beginSelfActivation(previousActiveId);
            try {
              await fb.playlist.setActive(previousActiveId);
            } catch {
              // Best-effort rollback if remove failed
            } finally {
              this.endSelfActivation(rollbackToken);
            }
          }
          return {
            ok: false,
            message: tr.t('bridge.playlistCloseFailed', { error: res.error || res.code }),
          };
        }

        this.invalidateCursorSyncEpoch();
        this.playlistCache.invalidateAll();
        if (targetGuid && this.playlistStore.isPersistent) {
          void this.playlistStore.delete?.(targetGuid);
        }
        await this.refreshPlaylists();

        // Safety net: if host overrode active playlist during remove, restore MRU target
        if (mruTargetKey !== null) {
          const expectedKey =
            !mruTarget?.guid && mruTarget && mruTarget.id > playlistId
              ? `id:${mruTarget.id - 1}`
              : mruTargetKey;
          const refreshedTarget = this.playlists.find(
            (p) => playlistHistoryKey(p) === expectedKey,
          );
          if (refreshedTarget && refreshedTarget.id !== this.activePlaylistId) {
            const restoreToken = this.beginSelfActivation(refreshedTarget.id);
            try {
              await fb.playlist.setActive(refreshedTarget.id);
            } finally {
              this.endSelfActivation(restoreToken);
            }
            await this.refreshPlaylists();
          }
        }

        await this.syncActivePlaylistTracks(this.activePlaylistId);
        return { ok: true, message: tr.t('bridge.playlistClosed', { name: targetName }) };
      } catch (err) {
        if (switchedBeforeRemove) {
          const rollbackToken = this.beginSelfActivation(previousActiveId);
          try {
            await fb.playlist.setActive(previousActiveId);
          } catch {
            // Best-effort rollback
          } finally {
            this.endSelfActivation(rollbackToken);
          }
        }
        return {
          ok: false,
          message: tr.t('bridge.playlistCloseFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  async duplicatePlaylist(playlistId: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    try {
      const res = await fb.playlist.duplicate(playlistId);
      if (!res.success) {
        return {
          ok: false,
          message: tr.t('bridge.playlistDuplicateFailed', { error: res.error || res.code }),
        };
      }
      await this.refreshPlaylists();
      return { ok: true, message: tr.t('bridge.playlistDuplicatedGeneric') };
    } catch (err) {
      return {
        ok: false,
        message: tr.t('bridge.playlistDuplicateFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      };
    }
  }

  async clearPlaylist(playlistId: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    return this.runSerializedPlaylistMutation(playlistId, async () => {
      const targetGuid =
        this.playlists.find((p) => p.id === playlistId)?.guid ??
        this.playlistCache.peek(playlistId)?.playlistGuid ??
        null;
      this.beginSelfPlaylistMutation(playlistId);
      let drained: { deferredVersions: Set<string>; sawVersionlessEvent: boolean } | null = null;
      const finishSelfMutation = () => {
        if (!drained) {
          drained = this.endSelfPlaylistMutation(playlistId);
        }
        return drained;
      };
      try {
        const res = await fb.playlist.clear(playlistId);
        const drainedEvents = finishSelfMutation();
        if (!res.success) {
          await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
            refreshPlaylists: true,
          });
          const reason = res.code === 'LOCKED' ? tr.t('bridge.playlistLocked') : (res.error || res.code);
          return { ok: false, message: tr.t('bridge.playlistClearFailed', { error: reason }) };
        }
        // Fence out any in-flight progressive load for this playlist and remove stale L2 snapshot.
        this.playlistLoadGen += 1;
        this.playlistCache.invalidatePlaylist(playlistId);
        if (targetGuid && this.playlistStore.isPersistent) {
          void this.playlistStore.delete?.(targetGuid);
        }
        await this.refreshPlaylists();
        if (playlistId === this.activePlaylistId) {
          this.emitActivePlaylistTracks(playlistId, [], {
            isPartial: false,
            totalTracks: 0,
          });
        }
        return { ok: true, message: tr.t('bridge.playlistClearedUndo') };
      } catch (err) {
        const drainedEvents = finishSelfMutation();
        await this.reconcileDeferredPlaylistEvents(playlistId, drainedEvents, null, {
          refreshPlaylists: true,
        });
        return {
          ok: false,
          message: tr.t('bridge.playlistClearFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        };
      }
    });
  }

  private async refreshAfterPlaylistAdd(playlistId: number): Promise<void> {
    await this.refreshPlaylists();
    this.playlistCache.invalidatePlaylist(playlistId);
    if (playlistId === this.activePlaylistId) {
      await this.syncActivePlaylistTracks(playlistId);
    }
  }

  private async refreshAfterPlaylistCreate(): Promise<void> {
    await this.refreshPlaylists();
    await this.syncActivePlaylistTracks(this.activePlaylistId);
  }

  async showTrackProperties(playlistId: number, trackIndices: number[]): Promise<ActionResult> {
    return hostShowTrackProperties(playlistId, trackIndices);
  }

  async openFilesDialog(playlistId: number): Promise<ActionResult> {
    return hostOpenFilesDialog(playlistId, () => this.refreshAfterPlaylistAdd(playlistId));
  }

  async openFolderDialog(playlistId: number): Promise<ActionResult> {
    return hostOpenFolderDialog(playlistId, () => this.refreshAfterPlaylistAdd(playlistId));
  }

  async showPreferences(): Promise<void> {
    return hostShowPreferences();
  }

  async showMainMenu(screenX?: number, screenY?: number): Promise<void> {
    return hostShowMainMenu(screenX, screenY);
  }

  async showNativeLibrarySearch(query?: string): Promise<void> {
    return hostShowNativeLibrarySearch(query);
  }

  async queryLibrary(
    query: string,
    opts: { sort?: string; limit?: number } = {},
  ): Promise<LibraryQueryResult> {
    return hostQueryLibrary(query, opts);
  }

  async createAutoplaylist(
    name: string,
    query: string,
    sort?: string,
    keepSorted = false,
  ): Promise<ActionResult> {
    return hostCreateAutoplaylist(name, query, sort, keepSorted, () =>
      this.refreshAfterPlaylistCreate(),
    );
  }

  async createPlaylistFromLibraryQuery(
    name: string,
    query: string,
    sort?: string,
  ): Promise<ActionResult> {
    return hostCreatePlaylistFromLibraryQuery(name, query, sort, () =>
      this.refreshAfterPlaylistCreate(),
    );
  }

  async getHostUiInfo(): Promise<HostUiInfo> {
    return hostGetUiInfo();
  }

  async setWebViewTemplate(name: string): Promise<ActionResult> {
    return hostSetWebViewTemplate(name);
  }

  async setUiModule(guid: string): Promise<ActionResult> {
    return hostSetUiModule(guid);
  }

  async openTemplatesFolder(path?: string): Promise<ActionResult> {
    return hostOpenTemplatesFolder(path);
  }

  async copyTracksToClipboard(tracks: readonly Track[]): Promise<ActionResult> {
    return hostCopyTracksToClipboard(tracks);
  }

  async pasteFromClipboard(playlistId: number): Promise<ActionResult> {
    return hostPasteFromClipboard(playlistId, () => this.refreshAfterPlaylistAdd(playlistId));
  }

  hasDragFiles(dataTransfer: DataTransfer | null): boolean {
    return hostHasDragFiles(dataTransfer);
  }

  async handleExternalDrop(
    playlistId: number,
    _dataTransfer: DataTransfer | null,
  ): Promise<DropResult> {
    const targetName =
      this.playlists.find((p) => p.id === playlistId)?.name ?? `Playlist ${playlistId + 1}`;
    const tryClaimSessionId = (id: string): boolean => {
      if (this.handledDropSessionIds.has(id)) return false;
      if (this.handledDropSessionIds.size >= MAX_HANDLED_DROP_SESSIONS) {
        const oldest = this.handledDropSessionIds.values().next().value;
        if (oldest !== undefined) this.handledDropSessionIds.delete(oldest);
      }
      this.handledDropSessionIds.add(id);
      return true;
    };
    return hostHandleExternalDrop(
      playlistId,
      targetName,
      tryClaimSessionId,
      () => this.refreshAfterPlaylistAdd(playlistId),
    );
  }

  getCachedArtworkUrl(trackPath: string, maxSize: number = ARTWORK_THUMB_BUCKET): string | null | undefined {
    if (!trackPath) return null;
    return this.artworkPipeline.getCached(trackPath, maxSize);
  }

  subscribeArtwork(
    trackPath: string,
    maxSize: number | undefined,
    listener: () => void,
  ): () => void {
    return this.artworkPipeline.subscribe(trackPath, maxSize, listener);
  }

  syncArtworkViewport(
    visiblePaths: readonly string[],
    overscanPaths: readonly string[] = [],
    maxSize: number = ARTWORK_THUMB_BUCKET,
    options?: { deferHostFetch?: boolean; deferOnlineFetch?: boolean },
  ): Promise<void> {
    return this.artworkPipeline.syncViewport(visiblePaths, overscanPaths, maxSize, options);
  }

  getArtworkUrl(trackPath: string, maxSize: number = ARTWORK_THUMB_BUCKET): Promise<string | null> {
    if (!trackPath) return Promise.resolve(null);
    return this.artworkPipeline.getOrLoad(trackPath, maxSize);
  }

  getArtworkCacheStats(): Promise<ArtworkCacheStats> {
    return this.artworkPipeline.getStats();
  }

  getArtworkWarmProgress(): ArtworkWarmProgress {
    return this.warmProgress;
  }

  subscribeArtworkWarmProgress(listener: (progress: ArtworkWarmProgress) => void): () => void {
    this.warmProgressListeners.add(listener);
    return () => {
      this.warmProgressListeners.delete(listener);
    };
  }

  cancelArtworkWarm(): void {
    this.activeWarmRun?.abort.abort();
    this.artworkPipeline.cancelWarm();
  }

  private setWarmProgress(next: ArtworkWarmProgress): void {
    this.warmProgress = next;
    for (const cb of Array.from(this.warmProgressListeners)) {
      try {
        cb(next);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  /**
   * Streams a playlist's album-group `firstTrackPath`s without evicting the user's
   * MRU playlists from `playlistCache`. Fast-paths displayed or already-cached
   * playlists in <1 ms and falls back to lightweight projected 3,000-track pages.
   */
  private async collectPlaylistGroupCoverPaths(
    playlistId: number,
    signal: AbortSignal,
  ): Promise<string[]> {
    if (this.disposed || signal.aborted) return [];

    if (
      playlistId === this.activePlaylistId &&
      this.displayedPlaylistId === playlistId &&
      this.displayedTracks.length > 0
    ) {
      return extractGroupCoverPaths(this.displayedTracks);
    }

    const cached = this.playlistCache.peek(playlistId);
    if (cached) {
      try {
        const probe = await fb.playlist.getTracks(
          playlistId,
          0,
          1,
          undefined,
          this.supportsTrackFieldProjection ? ['handle'] : undefined,
        );
        if (this.disposed || signal.aborted) return [];
        if (probe.success) {
          const probeTotal =
            'total' in probe && typeof probe.total === 'number' ? probe.total : -1;
          const probeVer =
            'contentVersion' in probe && typeof probe.contentVersion === 'string'
              ? probe.contentVersion
              : null;
          const probeGuid =
            'playlistGuid' in probe && typeof probe.playlistGuid === 'string'
              ? probe.playlistGuid
              : null;
          if (
            probeTotal >= 0 &&
            this.playlistCache.matchesProbe(cached, {
              playlistGuid: probeGuid,
              contentVersion: probeVer,
              total: probeTotal,
            })
          ) {
            return extractGroupCoverPaths(cached.tracks);
          }
        }
      } catch {
        // Fall through to streaming scan
      }
    }

    const WARM_SCAN_FIELDS = [
      'handle',
      'absolutePath',
      'subsong',
      'artist',
      'album',
      'albumArtist',
      'trackNumber',
      'discNumber',
    ];
    const WARM_SCAN_FORMATS = {
      artist: '$if($meta(artist),,[%artist%])',
    };

    const PAGE_SIZE = 3_000;
    const paths: string[] = [];
    let prevGroupKey: string | null = null;
    let offset = 0;
    let total = Number.POSITIVE_INFINITY;

    while (offset < total) {
      if (this.disposed || signal.aborted) return [];
      let page;
      try {
        if (this.supportsTrackFieldProjection) {
          page = await fb.playlist.getTracks(
            playlistId,
            offset,
            PAGE_SIZE,
            WARM_SCAN_FORMATS,
            WARM_SCAN_FIELDS,
          );
          if (
            !page.success &&
            'code' in page &&
            (page.code === 'INVALID_PARAMS' || page.code === 'NOT_SUPPORTED')
          ) {
            this.supportsTrackFieldProjection = false;
            page = await fb.playlist.getTracks(playlistId, offset, PAGE_SIZE, WARM_SCAN_FORMATS);
          }
        } else {
          page = await fb.playlist.getTracks(playlistId, offset, PAGE_SIZE, WARM_SCAN_FORMATS);
        }
      } catch {
        break;
      }

      if (this.disposed || signal.aborted) return [];
      if (!page || !page.success || !('tracks' in page) || !Array.isArray(page.tracks)) {
        break;
      }
      if ('total' in page && typeof page.total === 'number' && page.total >= 0) {
        total = page.total;
      }
      if (page.tracks.length === 0) break;

      for (let i = 0; i < page.tracks.length; i++) {
        const mapped = mapSdkTrack(page.tracks[i]!, offset + i);
        const gk = computeTrackGroupKey(mapped);
        if (gk !== prevGroupKey) {
          prevGroupKey = gk;
          if (mapped.path) paths.push(mapped.path);
        }
      }

      offset += page.tracks.length;
      if (page.tracks.length < PAGE_SIZE) break;
    }

    return paths;
  }

  warmArtworkCache(): Promise<ActionResult> {
    if (this.activeWarmRun) {
      return this.activeWarmRun.promise;
    }

    const abort = new AbortController();
    // Mark scanning active synchronously BEFORE awaiting getStats() so UI controls
    // and cancel handlers observe the active warm session without a pre-active gap.
    this.setWarmProgress({
      active: true,
      phase: 'scanning',
      processed: 0,
      total: 0,
      added: 0,
      entryCount: this.warmProgress.entryCount,
      totalBytes: this.warmProgress.totalBytes,
    });
    const promise = this.runWarmArtworkCache(abort).finally(() => {
      if (this.activeWarmRun?.abort === abort) {
        this.activeWarmRun = null;
      }
    });
    this.activeWarmRun = { promise, abort };
    return promise;
  }

  private async runWarmArtworkCache(abort: AbortController): Promise<ActionResult> {
    const tr = getActiveTranslator();
    try {
      const initialStats = await this.artworkPipeline.getStats();
      if (!initialStats.persistent) {
        this.setWarmProgress(IDLE_ARTWORK_WARM_PROGRESS);
        return { ok: false, count: 0, message: tr.t('bridge.cacheBuildUnavailable') };
      }
      if (this.disposed || abort.signal.aborted) {
        this.setWarmProgress({
          ...IDLE_ARTWORK_WARM_PROGRESS,
          entryCount: initialStats.entryCount,
          totalBytes: initialStats.totalBytes,
        });
        return {
          ok: true,
          count: 0,
          message: tr.t('bridge.cacheBuildCanceled', { added: tr.formatNumber(0) }),
        };
      }

      this.setWarmProgress({
        active: true,
        phase: 'scanning',
        processed: 0,
        total: 0,
        added: 0,
        entryCount: initialStats.entryCount,
        totalBytes: initialStats.totalBytes,
      });

      const activeId = this.activePlaylistId;
      let playlistEntries: Array<{ id: number; trackCount: number }> =
        this.playlists.length > 0
          ? this.playlists.map((p) => ({ id: p.id, trackCount: p.trackCount }))
          : [];

      if (playlistEntries.length === 0) {
        try {
          const allRes = await fb.playlist.getAll();
          if (allRes.success && 'playlists' in allRes && Array.isArray(allRes.playlists)) {
            playlistEntries = allRes.playlists.map((pl, idx) => ({
              id: typeof pl.index === 'number' ? pl.index : idx,
              trackCount: typeof pl.trackCount === 'number' ? pl.trackCount : -1,
            }));
          }
        } catch {
          // Fall back to active playlist only
        }
      }

      const targets: ArtworkWarmTarget[] = [];
      const seenPathKeys = new Set<string>();
      const pushTargets = (paths: readonly string[], isActivePlaylist: boolean) => {
        for (const p of paths) {
          const pk = normalizeArtworkPathKey(p);
          if (!pk || seenPathKeys.has(pk)) continue;
          seenPathKeys.add(pk);
          targets.push({ trackPath: p, isActivePlaylist });
        }
      };

      // 1. Always collect the currently active playlist first
      const activePaths = await this.collectPlaylistGroupCoverPaths(activeId, abort.signal);
      pushTargets(activePaths, true);

      // 2. Collect deduplicated album cover paths across remaining non-empty playlists
      for (const pl of playlistEntries) {
        if (this.disposed || abort.signal.aborted) break;
        if (pl.id === activeId || pl.trackCount === 0) continue;
        const plPaths = await this.collectPlaylistGroupCoverPaths(pl.id, abort.signal);
        pushTargets(plPaths, false);
      }

      if (this.disposed || abort.signal.aborted) {
        const cur = await this.artworkPipeline.getStats();
        this.setWarmProgress({
          ...IDLE_ARTWORK_WARM_PROGRESS,
          entryCount: cur.entryCount,
          totalBytes: cur.totalBytes,
        });
        return {
          ok: true,
          count: 0,
          message: tr.t('bridge.cacheBuildCanceled', { added: tr.formatNumber(0) }),
        };
      }

      const outcome = await this.artworkPipeline.warmLocalThumbnails(targets, {
        signal: abort.signal,
        onProgress: (prog) => this.setWarmProgress(prog),
      });

      this.setWarmProgress({
        ...IDLE_ARTWORK_WARM_PROGRESS,
        processed: outcome.checked,
        total: outcome.checked,
        added: outcome.added,
        entryCount: outcome.entryCount,
        totalBytes: outcome.totalBytes,
      });

      if (outcome.cancelled) {
        return {
          ok: true,
          count: outcome.added,
          message: tr.t('bridge.cacheBuildCanceled', {
            added: tr.formatNumber(outcome.added),
          }),
        };
      }
      if (outcome.checked === 0) {
        return {
          ok: true,
          count: 0,
          message: tr.t('bridge.cacheAlreadyWarm', {
            total: tr.formatNumber(outcome.entryCount),
          }),
        };
      }
      if (outcome.added > 0) {
        return {
          ok: true,
          count: outcome.added,
          message: tr.t('bridge.cacheBuilt', {
            added: tr.formatNumber(outcome.added),
            total: tr.formatNumber(outcome.entryCount),
          }),
        };
      }
      return {
        ok: true,
        count: 0,
        message: tr.t('bridge.cacheNoLocalFound', {
          checked: tr.formatNumber(outcome.checked),
        }),
      };
    } catch (err) {
      this.setWarmProgress(IDLE_ARTWORK_WARM_PROGRESS);
      return {
        ok: false,
        count: 0,
        message: tr.t('bridge.cacheBuildFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      };
    }
  }

  setOnlineArtworkEnabled(enabled: boolean): void {
    this.artworkPipeline.setOnlineFallbackEnabled(enabled);
    if (enabled && !this.disposed && this.playback.currentTrack && !this.playback.currentTrack.artworkUrl) {
      void this.getArtworkUrl(this.playback.currentTrack.path, ARTWORK_LARGE_BUCKET);
    }
  }

  setOnlineLyricsEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.onlineLyricsEnabled === next) return;
    this.onlineLyricsEnabled = next;
    if (!next) {
      this.onlineLyricsProvider.clear();
    }
  }

  private syncCurrentTrackArtworkSubscription(trackPath: string | null): void {
    const nextKey = trackPath ? normalizeArtworkPathKey(trackPath) : '';
    if (nextKey === this.currentTrackArtPathKey) return;
    if (this.currentTrackArtUnsub) {
      this.currentTrackArtUnsub();
      this.currentTrackArtUnsub = null;
    }
    this.currentTrackArtPathKey = nextKey;
    if (!trackPath || !nextKey || this.disposed) return;

    const applySubscribedArtworkUpdate = () => {
      if (this.disposed || !this.playback.currentTrack) return;
      if (normalizeArtworkPathKey(this.playback.currentTrack.path) !== nextKey) return;
      const cached = this.artworkPipeline.getCached(trackPath, ARTWORK_LARGE_BUCKET);
      const nextUrl = typeof cached === 'string' && cached.length > 0 ? cached : undefined;
      if (this.playback.currentTrack.artworkUrl !== nextUrl) {
        this.playback = {
          ...this.playback,
          currentTrack: { ...this.playback.currentTrack, artworkUrl: nextUrl },
        };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }
      // If an active borrowed/local cover was just invalidated (cached === undefined),
      // immediately re-hydrate Now Playing + Adaptive Cover Theme with the updated art.
      if (cached === undefined) {
        this.attachDeferredCurrentTrackArtwork(trackPath);
      }
    };

    this.currentTrackArtUnsub = this.artworkPipeline.subscribe(
      trackPath,
      ARTWORK_LARGE_BUCKET,
      applySubscribedArtworkUpdate,
    );

    // Close the render-to-subscribe lost-wakeup window: if a sibling broadcast or L2 hit
    // populated L1 between getCached() and subscribe(), sync immediately.
    const latest = this.artworkPipeline.getCached(trackPath, ARTWORK_LARGE_BUCKET);
    if (
      typeof latest === 'string' &&
      latest.length > 0 &&
      this.playback.currentTrack &&
      normalizeArtworkPathKey(this.playback.currentTrack.path) === nextKey &&
      this.playback.currentTrack.artworkUrl !== latest
    ) {
      this.playback = {
        ...this.playback,
        currentTrack: { ...this.playback.currentTrack, artworkUrl: latest },
      };
      this.listeners?.onPlaybackChange({ ...this.playback });
    }
  }

  async clearArtworkCache(): Promise<ActionResult> {
    const tr = getActiveTranslator();
    try {
      this.cancelArtworkWarm();
      await this.artworkPipeline.clear({ includePersistent: true });
      if (!this.disposed && this.playback.currentTrack) {
        void this.refreshPlayback();
      }
      return { ok: true, message: tr.t('bridge.cacheClearedSimple') };
    } catch (err) {
      return {
        ok: false,
        message: tr.t('bridge.cacheClearFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      };
    }
  }

  async getLyrics(trackPath?: string, meta?: OnlineLyricsQuery): Promise<string | null> {
    this.activeLyricsAbort?.abort();
    const controller = new AbortController();
    this.activeLyricsAbort = controller;
    try {
      return await hostGetLyrics(
        trackPath,
        meta,
        this.playback.currentTrack,
        this.onlineLyricsProvider,
        () => this.onlineLyricsEnabled,
        () => this.disposed,
        controller.signal,
      );
    } finally {
      if (this.activeLyricsAbort === controller) {
        this.activeLyricsAbort = null;
      }
    }
  }

  acquirePlaybackClock(): PlaybackClockHandle | null {
    if (this.disposed || typeof fb.PlaybackClock !== 'function') {
      return null;
    }
    const clock = new fb.PlaybackClock();
    let released = false;
    const handle: PlaybackClockHandle = {
      position: () => clock.position(),
      onChange: (listener) => clock.onChange((change) => listener(change.reason)),
      dispose: () => {
        if (released) return;
        released = true;
        this.activePlaybackClocks.delete(handle);
        clock.dispose();
      },
    };
    this.activePlaybackClocks.add(handle);
    return handle;
  }

  subscribeSpectrum(
    onFrame: (frame: SpectrumFrame) => void,
    bands = 32,
    fps = 30,
  ): () => void {
    return hostSubscribeSpectrum(onFrame, bands, fps);
  }

  async windowMinimize(): Promise<void> {
    await fb.ui.minimize();
  }

  async windowToggleMaximize(): Promise<void> {
    await fb.ui.toggleMaximize();
  }

  async windowToggleFullscreen(): Promise<void> {
    await fb.ui.toggleFullscreen();
  }

  async windowShowSystemMenu(clientX: number, clientY: number): Promise<void> {
    try {
      // `window.showSystemMenu` passes (x, y) straight to Win32 TrackPopupMenu,
      // which expects physical screen coordinates rather than viewport-relative CSS pixels.
      const dpr =
        typeof window !== 'undefined' &&
        Number.isFinite(window.devicePixelRatio) &&
        window.devicePixelRatio > 0
          ? window.devicePixelRatio
          : 1;

      let screenX: number | null = null;
      let screenY: number | null = null;

      try {
        const bounds = await fb.ui.getBounds();
        if (
          bounds.success &&
          'x' in bounds &&
          'y' in bounds &&
          Number.isFinite(bounds.x) &&
          Number.isFinite(bounds.y)
        ) {
          const innerW =
            typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
              ? window.innerWidth
              : 0;
          const innerH =
            typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
              ? window.innerHeight
              : 0;
          const vpW = innerW * dpr;
          const vpH = innerH * dpr;
          // Account for Windows' invisible resize border (e.g. -8 DIP when maximized)
          const insetX =
            innerW > 0 && 'width' in bounds && Number.isFinite(bounds.width) && bounds.width > vpW
              ? Math.round((bounds.width - vpW) / 2)
              : 0;
          const insetY =
            innerH > 0 && 'height' in bounds && Number.isFinite(bounds.height) && bounds.height > vpH
              ? Math.round((bounds.height - vpH) / 2)
              : 0;
          screenX = Math.round(bounds.x + insetX + clientX * dpr);
          screenY = Math.round(bounds.y + insetY + clientY * dpr);
        }
      } catch {
        // Fall through to window.screenX/screenY fallback below
      }

      if (screenX === null || screenY === null) {
        const winScreenX =
          typeof window !== 'undefined' && Number.isFinite(window.screenX) ? window.screenX : 0;
        const winScreenY =
          typeof window !== 'undefined' && Number.isFinite(window.screenY) ? window.screenY : 0;
        screenX = Math.round((winScreenX + clientX) * dpr);
        screenY = Math.round((winScreenY + clientY) * dpr);
      }

      await fb.ui.showSystemMenu(screenX, screenY);
    } catch {
      // Ignore when unavailable (e.g. panel mode)
    }
  }

  async windowClose(): Promise<void> {
    await fb.ui.close();
  }

  async windowStartDrag(): Promise<void> {
    await fb.ui.startDrag();
  }

  private enqueueWindowGeometry(task: () => Promise<void>): Promise<void> {
    const run = this.windowGeomQueue.then(task, task);
    this.windowGeomQueue = run.catch(() => {});
    return run;
  }

  async windowSetMinSize(widthPx: number, heightPx: number): Promise<void> {
    if (!this.supportsWindowControls) return;
    if (!Number.isFinite(widthPx) || !Number.isFinite(heightPx)) return;
    return this.enqueueWindowGeometry(async () => {
      try {
        // `window.setMinSize` takes physical pixels; the host stores DIPs.
        const dpiRes = await fb.ui.getDpiScale();
        const scale =
          dpiRes.success && 'scale' in dpiRes && Number.isFinite(dpiRes.scale) && dpiRes.scale > 0
            ? dpiRes.scale
            : 1;
        await fb.ui.setMinSize(Math.round(widthPx * scale), Math.round(heightPx * scale));
      } catch {
        // Ignore when unavailable (e.g. panel mode)
      }
    });
  }

  private async readCursorFollowsPlayback(): Promise<boolean | null> {
    try {
      const cfg = (
        fb as unknown as {
          config?: {
            getCursorFollowPlayback?: () => Promise<{
              success?: boolean;
              enabled?: boolean;
              value?: boolean;
            }>;
          };
        }
      ).config;
      if (typeof cfg?.getCursorFollowPlayback !== 'function') return null;
      const res = await cfg.getCursorFollowPlayback();
      if (res && res.success !== false) {
        if (typeof res.enabled === 'boolean') return res.enabled;
        if (typeof res.value === 'boolean') return res.value;
      }
    } catch {
      // Older host build without config.getCursorFollowPlayback
    }
    return null;
  }

  private async readPlaybackFollowsCursor(): Promise<boolean | null> {
    try {
      const cfg = (
        fb as unknown as {
          config?: {
            getPlaybackFollowCursor?: () => Promise<{
              success?: boolean;
              enabled?: boolean;
              value?: boolean;
            }>;
          };
        }
      ).config;
      if (typeof cfg?.getPlaybackFollowCursor !== 'function') return null;
      const res = await cfg.getPlaybackFollowCursor();
      if (res && res.success !== false) {
        if (typeof res.enabled === 'boolean') return res.enabled;
        if (typeof res.value === 'boolean') return res.value;
      }
    } catch {
      // Older host build without config.getPlaybackFollowCursor
    }
    return null;
  }

  private async refreshPlayback(): Promise<void> {
    const gen = ++this.playbackRefreshGen;
    const statusEpochBefore = this.statusEventEpoch;
    const orderEpochBefore = this.orderEventEpoch;
    const cfEpochBefore = this.cursorFollowEventEpoch;
    const pfcEpochBefore = this.playbackFollowEventEpoch;
    const [
      stateRes,
      posRes,
      trackRes,
      volRes,
      orderRes,
      playingPlRes,
      curIdxRes,
      cursorFollowRes,
      playbackFollowRes,
    ] = await Promise.all([
      fb.player.getState(),
      fb.player.getPosition(),
      fb.player.getCurrentTrack(),
      fb.player.getVolume(),
      fb.player.getOrder(),
      fb.player.getPlayingPlaylist(),
      fb.player.getCurrentTrackIndex(false),
      this.readCursorFollowsPlayback(),
      this.readPlaybackFollowsCursor(),
    ]);

    if (this.disposed || gen !== this.playbackRefreshGen) return;

    const status =
      this.statusEventEpoch === statusEpochBefore && stateRes.success && 'state' in stateRes
        ? stateRes.state
        : this.playback.status;
    const rawPos =
      posRes.success && 'position' in posRes && typeof posRes.position === 'number'
        ? posRes.position
        : this.playback.position;
    const rawDuration =
      posRes.success && 'duration' in posRes && typeof posRes.duration === 'number' && posRes.duration > 0
        ? posRes.duration
        : this.playback.duration;
    const rawVolume =
      volRes.success && 'volume' in volRes ? Math.round(volRes.volume) : this.playback.volume;
    const rawIsMuted =
      volRes.success && 'isMuted' in volRes ? Boolean(volRes.isMuted) : this.playback.isMuted;
    const resolvedVol = this.playbackHydrated
      ? this.volumeFence.onHostVolume(rawVolume, rawIsMuted, performance.now())
      : this.volumeFence.reset(rawVolume, rawIsMuted);
    const volume = resolvedVol.volume;
    const isMuted = resolvedVol.isMuted;
    const order =
      this.orderEventEpoch === orderEpochBefore && orderRes.success && 'order' in orderRes
        ? fb2kIndexToOrder(orderRes.order)
        : this.playback.order;

    const playingPlaylistId =
      playingPlRes.success &&
      'playlist' in playingPlRes &&
      typeof playingPlRes.playlist === 'number' &&
      playingPlRes.playlist >= 0
        ? playingPlRes.playlist
        : curIdxRes.success &&
            'playlist' in curIdxRes &&
            typeof curIdxRes.playlist === 'number' &&
            curIdxRes.playlist >= 0
          ? curIdxRes.playlist
          : null;
    const playingTrackIndex =
      curIdxRes.success && 'index' in curIdxRes && typeof curIdxRes.index === 'number' && curIdxRes.index >= 0
        ? curIdxRes.index
        : null;

    let currentTrack: Track | null = null;
    let deferredArtworkPath: string | null = null;
    if (trackRes.success && 'track' in trackRes && trackRes.track) {
      currentTrack = this.enrichCurrentTrackFromPlaylists(
        mapSdkTrack(trackRes.track, playingTrackIndex ?? 0),
        playingPlaylistId,
        playingTrackIndex,
      );
      this.rememberTrackMetadata(currentTrack);
      const cachedArt = this.artworkPipeline.getCached(currentTrack.path, ARTWORK_LARGE_BUCKET);
      if (cachedArt) {
        currentTrack.artworkUrl = cachedArt;
        if (this.artworkPipeline.needsLocalVerification(currentTrack.path, ARTWORK_LARGE_BUCKET)) {
          deferredArtworkPath = currentTrack.path;
        }
      } else if (!this.playbackHydrated) {
        const art = await this.getArtworkUrl(currentTrack.path, ARTWORK_LARGE_BUCKET);
        if (this.disposed || gen !== this.playbackRefreshGen) return;
        if (art) currentTrack.artworkUrl = art;
      } else if (cachedArt === undefined) {
        // Post-boot track transitions emit immediately so Now Playing and Cursor Follows
        // Playback never stall behind slow cover decode/IPC; artwork attaches asynchronously.
        deferredArtworkPath = currentTrack.path;
      }
    }

    const duration =
      rawDuration > 0
        ? rawDuration
        : currentTrack && currentTrack.duration > 0
          ? currentTrack.duration
          : 0;

    const prevTrackId = this.playback.currentTrack?.id ?? null;
    const prevStatus = this.playback.status;
    const nextTrackId = currentTrack?.id ?? null;
    const position =
      status === 'stopped'
        ? this.seekFence.reset(0, duration)
        : prevTrackId !== nextTrackId
          ? this.seekFence.reset(rawPos, duration)
          : this.seekFence.onHostPosition(rawPos, duration, status === 'playing', performance.now())
              .position;

    const cursorFollowsPlayback =
      this.cursorFollowEventEpoch === cfEpochBefore && cursorFollowRes !== null
        ? cursorFollowRes
        : this.playback.cursorFollowsPlayback;
    const playbackFollowsCursor =
      this.playbackFollowEventEpoch === pfcEpochBefore && playbackFollowRes !== null
        ? playbackFollowRes
        : this.playback.playbackFollowsCursor;

    const hasValidPlayingLocation =
      status !== 'stopped' && playingPlaylistId !== null && playingTrackIndex !== null;
    const trackIdentityChanged =
      this.playbackHydrated &&
      hasValidPlayingLocation &&
      nextTrackId !== null &&
      prevTrackId !== nextTrackId;
    const resumedFromStopped =
      this.playbackHydrated && hasValidPlayingLocation && prevStatus === 'stopped';

    if (
      hasValidPlayingLocation &&
      (this.hasPendingTrackChange || trackIdentityChanged || resumedFromStopped)
    ) {
      this.hasPendingTrackChange = false;
      this.pendingTrackChangeRetries = 0;
      if (this.pendingTrackChangeRetryTimer !== null) {
        clearTimeout(this.pendingTrackChangeRetryTimer);
        this.pendingTrackChangeRetryTimer = null;
      }
      this.trackChangeSeq += 1;
    } else if (status === 'stopped') {
      this.hasPendingTrackChange = false;
      this.pendingTrackChangeRetries = 0;
      if (this.pendingTrackChangeRetryTimer !== null) {
        clearTimeout(this.pendingTrackChangeRetryTimer);
        this.pendingTrackChangeRetryTimer = null;
      }
    } else if (this.hasPendingTrackChange) {
      // Transient missing playing index during track open: retry with a strict ceiling so
      // non-playlist files/streams can never spin an infinite 80 ms polling loop.
      if (this.pendingTrackChangeRetries >= MAX_PENDING_TRACK_CHANGE_RETRIES) {
        this.hasPendingTrackChange = false;
        this.pendingTrackChangeRetries = 0;
        if (this.pendingTrackChangeRetryTimer !== null) {
          clearTimeout(this.pendingTrackChangeRetryTimer);
          this.pendingTrackChangeRetryTimer = null;
        }
      } else if (this.pendingTrackChangeRetryTimer === null && !this.disposed) {
        this.pendingTrackChangeRetryTimer = setTimeout(() => {
          this.pendingTrackChangeRetryTimer = null;
          if (!this.disposed && this.hasPendingTrackChange) {
            this.pendingTrackChangeRetries += 1;
            void this.refreshPlayback();
          }
        }, 80);
      }
    }

    this.playbackHydrated = true;
    this.playback = {
      status,
      position,
      duration,
      volume,
      isMuted,
      order,
      cursorFollowsPlayback,
      playbackFollowsCursor,
      trackChangeSeq: this.trackChangeSeq,
      playingPlaylistId,
      playingTrackIndex,
      currentTrack,
    };
    this.listeners?.onPlaybackChange({ ...this.playback });
    this.syncCurrentTrackArtworkSubscription(currentTrack?.path ?? null);
    this.syncTrayTooltip();

    if (deferredArtworkPath) {
      this.attachDeferredCurrentTrackArtwork(deferredArtworkPath);
    }
  }

  private syncTrayTooltip(): void {
    if (!this.trayCreated || this.disposed) return;
    const next = formatTrayTooltip(this.playback);
    if (next === this.lastTrayTooltip) return;
    this.lastTrayTooltip = next;
    const trayApi = (
      fb as unknown as { tray?: { setTooltip?: (tooltip: string) => Promise<unknown> } }
    ).tray;
    if (typeof trayApi?.setTooltip === 'function') {
      void trayApi.setTooltip(next).catch(() => {});
    }
  }

  private attachDeferredCurrentTrackArtwork(targetPath: string): void {
    const targetPathKey = normalizeArtworkPathKey(targetPath);
    void this.getArtworkUrl(targetPath, ARTWORK_LARGE_BUCKET).then((art) => {
      if (
        this.disposed ||
        !this.playback.currentTrack ||
        normalizeArtworkPathKey(this.playback.currentTrack.path) !== targetPathKey
      ) {
        return;
      }
      const nextUrl = art ?? undefined;
      if (this.playback.currentTrack.artworkUrl === nextUrl) {
        return;
      }
      this.playback = {
        ...this.playback,
        currentTrack: { ...this.playback.currentTrack, artworkUrl: nextUrl },
      };
      if (nextUrl) {
        startupPerf.markFirstArtwork();
      }
      this.listeners?.onPlaybackChange({ ...this.playback });
    });
  }

  /**
   * Fast path for `foo_ui_webview2` v2.4+ `playback:trackChanged` events that carry
   * a `LocatedTrack` (`playlist` + `index`). Avoids the 9-IPC `refreshPlayback()`
   * burst and 80 ms index-retry race on track transitions; returns `false` on
   * pre-v2.4 hosts or unlocated tracks so callers fall back to `refreshPlayback()`.
   */
  private tryApplyLocatedTrackChange(raw: unknown): boolean {
    if (this.disposed || !this.playbackHydrated || !raw || typeof raw !== 'object') {
      return false;
    }
    const payload = raw as Partial<SdkTrack> & {
      playlist?: unknown;
      index?: unknown;
    };
    const hasTrackIdentity =
      (typeof payload.handle === 'string' && payload.handle.length > 0) ||
      (typeof payload.absolutePath === 'string' && payload.absolutePath.length > 0) ||
      (typeof payload.path === 'string' && payload.path.length > 0);
    if (
      !hasTrackIdentity ||
      typeof payload.playlist !== 'number' ||
      !Number.isInteger(payload.playlist) ||
      payload.playlist < 0 ||
      typeof payload.index !== 'number' ||
      !Number.isInteger(payload.index) ||
      payload.index < 0
    ) {
      return false;
    }

    const playingPlaylistId = payload.playlist;
    const playingTrackIndex = payload.index;
    const currentTrack = this.enrichCurrentTrackFromPlaylists(
      mapSdkTrack({ ...payload, index: playingTrackIndex }, playingTrackIndex),
      playingPlaylistId,
      playingTrackIndex,
    );
    this.rememberTrackMetadata(currentTrack);

    let deferredArtworkPath: string | null = null;
    const cachedArt = this.artworkPipeline.getCached(currentTrack.path, ARTWORK_LARGE_BUCKET);
    if (cachedArt) {
      currentTrack.artworkUrl = cachedArt;
      if (this.artworkPipeline.needsLocalVerification(currentTrack.path, ARTWORK_LARGE_BUCKET)) {
        deferredArtworkPath = currentTrack.path;
      }
    } else if (cachedArt === undefined) {
      deferredArtworkPath = currentTrack.path;
    }

    const duration = currentTrack.duration > 0 ? currentTrack.duration : 0;
    const position = this.seekFence.reset(0, duration);
    const status = this.playback.status === 'paused' ? 'paused' : 'playing';

    // Fence out any older in-flight refreshPlayback() so it cannot clobber this newer track.
    this.playbackRefreshGen += 1;
    this.statusEventEpoch += 1;
    this.hasPendingTrackChange = false;
    this.pendingTrackChangeRetries = 0;
    if (this.pendingTrackChangeRetryTimer !== null) {
      clearTimeout(this.pendingTrackChangeRetryTimer);
      this.pendingTrackChangeRetryTimer = null;
    }
    this.trackChangeSeq += 1;

    this.playback = {
      ...this.playback,
      status,
      position,
      duration,
      trackChangeSeq: this.trackChangeSeq,
      playingPlaylistId,
      playingTrackIndex,
      currentTrack,
    };
    this.listeners?.onPlaybackChange({ ...this.playback });
    this.syncCurrentTrackArtworkSubscription(currentTrack.path);
    this.syncTrayTooltip();

    if (deferredArtworkPath) {
      this.attachDeferredCurrentTrackArtwork(deferredArtworkPath);
    }
    return true;
  }

  private async refreshQueue(): Promise<void> {
    const gen = ++this.queueRefreshGen;
    try {
      const res = await fb.queue.get();
      if (this.disposed || gen !== this.queueRefreshGen) return;
      if (res.success && 'items' in res && Array.isArray(res.items)) {
        const items: QueueEntry[] = res.items.map((item, idx) => ({
          id: `fbq:${item.queueIndex ?? idx}:${item.handle || item.path}`,
          playlistId: typeof item.playlist === 'number' ? item.playlist : null,
          playlistIndex: typeof item.playlistItem === 'number' ? item.playlistItem : null,
          track: mapSdkTrack(item, item.playlistItem ?? idx),
        }));
        this.queueContentVersion =
          typeof res.contentVersion === 'string' ? res.contentVersion : undefined;
        this.queue = { items, count: res.count ?? items.length };
        this.listeners?.onQueueChange?.({ items: [...this.queue.items], count: this.queue.count });
      }
    } catch {
      // Optional or unsupported queue query: leave current queue state
    }
  }

  private applyPlaylistsSnapshot(
    allRes: Awaited<ReturnType<typeof fb.playlist.getAll>> | null,
    playingRes: Awaited<ReturnType<typeof fb.playlist.getPlaying>> | null,
    activeIdx: number,
  ): void {
    const playingIdx =
      playingRes &&
      playingRes.success &&
      'index' in playingRes &&
      typeof playingRes.index === 'number'
        ? playingRes.index
        : -1;

    this.activePlaylistId = Math.max(0, activeIdx);

    if (allRes && allRes.success && 'playlists' in allRes && Array.isArray(allRes.playlists)) {
      this.playlists = allRes.playlists.map((pl, idx) => ({
        id: typeof pl.index === 'number' ? pl.index : idx,
        guid:
          'guid' in pl && typeof pl.guid === 'string' && pl.guid.trim().length > 0
            ? pl.guid.trim()
            : undefined,
        name: pl.name || `Playlist ${idx + 1}`,
        trackCount: typeof pl.trackCount === 'number' ? pl.trackCount : 0,
        isActive: idx === this.activePlaylistId,
        isPlaying: idx === playingIdx,
      }));
      this.playlistHistory = prunePlaylistHistory(this.playlistHistory, this.playlists);
      const activeSummary = this.playlists.find((p) => p.id === this.activePlaylistId);
      this.playlistHistory = recordActivePlaylist(this.playlistHistory, activeSummary);
      this.listeners?.onPlaylistsChange([...this.playlists]);
    }
  }

  private async refreshPlaylists(): Promise<void> {
    const listGen = ++this.playlistListGen;
    const selectGenBefore = this.playlistSelectGen;
    const [allRes, activeRes, playingRes] = await Promise.all([
      fb.playlist.getAll(),
      fb.playlist.getActive(),
      fb.playlist.getPlaying(),
    ]);
    if (this.disposed || listGen !== this.playlistListGen) return;

    const hostActiveIdx =
      activeRes.success && 'index' in activeRes && typeof activeRes.index === 'number'
        ? activeRes.index
        : 0;
    // If a newer selectPlaylist() is currently in flight, do not revert activePlaylistId backward.
    const activeIdx =
      this.playlistSelectGen !== selectGenBefore || this.pendingSelfActivations.size > 0
        ? this.activePlaylistId
        : hostActiveIdx;
    this.applyPlaylistsSnapshot(allRes, playingRes, activeIdx);
  }

  private async fetchPlaylistPage(
    playlistId: number,
    offset: number,
    pageSize: number,
  ) {
    if (this.supportsTrackFieldProjection) {
      const page = await fb.playlist.getTracks(
        playlistId,
        offset,
        pageSize,
        PLAYLIST_TRACK_PACKED_FORMATS,
        PLAYLIST_TRACK_FIELDS,
      );
      if (
        !page.success &&
        'code' in page &&
        (page.code === 'INVALID_PARAMS' || page.code === 'NOT_SUPPORTED')
      ) {
        this.supportsTrackFieldProjection = false;
      } else {
        return page;
      }
    }
    return fb.playlist.getTracks(playlistId, offset, pageSize, PLAYLIST_TRACK_PACKED_FORMATS);
  }

  /**
   * Loads ALL tracks of `playlistId` without an arbitrary cap.
   *
   * - On warm switches (`allowCacheHit`), runs a lightweight 1-track SoR probe
   *   (`fields: ['handle']`, no Title Formatting) to verify `(playlistGuid, contentVersion, total)`.
   *   On match, returns the cached array in <1 ms with zero page IPC and zero re-render.
   * - On cold loads or version mismatches, streams the first 400 tracks for immediate paint
   *   (unless cached tracks are already on screen), then fetches the rest in large 3,000-track
   *   projected pages and commits once via strict writer fencing.
   */
  private async syncActivePlaylistTracks(
    playlistId: number,
    options: {
      allowCacheHit?: boolean;
      allowPersistentCache?: boolean;
      alreadyEmittedCache?: boolean;
      preserveCurrentUntilComplete?: boolean;
      optimisticSnapshot?: StoredPlaylistSnapshot | null;
      alreadyEmittedOptimistic?: boolean;
      onFirstPaintReady?: () => void;
      onNeedsBackgroundReconcile?: (req: {
        playlistId: number;
        gen: number;
        playlistGuid: string;
        expectedVersion: string;
        baseline: readonly Track[];
      }) => void;
    } = {},
  ): Promise<Track[]> {
    const gen = ++this.playlistLoadGen;
    const allowCacheHit = options.allowCacheHit === true;
    const allowPersistentCache = options.allowPersistentCache === true && this.playlistStore.isPersistent;
    const preserveCurrent =
      options.preserveCurrentUntilComplete === true || this.displayedPlaylistId === playlistId;
    const cached = allowCacheHit ? this.playlistCache.get(playlistId) : undefined;
    let knownTotalFromProbe: number | null = null;

    if (cached) {
      try {
        const probe = await fb.playlist.getTracks(
          playlistId,
          0,
          1,
          undefined,
          this.supportsTrackFieldProjection ? ['handle'] : undefined,
        );
        if (gen !== this.playlistLoadGen) return [];
        if (probe.success) {
          const probeTotal =
            'total' in probe && typeof probe.total === 'number' ? probe.total : -1;
          const probeVer =
            'contentVersion' in probe && typeof probe.contentVersion === 'string'
              ? probe.contentVersion
              : null;
          const probeGuid =
            'playlistGuid' in probe && typeof probe.playlistGuid === 'string'
              ? probe.playlistGuid
              : null;
          if (probeTotal >= 0) knownTotalFromProbe = probeTotal;
          if (
            probeTotal >= 0 &&
            this.playlistCache.matchesProbe(cached, {
              playlistGuid: probeGuid,
              contentVersion: probeVer,
              total: probeTotal,
            })
          ) {
            if (!options.alreadyEmittedCache && playlistId === this.activePlaylistId) {
              this.emitActivePlaylistTracks(playlistId, cached.tracks, {
                isPartial: false,
                totalTracks: cached.tracks.length,
                ...(probeGuid ? { playlistGuid: probeGuid } : {}),
              });
            }
            options.onFirstPaintReady?.();
            return cached.tracks;
          }
        }
      } catch {
        // Fall through to authoritative reload from SoR
      }
      this.playlistCache.invalidatePlaylist(playlistId);
    } else if (allowPersistentCache) {
      // Cold RAM start: run a <1 ms 1-track SoR probe to check if our persistent L2
      // IndexedDB snapshot matches `(playlistGuid, contentVersion, total)` exactly.
      const l2Start = performance.now();
      try {
        const probeStart = performance.now();
        const probe = await fb.playlist.getTracks(
          playlistId,
          0,
          1,
          undefined,
          this.supportsTrackFieldProjection ? ['handle'] : undefined,
        );
        const probeMs = performance.now() - probeStart;
        if (gen !== this.playlistLoadGen) return [];
        if (probe.success) {
          const probeTotal =
            'total' in probe && typeof probe.total === 'number' ? probe.total : -1;
          const probeVer =
            'contentVersion' in probe && typeof probe.contentVersion === 'string'
              ? probe.contentVersion
              : null;
          const probeGuid =
            'playlistGuid' in probe && typeof probe.playlistGuid === 'string'
              ? probe.playlistGuid
              : null;
          if (probeTotal >= 0) knownTotalFromProbe = probeTotal;
          if (probeTotal > 0 && probeVer && probeGuid) {
            const idbStart = performance.now();
            const snap =
              options.optimisticSnapshot &&
              options.optimisticSnapshot.playlistGuid === probeGuid
                ? options.optimisticSnapshot
                : await this.playlistStore.get(probeGuid);
            const idbMs = performance.now() - idbStart;
            if (gen !== this.playlistLoadGen) return [];
            if (
              snap &&
              snap.playlistGuid === probeGuid &&
              snap.total === probeTotal &&
              snap.tracks.length === probeTotal
            ) {
              const exactVersionMatch = snap.contentVersion === probeVer;
              let spotCheckPassed = exactVersionMatch;

              // foobar2000 generates a fresh ephemeral contentVersion GUID on each process
              // start. When version differs across restarts, run a fast 3-point handle spot
              // check (0, mid, last) before accepting the L2 snapshot + scheduling silent
              // background SoR reconciliation.
              if (!exactVersionMatch) {
                const firstHandle = extractProbeHandle(probe);
                if (trackMatchesHandle(snap.tracks[0], firstHandle)) {
                  const extraIndices: number[] = [];
                  if (probeTotal > 2) extraIndices.push(Math.floor(probeTotal / 2));
                  if (probeTotal > 1) extraIndices.push(probeTotal - 1);
                  if (extraIndices.length === 0) {
                    spotCheckPassed = true;
                  } else {
                    const spotProbes = await Promise.all(
                      extraIndices.map((idx) =>
                        fb.playlist.getTracks(
                          playlistId,
                          idx,
                          1,
                          undefined,
                          this.supportsTrackFieldProjection ? ['handle'] : undefined,
                        ),
                      ),
                    );
                    if (gen !== this.playlistLoadGen) return [];
                    spotCheckPassed = spotProbes.every((sp, i) => {
                      if (!sp.success) return false;
                      const h = extractProbeHandle(sp);
                      return trackMatchesHandle(snap.tracks[extraIndices[i]!], h);
                    });
                  }
                }
              }

              if (spotCheckPassed) {
                const status = exactVersionMatch ? 'hit' : 'hit-reconcile';
                startupPerf.recordPhase('l2Probe', l2Start, performance.now(), {
                  status,
                  probeMs,
                  idbMs,
                });
                const restored = [...snap.tracks];
                const token = this.playlistCache.beginFetch(playlistId);
                this.playlistCache.commitFetch(token, {
                  playlistGuid: probeGuid,
                  contentVersion: probeVer,
                  total: restored.length,
                  tracks: restored,
                });
                startupPerf.recordPhase('tracksAll', l2Start, performance.now(), {
                  total: restored.length,
                  pages: 0,
                  cacheHit: exactVersionMatch ? 'idb' : 'idb-reconcile',
                  probeMs,
                  idbMs,
                });
                const alreadyEmittedSame =
                  options.alreadyEmittedOptimistic === true &&
                  options.optimisticSnapshot?.playlistGuid === probeGuid;
                if (!alreadyEmittedSame && playlistId === this.activePlaylistId) {
                  this.emitActivePlaylistTracks(playlistId, restored, {
                    isPartial: false,
                    totalTracks: restored.length,
                    playlistGuid: probeGuid,
                  });
                }
                if (!exactVersionMatch) {
                  options.onNeedsBackgroundReconcile?.({
                    playlistId,
                    gen,
                    playlistGuid: probeGuid,
                    expectedVersion: probeVer,
                    baseline: restored,
                  });
                }
                options.onFirstPaintReady?.();
                return restored;
              }

              startupPerf.recordPhase('l2Probe', l2Start, performance.now(), {
                status: 'spot-mismatch',
                probeMs,
                idbMs,
                probeVer: probeVer.slice(0, 12),
                snapVer: snap.contentVersion.slice(0, 12),
              });
            } else {
              const missReason = !snap
                ? 'no-snap'
                : snap.total !== probeTotal
                  ? 'total-mismatch'
                  : 'len-mismatch';
              startupPerf.recordPhase('l2Probe', l2Start, performance.now(), {
                status: missReason,
                probeMs,
                idbMs,
              });
            }
          } else {
            startupPerf.recordPhase('l2Probe', l2Start, performance.now(), {
              status: !probeGuid ? 'no-guid' : !probeVer ? 'no-ver' : 'empty',
              probeMs,
              total: probeTotal,
            });
          }
        } else {
          startupPerf.recordPhase('l2Probe', l2Start, performance.now(), {
            status: 'probe-fail',
            probeMs,
          });
        }
      } catch {
        startupPerf.recordPhase('l2Probe', l2Start, performance.now(), {
          status: 'error',
        });
        // Fall through to authoritative IPC stream
      }
    } else if (!allowCacheHit) {
      this.playlistCache.invalidatePlaylist(playlistId);
    }

    const fetchToken = this.playlistCache.beginFetch(playlistId);
    let total = knownTotalFromProbe ?? -1;
    if (total < 0) {
      const countStart = performance.now();
      const countRes = await fb.playlist.getCount(playlistId);
      if (gen !== this.playlistLoadGen) return [];
      total = countRes.success && 'count' in countRes ? countRes.count : 0;
      startupPerf.recordPhase('tracksCount', countStart, performance.now(), { total });
    }
    if (total <= 0) {
      const empty: Track[] = [];
      if (playlistId === this.activePlaylistId) {
        this.emitActivePlaylistTracks(playlistId, empty, {
          isPartial: false,
          totalTracks: 0,
        });
      }
      options.onFirstPaintReady?.();
      return empty;
    }

    const firstPageSize = 400;
    const bulkPageSize = 3000;
    const tracksLoadStart = performance.now();

    for (let attempt = 0; attempt < 2; attempt++) {
      const attemptToken = attempt === 0 ? fetchToken : this.playlistCache.beginFetch(playlistId);
      const out: Track[] = [];
      let expectedVersion: string | null = null;
      let playlistGuid: string | null = null;
      let versionChanged = false;
      let abortedOnError = false;
      let emittedFirstPaint = false;
      let pageCount = 0;
      let totalIpcMs = 0;
      let totalMapMs = 0;

      let offset = 0;
      while (offset < total) {
        if (gen !== this.playlistLoadGen) return [];
        const pageSize = offset === 0 ? firstPageSize : bulkPageSize;
        const pageStart = performance.now();
        const page = await this.fetchPlaylistPage(playlistId, offset, pageSize);
        const pageIpcEnd = performance.now();
        const pageIpcMs = pageIpcEnd - pageStart;
        totalIpcMs += pageIpcMs;
        pageCount += 1;
        if (gen !== this.playlistLoadGen) return [];
        if (!page.success || !('tracks' in page) || !Array.isArray(page.tracks)) {
          abortedOnError = true;
          break;
        }

        const pageVer =
          'contentVersion' in page && typeof page.contentVersion === 'string'
            ? page.contentVersion
            : null;
        if (playlistGuid === null && 'playlistGuid' in page && typeof page.playlistGuid === 'string') {
          playlistGuid = page.playlistGuid;
        }
        if (expectedVersion === null && pageVer !== null) {
          expectedVersion = pageVer;
        } else if (expectedVersion !== null && pageVer !== null && pageVer !== expectedVersion) {
          versionChanged = true;
          break;
        }

        const mapStart = performance.now();
        for (let i = 0; i < page.tracks.length; i++) {
          const mapped = mapSdkTrack(page.tracks[i]!, offset + i);
          this.rememberTrackMetadata(mapped);
          out.push(mapped);
        }
        const mapEnd = performance.now();
        const pageMapMs = mapEnd - mapStart;
        totalMapMs += pageMapMs;
        if (offset === 0) {
          startupPerf.recordPhase('tracksFirstPage', pageStart, mapEnd, {
            count: page.tracks.length,
            ipcMs: pageIpcMs,
            mapMs: pageMapMs,
          });
        }

        offset += page.tracks.length;
        const reachedEnd = page.tracks.length < pageSize || offset >= total;
        if (
          !reachedEnd &&
          !emittedFirstPaint &&
          !preserveCurrent &&
          !options.alreadyEmittedCache &&
          playlistId === this.activePlaylistId
        ) {
          emittedFirstPaint = true;
          this.emitActivePlaylistTracks(playlistId, [...out], {
            isPartial: true,
            totalTracks: total,
            ...(playlistGuid ? { playlistGuid } : {}),
          });
          options.onFirstPaintReady?.();
        }

        if (page.tracks.length < pageSize) break;
      }

      if (versionChanged && attempt === 0) {
        continue;
      }

      if (!abortedOnError) {
        startupPerf.recordPhase('tracksAll', tracksLoadStart, performance.now(), {
          total: out.length,
          pages: pageCount,
          ipcMs: totalIpcMs,
          mapMs: totalMapMs,
        });
      }

      if (!abortedOnError && !versionChanged && out.length === total) {
        this.playlistCache.commitFetch(attemptToken, {
          playlistGuid,
          contentVersion: expectedVersion,
          total: out.length,
          tracks: out,
        });
        if (playlistGuid && expectedVersion && this.playlistStore.isPersistent) {
          void this.playlistStore.put({
            playlistGuid,
            playlistId,
            contentVersion: expectedVersion,
            total: out.length,
            tracks: out,
            playlists: this.playlists.length > 0 ? [...this.playlists] : undefined,
            savedAtMs: Date.now(),
          });
        }
      }

      if (!abortedOnError && gen === this.playlistLoadGen && playlistId === this.activePlaylistId) {
        this.emitActivePlaylistTracks(playlistId, out, {
          isPartial: false,
          totalTracks: out.length,
          ...(playlistGuid ? { playlistGuid } : {}),
        });
      }
      options.onFirstPaintReady?.();
      return abortedOnError
        ? (this.playlistCache.peek(playlistId)?.tracks ?? [...this.displayedTracks])
        : out;
    }

    return [];
  }

  /**
   * Silent, writer-fenced background SoR reconciliation after a cross-restart L2
   * IndexedDB snapshot hit. Never blocks `bridgeReady`, aborts immediately on any
   * user playlist switch/mutation (`playlistLoadGen` bump) or disposal, and only
   * triggers a UI update if track metadata actually differs from the L2 snapshot.
   */
  private async reconcilePlaylistInBackground(req: {
    playlistId: number;
    gen: number;
    playlistGuid: string;
    expectedVersion: string;
    baseline: readonly Track[];
  }): Promise<void> {
    const { playlistId, gen, playlistGuid, expectedVersion, baseline } = req;
    const total = baseline.length;
    if (total <= 0) return;

    const bulkPageSize = 3000;
    const out: Track[] = [];
    let offset = 0;
    // Fence acquired before page 0: a metadb patch or invalidation that lands while
    // the pages stream in bumps the epoch, so this older snapshot cannot overwrite it.
    const token = this.playlistCache.beginFetch(playlistId);

    try {
      while (offset < total) {
        if (this.disposed || gen !== this.playlistLoadGen || playlistId !== this.activePlaylistId) {
          return;
        }
        const page = await this.fetchPlaylistPage(playlistId, offset, bulkPageSize);
        if (this.disposed || gen !== this.playlistLoadGen || playlistId !== this.activePlaylistId) {
          return;
        }
        if (!page.success || !('tracks' in page) || !Array.isArray(page.tracks)) {
          return;
        }
        const pageVer =
          'contentVersion' in page && typeof page.contentVersion === 'string'
            ? page.contentVersion
            : null;
        if (pageVer && pageVer !== expectedVersion) {
          return;
        }
        for (let i = 0; i < page.tracks.length; i++) {
          const raw = page.tracks[i]!;
          const idx = typeof raw.index === 'number' ? raw.index : offset + i;
          out.push(mapSdkTrack(raw, idx));
        }
        offset += page.tracks.length;
        if (page.tracks.length < bulkPageSize) break;
      }

      if (
        this.disposed ||
        gen !== this.playlistLoadGen ||
        playlistId !== this.activePlaylistId ||
        out.length !== total ||
        !this.playlistCache.isFetchCurrent(token)
      ) {
        return;
      }

      this.playlistCache.commitFetch(token, {
        playlistGuid,
        contentVersion: expectedVersion,
        total: out.length,
        tracks: out,
      });

      if (this.playlistStore.isPersistent) {
        void this.playlistStore.put({
          playlistGuid,
          playlistId,
          contentVersion: expectedVersion,
          total: out.length,
          tracks: out,
          playlists: this.playlists.length > 0 ? [...this.playlists] : undefined,
          savedAtMs: Date.now(),
        });
      }

      if (!tracksSnapshotsEqual(baseline, out)) {
        this.emitActivePlaylistTracks(playlistId, out, {
          isPartial: false,
          totalTracks: out.length,
          playlistGuid,
        });
      }
    } catch {
      // Best-effort background reconciliation; live host events remain authoritative
    }
  }

  /**
   * Fetches specific playlist rows authoritatively from foobar2000 using the
   * exact same projection & Title Formatting as full playlist loads.
   * Prefers `playlist.getTracksAt` (single IPC round-trip per chunk) and falls
   * back to per-row `playlist.getTracks(pl, row, 1)` for small batches on older hosts.
   */
  private async fetchPlaylistRowsAt(
    playlistId: number,
    rows: readonly number[],
  ): Promise<{
    tracks: Array<Partial<SdkTrack & PlaylistTrackPartial> & { index?: number }>;
    contentVersion: string | null;
    playlistGuid: string | null;
  } | null> {
    if (rows.length === 0) {
      return { tracks: [], contentVersion: null, playlistGuid: null };
    }

    const getTracksAtFn = (
      fb.playlist as unknown as {
        getTracksAt?: typeof fb.playlist.getTracksAt;
      }
    ).getTracksAt;

    if (this.supportsGetTracksAt && typeof getTracksAtFn === 'function') {
      const collected: Array<Partial<SdkTrack & PlaylistTrackPartial> & { index?: number }> = [];
      let expectedVersion: string | null = null;
      let playlistGuid: string | null = null;
      let unsupported = false;

      for (let start = 0; start < rows.length; start += METADB_GET_TRACKS_AT_CHUNK) {
        const chunk = rows.slice(start, start + METADB_GET_TRACKS_AT_CHUNK);
        let res;
        try {
          if (this.supportsTrackFieldProjection) {
            res = await getTracksAtFn(
              playlistId,
              chunk,
              PLAYLIST_TRACK_PACKED_FORMATS,
              PLAYLIST_TRACK_FIELDS,
            );
            if (
              !res.success &&
              'code' in res &&
              (res.code === 'INVALID_PARAMS' || res.code === 'NOT_SUPPORTED')
            ) {
              const retry = await getTracksAtFn(playlistId, chunk, PLAYLIST_TRACK_PACKED_FORMATS);
              if (retry.success) {
                this.supportsTrackFieldProjection = false;
                res = retry;
              } else {
                unsupported = true;
                break;
              }
            }
          } else {
            res = await getTracksAtFn(playlistId, chunk, PLAYLIST_TRACK_PACKED_FORMATS);
          }
        } catch {
          unsupported = true;
          break;
        }

        if (!res || !res.success || !('tracks' in res) || !Array.isArray(res.tracks)) {
          const code = res && 'code' in res ? String(res.code) : '';
          if (code === 'NOT_SUPPORTED' || code === 'UNKNOWN_METHOD' || code === 'METHOD_NOT_FOUND') {
            unsupported = true;
            break;
          }
          return null;
        }

        const resVer =
          'contentVersion' in res && typeof res.contentVersion === 'string'
            ? res.contentVersion
            : null;
        const resGuid =
          'playlistGuid' in res && typeof res.playlistGuid === 'string'
            ? res.playlistGuid
            : null;

        if (playlistGuid === null && resGuid !== null) {
          playlistGuid = resGuid;
        } else if (playlistGuid !== null && resGuid !== null && resGuid !== playlistGuid) {
          return null;
        }

        if (expectedVersion === null && resVer !== null) {
          expectedVersion = resVer;
        } else if (expectedVersion !== null && resVer !== null && resVer !== expectedVersion) {
          return null;
        }

        for (const row of res.tracks) {
          collected.push(row);
        }
      }

      if (!unsupported) {
        return { tracks: collected, contentVersion: expectedVersion, playlistGuid };
      }
      this.supportsGetTracksAt = false;
    }

    if (rows.length > METADB_FALLBACK_MAX_ROWS) {
      return null;
    }

    const collected: Array<Partial<SdkTrack & PlaylistTrackPartial> & { index?: number }> = [];
    let expectedVersion: string | null = null;
    let playlistGuid: string | null = null;

    for (const rowIdx of rows) {
      let page;
      try {
        page = await this.fetchPlaylistPage(playlistId, rowIdx, 1);
      } catch {
        return null;
      }
      if (!page.success || !('tracks' in page) || !Array.isArray(page.tracks) || page.tracks.length !== 1) {
        return null;
      }
      const resVer =
        'contentVersion' in page && typeof page.contentVersion === 'string'
          ? page.contentVersion
          : null;
      const resGuid =
        'playlistGuid' in page && typeof page.playlistGuid === 'string'
          ? page.playlistGuid
          : null;

      if (playlistGuid === null && resGuid !== null) {
        playlistGuid = resGuid;
      } else if (playlistGuid !== null && resGuid !== null && resGuid !== playlistGuid) {
        return null;
      }

      if (expectedVersion === null && resVer !== null) {
        expectedVersion = resVer;
      } else if (expectedVersion !== null && resVer !== null && resVer !== expectedVersion) {
        return null;
      }

      collected.push({ ...page.tracks[0]!, index: rowIdx });
    }

    return { tracks: collected, contentVersion: expectedVersion, playlistGuid };
  }

  /**
   * Coalesces rapid `metadb:changed` events within the debounce window so
   * multi-event bursts (e.g. Properties tag edit followed by a `foo_playcount`
   * hook) never drop earlier handles.
   */
  private queueMetadbChanged(data?: {
    tracks?: Array<{ handle?: string }>;
    handles?: string[];
    truncated?: boolean;
    fromHook?: boolean;
  }): void {
    if (this.disposed) return;

    const batch = this.pendingMetadb ?? {
      handles: new Set<string>(),
      truncated: false,
      hasNonHook: false,
      hasHook: false,
    };
    this.pendingMetadb = batch;

    if (data?.fromHook) {
      batch.hasHook = true;
    } else {
      batch.hasNonHook = true;
    }

    const handles = Array.isArray(data?.handles) ? data.handles : [];
    const items = Array.isArray(data?.tracks) ? data.tracks : [];
    const incoming: string[] = [];
    for (const h of handles) {
      if (typeof h === 'string' && h.length > 0) incoming.push(h);
    }
    for (const item of items) {
      if (item && typeof item.handle === 'string' && item.handle.length > 0) {
        incoming.push(item.handle);
      }
    }

    if (data?.truncated || incoming.length === 0) {
      batch.truncated = true;
      batch.handles.clear();
    } else if (!batch.truncated) {
      for (const h of incoming) {
        batch.handles.add(h);
        if (batch.handles.size > MAX_SURGICAL_METADB_HANDLES) {
          batch.truncated = true;
          batch.handles.clear();
          break;
        }
      }
    }

    if (this.metadbRefreshTimer !== null) clearTimeout(this.metadbRefreshTimer);
    this.metadbRefreshTimer = setTimeout(() => {
      this.metadbRefreshTimer = null;
      if (!this.metadbFlushing) {
        void this.flushPendingMetadb();
      }
    }, 120);
  }

  private async flushPendingMetadb(): Promise<void> {
    if (this.disposed || this.metadbFlushing || this.pendingMetadb === null) return;
    this.metadbFlushing = true;
    const batch = this.pendingMetadb;
    this.pendingMetadb = null;

    try {
      if (batch.hasNonHook) {
        if (batch.truncated) {
          void this.artworkPipeline.clear({ includePersistent: true });
        } else {
          this.artworkPipeline.invalidatePaths(batch.handles);
        }
      }

      // Refresh now-playing and queue immediately after artwork invalidation
      void this.refreshPlayback();
      if (this.queue.count > 0) {
        void this.refreshQueue();
      }

      const patched = await this.patchCachedPlaylistsForMetadb(batch);
      if (!this.disposed && !patched) {
        this.playlistCache.invalidateAll();
        void this.syncActivePlaylistTracks(this.activePlaylistId);
      }
    } finally {
      this.metadbFlushing = false;
      if (!this.disposed && this.pendingMetadb !== null && this.metadbRefreshTimer === null) {
        void this.flushPendingMetadb();
      }
    }
  }

  /**
   * Surgically re-reads only the changed rows of cached playlists directly from
   * foobar2000 (Single System of Record) so all tag edits, cleared tags (e.g.
   * removed `ARTIST`/`ALBUM`/`TITLE`), track/disc numbers, and `foo_playcount`
   * updates match full loads 1:1 without reloading 27k+ playlists from scratch.
   * Returns `true` if handled (including per-playlist fallback reloads), `false`
   * if a full cache invalidation + active playlist reload is required.
   */
  private async patchCachedPlaylistsForMetadb(batch: PendingMetadbBatch): Promise<boolean> {
    if (batch.truncated || batch.handles.size === 0) return false;

    const activeCached = this.playlistCache.peek(this.activePlaylistId);
    if (!activeCached) return false;

    const exactHandles = batch.handles;
    const lowerHandles = new Set<string>();
    for (const h of exactHandles) {
      lowerHandles.add(h.toLowerCase());
    }

    const entries = Array.from(this.playlistCache.values());
    let activeNeedsReload = false;

    for (const entry of entries) {
      if (this.disposed) return true;

      const touchedRows: number[] = [];
      for (let i = 0; i < entry.tracks.length; i++) {
        const t = entry.tracks[i]!;
        if (
          exactHandles.has(t.id) ||
          lowerHandles.has(t.id.toLowerCase()) ||
          (t.subsong === 0 && lowerHandles.has(t.path.toLowerCase()))
        ) {
          touchedRows.push(i);
        }
      }
      if (touchedRows.length === 0) continue;

      const fetched = await this.fetchPlaylistRowsAt(entry.playlistId, touchedRows);
      if (this.disposed) return true;

      const currentEntry = this.playlistCache.peek(entry.playlistId);
      if (!currentEntry || currentEntry.epoch !== entry.epoch) {
        // A concurrent reorder/remove bumped the cache epoch while row fetches were in flight:
        // invalidate and schedule an authoritative reload instead of dropping the metadata edit.
        this.playlistCache.invalidatePlaylist(entry.playlistId);
        if (entry.playlistId === this.activePlaylistId) activeNeedsReload = true;
        continue;
      }

      if (!fetched) {
        this.playlistCache.invalidatePlaylist(entry.playlistId);
        if (entry.playlistId === this.activePlaylistId) activeNeedsReload = true;
        continue;
      }

      if (
        entry.contentVersion !== null &&
        fetched.contentVersion !== null &&
        fetched.contentVersion !== entry.contentVersion
      ) {
        this.playlistCache.invalidatePlaylist(entry.playlistId);
        if (entry.playlistId === this.activePlaylistId) activeNeedsReload = true;
        continue;
      }
      if (
        entry.playlistGuid !== null &&
        fetched.playlistGuid !== null &&
        fetched.playlistGuid !== entry.playlistGuid
      ) {
        this.playlistCache.invalidatePlaylist(entry.playlistId);
        if (entry.playlistId === this.activePlaylistId) activeNeedsReload = true;
        continue;
      }
      if (fetched.tracks.length !== touchedRows.length) {
        this.playlistCache.invalidatePlaylist(entry.playlistId);
        if (entry.playlistId === this.activePlaylistId) activeNeedsReload = true;
        continue;
      }

      const touchedSet = new Set(touchedRows);
      const updatedByRow = new Map<number, Track>();
      const missingPlaycountRows: number[] = [];
      let rowMismatch = false;

      for (let i = 0; i < fetched.tracks.length; i++) {
        const raw = fetched.tracks[i]!;
        const rowIdx = typeof raw.index === 'number' ? raw.index : touchedRows[i]!;
        if (!touchedSet.has(rowIdx) || rowIdx < 0 || rowIdx >= entry.tracks.length) {
          rowMismatch = true;
          break;
        }
        const mapped = mapSdkTrack(raw, rowIdx);
        this.rememberTrackMetadata(mapped);
        const prev = entry.tracks[rowIdx]!;
        if (mapped.id.toLowerCase() !== prev.id.toLowerCase()) {
          rowMismatch = true;
          break;
        }
        updatedByRow.set(rowIdx, mapped);

        const hasExplicitPlayCount = hasExplicitPlayCountFormat(raw);
        if (batch.hasHook && !hasExplicitPlayCount) {
          missingPlaycountRows.push(rowIdx);
        }
      }

      if (rowMismatch || updatedByRow.size !== touchedRows.length) {
        this.playlistCache.invalidatePlaylist(entry.playlistId);
        if (entry.playlistId === this.activePlaylistId) activeNeedsReload = true;
        continue;
      }

      if (missingPlaycountRows.length > 0) {
        try {
          const handlesForPc = missingPlaycountRows.map((r) => {
            const tr = updatedByRow.get(r)!;
            return tr.id || tr.path;
          });
          const pcRes = await fb.playcount.getBatch(handlesForPc);
          if (this.disposed) return true;
          if (pcRes.success && 'results' in pcRes && Array.isArray(pcRes.results)) {
            for (let i = 0; i < Math.min(missingPlaycountRows.length, pcRes.results.length); i++) {
              const rowIdx = missingPlaycountRows[i]!;
              const pc = pcRes.results[i];
              if (pc && typeof pc.playCount === 'number') {
                const tr = updatedByRow.get(rowIdx)!;
                updatedByRow.set(rowIdx, {
                  ...tr,
                  playCount: Math.max(0, Math.floor(pc.playCount)),
                });
              }
            }
          }
        } catch {
          // Optional foo_playcount component not installed
        }
      }

      const nextTracks = entry.tracks.slice();
      for (const [rowIdx, mapped] of updatedByRow) {
        nextTracks[rowIdx] = mapped;
      }

      const committed = this.playlistCache.patchCachedTracks(
        entry.playlistId,
        nextTracks,
        entry.epoch,
      );
      if (!committed) {
        this.playlistCache.invalidatePlaylist(entry.playlistId);
        if (entry.playlistId === this.activePlaylistId) activeNeedsReload = true;
        continue;
      }
      // Keep persistent L2 IDB synchronized: metadb:changed preserves playlist contentVersion,
      // so without persisting the patched snapshot, WebView reload would resurrect pre-edit tags/ratings.
      if (
        this.playlistStore.isPersistent &&
        entry.playlistGuid &&
        entry.contentVersion &&
        nextTracks.length > 0
      ) {
        void this.playlistStore.put({
          playlistGuid: entry.playlistGuid,
          playlistId: entry.playlistId,
          contentVersion: entry.contentVersion,
          total: nextTracks.length,
          tracks: nextTracks,
          playlists: this.playlists.length > 0 ? [...this.playlists] : undefined,
          savedAtMs: Date.now(),
        });
      }
      if (entry.playlistId === this.activePlaylistId) {
        this.emitActivePlaylistTracks(entry.playlistId, nextTracks, {
          isPartial: false,
          totalTracks: nextTracks.length,
          playlistGuid: entry.playlistGuid ?? undefined,
        });
      }
    }

    if (activeNeedsReload && !this.disposed) {
      void this.syncActivePlaylistTracks(this.activePlaylistId);
    }
    return true;
  }

  private wireEvents(): void {
    if (this.disposed) return;
    const onEvent = <K extends FBEventName>(
      event: K,
      handler: (data: FBEventPayloadMap[K]) => void,
    ): (() => void) =>
      fb.on(event, (data) => {
        if (this.disposed) return;
        handler(data);
      });

    this.unsubscribers.push(
      onEvent('playback:stateChanged', (data) => {
        this.statusEventEpoch += 1;
        const duration = data.duration > 0 ? data.duration : this.playback.duration;
        const position =
          data.state === 'stopped'
            ? this.seekFence.reset(0, duration)
            : this.seekFence.onHostPosition(
                data.position,
                duration,
                data.state === 'playing',
                performance.now(),
              ).position;
        this.playback = {
          ...this.playback,
          status: data.state,
          position,
          duration,
        };
        this.listeners?.onPlaybackChange({ ...this.playback });
        this.syncTrayTooltip();
      }),
      onEvent('playback:time', (data) => {
        const decision = this.seekFence.onHostPosition(
          data.position,
          this.playback.duration,
          this.playback.status === 'playing',
          performance.now(),
        );
        if (!decision.accepted && decision.position === this.playback.position) {
          return;
        }
        this.playback = { ...this.playback, position: decision.position };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }),
      onEvent('playback:seeked', (data) => {
        const nextPos = this.seekFence.onHostSeeked(
          data.position,
          this.playback.duration,
          performance.now(),
        );
        if (nextPos === null) return;
        this.playback = { ...this.playback, position: nextPos };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }),
      onEvent('playback:trackChanged', (data) => {
        if (this.tryApplyLocatedTrackChange(data)) {
          return;
        }
        this.seekFence.reset(0, 0);
        this.hasPendingTrackChange = true;
        this.pendingTrackChangeRetries = 0;
        void this.refreshPlayback();
      }),
      onEvent('playback:cursorFollowChanged', (data) => {
        const raw = data as { enabled?: unknown; value?: unknown } | undefined;
        const nextEnabled =
          typeof raw?.enabled === 'boolean'
            ? raw.enabled
            : typeof raw?.value === 'boolean'
              ? raw.value
              : Boolean(raw?.enabled);
        this.cursorFollowEventEpoch += 1;
        this.playback = {
          ...this.playback,
          cursorFollowsPlayback: nextEnabled,
        };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }),
      onEvent('playback:followCursorChanged', (data) => {
        const raw = data as { enabled?: unknown; value?: unknown } | undefined;
        const nextEnabled =
          typeof raw?.enabled === 'boolean'
            ? raw.enabled
            : typeof raw?.value === 'boolean'
              ? raw.value
              : Boolean(raw?.enabled);
        this.playbackFollowEventEpoch += 1;
        this.playback = {
          ...this.playback,
          playbackFollowsCursor: nextEnabled,
        };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }),
      onEvent('metadb:changed', (data) => {
        this.queueMetadbChanged(data);
      }),
      onEvent('playback:volumeChanged', (data) => {
        const resolved = this.volumeFence.onHostVolume(
          data.volume,
          Boolean(data.isMuted),
          performance.now(),
        );
        if (
          resolved.volume !== this.playback.volume ||
          resolved.isMuted !== this.playback.isMuted
        ) {
          this.playback = {
            ...this.playback,
            volume: resolved.volume,
            isMuted: resolved.isMuted,
          };
          this.listeners?.onPlaybackChange({ ...this.playback });
        }
      }),
      onEvent('playback:orderChanged', (data) => {
        this.orderEventEpoch += 1;
        this.playback = { ...this.playback, order: fb2kIndexToOrder(data.order) };
        this.listeners?.onPlaybackChange({ ...this.playback });
      }),
      onEvent('playlist:activated', (data) => {
        if (data.newIndex >= 0) {
          // Suppress duplicate reload when `selectPlaylist()` / `removePlaylist()` triggered setActive()
          if (this.consumeSelfActivation(data.newIndex)) {
            return;
          }
          // Ignore stale intermediate activation events while a newer self-activation is in flight
          if (this.pendingSelfActivations.size > 0 && data.newIndex !== this.activePlaylistId) {
            return;
          }
          this.invalidateCursorSyncEpoch();
          this.activePlaylistId = data.newIndex;
          const cached = this.playlistCache.get(data.newIndex);
          if (cached) {
            this.emitActivePlaylistTracks(data.newIndex, cached.tracks, {
              isPartial: false,
              totalTracks: cached.tracks.length,
              ...(cached.playlistGuid ? { playlistGuid: cached.playlistGuid } : {}),
            });
          }
          void this.refreshPlaylists();
          void this.syncActivePlaylistTracks(data.newIndex, {
            allowCacheHit: true,
            alreadyEmittedCache: Boolean(cached),
          });
        }
      }),
      onEvent('playlist:itemsAdded', (data) => {
        const target = typeof data?.playlist === 'number' ? data.playlist : this.activePlaylistId;
        this.playlistCache.invalidatePlaylist(target);
        void this.refreshPlaylists();
        if (target === this.activePlaylistId) {
          void this.syncActivePlaylistTracks(this.activePlaylistId, {
            preserveCurrentUntilComplete: true,
          });
        }
      }),
      onEvent('playlist:itemsRemoved', (data) => {
        const target = typeof data?.playlist === 'number' ? data.playlist : this.activePlaylistId;
        const evVer =
          typeof data?.contentVersion === 'string' && data.contentVersion.length > 0
            ? data.contentVersion
            : null;
        const pending = this.pendingPlaylistMutations.get(target);
        if (pending && pending.count > 0) {
          if (evVer) pending.deferredVersions.add(evVer);
          else pending.sawVersionlessEvent = true;
          return;
        }
        if (evVer && this.playlistCache.peek(target)?.contentVersion === evVer) {
          return;
        }
        this.playlistCache.invalidatePlaylist(target);
        void this.refreshPlaylists();
        if (target === this.activePlaylistId) {
          void this.syncActivePlaylistTracks(this.activePlaylistId, {
            preserveCurrentUntilComplete: true,
          });
        }
      }),
      onEvent('playlist:itemsReordered', (data) => {
        const target = typeof data?.playlist === 'number' ? data.playlist : this.activePlaylistId;
        const evVer =
          typeof data?.contentVersion === 'string' && data.contentVersion.length > 0
            ? data.contentVersion
            : null;
        const pending = this.pendingPlaylistMutations.get(target);
        if (pending && pending.count > 0) {
          if (evVer) pending.deferredVersions.add(evVer);
          else pending.sawVersionlessEvent = true;
          return;
        }
        if (evVer && this.playlistCache.peek(target)?.contentVersion === evVer) {
          return;
        }
        this.playlistCache.invalidatePlaylist(target);
        if (target === this.activePlaylistId) {
          void this.syncActivePlaylistTracks(this.activePlaylistId, {
            preserveCurrentUntilComplete: true,
          });
        }
        void this.refreshPlayback();
      }),
      onEvent('playlist:itemsReplaced', (data) => {
        const target = typeof data?.playlist === 'number' ? data.playlist : this.activePlaylistId;
        this.playlistCache.invalidatePlaylist(target);
        if (target === this.activePlaylistId) {
          void this.syncActivePlaylistTracks(this.activePlaylistId, {
            preserveCurrentUntilComplete: true,
          });
        }
      }),
      onEvent('playback:queueChanged', () => {
        void this.refreshQueue();
      }),
      onEvent('dnd:enter', (data) => {
        if (data.hasFiles) {
          this.listeners?.onExternalDragChange?.(true);
        }
      }),
      onEvent('dnd:leave', () => {
        this.listeners?.onExternalDragChange?.(false);
      }),
      onEvent('dnd:drop', () => {
        this.listeners?.onExternalDragChange?.(false);
      }),
      onEvent('playlist:created', () => {
        void this.refreshPlaylists();
      }),
      onEvent('playlist:removed', () => {
        if (this.removingPlaylistInFlight) return;
        // Removing a playlist shifts indices of subsequent playlists -> fence & resync all
        this.invalidateCursorSyncEpoch();
        this.playlistCache.invalidateAll();
        void (async () => {
          await this.refreshPlaylists();
          if (this.disposed) return;
          await this.syncActivePlaylistTracks(this.activePlaylistId, {
            allowCacheHit: false,
          });
          if (this.disposed) return;
          await this.refreshPlayback();
        })();
      }),
      onEvent('playlist:renamed', () => {
        void this.refreshPlaylists();
      }),
      onEvent('playlist:reordered', () => {
        // Playlist indices shifted -> invalidate cache, bump cursor epoch, and re-emit
        // active playlist tracks so App.tsx aligns its activePlaylistId with the shifted index.
        this.invalidateCursorSyncEpoch();
        this.playlistCache.invalidateAll();
        void (async () => {
          await this.refreshPlaylists();
          if (this.disposed) return;
          await this.syncActivePlaylistTracks(this.activePlaylistId, {
            allowCacheHit: false,
          });
          if (this.disposed) return;
          await this.refreshPlayback();
        })();
      }),
      onEvent('window:stateChanged', (data) => {
        if (data.windowId && data.windowId !== 'main') return;
        this.windowState = {
          isMaximized: Boolean(data.isMaximized),
          isFocused: Boolean(data.isActive),
          isFullscreen: Boolean(data.isFullscreen),
        };
        this.listeners?.onWindowStateChange?.({ ...this.windowState });
      }),
    );
  }
}
