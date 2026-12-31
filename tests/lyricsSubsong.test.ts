import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdkMocks = vi.hoisted(() => ({
  lyricsGet: vi.fn(),
  getMode: vi.fn(),
  getState: vi.fn(),
  getPlayerState: vi.fn(),
  getPosition: vi.fn(),
  getCurrentTrack: vi.fn(),
  getVolume: vi.fn(),
  getOrder: vi.fn(),
  getPlayingPlaylist: vi.fn(),
  getCurrentTrackIndex: vi.fn(),
  getQueue: vi.fn(),
  getAllPlaylists: vi.fn(),
  getActivePlaylist: vi.fn(),
  getPlayingPlaylistMeta: vi.fn(),
  getPlaylistCount: vi.fn(),
  getPlaylistTracks: vi.fn(),
  getCursorFollowPlayback: vi.fn(),
  getPlaybackFollowCursor: vi.fn(),
  setReservedKeys: vi.fn(),
  trayCreate: vi.fn(),
  traySetTooltip: vi.fn(),
  trayDestroy: vi.fn(),
  on: vi.fn(),
}));

vi.mock('foo-webview-sdk', () => ({
  default: {
    lyrics: {
      get: sdkMocks.lyricsGet,
    },
    ui: {
      getMode: sdkMocks.getMode,
      getState: sdkMocks.getState,
    },
    player: {
      getState: sdkMocks.getPlayerState,
      getPosition: sdkMocks.getPosition,
      getCurrentTrack: sdkMocks.getCurrentTrack,
      getVolume: sdkMocks.getVolume,
      getOrder: sdkMocks.getOrder,
      getPlayingPlaylist: sdkMocks.getPlayingPlaylist,
      getCurrentTrackIndex: sdkMocks.getCurrentTrackIndex,
    },
    queue: {
      get: sdkMocks.getQueue,
    },
    playlist: {
      getAll: sdkMocks.getAllPlaylists,
      getActive: sdkMocks.getActivePlaylist,
      getPlaying: sdkMocks.getPlayingPlaylistMeta,
      getCount: sdkMocks.getPlaylistCount,
      getTracks: sdkMocks.getPlaylistTracks,
    },
    config: {
      getCursorFollowPlayback: sdkMocks.getCursorFollowPlayback,
      getPlaybackFollowCursor: sdkMocks.getPlaybackFollowCursor,
    },
    keyboard: {
      setReservedKeys: sdkMocks.setReservedKeys,
    },
    tray: {
      create: sdkMocks.trayCreate,
      setTooltip: sdkMocks.traySetTooltip,
      destroy: sdkMocks.trayDestroy,
    },
    on: sdkMocks.on,
  },
}));

import { MockBridge } from '../src/bridge/mockBridge';
import { OnlineLyricsProvider } from '../src/bridge/onlineLyricsProvider';
import { WebView2Bridge } from '../src/bridge/webview2Bridge';
import {
  hostGetLyrics,
  normalizeLyricsTrackKey,
  resolveTrackLyricsHandle,
} from '../src/bridge/webview2HostActions';
import type { Track } from '../src/domain/types';
import { buildLyricsRequestKey, resolveLyricsTrackKey } from '../src/ui/LyricsDrawer';

function makeCueSubsongTrack(subsong: 1 | 2, overrides: Partial<Track> = {}): Track {
  const sharedPath = 'D:\\Music\\Pink Floyd\\1973 - The Dark Side of the Moon\\CDImage.flac';
  const isFirst = subsong === 1;
  return {
    id: `${sharedPath}|subsong:${subsong}`,
    playlistIndex: subsong - 1,
    path: sharedPath,
    subsong,
    title: isFirst ? 'Speak to Me' : 'Breathe (In the Air)',
    artist: 'Pink Floyd',
    albumArtist: 'Pink Floyd',
    album: 'The Dark Side of the Moon',
    trackNumber: subsong,
    discNumber: 1,
    date: '1973',
    genre: 'Progressive Rock',
    duration: isFirst ? 68 : 169,
    bitrate: 950,
    codec: 'FLAC',
    rating: 5,
    playCount: 10,
    ...overrides,
  };
}

