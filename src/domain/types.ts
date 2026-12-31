import type { ColumnWidthsEm } from './columnWidths';

export type PlaybackStatus = 'playing' | 'paused' | 'stopped';

export type PlaybackOrder =
  | 'default'
  | 'repeat-playlist'
  | 'repeat-track'
  | 'random'
  | 'shuffle-tracks'
  | 'shuffle-albums'
  | 'shuffle-folders';

export interface Track {
  /** Stable identifier (path + subsong in foobar2000, or synthetic id in mock). */
  id: string;
  /** Index inside the currently viewed playlist (0-based). */
  playlistIndex: number;
  path: string;
  /** Subsong index inside a multi-track container (e.g. embedded/external CUE); 0 for single-track files. */
  subsong?: number;
  /** Parent folder name (from foobar2000 `$directory(%path%,1)` or path fallback). */
  directory?: string;
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  trackNumber: number;
  discNumber: number;
  date: string;
  genre: string;
  /** Duration in seconds (>= 0). */
  duration: number;
  /** Bitrate in kbps (0 if unknown). */
  bitrate: number;
  codec: string;
  /** Sample rate in Hz (0 if unknown). */
  sampleRate?: number;
  /** Bit depth (e.g. 16, 24; 0 if unknown). */
  bitDepth?: number;
  /** User rating 0..5. */
  rating: number;
  playCount: number;
  /** Optional artwork data URL or fb2k://artwork URL. */
  artworkUrl?: string;
  /** Optional MusicBrainz release-group UUID from file tags (for direct Cover Art Archive lookup). */
  mbReleaseGroupId?: string;
  /** Optional MusicBrainz album/release UUID from file tags. */
  mbAlbumId?: string;
  /** Optional record label (`LABEL` / `PUBLISHER` / `ORGANIZATION`). */
  label?: string;
  /** Optional catalog number (`CATALOGNUMBER` / `CATALOG` / `CATNO`). */
  catalogNumber?: string;
  /** Optional release medium (`MEDIA` / `SOURCE` / `DISCOGS_FORMAT`). */
  media?: string;
  /** Optional release country (`RELEASECOUNTRY` / `COUNTRY`). */
  releaseCountry?: string;
  /** Optional original release date/year (`ORIGINALDATE` / `ORIGINALYEAR`). */
  originalDate?: string;
  /** Optional album dynamic range (`ALBUM DYNAMIC RANGE` / `DR`). */
  dynamicRange?: string;
  /** Optional ReplayGain album gain (`[%replaygain_album_gain%]`, e.g. `-7.42 dB`). */
  replaygainAlbumGain?: string;
  /** Optional ReplayGain album peak (`[%replaygain_album_peak%]`, e.g. `0.988553`). */
  replaygainAlbumPeak?: string;
  /** Optional truncated track comment (used for vinyl-rip detection when `MEDIA` is absent). */
  comment?: string;
  /** Raw `DISCNUMBER` tag text (preserves alpha sides like `A`/`B`/`C`/`D` and `1/2`). */
  rawDisc?: string;
  /** Optional disc/set subtitle (`DISCSUBTITLE` / `SETSUBTITLE` / `DISCNAME` / `PART`). */
  discSubtitle?: string;
  /** Raw `TRACKNUMBER` tag text (preserves vinyl side prefixes like `A1`, `B2`). */
  rawTrack?: string;
}

export interface PlaylistSummary {
  id: number;
  /** Persistent playlist GUID across reorders/deletions/restarts when reported by host. */
  guid?: string;
  name: string;
  trackCount: number;
  isActive: boolean;
  isPlaying: boolean;
}

export interface PlaybackState {
  status: PlaybackStatus;
  position: number;
  duration: number;
  /** 0..100 */
  volume: number;
  isMuted: boolean;
  order: PlaybackOrder;
  /** Live mirror of foobar2000's "Cursor follows playback" setting. */
  cursorFollowsPlayback: boolean;
  /** Live mirror of foobar2000's "Playback follows cursor" setting. */
  playbackFollowsCursor: boolean;
  /**
   * Monotonic counter incremented ONLY on genuine playback track transitions
   * (`playback:trackChanged` / starting a track). Starts at 0 on cold boot so
   * initial hydration, metadata refreshes, seeks, pauses, and reorders never
   * masquerade as a new-track transition.
   */
  trackChangeSeq: number;
  playingPlaylistId: number | null;
  playingTrackIndex: number | null;
  currentTrack: Track | null;
}

