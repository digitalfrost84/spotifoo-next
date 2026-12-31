import type {
  ActionResult,
  DropResult,
  HostUiInfo,
  LibraryQueryResult,
  PlaybackOrder,
  PlaybackState,
  PlaylistSummary,
  QueueState,
  SpectrumFrame,
  Track,
  WindowChromeState,
} from '../domain/types';

import type { ArtworkCacheStats, ArtworkWarmProgress } from './artworkCache';
import type { OnlineLyricsQuery } from './onlineLyricsProvider';

export type { ArtworkCacheStats, ArtworkWarmProgress, OnlineLyricsQuery };

export type BridgeMode = 'webview2' | 'mock';

export type PlaybackClockChangeReason = 'start' | 'seek' | 'state' | 'track' | 'resync';

/**
 * High-resolution playback clock backed by the host's sub-second position feed
 * (`playback:timeHighRes` + `hostTime` via `foo-webview-sdk` `PlaybackClock`).
 */
export interface PlaybackClockHandle {
  /** Estimated audible playback position in seconds at the current instant. */
  position(): number;
  /** Subscribe to discrete clock jumps (start, seek, state, track, resync). */
  onChange(listener: (reason: PlaybackClockChangeReason) => void): () => void;
  /** Release host event subscriptions when the consumer unmounts. */
  dispose(): void;
}

export interface ActivePlaylistTracksMeta {
  /** True while progressive paging is still streaming remaining chunks from host. */
  isPartial?: boolean;
  /** Authoritative total track count reported by host for this playlist. */
  totalTracks?: number;
  /** Stable playlist GUID when already known (avoids key flip before sidebar list loads). */
  playlistGuid?: string;
}

export interface TrackContextMenuContext {
  /** Playlist containing `trackIndices` (enables zero-disk-I/O `mode: 'selection'` fast path). */
  readonly playlistId: number;
  /** 0-based playlist indices of the target tracks inside `playlistId`. */
  readonly trackIndices: number[];
  /** Optional focused playlist track index to keep host cursor in sync. */
  readonly focusTrackIndex?: number | null;
  /** Total track count in `playlistId` (enables O(1) `selectAll` fast path). */
  readonly totalTracksCount?: number;
}

export interface BridgeListeners {
  onPlaybackChange: (state: PlaybackState) => void;
  onPlaylistsChange: (playlists: PlaylistSummary[]) => void;
  onActivePlaylistTracksChange: (
    playlistId: number,
    tracks: Track[],
    meta?: ActivePlaylistTracksMeta,
  ) => void;
  onQueueChange?: (queue: QueueState) => void;
  onExternalDragChange?: (active: boolean) => void;
  onWindowStateChange?: (state: WindowChromeState) => void;
}

/**
 * Decoupled player backend interface.
 *
 * All foobar2000 WebView2 SDK specifics live behind this boundary so the UI
 * stays testable in any browser and portable if the host component ever changes.
 */
export interface PlayerBridge {
  readonly mode: BridgeMode;
  readonly supportsWindowControls: boolean;

  init(listeners: BridgeListeners): Promise<{
    playback: PlaybackState;
    playlists: PlaylistSummary[];
    activePlaylistId: number;
    tracks: Track[];
    queue: QueueState;
    windowState: WindowChromeState;
  }>;
  dispose(): void;

