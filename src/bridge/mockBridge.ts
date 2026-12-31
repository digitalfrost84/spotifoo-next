import { clampRating } from '../domain/format';
import { getActiveTranslator } from '../domain/i18n';
import { evaluateMockLibraryQuery, suggestPlaylistNameFromQuery } from '../domain/libraryQuery';
import { isShuffleFamilyOrder, stepPlaybackOrder } from '../domain/playbackOrder';
import {
  recordActivePlaylist,
  removePlaylistFromHistory,
  resolvePlaylistCloseTarget,
} from '../domain/playlistHistory';
import {
  applyRemoveToTracks,
  applyReorderToTracks,
  computeQueueMoveOrder,
  parseClipboardPaths,
} from '../domain/playlistOps';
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
import type { BridgeListeners, PlayerBridge } from './types';

function makeCoverSvg(title: string, hueA: number, hueB: number, glyph: string): string {
  const safeGlyph = glyph.replace(/[<>&"']/g, '');
  const safeSub = title.slice(0, 14).replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="hsl(${hueA},68%,28%)"/>
        <stop offset="100%" stop-color="hsl(${hueB},72%,14%)"/>
      </linearGradient>
    </defs>
    <rect width="160" height="160" fill="url(#g)"/>
    <circle cx="122" cy="38" r="44" fill="hsl(${hueA},90%,60%)" fill-opacity="0.16"/>
    <circle cx="36" cy="126" r="52" fill="hsl(${hueB},90%,55%)" fill-opacity="0.14"/>
    <text x="16" y="76" fill="#ffffff" fill-opacity="0.92" font-family="Inter,Segoe UI,sans-serif" font-size="38" font-weight="700">${safeGlyph}</text>
    <text x="16" y="138" fill="#ffffff" fill-opacity="0.72" font-family="Inter,Segoe UI,sans-serif" font-size="13" font-weight="600">${safeSub}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

interface AlbumSeed {
  artist: string;
  album: string;
  date: string;
  originalDate?: string;
  genre: string;
  codec: string;
  bitrate: number;
  sampleRate?: number;
  bitDepth?: number;
  label?: string;
  catalogNumber?: string;
  media?: string;
  releaseCountry?: string;
  dynamicRange?: string;
  replaygainAlbumGain?: string;
  replaygainAlbumPeak?: string;
  hueA: number;
  hueB: number;
  glyph: string;
  tracks: [string, number, number, number][]; // title, duration, rating, playCount
}

const DEMO_ALBUMS: AlbumSeed[] = [
  {
    artist: 'Opeth',
    album: 'Blackwater Park',
    date: '2010',
    originalDate: '2001',
    genre: 'Progressive Metal',
    codec: 'FLAC',
    bitrate: 2948,
    sampleRate: 96000,
    bitDepth: 24,
    label: 'Music On Vinyl',
    catalogNumber: 'MOVLP087',
    media: '12" Vinyl',
    releaseCountry: 'EU',
    dynamicRange: '12',
    replaygainAlbumGain: '-6.84 dB',
    replaygainAlbumPeak: '0.988553',
    hueA: 204,
    hueB: 230,
    glyph: 'OP',
    tracks: [
      ['The Leper Affinity', 623, 5, 84],
      ['Bleak', 556, 5, 112],
      ['Harvest', 361, 5, 96],
      ['The Drapery Falls', 654, 5, 104],
      ['Dirge for November', 474, 4, 41],
      ['The Funeral Portrait', 524, 4, 53],
      ['Patterns in the Ivy', 113, 4, 37],
      ['Blackwater Park', 728, 5, 89],
    ],
  },
  {
    artist: 'Porcupine Tree',
    album: 'In Absentia',
    date: '2002',
    genre: 'Progressive Rock',
    codec: 'FLAC',
    bitrate: 982,
    sampleRate: 44100,
    bitDepth: 16,
    label: 'Lava',
    catalogNumber: '7567-83604-2',
    media: 'CD',
    releaseCountry: 'US',
    replaygainAlbumGain: '-9.15 dB',
    replaygainAlbumPeak: '1.014200',
    hueA: 196,
    hueB: 262,
    glyph: 'PT',
    tracks: [
      ['Blackest Eyes', 263, 5, 118],
      ['Trains', 356, 5, 134],
      ['Lips of Ashes', 279, 4, 47],
      ['The Sound of Muzak', 299, 5, 109],
      ['Gravity Eyelids', 476, 5, 68],
      ['Wedding Nails', 393, 4, 39],
      ['Prodigal', 332, 4, 54],
      ['Strip the Soul', 441, 5, 77],
    ],
  },
  {
    artist: 'Metallica',
    album: 'Master of Puppets',
    date: '1986',
    genre: 'Thrash Metal',
    codec: 'FLAC',
    bitrate: 1024,
    replaygainAlbumGain: '-7.32 dB',
    replaygainAlbumPeak: '0.977237',
    hueA: 18,
    hueB: 356,
    glyph: 'MT',
    tracks: [
      ['Battery', 312, 5, 91],
      ['Master of Puppets', 515, 5, 146],
      ['The Thing That Should Not Be', 396, 4, 58],
      ['Welcome Home (Sanitarium)', 387, 5, 102],
      ['Disposable Heroes', 496, 5, 73],
      ['Leper Messiah', 340, 4, 45],
      ['Orion', 507, 5, 88],
      ['Damage, Inc.', 332, 4, 61],
    ],
  },
  {
    artist: 'Led Zeppelin',
    album: 'Led Zeppelin IV',
    date: '1971',
    genre: 'Classic Rock',
    codec: 'FLAC',
    bitrate: 994,
    replaygainAlbumGain: '+1.45 dB',
    replaygainAlbumPeak: '0.891251',
    hueA: 34,
    hueB: 16,
    glyph: 'LZ',
    tracks: [
      ['Black Dog', 295, 5, 97],
      ['Rock and Roll', 220, 5, 83],
      ['The Battle of Evermore', 351, 4, 49],
      ['Stairway to Heaven', 482, 5, 129],
      ['Misty Mountain Hop', 278, 4, 56],
      ['Four Sticks', 284, 4, 38],
      ['Going to California', 212, 5, 92],
      ['When the Levee Breaks', 428, 5, 114],
    ],
  },
  {
    artist: 'The Gaslight Anthem',
    album: "The '59 Sound",
    date: '2008',
    genre: 'Heartland Rock',
    codec: 'FLAC',
    bitrate: 946,
    replaygainAlbumGain: '-10.42 dB',
    replaygainAlbumPeak: '1.000000',
    hueA: 342,
    hueB: 28,
    glyph: 'GA',
    tracks: [
      ['Great Expectations', 185, 5, 86],
      ["The '59 Sound", 189, 5, 121],
      ['Old White Lincoln', 202, 5, 94],
      ['High Lonesome', 185, 4, 63],
      ['Film Noir', 209, 4, 47],
      ['Miles Davis & The Cool', 251, 5, 78],
      ['The Patient Ferris Wheel', 214, 4, 52],
      ['Even Cowgirls Get the Blues', 210, 4, 44],
    ],
  },
  {
    artist: 'Tom Petty and the Heartbreakers',
    album: 'Damn the Torpedoes',
    date: '1979',
    genre: 'Classic Rock',
    codec: 'FLAC',
    bitrate: 968,
    hueA: 8,
    hueB: 215,
    glyph: 'TP',
    tracks: [
      ['Refugee', 202, 5, 108],
      ['Here Comes My Girl', 264, 5, 89],
      ['Even the Losers', 217, 5, 95],
      ['Shadow of a Doubt (A Complex Kid)', 265, 4, 46],
      ['Century City', 225, 4, 39],
      ["Don't Do Me Like That", 164, 5, 82],
      ['You Tell Me', 274, 4, 35],
      ['Louisiana Rain', 354, 5, 67],
    ],
  },
];

const DEMO_LYRICS: Record<string, string> = {
  'Blackest Eyes': `[00:32.00] A mother sings a lullaby to a child
[00:39.00] Sometime in the future the boy goes wild
[00:46.50] And all his nerves are feeling some kind of energy
[00:54.00] A walk in the woods and I will try something upon you

(Demo lyrics preview — in foobar2000, embedded tags and .lrc files are loaded via foo_ui_webview2.)`,
  Trains: `[00:26.00] Train set and match spied under the blind
[00:32.50] Shiny and contoured, the railway winds
[00:39.00] And I've heard the sound from my cousin's bed
[00:46.00] The hiss of the train at the railway head`,
};

function buildPlaylistTracks(seeds: AlbumSeed[]): Track[] {
  const out: Track[] = [];
  let idx = 0;
  for (const alb of seeds) {
    const cover = makeCoverSvg(alb.album, alb.hueA, alb.hueB, alb.glyph);
    alb.tracks.forEach(([title, duration, rating, playCount], tIdx) => {
      out.push({
        id: `mock:${alb.artist}:${alb.album}:${tIdx}`,
        playlistIndex: idx,
        path: `D:\\Music\\${alb.artist}\\${alb.date} - ${alb.album}\\${String(tIdx + 1).padStart(2, '0')} - ${title}.flac`,
        title,
        artist: alb.artist,
        albumArtist: alb.artist,
        album: alb.album,
        trackNumber: tIdx + 1,
        discNumber: 1,
        date: alb.date,
        genre: alb.genre,
        duration,
        bitrate: alb.bitrate,
        codec: alb.codec,
        sampleRate: alb.sampleRate,
        bitDepth: alb.bitDepth,
        label: alb.label,
        catalogNumber: alb.catalogNumber,
        media: alb.media,
        releaseCountry: alb.releaseCountry,
        originalDate: alb.originalDate,
        dynamicRange: alb.dynamicRange,
        replaygainAlbumGain: alb.replaygainAlbumGain,
        replaygainAlbumPeak: alb.replaygainAlbumPeak,
        rating,
        playCount,
        artworkUrl: cover,
      });
      idx++;
    });
  }
  return out;
}

const MAX_STRESS_TRACKS = 100_000;
const DEFAULT_STRESS_TRACKS = 50_000;
const MAX_MOCK_PLAYLISTS = 200;

export function parseStressTracksParam(search: string | null | undefined): number | null {
  if (!search) return null;
  const raw = new URLSearchParams(search).get('tracks');
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.min(MAX_STRESS_TRACKS, parsed);
}

function parseMockPlaylistsParam(search: string | null | undefined): number | null {
  if (!search) return null;
  const raw = new URLSearchParams(search).get('playlists');
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.min(MAX_MOCK_PLAYLISTS, parsed);
}

let cachedStressCovers: string[] | null = null;
function getStressCoverPalette(): string[] {
  if (cachedStressCovers) return cachedStressCovers;
  cachedStressCovers = Array.from({ length: 36 }, (_, i) => {
    const hueA = (i * 47) % 360;
    const hueB = (hueA + 55) % 360;
    return makeCoverSvg(`Session ${i + 1}`, hueA, hueB, `S${String(i + 1).padStart(2, '0')}`);
  });
  return cachedStressCovers;
}

function buildStressPlaylist(count: number): Track[] {
  const out = new Array<Track>(count);
  const genres = ['Electronic', 'Ambient', 'Post-Rock', 'Jazz', 'Synthwave', 'Classical'];
  const codecs = ['FLAC', 'OPUS', 'ALAC'];
  const covers = getStressCoverPalette();
  let idx = 0;
  let albumNum = 1;
  while (idx < count) {
    const artist = `Archive Ensemble ${String(((albumNum - 1) % 35) + 1).padStart(2, '0')}`;
    const album = `Session Volume ${albumNum}`;
    const year = String(1995 + (albumNum % 31));
    const genre = genres[albumNum % genres.length]!;
    const codec = codecs[albumNum % codecs.length]!;
    const cover = covers[(albumNum - 1) % covers.length]!;
    const tracksInAlbum = Math.min(10, count - idx);
    for (let t = 1; t <= tracksInAlbum; t++) {
      out[idx] = {
        id: `stress:${albumNum}:${t}`,
        playlistIndex: idx,
        path: `D:\\Music\\Archive\\${artist}\\${album}\\${String(t).padStart(2, '0')}.flac`,
        title: `Movement ${t} (${album})`,
        artist,
        albumArtist: artist,
        album,
        trackNumber: t,
        discNumber: 1,
        date: year,
        genre,
        duration: 165 + ((idx * 37) % 240),
        bitrate: codec === 'FLAC' ? 912 : 320,
        codec,
        rating: idx % 6,
        playCount: (idx * 7) % 45,
        artworkUrl: cover,
      };
      idx++;
    }
    albumNum++;
  }
  return out;
}

export class MockBridge implements PlayerBridge {
  readonly mode = 'mock' as const;
  readonly supportsWindowControls: boolean;

  private listeners: BridgeListeners | null = null;
  private playlists: { id: number; name: string; tracks: Track[]; lazyCount?: number }[];
  private nextPlaylistId = 5;
  private undoStacks = new Map<number, Track[][]>();
  private redoStacks = new Map<number, Track[][]>();
  private activePlaylistId = 0;
  private hostFocusByPlaylist = new Map<number, number>();
  private hostFocusArmed = false;
  private playlistHistory: readonly string[] = [];
  private windowState: WindowChromeState = {
    isMaximized: false,
    isFocused: true,
    isFullscreen: false,
  };
  private mockClipboardTracks: Track[] = [];
  private playback: PlaybackState;
  private queue: QueueEntry[] = [];
  private queueSeq = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private spectrumSubscribers = new Set<{
    cb: (frame: SpectrumFrame) => void;
    bands: number;
    fps: number;
  }>();
  private spectrumTimer: ReturnType<typeof setInterval> | null = null;
  private spectrumPhase = 0;

  constructor(options?: {
    stressTracks?: number | null;
    extraPlaylists?: number | null;
    windowControls?: boolean;
  }) {
    this.supportsWindowControls =
      options?.windowControls ??
      (typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('chrome') === '1');
    const requestedStress =
      options?.stressTracks !== undefined
        ? options.stressTracks !== null && Number.isFinite(options.stressTracks) && options.stressTracks > 0
          ? Math.min(MAX_STRESS_TRACKS, Math.floor(options.stressTracks))
          : null
        : typeof window !== 'undefined'
          ? parseStressTracksParam(window.location.search)
          : null;
    const requestedPlaylists =
      options?.extraPlaylists !== undefined
        ? options.extraPlaylists !== null && Number.isFinite(options.extraPlaylists) && options.extraPlaylists > 0
          ? Math.min(MAX_MOCK_PLAYLISTS, Math.floor(options.extraPlaylists))
          : null
        : typeof window !== 'undefined'
          ? parseMockPlaylistsParam(window.location.search)
          : null;

    const stressCount = requestedStress ?? DEFAULT_STRESS_TRACKS;
    const allLibrary = buildPlaylistTracks(DEMO_ALBUMS);
    const progAndMetal = buildPlaylistTracks([DEMO_ALBUMS[0]!, DEMO_ALBUMS[1]!, DEMO_ALBUMS[2]!]);
    const favorites = allLibrary.filter((t) => t.rating >= 5).map((t, i) => ({ ...t, playlistIndex: i }));
    const speakerTest = [
      allLibrary[7]!, // Opeth - Blackwater Park
      allLibrary[9]!, // Porcupine Tree - Trains
      allLibrary[22]!, // Metallica - Orion
      allLibrary[31]!, // Led Zeppelin - When the Levee Breaks
      allLibrary[33]!, // The Gaslight Anthem - The '59 Sound
      allLibrary[40]!, // Tom Petty - Refugee
    ].map((t, i) => ({ ...t, playlistIndex: i }));

    let materializedStress: Track[] | null = null;
    const stressPlaylist: { id: number; name: string; tracks: Track[]; lazyCount?: number } = {
      id: 3,
      name: `Perf-Test (${stressCount.toLocaleString('en-US')} Tracks)`,
      lazyCount: stressCount,
      get tracks(): Track[] {
        if (materializedStress === null) {
          materializedStress = buildStressPlaylist(stressCount);
          this.lazyCount = undefined;
        }
        return materializedStress;
      },
      set tracks(next: Track[]) {
        materializedStress = next;
        this.lazyCount = undefined;
      },
    };

    this.playlists = [
      { id: 0, name: 'Default', tracks: allLibrary },
      { id: 1, name: 'Prog & Metal', tracks: progAndMetal },
      { id: 2, name: 'Rating 4 & 5', tracks: favorites },
      stressPlaylist,
      { id: 4, name: 'Speaker Test', tracks: speakerTest },
    ];

    if (requestedPlaylists !== null && requestedPlaylists > this.playlists.length) {
      for (let i = this.playlists.length; i < requestedPlaylists; i++) {
        this.playlists.push({
          id: i,
          name: `Archiv Playlist ${String(i + 1).padStart(2, '0')}`,
          tracks: progAndMetal,
        });
      }
      this.nextPlaylistId = this.playlists.length;
    }

    if (requestedStress !== null) {
      this.activePlaylistId = 3;
    }

    const initialTrack = allLibrary[8] ?? allLibrary[0] ?? null; // Porcupine Tree - Blackest Eyes
    this.playback = {
      status: 'playing',
      position: 74,
      duration: initialTrack?.duration ?? 0,
      volume: 78,
      isMuted: false,
      order: 'default',
      cursorFollowsPlayback: true,
      playbackFollowsCursor: false,
      trackChangeSeq: 0,
      playingPlaylistId: 0,
      playingTrackIndex: initialTrack?.playlistIndex ?? null,
      currentTrack: initialTrack,
    };
    this.recordCurrentActiveInHistory();
  }

  async init(listeners: BridgeListeners) {
    this.listeners = listeners;
    this.startClock();
    const active = this.findPlaylist(this.activePlaylistId) ?? this.playlists[0]!;
    this.activePlaylistId = active.id;
    return {
      playback: { ...this.playback },
      playlists: this.buildSummaries(),
      activePlaylistId: this.activePlaylistId,
      tracks: active.tracks,
      queue: this.buildQueueState(),
      windowState: { ...this.windowState },
    };
  }

  dispose(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.spectrumTimer !== null) {
      clearInterval(this.spectrumTimer);
      this.spectrumTimer = null;
    }
    this.spectrumSubscribers.clear();
    this.listeners = null;
  }

  async playPause(): Promise<void> {
    if (this.playback.status === 'playing') {
      this.playback = { ...this.playback, status: 'paused' };
    } else if (this.playback.currentTrack) {
      const startingFromStopped = this.playback.status === 'stopped';
      this.playback = {
        ...this.playback,
        status: 'playing',
        trackChangeSeq: startingFromStopped
          ? this.playback.trackChangeSeq + 1
          : this.playback.trackChangeSeq,
      };
    } else {
      await this.playTrack(this.activePlaylistId, 0);
      return;
    }
    this.emitPlayback();
  }

  async stop(): Promise<void> {
    this.playback = { ...this.playback, status: 'stopped', position: 0 };
    this.emitPlayback();
  }

  async next(): Promise<void> {
    if (this.queue.length > 0) {
      const nextQueued = this.queue.shift()!;
      this.emitQueue();
      if (
        nextQueued.playlistId !== null &&
        nextQueued.playlistIndex !== null &&
        this.playlists[nextQueued.playlistId]?.tracks[nextQueued.playlistIndex]
      ) {
        await this.playTrack(nextQueued.playlistId, nextQueued.playlistIndex);
      } else {
        this.playback = {
          ...this.playback,
          status: 'playing',
          position: 0,
          duration: nextQueued.track.duration,
          currentTrack: nextQueued.track,
        };
        this.emitPlayback();
      }
      return;
    }

    // Priority 2: foobar2000's "Playback follows cursor" (1-slot implicit queue,
    // overrides Shuffle/Random/Default when user selected a track on the active playlist).
    if (this.playback.playbackFollowsCursor && this.hostFocusArmed) {
      const activePl = this.findPlaylist(this.activePlaylistId);
      const focusIdx = this.hostFocusByPlaylist.get(this.activePlaylistId);
      if (activePl && focusIdx !== undefined && focusIdx >= 0 && focusIdx < activePl.tracks.length) {
        this.hostFocusArmed = false;
        await this.playTrack(this.activePlaylistId, focusIdx);
        return;
      }
      this.hostFocusArmed = false;
    }

    const plId = this.playback.playingPlaylistId ?? this.activePlaylistId;
    const pl = this.findPlaylist(plId);
    if (!pl || pl.tracks.length === 0) return;

    const current = this.playback.playingTrackIndex ?? -1;
    let nextIdx: number;
    if (isShuffleFamilyOrder(this.playback.order)) {
      nextIdx = Math.floor(Math.random() * pl.tracks.length);
      if (pl.tracks.length > 1 && nextIdx === current) {
        nextIdx = (nextIdx + 1) % pl.tracks.length;
      }
    } else {
      nextIdx = current + 1;
      if (nextIdx >= pl.tracks.length) {
        if (this.playback.order === 'repeat-playlist') {
          nextIdx = 0;
        } else {
          await this.stop();
          return;
        }
      }
    }
    await this.playTrack(plId, nextIdx);
  }

  async prev(): Promise<void> {
    if (this.playback.position > 4) {
      await this.seek(0);
      return;
    }
    // Priority 2: foobar2000's "Playback follows cursor" (1-slot implicit queue,
    // overrides Shuffle/Random/Default when user selected a track on the active playlist).
    if (this.playback.playbackFollowsCursor && this.hostFocusArmed) {
      const activePl = this.findPlaylist(this.activePlaylistId);
      const focusIdx = this.hostFocusByPlaylist.get(this.activePlaylistId);
      if (activePl && focusIdx !== undefined && focusIdx >= 0 && focusIdx < activePl.tracks.length) {
        this.hostFocusArmed = false;
        await this.playTrack(this.activePlaylistId, focusIdx);
        return;
      }
      this.hostFocusArmed = false;
    }

    const plId = this.playback.playingPlaylistId ?? this.activePlaylistId;
    const pl = this.findPlaylist(plId);
    if (!pl || pl.tracks.length === 0) return;
    const current = this.playback.playingTrackIndex ?? 0;
    const prevIdx = current > 0 ? current - 1 : pl.tracks.length - 1;
    await this.playTrack(plId, prevIdx);
  }

  async seek(seconds: number): Promise<void> {
    const clamped = Math.max(0, Math.min(this.playback.duration, seconds));
    this.playback = { ...this.playback, position: clamped };
    this.emitPlayback();
  }

  async setVolume(volume: number): Promise<void> {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    this.playback = { ...this.playback, volume: clamped, isMuted: clamped === 0 ? true : false };
    this.emitPlayback();
  }

  async toggleMute(): Promise<void> {
    this.playback = { ...this.playback, isMuted: !this.playback.isMuted };
    this.emitPlayback();
  }

  async cycleOrder(direction: 1 | -1 = 1): Promise<void> {
    await this.setOrder(stepPlaybackOrder(this.playback.order, direction));
  }

  async setOrder(order: PlaybackOrder): Promise<void> {
    this.playback = { ...this.playback, order };
    this.emitPlayback();
  }

  async setCursorFollowsPlayback(enabled: boolean): Promise<void> {
    this.playback = { ...this.playback, cursorFollowsPlayback: Boolean(enabled) };
    this.emitPlayback();
  }

  async setPlaybackFollowsCursor(enabled: boolean): Promise<void> {
    this.playback = { ...this.playback, playbackFollowsCursor: Boolean(enabled) };
    this.emitPlayback();
  }

  async syncPlaylistCursor(
    playlistId: number,
    focusTrackIndex: number | null,
    _selectedTrackIndices: number[],
    _totalTracksCount?: number,
  ): Promise<void> {
    if (focusTrackIndex === null || !Number.isInteger(focusTrackIndex) || focusTrackIndex < 0) {
      this.hostFocusByPlaylist.delete(playlistId);
      if (playlistId === this.activePlaylistId) {
        this.hostFocusArmed = false;
      }
      return;
    }
    this.hostFocusByPlaylist.set(playlistId, focusTrackIndex);
    if (playlistId === this.activePlaylistId) {
      this.hostFocusArmed =
        this.playback.playingPlaylistId !== playlistId ||
        this.playback.playingTrackIndex !== focusTrackIndex;
    }
  }

  async selectPlaylist(playlistId: number): Promise<Track[]> {
    const pl = this.findPlaylist(playlistId);
    if (!pl) return [];
    this.activePlaylistId = playlistId;
    this.recordCurrentActiveInHistory();
    this.emitPlaylists();
    this.listeners?.onActivePlaylistTracksChange(playlistId, pl.tracks);
    return pl.tracks;
  }

  async playTrack(playlistId: number, trackIndex: number): Promise<void> {
    const pl = this.findPlaylist(playlistId);
    const track = pl?.tracks[trackIndex];
    if (!pl || !track) return;

    if (
      playlistId === this.activePlaylistId &&
      this.hostFocusByPlaylist.get(playlistId) === trackIndex
    ) {
      this.hostFocusArmed = false;
    }
    if (this.playback.cursorFollowsPlayback) {
      this.hostFocusByPlaylist.set(playlistId, trackIndex);
    }

    this.playback = {
      ...this.playback,
      status: 'playing',
      position: 0,
      duration: track.duration,
      trackChangeSeq: this.playback.trackChangeSeq + 1,
      playingPlaylistId: playlistId,
      playingTrackIndex: trackIndex,
      currentTrack: track,
    };
    this.emitPlayback();
    this.emitPlaylists();
  }

  async setTrackRating(track: Track, rating: number): Promise<void> {
    const nextRating = clampRating(rating);
    for (const pl of this.playlists) {
      if (pl.lazyCount !== undefined) continue;
      let touched = false;
      for (let i = 0; i < pl.tracks.length; i++) {
        if (pl.tracks[i]!.path === track.path) {
          pl.tracks[i] = { ...pl.tracks[i]!, rating: nextRating };
          touched = true;
        }
      }
      if (touched && pl.id === this.activePlaylistId) {
        this.listeners?.onActivePlaylistTracksChange(pl.id, [...pl.tracks]);
      }
    }
    if (this.playback.currentTrack?.path === track.path) {
      this.playback = {
        ...this.playback,
        currentTrack: { ...this.playback.currentTrack, rating: nextRating },
      };
      this.emitPlayback();
    }
  }

  async addToQueue(playlistId: number, trackIndices: number[]): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    if (!pl) {
      return { ok: false, count: 0, message: tr.t('bridge.playlistNotFound') };
    }
    const added: QueueEntry[] = [];
    for (const idx of trackIndices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= pl.tracks.length) continue;
      const track = pl.tracks[idx]!;
      this.queueSeq += 1;
      added.push({
        id: `q:${this.queueSeq}:${track.id}`,
        playlistId,
        playlistIndex: idx,
        track,
      });
    }
    if (added.length === 0) {
      return { ok: false, count: 0, message: tr.t('bridge.noTracksSelected') };
    }
    this.queue = [...this.queue, ...added];
    this.emitQueue();
    return {
      ok: true,
      count: added.length,
      message: tr.plural(added.length, 'bridge.queueAddedOne', 'bridge.queueAddedOther', {
        total: tr.formatNumber(this.queue.length),
      }),
    };
  }

  async removeFromQueue(queueIndex: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    if (!Number.isInteger(queueIndex) || queueIndex < 0 || queueIndex >= this.queue.length) {
      return { ok: false, count: 0, message: tr.t('bridge.queueEntryNotFound') };
    }
    this.queue = this.queue.filter((_, idx) => idx !== queueIndex);
    this.emitQueue();
    return { ok: true, count: 1, message: tr.t('bridge.queueRemoved') };
  }

  async moveQueueItem(fromIndex: number, toIndex: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const order = computeQueueMoveOrder(this.queue.length, fromIndex, toIndex);
    if (!order) {
      return { ok: false, message: tr.t('bridge.queueInvalidPos') };
    }
    this.queue = order.map((idx) => this.queue[idx]!);
    this.emitQueue();
    return { ok: true, message: '' };
  }

  async clearQueue(): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const prev = this.queue.length;
    this.queue = [];
    this.emitQueue();
    return {
      ok: true,
      count: prev,
      message: prev > 0 ? tr.t('bridge.queueCleared') : tr.t('bridge.queueAlreadyEmpty'),
    };
  }

  async reorderTracks(playlistId: number, order: number[]): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    if (!pl) {
      return { ok: false, message: tr.t('bridge.playlistNotFound') };
    }
    const playingIdxForPlaylist =
      this.playback.playingPlaylistId === playlistId ? this.playback.playingTrackIndex : null;
    const result = applyReorderToTracks(pl.tracks, order, playingIdxForPlaylist);
    if (!result.applied) {
      return { ok: false, message: tr.t('bridge.reorderInvalid') };
    }

    this.pushUndoSnapshot(playlistId, pl.tracks);
    pl.tracks = result.tracks;

    if (this.playback.playingPlaylistId === playlistId) {
      const nextCurrent =
        result.nextPlayingTrackIndex !== null
          ? (pl.tracks[result.nextPlayingTrackIndex] ?? this.playback.currentTrack)
          : this.playback.currentTrack;
      this.playback = {
        ...this.playback,
        playingTrackIndex: result.nextPlayingTrackIndex,
        currentTrack: nextCurrent,
      };
      this.emitPlayback();
    }

    if (this.queue.length > 0) {
      let queueChanged = false;
      this.queue = this.queue.map((entry) => {
        if (entry.playlistId !== playlistId || entry.playlistIndex === null) return entry;
        const mapped = result.oldToNew.get(entry.playlistIndex);
        if (mapped === undefined) return entry;
        queueChanged = true;
        return {
          ...entry,
          playlistIndex: mapped,
          track: pl.tracks[mapped] ?? entry.track,
        };
      });
      if (queueChanged) this.emitQueue();
    }

    if (playlistId === this.activePlaylistId) {
      this.listeners?.onActivePlaylistTracksChange(playlistId, pl.tracks);
    }

    return { ok: true, message: tr.t('bridge.reorderDone') };
  }

  async removeTracks(playlistId: number, trackIndices: number[]): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    if (!pl) {
      return { ok: false, count: 0, message: tr.t('bridge.playlistNotFound') };
    }
    const playingIdxForPlaylist =
      this.playback.playingPlaylistId === playlistId ? this.playback.playingTrackIndex : null;
    const result = applyRemoveToTracks(pl.tracks, trackIndices, playingIdxForPlaylist);
    if (!result.changed) {
      return { ok: false, count: 0, message: tr.t('bridge.noTracksSelected') };
    }

    this.pushUndoSnapshot(playlistId, pl.tracks);
    pl.tracks = result.tracks;

    if (this.playback.playingPlaylistId === playlistId) {
      this.playback = {
        ...this.playback,
        playingTrackIndex: result.nextPlayingTrackIndex,
      };
      this.emitPlayback();
    }

    if (this.queue.length > 0) {
      const nextQueue: QueueEntry[] = [];
      let queueChanged = false;
      for (const entry of this.queue) {
        if (entry.playlistId !== playlistId || entry.playlistIndex === null) {
          nextQueue.push(entry);
          continue;
        }
        const mapped = result.oldToNew.get(entry.playlistIndex);
        if (mapped === undefined) {
          queueChanged = true;
          continue;
        }
        if (mapped !== entry.playlistIndex) queueChanged = true;
        nextQueue.push({
          ...entry,
          playlistIndex: mapped,
          track: pl.tracks[mapped] ?? entry.track,
        });
      }
      if (queueChanged) {
        this.queue = nextQueue;
        this.emitQueue();
      }
    }

    this.emitPlaylists();
    if (playlistId === this.activePlaylistId) {
      this.listeners?.onActivePlaylistTracksChange(playlistId, pl.tracks);
    }

    return {
      ok: true,
      count: result.removedCount,
      message: tr.plural(
        result.removedCount,
        'bridge.removedTracksUndoOne',
        'bridge.removedTracksUndoOther',
      ),
    };
  }

  async undoPlaylist(playlistId: number): Promise<ActionResult> {
    const pl = this.findPlaylist(playlistId);
    const stack = this.undoStacks.get(playlistId);
    if (!pl || !stack || stack.length === 0) {
      return { ok: false, message: '' };
    }
    const prev = stack.pop()!;
    const redo = this.redoStacks.get(playlistId) ?? [];
    redo.push(pl.tracks.map((t) => ({ ...t })));
    if (redo.length > 30) redo.shift();
    this.redoStacks.set(playlistId, redo);

    pl.tracks = prev;
    this.emitPlaylists();
    if (playlistId === this.activePlaylistId) {
      this.listeners?.onActivePlaylistTracksChange(playlistId, pl.tracks);
    }
    return { ok: true, message: getActiveTranslator().t('bridge.undoDone') };
  }

  async redoPlaylist(playlistId: number): Promise<ActionResult> {
    const pl = this.findPlaylist(playlistId);
    const stack = this.redoStacks.get(playlistId);
    if (!pl || !stack || stack.length === 0) {
      return { ok: false, message: '' };
    }
    const next = stack.pop()!;
    const undo = this.undoStacks.get(playlistId) ?? [];
    undo.push(pl.tracks.map((t) => ({ ...t })));
    if (undo.length > 30) undo.shift();
    this.undoStacks.set(playlistId, undo);

    pl.tracks = next;
    this.emitPlaylists();
    if (playlistId === this.activePlaylistId) {
      this.listeners?.onActivePlaylistTracksChange(playlistId, pl.tracks);
    }
    return { ok: true, message: getActiveTranslator().t('bridge.redoDone') };
  }

  async showTrackContextMenu(): Promise<void> {
    // Native foobar2000 context menu is only available inside WebView2 host
  }

  async createPlaylist(name?: string): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const id = this.nextPlaylistId++;
    const label = (
      name?.trim() || tr.t('bridge.newPlaylistDefault', { n: this.playlists.length + 1 })
    ).slice(0, 120);
    this.playlists.push({ id, name: label, tracks: [] });
    this.activePlaylistId = id;
    this.recordCurrentActiveInHistory();
    this.emitPlaylists();
    this.listeners?.onActivePlaylistTracksChange(id, []);
    return { ok: true, message: tr.t('bridge.playlistCreated', { name: label }) };
  }

  async renamePlaylist(playlistId: number, name: string): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    const clean = name.trim().slice(0, 120);
    if (!pl || !clean) return { ok: false, message: tr.t('bridge.nameEmpty') };
    pl.name = clean;
    this.emitPlaylists();
    return { ok: true, message: tr.t('bridge.playlistRenamed', { name: clean }) };
  }

  async removePlaylist(playlistId: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    if (this.playlists.length <= 1) {
      return { ok: false, message: tr.t('bridge.playlistKeepLast') };
    }
    const idx = this.playlists.findIndex((p) => p.id === playlistId);
    if (idx < 0) return { ok: false, message: tr.t('bridge.playlistNotFound') };
    const summariesBefore = this.buildSummaries();
    const removedSummary = summariesBefore[idx]!;
    const nextSummary =
      this.activePlaylistId === playlistId
        ? resolvePlaylistCloseTarget(this.playlistHistory, summariesBefore, playlistId)
        : null;
    const [removed] = this.playlists.splice(idx, 1);
    this.undoStacks.delete(playlistId);
    this.redoStacks.delete(playlistId);
    this.playlistHistory = removePlaylistFromHistory(this.playlistHistory, removedSummary, false);
    if (this.activePlaylistId === playlistId) {
      const nextPl =
        (nextSummary ? this.findPlaylist(nextSummary.id) : undefined) ??
        this.playlists[Math.min(idx, this.playlists.length - 1)]!;
      this.activePlaylistId = nextPl.id;
      this.recordCurrentActiveInHistory();
      this.listeners?.onActivePlaylistTracksChange(nextPl.id, nextPl.tracks);
    }
    this.emitPlaylists();
    return { ok: true, message: tr.t('bridge.playlistClosed', { name: removed!.name }) };
  }

  async duplicatePlaylist(playlistId: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    if (!pl) return { ok: false, message: tr.t('bridge.playlistNotFound') };
    const id = this.nextPlaylistId++;
    const name = tr.t('bridge.playlistCopySuffix', { name: pl.name });
    this.playlists.push({
      id,
      name,
      tracks: pl.tracks.map((t, i) => ({ ...t, playlistIndex: i })),
    });
    this.emitPlaylists();
    return { ok: true, message: tr.t('bridge.playlistCreated', { name }) };
  }

  async clearPlaylist(playlistId: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    if (!pl) return { ok: false, message: tr.t('bridge.playlistNotFound') };
    this.pushUndoSnapshot(playlistId, pl.tracks);
    pl.tracks = [];
    this.emitPlaylists();
    if (playlistId === this.activePlaylistId) {
      this.listeners?.onActivePlaylistTracksChange(playlistId, []);
    }
    return { ok: true, message: tr.t('bridge.playlistClearedUndo') };
  }

  async showTrackProperties(): Promise<ActionResult> {
    return { ok: true, message: getActiveTranslator().t('bridge.propertiesHostOnly') };
  }

  async openFilesDialog(): Promise<ActionResult> {
    return { ok: true, count: 0, message: getActiveTranslator().t('bridge.openFilesHostOnly') };
  }

  async openFolderDialog(): Promise<ActionResult> {
    return { ok: true, count: 0, message: getActiveTranslator().t('bridge.openFolderHostOnly') };
  }

  async showPreferences(): Promise<void> {}

  async showMainMenu(): Promise<void> {}

  async showNativeLibrarySearch(): Promise<void> {}

  async queryLibrary(
    query: string,
    opts: { sort?: string; limit?: number } = {},
  ): Promise<LibraryQueryResult> {
    const allTracks = this.playlists[0]?.tracks ?? [];
    const matches = evaluateMockLibraryQuery(allTracks, query);
    const limit = Math.max(1, Math.min(500, Math.floor(opts.limit ?? 150)));
    return {
      ok: true,
      tracks: matches.slice(0, limit).map((t, i) => ({ ...t, playlistIndex: i })),
      total: matches.length,
    };
  }

  async createAutoplaylist(name: string, query: string): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const allTracks = this.playlists[0]?.tracks ?? [];
    const matches = evaluateMockLibraryQuery(allTracks, query);
    const label = (name.trim() || suggestPlaylistNameFromQuery(query)).slice(0, 120);
    const id = this.nextPlaylistId++;
    const tracks = matches.map((t, i) => ({ ...t, playlistIndex: i }));
    this.playlists.push({ id, name: `${label} ⚡`, tracks });
    this.activePlaylistId = id;
    this.recordCurrentActiveInHistory();
    this.emitPlaylists();
    this.listeners?.onActivePlaylistTracksChange(id, tracks);
    return {
      ok: true,
      count: tracks.length,
      message: tr.t('bridge.autoplaylistCreatedCount', {
        name: label,
        count: tr.formatNumber(tracks.length),
      }),
    };
  }

  async createPlaylistFromLibraryQuery(name: string, query: string): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const allTracks = this.playlists[0]?.tracks ?? [];
    const matches = evaluateMockLibraryQuery(allTracks, query);
    const label = (name.trim() || suggestPlaylistNameFromQuery(query)).slice(0, 120);
    const id = this.nextPlaylistId++;
    const tracks = matches.map((t, i) => ({ ...t, playlistIndex: i }));
    this.playlists.push({ id, name: label, tracks });
    this.activePlaylistId = id;
    this.recordCurrentActiveInHistory();
    this.emitPlaylists();
    this.listeners?.onActivePlaylistTracksChange(id, tracks);
    return {
      ok: true,
      count: tracks.length,
      message: tr.t('bridge.staticPlaylistCreated', {
        name: label,
        count: tr.formatNumber(tracks.length),
      }),
    };
  }

  async getHostUiInfo(): Promise<HostUiInfo> {
    return {
      activeTemplate: 'spotifoo-next',
      loadedTemplate: 'spotifoo-next',
      templatesDirectory: 'C:\\foobar2000\\profile\\webview-ui',
      templates: ['spotifoo-next', 'default'],
      uiModules: [
        { guid: '{6EBCE8DE-A55C-4E09-9EFE-A8B6A66D69FD}', name: 'Default User Interface', current: false },
        { guid: '{A1B2C3D4-0000-0000-0000-000000000001}', name: 'WebView2 UI', current: true },
      ],
    };
  }

  async setWebViewTemplate(name: string): Promise<ActionResult> {
    return { ok: true, message: getActiveTranslator().t('bridge.templatePreview', { name }) };
  }

  async setUiModule(guid: string): Promise<ActionResult> {
    return { ok: true, message: getActiveTranslator().t('bridge.uiModulePreview', { guid }) };
  }

  async openTemplatesFolder(): Promise<ActionResult> {
    return { ok: true, message: getActiveTranslator().t('bridge.templatesFolderPreview') };
  }

  async copyTracksToClipboard(tracks: readonly Track[]): Promise<ActionResult> {
    const tr = getActiveTranslator();
    if (tracks.length === 0) return { ok: false, count: 0, message: '' };
    this.mockClipboardTracks = tracks.map((t) => ({ ...t }));
    const text = tracks.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title)).join('\n');
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard API may be unavailable in headless mode
    }
    const n = tracks.length;
    return { ok: true, count: n, message: tr.plural(n, 'bridge.copiedOne', 'bridge.copiedOther') };
  }

  async pasteFromClipboard(playlistId: number): Promise<ActionResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    if (!pl) return { ok: false, count: 0, message: tr.t('bridge.playlistNotFound') };
    if (this.mockClipboardTracks.length > 0) {
      this.pushUndoSnapshot(playlistId, pl.tracks);
      const base = pl.tracks.length;
      const cloned = this.mockClipboardTracks.map((t, i) => ({
        ...t,
        id: `${t.id}:paste:${Date.now()}:${i}`,
        playlistIndex: base + i,
      }));
      pl.tracks = [...pl.tracks, ...cloned];
      this.emitPlaylists();
      if (playlistId === this.activePlaylistId) {
        this.listeners?.onActivePlaylistTracksChange(playlistId, pl.tracks);
      }
      const n = cloned.length;
      return { ok: true, count: n, message: tr.plural(n, 'bridge.pastedOne', 'bridge.pastedOther') };
    }
    try {
      const text = (await navigator.clipboard?.readText()) ?? '';
      const paths = parseClipboardPaths(text);
      if (paths.length === 0) {
        return { ok: false, count: 0, message: tr.t('bridge.pasteEmpty') };
      }
      return {
        ok: true,
        count: paths.length,
        message: tr.t('bridge.pastePathsDetected', { count: tr.formatNumber(paths.length) }),
      };
    } catch {
      return { ok: false, count: 0, message: tr.t('bridge.pasteEmpty') };
    }
  }

  private findPlaylist(playlistId: number) {
    return this.playlists.find((p) => p.id === playlistId);
  }

  private pushUndoSnapshot(playlistId: number, tracks: readonly Track[]): void {
    const undo = this.undoStacks.get(playlistId) ?? [];
    undo.push(tracks.map((t) => ({ ...t })));
    if (undo.length > 30) undo.shift();
    this.undoStacks.set(playlistId, undo);
    this.redoStacks.delete(playlistId);
  }

  hasDragFiles(dataTransfer: DataTransfer | null): boolean {
    if (!dataTransfer) return false;
    return Array.from(dataTransfer.types).includes('Files') || dataTransfer.files.length > 0;
  }

  async handleExternalDrop(
    playlistId: number,
    dataTransfer: DataTransfer | null,
  ): Promise<DropResult> {
    const tr = getActiveTranslator();
    const pl = this.findPlaylist(playlistId);
    if (!pl) {
      return {
        ok: false,
        addedCount: 0,
        targetPlaylistId: playlistId,
        message: tr.t('bridge.dropTargetNotFound'),
      };
    }

    const files = dataTransfer ? Array.from(dataTransfer.files) : [];
    if (files.length === 0) {
      return {
        ok: false,
        addedCount: 0,
        targetPlaylistId: playlistId,
        message: tr.t('bridge.dropNoFiles'),
      };
    }

    const cover = makeCoverSvg('Dropped', 28, 12, 'NEW');
    const baseIdx = pl.tracks.length;
    const added: Track[] = files.map((file, i) => {
      const cleanName = file.name.replace(/\.[^.]+$/, '') || file.name;
      const ext = (file.name.split('.').pop() || 'FLAC').toUpperCase();
      return {
        id: `drop:${Date.now()}:${i}:${file.name}`,
        playlistIndex: baseIdx + i,
        path: `D:\\Dropped\\${file.name}`,
        title: cleanName,
        artist: 'Dropped Files',
        albumArtist: 'Dropped Files',
        album: 'Dropped Files',
        trackNumber: i + 1,
        discNumber: 1,
        date: String(new Date().getFullYear()),
        genre: 'Imported',
        duration: 215,
        bitrate: ext === 'MP3' ? 320 : 920,
        codec: ext.slice(0, 6),
        rating: 0,
        playCount: 0,
        artworkUrl: cover,
      };
    });

    pl.tracks = [...pl.tracks, ...added];
    this.emitPlaylists();
    if (playlistId === this.activePlaylistId) {
      this.listeners?.onActivePlaylistTracksChange(playlistId, pl.tracks);
    }

    return {
      ok: true,
      addedCount: added.length,
      targetPlaylistId: playlistId,
      message: tr.plural(added.length, 'bridge.dropAddedFileOne', 'bridge.dropAddedFileOther', {
        name: pl.name,
      }),
    };
  }

  getCachedArtworkUrl(trackPath: string): string | null | undefined {
    for (const pl of this.playlists) {
      const found = pl.tracks.find((t) => t.path === trackPath);
      if (found?.artworkUrl) return found.artworkUrl;
    }
    return undefined;
  }

  async getArtworkUrl(trackPath: string): Promise<string | null> {
    for (const pl of this.playlists) {
      const found = pl.tracks.find((t) => t.path === trackPath);
      if (found?.artworkUrl) return found.artworkUrl;
    }
    return null;
  }

  async getLyrics(trackPath?: string): Promise<string | null> {
    const tr = getActiveTranslator();
    const target = trackPath
      ? this.playlists.flatMap((p) => p.tracks).find((t) => t.id === trackPath || t.path === trackPath)
      : this.playback.currentTrack;
    if (!target) return null;
    return (
      DEMO_LYRICS[target.title] ??
      tr.t('bridge.demoLyricsFallback', {
        artist: target.artist,
        title: target.title,
        album: target.album,
        date: target.date,
      })
    );
  }

  subscribeSpectrum(
    onFrame: (frame: SpectrumFrame) => void,
    bands = 32,
    fps = 30,
  ): () => void {
    const sub = { cb: onFrame, bands, fps };
    this.spectrumSubscribers.add(sub);
    this.ensureSpectrumTimer();
    return () => {
      this.spectrumSubscribers.delete(sub);
      if (this.spectrumSubscribers.size === 0 && this.spectrumTimer !== null) {
        clearInterval(this.spectrumTimer);
        this.spectrumTimer = null;
      }
    };
  }

  async windowMinimize(): Promise<void> {}
  async windowToggleMaximize(): Promise<void> {
    this.windowState = { ...this.windowState, isMaximized: !this.windowState.isMaximized };
    this.listeners?.onWindowStateChange?.({ ...this.windowState });
  }
  async windowToggleFullscreen(): Promise<void> {
    this.windowState = { ...this.windowState, isFullscreen: !this.windowState.isFullscreen };
    this.listeners?.onWindowStateChange?.({ ...this.windowState });
  }
  async windowShowSystemMenu(): Promise<void> {}
  async windowClose(): Promise<void> {}
  async windowStartDrag(): Promise<void> {}
  async windowSetMinSize(_widthPx: number, _heightPx: number): Promise<void> {}

  private buildSummaries(): PlaylistSummary[] {
    return this.playlists.map((p) => ({
      id: p.id,
      guid: `{00000000-0000-0000-0000-${String(p.id).padStart(12, '0')}}`,
      name: p.name,
      trackCount: p.lazyCount !== undefined ? p.lazyCount : p.tracks.length,
      isActive: p.id === this.activePlaylistId,
      isPlaying: p.id === this.playback.playingPlaylistId,
    }));
  }

  private recordCurrentActiveInHistory(): void {
    const active = this.buildSummaries().find((p) => p.id === this.activePlaylistId);
    this.playlistHistory = recordActivePlaylist(this.playlistHistory, active);
  }

  private emitPlayback(): void {
    this.listeners?.onPlaybackChange({ ...this.playback });
  }

  private emitPlaylists(): void {
    this.listeners?.onPlaylistsChange(this.buildSummaries());
  }

  private buildQueueState(): QueueState {
    return {
      items: [...this.queue],
      count: this.queue.length,
    };
  }

  private emitQueue(): void {
    this.listeners?.onQueueChange?.(this.buildQueueState());
  }

  private startClock(): void {
    if (this.tickTimer !== null) return;
    this.tickTimer = setInterval(() => {
      if (this.playback.status !== 'playing') return;
      const nextPos = this.playback.position + 1;
      if (nextPos >= this.playback.duration && this.playback.duration > 0) {
        if (this.playback.order === 'repeat-track') {
          this.playback = {
            ...this.playback,
            position: 0,
            trackChangeSeq: this.playback.trackChangeSeq + 1,
          };
          this.emitPlayback();
          return;
        }
        void this.next();
      } else {
        this.playback = { ...this.playback, position: nextPos };
        this.emitPlayback();
      }
    }, 1000);
  }

  private ensureSpectrumTimer(): void {
    if (this.spectrumTimer !== null) return;
    this.spectrumTimer = setInterval(() => {
      const playing = this.playback.status === 'playing' && !this.playback.isMuted;
      this.spectrumPhase += playing ? 0.19 : 0.04;
      const volFactor = playing ? Math.max(0.15, this.playback.volume / 100) : 0;

      for (const sub of this.spectrumSubscribers) {
        const arr = new Float32Array(sub.bands);
        if (playing) {
          const beat = 0.5 + 0.5 * Math.sin(this.spectrumPhase * 1.4);
          for (let i = 0; i < sub.bands; i++) {
            const norm = i / Math.max(1, sub.bands - 1);
            const bassBias = Math.pow(1 - norm, 1.35);
            const wave =
              0.42 +
              0.33 * Math.sin(this.spectrumPhase * (1.2 + norm * 2.8) + i * 0.55) +
              0.25 * Math.cos(this.spectrumPhase * 0.7 - i * 0.31);
            const energy = Math.max(0.03, Math.min(1, (bassBias * 0.72 + 0.28) * wave * (0.65 + 0.35 * beat) * volFactor));
            arr[i] = energy;
          }
        }
        sub.cb({ bands: arr });
      }
    }, 33);
  }
}