export type ResolvedColorScheme = 'dark' | 'light';

export type ColorMode = 'system' | ResolvedColorScheme;

export type ThemePresetId =
  | 'spotifoo-orange'
  | 'spotifoo-navy-lime'
  | 'spotifoo-magenta'
  | 'miami'
  | 'claw'
  | 'knot'
  | 'dash'
  | 'absolutely'
  | 'tide'
  | 'beacon'
  | 'phosphor'
  | 'crt'
  | 'manuscript'
  | 'neutral'
  | 'rams'
  | 'nord'
  | 'catppuccin'
  | 'gruvbox'
  | 'tokyo-night'
  | 'dracula'
  | 'solarized'
  | 'kanagawa'
  | 'rose-pine'
  | 'everforest'
  | 'flexoki'
  | 'phthalo'
  | 'midnight';

export type FontPresetId =
  | 'studio'
  | 'space-grotesk'
  | 'atelier'
  | 'vinyl'
  | 'figtree'
  | 'reader'
  | 'industrial'
  | 'hyperlegible'
  | 'system';

export type DensityMode = 'compact' | 'normal' | 'comfortable';

export interface WindowChromeState {
  isMaximized: boolean;
  isFocused: boolean;
  isFullscreen: boolean;
}

export type SortColumn =
  | 'trackNumber'
  | 'title'
  | 'artist'
  | 'rating'
  | 'playCount'
  | 'codec'
  | 'duration';

export type SortDirection = 'asc' | 'desc';

export interface PlaylistSortState {
  column: SortColumn;
  direction: SortDirection;
}

export interface Settings {
  schemaVersion: 1;
  language: string;
  theme: ThemePresetId;
  /** Synthesize Light & Dark theme colors on the fly from the playing track's album cover (default true). */
  adaptiveCoverTheme: boolean;
  /**
   * Opt-in (default false): when `adaptiveCoverTheme` is enabled, allow bright vs. dark
   * album covers to switch the active Light/Dark scheme automatically instead of staying
   * pinned to `colorMode` (`system` / `light` / `dark`).
   */
  adaptiveCoverAutoScheme: boolean;
  colorMode: ColorMode;
  font: FontPresetId;
  /** Overall UI zoom factor: 0.85 .. 1.60 */
  uiScale: number;
  /** Independent typography multiplier: 0.85 .. 1.50 */
  fontScale: number;
  density: DensityMode;
  showGroupHeaders: boolean;
  /** Show optional release badges (Vinyl/medium, hi-res, label/catalog, DR, ReplayGain, original year) in album headers. */
  showReleaseInfo: boolean;
  showCoverArt: boolean;
  /** Opt-in: fetch missing album covers online (local artwork always takes priority). */
  fetchOnlineCoverArt: boolean;
  /** Opt-in: fetch synced lyrics online via LRCLIB when local lyrics are missing or unsynced. */
  fetchOnlineLyrics: boolean;
  /** Automatically follow synced lyrics during playback (default true). */
  lyricsAutoScroll: boolean;
  showGridLines: boolean;
  showSpectrum: boolean;
  showPlayCount: boolean;
  showRating: boolean;
  showLyricsPanel: boolean;
  showQueuePanel: boolean;
  sidebarCollapsed: boolean;
  /** Resizable sidebar width in px (0 = use scaled default, else 170..420). */
  sidebarWidthPx: number;
  /** Stable playlist keys (`guid:...` or `id:...`) explicitly pinned to top of the sidebar. */
  pinnedPlaylistKeys: string[];
  /**
   * Explicit default-playlist marker:
   * - `null`: auto-detect canonical `"Default"` playlist
   * - `""`: explicitly disabled
   * - non-empty key: explicitly marked playlist
   */
  defaultPlaylistKey: string | null;
  /** User-resized playlist column widths in em units relative to `--root-font-px` ({} = defaults). */
  columnWidthsEm: ColumnWidthsEm;
}

export interface LayoutMetrics {
  uiScale: number;
  fontScale: number;
  rootFontPx: number;
  chromeFontPx: number;
  trackRowPx: number;
  groupHeaderPx: number;
  discDividerPx: number;
  coverPx: number;
  sidebarPx: number;
  topBarPx: number;
  bottomBarPx: number;
  minTargetPx: number;
}