  // Playback
  playPause(): Promise<void>;
  stop(): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  seek(seconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  toggleMute(): Promise<void>;
  cycleOrder(direction?: 1 | -1): Promise<void>;
  setOrder(order: PlaybackOrder): Promise<void>;
  setCursorFollowsPlayback(enabled: boolean): Promise<void>;
  setPlaybackFollowsCursor(enabled: boolean): Promise<void>;

  // Playlists, Queue & Tracks
  selectPlaylist(playlistId: number): Promise<Track[]>;
  syncPlaylistCursor(
    playlistId: number,
    focusTrackIndex: number | null,
    selectedTrackIndices: number[],
    totalTracksCount?: number,
  ): Promise<void>;
  playTrack(playlistId: number, trackIndex: number): Promise<void>;
  setTrackRating(track: Track, rating: number): Promise<void>;
  addToQueue(playlistId: number, trackIndices: number[]): Promise<ActionResult>;
  removeFromQueue(queueIndex: number): Promise<ActionResult>;
  moveQueueItem(fromIndex: number, toIndex: number): Promise<ActionResult>;
  clearQueue(): Promise<ActionResult>;
  reorderTracks(playlistId: number, order: number[]): Promise<ActionResult>;
  removeTracks(playlistId: number, trackIndices: number[]): Promise<ActionResult>;
  createPlaylist(name?: string): Promise<ActionResult>;
  renamePlaylist(playlistId: number, name: string): Promise<ActionResult>;
  removePlaylist(playlistId: number): Promise<ActionResult>;
  duplicatePlaylist(playlistId: number): Promise<ActionResult>;
  clearPlaylist(playlistId: number): Promise<ActionResult>;
  undoPlaylist(playlistId: number): Promise<ActionResult>;
  redoPlaylist(playlistId: number): Promise<ActionResult>;
  showTrackContextMenu(
    handles: string[],
    clientX: number,
    clientY: number,
    context?: TrackContextMenuContext,
  ): Promise<void>;
  showTrackProperties(playlistId: number, trackIndices: number[]): Promise<ActionResult>;
  openFilesDialog(playlistId: number): Promise<ActionResult>;
  openFolderDialog(playlistId: number): Promise<ActionResult>;
  showPreferences(): Promise<void>;
  showMainMenu(screenX?: number, screenY?: number): Promise<void>;
  showNativeLibrarySearch(query?: string): Promise<void>;
  queryLibrary(query: string, opts?: { sort?: string; limit?: number }): Promise<LibraryQueryResult>;
  createAutoplaylist(
    name: string,
    query: string,
    sort?: string,
    keepSorted?: boolean,
  ): Promise<ActionResult>;
  createPlaylistFromLibraryQuery(
    name: string,
    query: string,
    sort?: string,
  ): Promise<ActionResult>;
  getHostUiInfo(): Promise<HostUiInfo>;
  setWebViewTemplate(name: string): Promise<ActionResult>;
  setUiModule(guid: string): Promise<ActionResult>;
  openTemplatesFolder(path?: string): Promise<ActionResult>;
  copyTracksToClipboard(tracks: readonly Track[]): Promise<ActionResult>;
  pasteFromClipboard(playlistId: number): Promise<ActionResult>;

  // External Drag & Drop (files / folders into a playlist)
  hasDragFiles(dataTransfer: DataTransfer | null): boolean;
  handleExternalDrop(playlistId: number, dataTransfer: DataTransfer | null): Promise<DropResult>;

  // Media enrichments
  getCachedArtworkUrl?(trackPath: string, maxSize?: number): string | null | undefined;
  /** Synchronizes the visible + overscan viewport with L2 IndexedDB hydration & bounded host fetches. */
  syncArtworkViewport?(
    visiblePaths: readonly string[],
    overscanPaths?: readonly string[],
    maxSize?: number,
    options?: { deferHostFetch?: boolean; deferOnlineFetch?: boolean },
  ): Promise<void>;
  /** Subscribes a single cover thumbnail to L1/L2 resolution or invalidation without full-list re-renders. */
  subscribeArtwork?(trackPath: string, maxSize: number | undefined, listener: () => void): () => void;
  getArtworkUrl(trackPath: string, maxSize?: number): Promise<string | null>;
  getArtworkCacheStats?(): Promise<ArtworkCacheStats>;
  clearArtworkCache?(): Promise<ActionResult>;
  /** Pre-warms persistent L2 IndexedDB with local album covers (active playlist first, then remaining playlists). */
  warmArtworkCache?(): Promise<ActionResult>;
  /** Cancels an active background cover-cache warm run, keeping covers already persisted. */
  cancelArtworkWarm?(): void;
  /** Synchronous snapshot of current background cover-cache warm progress. */
  getArtworkWarmProgress?(): ArtworkWarmProgress;
  /** Subscribes to background cover-cache warm progress updates. */
  subscribeArtworkWarmProgress?(listener: (progress: ArtworkWarmProgress) => void): () => void;
  /** Enables or disables the opt-in online artwork fallback (local art always takes priority). */
  setOnlineArtworkEnabled?(enabled: boolean): void;
  /** Enables or disables the opt-in online synced lyrics fallback (local synced LRC always wins). */
  setOnlineLyricsEnabled?(enabled: boolean): void;
  getLyrics(trackPath?: string, meta?: OnlineLyricsQuery): Promise<string | null>;
  /**
   * Acquires a live high-resolution playback clock for sub-second sync (e.g. lyrics).
   * Returns `null` when the bridge has no native high-res clock (browser preview / mock).
   */
  acquirePlaybackClock?(): PlaybackClockHandle | null;
  subscribeSpectrum(
    onFrame: (frame: SpectrumFrame) => void,
    bands?: number,
    fps?: number,
  ): () => void;

  // Standalone window controls (no-op in browser preview or panel mode)
  windowMinimize(): Promise<void>;
  windowToggleMaximize(): Promise<void>;
  windowToggleFullscreen(): Promise<void>;
  windowShowSystemMenu(clientX: number, clientY: number): Promise<void>;
  windowClose(): Promise<void>;
  windowStartDrag(): Promise<void>;
  /** Enforce the native minimum window size (CSS px / DIPs); no-op in panel/browser mode. */
  windowSetMinSize(widthPx: number, heightPx: number): Promise<void>;
}