describe('CUE / multi-subsong lyrics keying & host forwarding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sdkMocks.lyricsGet.mockResolvedValue({ success: false, code: 'NOT_FOUND' });
    sdkMocks.getMode.mockResolvedValue({ success: true, mode: 'panel' });
    sdkMocks.getState.mockResolvedValue({
      success: true,
      maximized: false,
      focused: true,
      fullscreen: false,
    });
    sdkMocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
    sdkMocks.getPosition.mockResolvedValue({ success: true, position: 0, duration: 169 });
    sdkMocks.getCurrentTrack.mockResolvedValue({ success: true, track: null });
    sdkMocks.getVolume.mockResolvedValue({ success: true, volume: 100, isMuted: false });
    sdkMocks.getOrder.mockResolvedValue({ success: true, order: 0 });
    sdkMocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: 0 });
    sdkMocks.getCurrentTrackIndex.mockResolvedValue({ success: true, playlist: 0, index: 0 });
    sdkMocks.getQueue.mockResolvedValue({ success: true, items: [], count: 0 });
    sdkMocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [{ index: 0, name: 'Default', trackCount: 2 }],
    });
    sdkMocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    sdkMocks.getPlayingPlaylistMeta.mockResolvedValue({ success: true, index: 0 });
    sdkMocks.getPlaylistCount.mockResolvedValue({ success: true, count: 0 });
    sdkMocks.getPlaylistTracks.mockResolvedValue({ success: true, tracks: [], total: 0 });
    sdkMocks.getCursorFollowPlayback.mockResolvedValue({ success: true, value: false });
    sdkMocks.getPlaybackFollowCursor.mockResolvedValue({ success: true, value: false });
    sdkMocks.setReservedKeys.mockResolvedValue({ success: true });
    sdkMocks.on.mockReturnValue(() => {});
  });

  it('derives distinct LyricsDrawer request keys across subsong 1 -> 2 transitions on one audio file', () => {
    const sub1 = makeCueSubsongTrack(1);
    const sub2 = makeCueSubsongTrack(2);

    expect(sub1.path).toBe(sub2.path);
    expect(resolveLyricsTrackKey(sub1)).toBe(`${sub1.path}|subsong:1`);
    expect(resolveLyricsTrackKey(sub2)).toBe(`${sub2.path}|subsong:2`);
    expect(buildLyricsRequestKey(sub1, true)).not.toBe(buildLyricsRequestKey(sub2, true));
    expect(buildLyricsRequestKey(sub1, false)).not.toBe(buildLyricsRequestKey(sub1, true));
    expect(resolveLyricsTrackKey(null)).toBeNull();
    expect(buildLyricsRequestKey(null, true)).toBeNull();

    // Synthesizes |subsong:N if a caller omits it from track.id when track.subsong > 0
    const bareIdSub2 = makeCueSubsongTrack(2, { id: sub2.path });
    expect(resolveLyricsTrackKey(bareIdSub2)).toBe(`${sub2.path}|subsong:2`);
    expect(resolveTrackLyricsHandle(bareIdSub2)).toBe(`${sub2.path}|subsong:2`);
  });

  it('forwards |subsong:N handles to fb.lyrics.get and isolates subsong 1 -> 2 local results', async () => {
    const sub1 = makeCueSubsongTrack(1);
    const sub2 = makeCueSubsongTrack(2);

    sdkMocks.lyricsGet.mockImplementation(async (pathArg?: string) => {
      if (pathArg?.endsWith('|subsong:1')) {
        return { success: true, lyrics: '[00:05.00] Subsong 1 local synced line' };
      }
      if (pathArg?.endsWith('|subsong:2')) {
        return { success: true, lyrics: '[00:12.00] Subsong 2 local synced line' };
      }
      return { success: true, lyrics: '[00:00.00] Wrong bare-container subsong 0 lyrics' };
    });

    const fetchSpy = vi.fn();
    const online = new OnlineLyricsProvider({ fetchImpl: fetchSpy as unknown as typeof fetch });

    const lrc1 = await hostGetLyrics(
      resolveLyricsTrackKey(sub1) ?? undefined,
      {
        artist: sub1.artist,
        title: sub1.title,
        album: sub1.album,
        durationSec: sub1.duration,
        allowOnline: true,
      },
      sub1,
      online,
      () => true,
      () => false,
    );
    const lrc2 = await hostGetLyrics(
      resolveLyricsTrackKey(sub2) ?? undefined,
      {
        artist: sub2.artist,
        title: sub2.title,
        album: sub2.album,
        durationSec: sub2.duration,
        allowOnline: true,
      },
      sub2,
      online,
      () => true,
      () => false,
    );

    expect(sdkMocks.lyricsGet).toHaveBeenNthCalledWith(1, `${sub1.path}|subsong:1`);
    expect(sdkMocks.lyricsGet).toHaveBeenNthCalledWith(2, `${sub2.path}|subsong:2`);
    expect(lrc1).toBe('[00:05.00] Subsong 1 local synced line');
    expect(lrc2).toBe('[00:12.00] Subsong 2 local synced line');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('preserves |subsong:N during currentTrack fallback matching and online LRCLIB subsong 1 -> 2 lookup', async () => {
    const sub1 = makeCueSubsongTrack(1);
    const sub2 = makeCueSubsongTrack(2);

    expect(normalizeLyricsTrackKey('D:/Music/CDImage.flac|subsong:1')).not.toBe(
      normalizeLyricsTrackKey('D:\\Music\\CDImage.flac|subsong:2'),
    );

    const requestedUrls: string[] = [];
    const online = new OnlineLyricsProvider({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('Speak+to+Me')) {
          return new Response(
            JSON.stringify({
              artistName: 'Pink Floyd',
              trackName: 'Speak to Me',
              albumName: 'The Dark Side of the Moon',
              duration: 68,
              syncedLyrics: '[00:10.00] Ticking away the moments that make up a dull day',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('Breathe')) {
          return new Response(
            JSON.stringify({
              artistName: 'Pink Floyd',
              trackName: 'Breathe (In the Air)',
              albumName: 'The Dark Side of the Moon',
              duration: 169,
              syncedLyrics: '[00:14.50] Breathe, breathe in the air',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch,
    });

    // When currentTrack has already moved to subsong 2, an un-metadata'd call for subsong 1
    // MUST NOT borrow subsong 2's metadata via stripped artwork path normalization.
    const staleFallback = await hostGetLyrics(
      `${sub1.path}|subsong:1`,
      undefined,
      sub2,
      online,
      () => true,
      () => false,
    );
    expect(staleFallback).toBeNull();
    expect(requestedUrls).toHaveLength(0);

    // Matching |subsong:2 handle (even with forward slashes / mixed case) resolves subsong 2 online
    const sub2SlashHandle = sub2.id.replace(/\\/g, '/');
    const sub2Online = await hostGetLyrics(
      sub2SlashHandle,
      undefined,
      sub2,
      online,
      () => true,
      () => false,
    );
    expect(sub2Online).toBe('[00:14.50] Breathe, breathe in the air');
    expect(requestedUrls).toHaveLength(1);

    // Explicit subsong 1 -> subsong 2 transitions keep isolated LRCLIB cache entries
    const sub1Online = await hostGetLyrics(
      sub1.id,
      {
        artist: sub1.artist,
        title: sub1.title,
        album: sub1.album,
        durationSec: sub1.duration,
        allowOnline: true,
      },
      sub2,
      online,
      () => true,
      () => false,
    );
    expect(sub1Online).toBe('[00:10.00] Ticking away the moments that make up a dull day');
    expect(requestedUrls).toHaveLength(2);

    // Repeat subsong 2 & subsong 1 calls hit their respective cached entries with 0 extra fetches
    const sub2Cached = await hostGetLyrics(
      sub2.id,
      {
        artist: sub2.artist,
        title: sub2.title,
        album: sub2.album,
        durationSec: sub2.duration,
        allowOnline: true,
      },
      sub2,
      online,
      () => true,
      () => false,
    );
    expect(sub2Cached).toBe('[00:14.50] Breathe, breathe in the air');
    expect(requestedUrls).toHaveLength(2);
  });

  it('aborts superseded subsong 1 online request in WebView2Bridge.getLyrics when advancing to subsong 2', async () => {
    const sub1 = makeCueSubsongTrack(1);
    const sub2 = makeCueSubsongTrack(2);

    let sub1Signal: AbortSignal | undefined;
    let releaseSub1!: () => void;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('Speak+to+Me')) {
        sub1Signal = init?.signal ?? undefined;
        await new Promise<void>((r) => {
          releaseSub1 = r;
        });
        return new Response(
          JSON.stringify({
            artistName: 'Pink Floyd',
            trackName: 'Speak to Me',
            duration: 68,
            syncedLyrics: '[00:10.00] Subsong 1 late response',
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          artistName: 'Pink Floyd',
          trackName: 'Breathe (In the Air)',
          duration: 169,
          syncedLyrics: '[00:14.50] Subsong 2 active response',
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const bridge = new WebView2Bridge();
    bridge.setOnlineLyricsEnabled(true);
    try {
      const p1 = bridge.getLyrics(resolveLyricsTrackKey(sub1) ?? undefined, {
        artist: sub1.artist,
        title: sub1.title,
        album: sub1.album,
        durationSec: sub1.duration,
        allowOnline: true,
      });
      await Promise.resolve();
      await Promise.resolve();

      const p2 = bridge.getLyrics(resolveLyricsTrackKey(sub2) ?? undefined, {
        artist: sub2.artist,
        title: sub2.title,
        album: sub2.album,
        durationSec: sub2.duration,
        allowOnline: true,
      });
      expect(sub1Signal?.aborted).toBe(true);
      releaseSub1?.();

      const [res1, res2] = await Promise.all([p1, p2]);
      expect(res1).toBeNull();
      expect(res2).toBe('[00:14.50] Subsong 2 active response');
      expect(sdkMocks.lyricsGet).toHaveBeenNthCalledWith(1, sub1.id);
      expect(sdkMocks.lyricsGet).toHaveBeenNthCalledWith(2, sub2.id);
    } finally {
      bridge.dispose();
      globalThis.fetch = origFetch;
    }
  });

  it('resolves MockBridge.getLyrics by track.id (demo & multi-subsong handles) as well as track.path', async () => {
    const mock = new MockBridge();
    try {
      const init = await mock.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: () => {},
        onQueueChange: () => {},
      });
      const firstTrack = init.tracks[0]!;
      const byId = await mock.getLyrics(resolveLyricsTrackKey(firstTrack) ?? undefined);
      const byPath = await mock.getLyrics(firstTrack.path);
      expect(byId).toBeTruthy();
      expect(byId).toBe(byPath);

      // Inject two CUE subsongs sharing one path into MockBridge and verify handle isolation
      const sub1 = makeCueSubsongTrack(1);
      const sub2 = makeCueSubsongTrack(2);
      const internalPlaylists = (
        mock as unknown as { playlists: { id: number; name: string; tracks: Track[] }[] }
      ).playlists;
      internalPlaylists[0]!.tracks.unshift(sub1, sub2);

      const sub1Lyrics = await mock.getLyrics(resolveLyricsTrackKey(sub1) ?? undefined);
      const sub2Lyrics = await mock.getLyrics(resolveLyricsTrackKey(sub2) ?? undefined);
      expect(sub1Lyrics).toContain('Speak to Me');
      expect(sub2Lyrics).toContain('Breathe (In the Air)');
      expect(sub1Lyrics).not.toBe(sub2Lyrics);
    } finally {
      mock.dispose();
    }
  });
});