export type ReleaseMedium = 'vinyl' | 'sacd' | 'dvd' | 'bluray' | 'web';

export interface AlbumReplayGainInfo {
  /** Compact formatted header label (e.g. `RG −7.4 dB`, `RG +1.2 dB`, `RG −8.1…−7.4 dB`, `RG −7.4 dB · 7/8`). */
  badgeLabel: string;
  /** Minimum parsed album gain in dB across tagged tracks. */
  minGainDb: number;
  /** Maximum parsed album gain in dB across tagged tracks. */
  maxGainDb: number;
  /** Maximum parsed album peak (linear amplitude, e.g. `0.988553`) across tagged tracks, when present. */
  maxPeak?: number;
  /** Number of tracks in this album group carrying album ReplayGain. */
  taggedCount: number;
  /** Total tracks in this album group. */
  totalCount: number;
  /** True when tagged tracks disagree after 1-decimal rounding (e.g. per-disc RG on a multi-disc album). */
  isMixed: boolean;
  /** True when only a subset of tracks carry album ReplayGain (`0 < taggedCount < totalCount`). */
  isPartial: boolean;
}

export interface AlbumReleaseInfo {
  medium?: ReleaseMedium;
  hiResLabel?: string;
  label?: string;
  catalogNumber?: string;
  country?: string;
  dynamicRange?: string;
  replayGain?: AlbumReplayGainInfo;
  originalYear?: string;
}

export interface AlbumGroupHeaderRow {
  kind: 'group';
  key: string;
  albumArtist: string;
  album: string;
  date: string;
  genre: string;
  releaseInfo?: AlbumReleaseInfo;
  trackCount: number;
  /** Playlist indices of all tracks in this group (present even when collapsed). */
  trackIndices: readonly number[];
  totalDuration: number;
  collapsed: boolean;
  firstTrackPath: string;
  artworkUrl?: string;
}

export interface DiscDividerRow {
  kind: 'disc';
  key: string;
  groupKey: string;
  /** Honest disc/side label (e.g. `Disc 1`, `Disc 2`, or `Side A` when alpha-tagged). */
  label: string;
  /** Optional disc subtitle (e.g. `Dawn to Dusk`, `Bonus CD`). */
  subtitle?: string;
  trackCount: number;
  totalDuration: number;
  /** First playlist index belonging to this disc (used for scroll-anchor recovery). */
  firstPlaylistIndex: number;
  firstTrackPath: string;
}

export interface TrackDisplayRow {
  kind: 'track';
  key: string;
  track: Track;
  groupKey: string;
  stripeIndex: number;
}

export type DisplayRow = AlbumGroupHeaderRow | DiscDividerRow | TrackDisplayRow;

export interface SpectrumFrame {
  /** Normalized magnitudes in [0, 1]. */
  bands: Float32Array;
}

export interface DropResult {
  ok: boolean;
  addedCount: number;
  targetPlaylistId: number;
  message: string;
}

export interface QueueEntry {
  id: string;
  playlistId: number | null;
  playlistIndex: number | null;
  track: Track;
}

export interface QueueState {
  items: QueueEntry[];
  count: number;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  count?: number;
}

export interface UiModuleInfo {
  guid: string;
  name: string;
  current: boolean;
}

export interface HostUiInfo {
  /** Currently configured global WebView2 template name (empty if unknown). */
  activeTemplate: string;
  /** Template folder actually loaded into this window (empty if unknown or devServer). */
  loadedTemplate: string;
  /** Absolute path to `<profile>\\webview-ui` when reported by the host. */
  templatesDirectory: string;
  /** Usable WebView2 templates (populated on foo_ui_webview2 >= 2.3.0). */
  templates: string[];
  /** Registered foobar2000 UI modules (Default UI, Columns UI, WebView2 UI, …; >= 2.3.0). */
  uiModules: UiModuleInfo[];
}

export interface LibraryQueryResult {
  ok: boolean;
  /** Preview tracks returned up to `limit`. */
  tracks: Track[];
  /** Total matching tracks in the Media Library (may exceed `tracks.length`). */
  total: number;
  error?: string;
}
