import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getMode: vi.fn(),
  getState: vi.fn(),
  getDpiScale: vi.fn(),
  getBounds: vi.fn(),
  setMinSize: vi.fn(),
  showSystemMenu: vi.fn(),
  getPlayerState: vi.fn(),
  getPosition: vi.fn(),
  getCurrentTrack: vi.fn(),
  getVolume: vi.fn(),
  setVolume: vi.fn(),
  toggleMute: vi.fn(),
  getOrder: vi.fn(),
  setOrder: vi.fn(),
  getPlayingPlaylist: vi.fn(),
  getCurrentTrackIndex: vi.fn(),
  getQueue: vi.fn(),
  removeFromQueue: vi.fn(),
  getAllPlaylists: vi.fn(),
  getActivePlaylist: vi.fn(),
  getPlayingPlaylistMeta: vi.fn(),
  getPlaylistCount: vi.fn(),
  getPlaylistTracks: vi.fn(),
  getPlaylistTracksAt: vi.fn(),
  setActivePlaylist: vi.fn(),
  createPlaylist: vi.fn(),
  removePlaylist: vi.fn(),
  moveTracks: vi.fn(),
  reorderPlaylist: vi.fn(),
  removeTracks: vi.fn(),
  undoPlaylist: vi.fn(),
  redoPlaylist: vi.fn(),
  clearPlaylist: vi.fn(),
  setFocused: vi.fn(),
  setSelection: vi.fn(),
  selectAll: vi.fn(),
  deselectAll: vi.fn(),
  showNativePopup: vi.fn(),
  playcountGetBatch: vi.fn(),
  getCursorFollowPlayback: vi.fn(),
  setCursorFollowPlayback: vi.fn(),
  getPlaybackFollowCursor: vi.fn(),
  setPlaybackFollowCursor: vi.fn(),
  setReservedKeys: vi.fn(),
  trayCreate: vi.fn(),
  traySetTooltip: vi.fn(),
  trayDestroy: vi.fn(),
  on: vi.fn(),
  playbackClockCtor: vi.fn(),
}));

vi.mock('foo-webview-sdk', () => ({
  default: {
    ui: {
      getMode: mocks.getMode,
      getState: mocks.getState,
      getDpiScale: mocks.getDpiScale,
      getBounds: mocks.getBounds,
      setMinSize: mocks.setMinSize,
      showSystemMenu: mocks.showSystemMenu,
    },
    player: {
      getState: mocks.getPlayerState,
      getPosition: mocks.getPosition,
      getCurrentTrack: mocks.getCurrentTrack,
      getVolume: mocks.getVolume,
      setVolume: mocks.setVolume,
      toggleMute: mocks.toggleMute,
      getOrder: mocks.getOrder,
      setOrder: mocks.setOrder,
      getPlayingPlaylist: mocks.getPlayingPlaylist,
      getCurrentTrackIndex: mocks.getCurrentTrackIndex,
    },
    queue: { get: mocks.getQueue, remove: mocks.removeFromQueue },
    playlist: {
      getAll: mocks.getAllPlaylists,
      getActive: mocks.getActivePlaylist,
      getPlaying: mocks.getPlayingPlaylistMeta,
      getCount: mocks.getPlaylistCount,
      getTracks: mocks.getPlaylistTracks,
      getTracksAt: mocks.getPlaylistTracksAt,
      setActive: mocks.setActivePlaylist,
      create: mocks.createPlaylist,
      remove: mocks.removePlaylist,
      moveTracks: mocks.moveTracks,
      reorder: mocks.reorderPlaylist,
      removeTracks: mocks.removeTracks,
      undo: mocks.undoPlaylist,
      redo: mocks.redoPlaylist,
      clear: mocks.clearPlaylist,
      setFocused: mocks.setFocused,
      setSelection: mocks.setSelection,
      selectAll: mocks.selectAll,
      deselectAll: mocks.deselectAll,
    },
    playcount: {
      getBatch: mocks.playcountGetBatch,
    },
    config: {
      getCursorFollowPlayback: mocks.getCursorFollowPlayback,
      setCursorFollowPlayback: mocks.setCursorFollowPlayback,
      getPlaybackFollowCursor: mocks.getPlaybackFollowCursor,
      setPlaybackFollowCursor: mocks.setPlaybackFollowCursor,
    },
    keyboard: {
      setReservedKeys: mocks.setReservedKeys,
    },
    menu: {
      showNativePopup: mocks.showNativePopup,
    },
    tray: {
      create: mocks.trayCreate,
      setTooltip: mocks.traySetTooltip,
      destroy: mocks.trayDestroy,
    },
    on: mocks.on,
    PlaybackClock: function MockPlaybackClock() {
      return mocks.playbackClockCtor();
    },
  },
}));

import { WebView2Bridge } from '../src/bridge/webview2Bridge';

describe('WebView2Bridge regression proofs (artwork dataUrl & >10k playlist paging)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMode.mockResolvedValue({ success: true, mode: 'standalone' });
    mocks.getState.mockResolvedValue({ success: true, maximized: false, focused: true, fullscreen: false });
    mocks.getDpiScale.mockResolvedValue({ success: true, scale: 1 });
    mocks.getBounds.mockResolvedValue({ success: true, x: 200, y: 120, width: 1200, height: 760 });
    mocks.setMinSize.mockResolvedValue({ success: true });
    mocks.showSystemMenu.mockResolvedValue({ success: true });
    mocks.trayCreate.mockResolvedValue({ success: true });
    mocks.traySetTooltip.mockResolvedValue({ success: true });
    mocks.trayDestroy.mockResolvedValue({ success: true });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'stopped' });
    mocks.getPosition.mockResolvedValue({ success: true, position: 0, duration: 0 });
    mocks.getCurrentTrack.mockResolvedValue({ success: true, track: null });
    mocks.getVolume.mockResolvedValue({ success: true, volume: 100, isMuted: false });
    mocks.getOrder.mockResolvedValue({ success: true, order: 0 });
    mocks.setOrder.mockResolvedValue({ success: true });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: -1 });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, index: -1 });
    mocks.getQueue.mockResolvedValue({ success: true, items: [], count: 0 });
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [{ index: 0, name: 'Main Library', trackCount: 12345 }],
    });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlayingPlaylistMeta.mockResolvedValue({ success: true, index: -1 });
    mocks.getPlaylistTracksAt.mockResolvedValue({ success: false, code: 'NOT_SUPPORTED' });
    mocks.playcountGetBatch.mockResolvedValue({ success: false });
    mocks.getCursorFollowPlayback.mockResolvedValue({ success: true, enabled: false, value: false });
    mocks.getPlaybackFollowCursor.mockResolvedValue({ success: true, enabled: false, value: false });
    mocks.setFocused.mockResolvedValue({ success: true });
    mocks.setSelection.mockResolvedValue({ success: true });
    mocks.selectAll.mockResolvedValue({ success: true });
    mocks.deselectAll.mockResolvedValue({ success: true });
    mocks.showNativePopup.mockResolvedValue({ success: true });
    mocks.setReservedKeys.mockResolvedValue({ success: true });
    mocks.setCursorFollowPlayback.mockResolvedValue({ success: true });
    mocks.setPlaybackFollowCursor.mockResolvedValue({ success: true });
    mocks.on.mockReturnValue(() => {});
  });

  it('resolves artwork via HTTPS binary route and allocates a cached blob URL', async () => {
    const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const requested: Array<{ path: string; bucket: number }> = [];
    let nextBlobId = 0;
    const bridge = new WebView2Bridge({
      artworkFetcher: async (trackPath, bucket) => {
        requested.push({ path: trackPath, bucket });
        return { kind: 'ok', bytes: validJpeg, mimeType: 'image/jpeg' };
      },
      createObjectUrl: () => `blob:art-${++nextBlobId}`,
      revokeObjectUrl: () => {},
    });
    const url = await bridge.getArtworkUrl('Z:\\Musik\\Album\\01.flac', 160);
    expect(url).toBe('blob:art-1');
    expect(requested).toEqual([{ path: 'Z:\\Musik\\Album\\01.flac', bucket: 128 }]);
    bridge.dispose();
  });

  it('loads playlists with more than 10,000 tracks completely without truncation', async () => {
    const TOTAL = 12_345;
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: TOTAL });
    mocks.getPlaylistTracks.mockImplementation(async (_pl: number, start: number, count: number) => {
      const end = Math.min(TOTAL, start + count);
      const tracks = [];
      for (let i = start; i < end; i++) {
        tracks.push({
          index: i,
          handle: `Z:\\Musik\\t${i}.flac`,
          absolutePath: `Z:\\Musik\\t${i}.flac`,
          title: `Track ${i}`,
          artist: 'Artist',
          album: 'Album',
          duration: 180,
          playCount: 1,
        });
      }
      return {
        success: true,
        playlist: 0,
        start,
        count: tracks.length,
        total: TOTAL,
        contentVersion: 'v1',
        tracks,
      };
    });

    const emittedCounts: number[] = [];
    const bridge = new WebView2Bridge();
    const init = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, list) => {
        emittedCounts.push(list.length);
      },
    });

    expect(init.tracks).toHaveLength(TOTAL);
    expect(init.tracks[0]!.playlistIndex).toBe(0);
    expect(init.tracks[TOTAL - 1]!.playlistIndex).toBe(TOTAL - 1);
    expect(emittedCounts.length).toBeGreaterThan(1); // streamed progressively
    expect(emittedCounts[emittedCounts.length - 1]).toBe(TOTAL);
    bridge.dispose();
  });

  it('uses verified cache hit on warm playlist switch (0 bulk pages fetched) and reloads on contentVersion change', async () => {
    const TOTAL = 5_000;
    let currentVersion = 'v1';
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        { index: 0, name: 'Default', trackCount: TOTAL },
        { index: 1, name: 'Small', trackCount: 2 },
      ],
    });
    mocks.setActivePlaylist.mockResolvedValue({ success: true });
    mocks.getPlaylistCount.mockImplementation(async (pl: number) => ({
      success: true,
      count: pl === 0 ? TOTAL : 2,
    }));
    mocks.getPlaylistTracks.mockImplementation(
      async (pl: number, start: number, count: number) => {
        const total = pl === 0 ? TOTAL : 2;
        const end = Math.min(total, start + count);
        const tracks = [];
        for (let i = start; i < end; i++) {
          tracks.push({
            index: i,
            handle: `Z:\\Musik\\pl${pl}_t${i}.flac`,
            absolutePath: `Z:\\Musik\\pl${pl}_t${i}.flac`,
            title: `Track ${i}`,
            artist: 'Artist',
            album: 'Album',
            duration: 180,
            formats: { playCount: '3' },
          });
        }
        return {
          success: true,
          playlist: pl,
          playlistGuid: `{GUID-${pl}}`,
          start,
          count: tracks.length,
          total,
          contentVersion: pl === 0 ? currentVersion : 'v-small',
          tracks,
        };
      },
    );

    const bridge = new WebView2Bridge();
    const emitted: Array<{ plId: number; len: number }> = [];
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (plId, list) => emitted.push({ plId, len: list.length }),
    });

    // Switch away to Small playlist
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 1 });
    await bridge.selectPlaylist(1);

    // Warm switch back to Default (5,000 tracks) while contentVersion is unchanged
    mocks.getPlaylistTracks.mockClear();
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    const warmTracks = await bridge.selectPlaylist(0);
    expect(warmTracks).toHaveLength(TOTAL);
    // Only the single 1-track SoR verification probe ran — zero bulk pages!
    expect(mocks.getPlaylistTracks).toHaveBeenCalledTimes(1);
    expect(mocks.getPlaylistTracks.mock.calls[0]?.[2]).toBe(1);
    expect(warmTracks[0]?.playCount).toBe(3);

    // Now SoR mutates Default (contentVersion bumps to v2) -> probe rejects cache and reloads
    currentVersion = 'v2';
    mocks.getPlaylistTracks.mockClear();
    const reloaded = await bridge.selectPlaylist(0);
    expect(reloaded).toHaveLength(TOTAL);
    expect(mocks.getPlaylistTracks.mock.calls.length).toBeGreaterThan(1);

    bridge.dispose();
  });

  it('suppresses duplicate reload when host echoes playlist:activated during selectPlaylist', async () => {
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 10 });
    mocks.getPlaylistTracks.mockImplementation(async (pl: number, start: number, count: number) => ({
      success: true,
      playlist: pl,
      playlistGuid: `{G-${pl}}`,
      start,
      count: Math.min(count, 10 - start),
      total: 10,
      contentVersion: 'v1',
      tracks: Array.from({ length: Math.min(count, 10 - start) }, (_, i) => ({
        index: start + i,
        handle: `Z:\\t${start + i}.flac`,
        absolutePath: `Z:\\t${start + i}.flac`,
        title: `T${start + i}`,
        duration: 120,
      })),
    }));
    mocks.setActivePlaylist.mockImplementation(async (pl: number) => {
      // Simulate host emitting playlist:activated before setActive resolves
      listeners.get('playlist:activated')?.({ newIndex: pl });
      return { success: true };
    });

    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    mocks.getPlaylistTracks.mockClear();
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 1 });
    await bridge.selectPlaylist(1);
    // Cold load of 10-track playlist: exactly 1 getTracks call (echo did not trigger a second load)
    expect(mocks.getPlaylistTracks).toHaveBeenCalledTimes(1);
    bridge.dispose();
  });

  it('converts the DIP minimum window size to physical pixels via the window DPI scale', async () => {
    mocks.getDpiScale.mockResolvedValue({ success: true, dpi: 144, scale: 1.5 });
    mocks.setMinSize.mockResolvedValue({ success: true, windowId: 'main' });

    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    expect(bridge.supportsWindowControls).toBe(true);

    await bridge.windowSetMinSize(960, 600);
    expect(mocks.setMinSize).toHaveBeenCalledWith(1440, 900);
    bridge.dispose();
  });

  it('skips setMinSize outside standalone window mode', async () => {
    mocks.getMode.mockResolvedValue({ success: true, mode: 'cui' });
    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    await bridge.windowSetMinSize(960, 600);
    expect(mocks.setMinSize).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it('falls back cleanly when host rejects fields projection with INVALID_PARAMS', async () => {
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 3 });
    mocks.getPlaylistTracks.mockImplementation(
      async (pl: number, start: number, _count: number, _fmt?: unknown, fields?: unknown) => {
        if (fields !== undefined) {
          return { success: false, code: 'INVALID_PARAMS', error: 'unknown param fields' };
        }
        return {
          success: true,
          playlist: pl,
          start,
          count: 3,
          total: 3,
          contentVersion: 'v1',
          tracks: Array.from({ length: 3 }, (_, i) => ({
            index: i,
            handle: `Z:\\f${i}.flac`,
            absolutePath: `Z:\\f${i}.flac`,
            title: `Fallback ${i}`,
            duration: 100,
          })),
        };
      },
    );

    const bridge = new WebView2Bridge();
    const init = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    expect(init.tracks).toHaveLength(3);
    expect(init.tracks[0]?.title).toBe('Fallback 0');
    bridge.dispose();
  });

  it('round-trips all 7 foobar2000 playback orders and supports bidirectional Symmetric-Hub cycling', async () => {
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 0 });
    mocks.getPlaylistTracks.mockResolvedValue({ success: true, tracks: [], total: 0 });

    const observedOrders: string[] = [];
    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: (pb) => observedOrders.push(pb.order),
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    // From default (0): +1 -> repeat-playlist (1), -1 -> default (0), -1 -> shuffle-tracks (4)
    await bridge.cycleOrder(1);
    expect(mocks.setOrder).toHaveBeenLastCalledWith(1);
    await bridge.cycleOrder(-1);
    expect(mocks.setOrder).toHaveBeenLastCalledWith(0);
    await bridge.cycleOrder(-1);
    expect(mocks.setOrder).toHaveBeenLastCalledWith(4);
    await bridge.cycleOrder(-1);
    expect(mocks.setOrder).toHaveBeenLastCalledWith(5);
    await bridge.cycleOrder(-1);
    expect(mocks.setOrder).toHaveBeenLastCalledWith(6);
    await bridge.cycleOrder(-1);
    expect(mocks.setOrder).toHaveBeenLastCalledWith(3);

    expect(observedOrders.slice(-6)).toEqual([
      'repeat-playlist',
      'default',
      'shuffle-tracks',
      'shuffle-albums',
      'shuffle-folders',
      'random',
    ]);
    bridge.dispose();
  });

  it('re-reads changed rows via playlist.getTracksAt on metadb:changed so cleared artist and edited album/date/genre update immediately', async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Map<string, (data: unknown) => void>();
      mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
        listeners.set(event, cb);
        return () => listeners.delete(event);
      });

      const hostRows = [
        {
          index: 0,
          handle: 'Z:\\Musik\\The59Sound.flac',
          absolutePath: 'Z:\\Musik\\The59Sound.flac',
          title: 'The Backseat',
          artist: 'The Gaslight Anthem',
          album: "The '59 Sound",
          albumArtist: 'The Gaslight Anthem',
          date: '2008',
          genre: 'Punk Rock',
          trackNumber: 12,
          discNumber: 1,
          duration: 254,
          formats: { playCount: '17' },
        },
        {
          index: 1,
          handle: 'Z:\\Musik\\IT-Wut.mp3',
          absolutePath: 'Z:\\Musik\\IT-Wut.mp3',
          title: 'IT-Wut',
          artist: 'd0m1k',
          album: '',
          albumArtist: '',
          date: '',
          genre: '',
          trackNumber: 0,
          discNumber: 1,
          duration: 293,
          formats: { playCount: '1' },
        },
      ];

      mocks.getAllPlaylists.mockResolvedValue({
        success: true,
        playlists: [{ index: 0, name: 'Default', trackCount: hostRows.length }],
      });
      mocks.getPlaylistCount.mockResolvedValue({ success: true, count: hostRows.length });
      mocks.getPlaylistTracks.mockImplementation(async (_pl: number, start: number, count: number) => ({
        success: true,
        playlist: 0,
        playlistGuid: '{GUID-DEFAULT}',
        start,
        count: Math.min(count, hostRows.length - start),
        total: hostRows.length,
        contentVersion: 'v1',
        tracks: hostRows.slice(start, start + count),
      }));
      mocks.getPlaylistTracksAt.mockImplementation(async (_pl: number, rows: number[]) => ({
        success: true,
        playlist: 0,
        playlistGuid: '{GUID-DEFAULT}',
        contentVersion: 'v1',
        tracks: rows.map((r) => hostRows[r]!),
      }));
      const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
      let artUrlSeq = 0;

      const emitted: Array<Array<{ id: string; artist: string; album: string; albumArtist: string; date: string; genre: string; trackNumber: number }>> = [];
      const bridge = new WebView2Bridge({
        artworkFetcher: async () => ({ kind: 'ok', bytes: validJpeg, mimeType: 'image/jpeg' }),
        createObjectUrl: () => `blob:metadb-${++artUrlSeq}`,
        revokeObjectUrl: () => {},
      });
      await bridge.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: (_plId, list) => {
          emitted.push(
            list.map((t) => ({
              id: t.id,
              artist: t.artist,
              album: t.album,
              albumArtist: t.albumArtist,
              date: t.date,
              genre: t.genre,
              trackNumber: t.trackNumber,
            })),
          );
        },
      });

      // Prime artwork cache for IT-Wut and another track
      const itWutUrl = await bridge.getArtworkUrl('Z:\\Musik\\IT-Wut.mp3', 160);
      const otherUrl = await bridge.getArtworkUrl('Z:\\Musik\\The59Sound.flac', 160);
      expect(bridge.getCachedArtworkUrl('Z:\\Musik\\IT-Wut.mp3', 160)).toBe(itWutUrl);

      // User clears Artist Name and sets Album/Date/Genre/TrackNumber in foobar2000 Properties
      hostRows[1] = {
        ...hostRows[1]!,
        artist: '',
        album: 'Synth Demo',
        albumArtist: 'Various',
        date: '2026-12-17',
        genre: 'Dark Synth',
        trackNumber: 3,
      };
      mocks.getPlaylistTracks.mockClear();
      mocks.getPlaylistTracksAt.mockClear();

      // foo_ui_webview2 metadb:changed omits cleared `artist` and never carries album/date/genre
      listeners.get('metadb:changed')?.({
        count: 1,
        handles: ['Z:\\Musik\\IT-Wut.mp3'],
        tracks: [{ handle: 'Z:\\Musik\\IT-Wut.mp3', path: 'Z:\\Musik\\IT-Wut.mp3', subsong: 0, title: 'IT-Wut' }],
        truncated: false,
        fromHook: false,
      });

      await vi.advanceTimersByTimeAsync(150);

      // Must NOT reload the full playlist — only surgical getTracksAt for row [1]
      expect(mocks.getPlaylistTracks).not.toHaveBeenCalled();
      expect(mocks.getPlaylistTracksAt).toHaveBeenCalledTimes(1);
      expect(mocks.getPlaylistTracksAt.mock.calls[0]?.[1]).toEqual([1]);

      const latest = emitted[emitted.length - 1]!;
      expect(latest[1]).toEqual({
        id: 'Z:\\Musik\\IT-Wut.mp3',
        artist: '',
        album: 'Synth Demo',
        albumArtist: 'Various',
        date: '2026',
        genre: 'Dark Synth',
        trackNumber: 3,
      });
      // Non-hook metadb edit invalidated artwork for IT-Wut only, leaving untouched tracks cached
      expect(bridge.getCachedArtworkUrl('Z:\\Musik\\IT-Wut.mp3', 160)).toBeUndefined();
      expect(bridge.getCachedArtworkUrl('Z:\\Musik\\The59Sound.flac', 160)).toBe(otherUrl);

      // Warm switch back must serve the updated cache entry (still no stale d0m1k)
      mocks.setActivePlaylist.mockResolvedValue({ success: true });
      const warm = await bridge.selectPlaylist(0);
      expect(warm[1]?.artist).toBe('');
      expect(warm[1]?.album).toBe('Synth Demo');
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces rapid metadb:changed bursts so an earlier tag edit is never overwritten by a later hook event', async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Map<string, (data: unknown) => void>();
      mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
        listeners.set(event, cb);
        return () => listeners.delete(event);
      });

      const hostRows = [
        {
          index: 0,
          handle: 'Z:\\A.mp3',
          absolutePath: 'Z:\\A.mp3',
          title: 'A',
          artist: 'OldArtist',
          album: 'OldAlbum',
          duration: 100,
          formats: { playCount: '1' },
        },
        {
          index: 1,
          handle: 'Z:\\B.mp3',
          absolutePath: 'Z:\\B.mp3',
          title: 'B',
          artist: 'BArtist',
          album: 'BAlbum',
          duration: 120,
          formats: { playCount: '2' },
        },
      ];

      mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 2 });
      mocks.getPlaylistTracks.mockImplementation(async (_pl: number, start: number, count: number) => ({
        success: true,
        playlist: 0,
        playlistGuid: '{G0}',
        start,
        count: Math.min(count, hostRows.length - start),
        total: hostRows.length,
        contentVersion: 'v1',
        tracks: hostRows.slice(start, start + count),
      }));
      mocks.getPlaylistTracksAt.mockImplementation(async (_pl: number, rows: number[]) => ({
        success: true,
        playlist: 0,
        playlistGuid: '{G0}',
        contentVersion: 'v1',
        tracks: rows.map((r) => hostRows[r]!),
      }));

      let latestTracks: Array<{ artist: string; playCount: number }> = [];
      const bridge = new WebView2Bridge();
      await bridge.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: (_plId, list) => {
          latestTracks = list.map((t) => ({ artist: t.artist, playCount: t.playCount }));
        },
      });

      hostRows[0] = { ...hostRows[0]!, artist: '' };
      hostRows[1] = { ...hostRows[1]!, formats: { playCount: '3' } };

      // First event: tag edit on A.mp3; 40 ms later: foo_playcount hook on B.mp3
      listeners.get('metadb:changed')?.({
        count: 1,
        handles: ['Z:\\A.mp3'],
        tracks: [{ handle: 'Z:\\A.mp3', path: 'Z:\\A.mp3', subsong: 0, title: 'A' }],
        truncated: false,
        fromHook: false,
      });
      await vi.advanceTimersByTimeAsync(40);
      listeners.get('metadb:changed')?.({
        count: 1,
        handles: ['Z:\\B.mp3'],
        tracks: [{ handle: 'Z:\\B.mp3', path: 'Z:\\B.mp3', subsong: 0, title: 'B' }],
        truncated: false,
        fromHook: true,
      });

      await vi.advanceTimersByTimeAsync(150);
      expect(latestTracks).toEqual([
        { artist: '', playCount: 1 },
        { artist: 'BArtist', playCount: 3 },
      ]);
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to single-row playlist.getTracks when host lacks playlist.getTracksAt, and reloads on contentVersion drift', async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Map<string, (data: unknown) => void>();
      mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
        listeners.set(event, cb);
        return () => listeners.delete(event);
      });

      let version = 'v1';
      const hostRows = [
        {
          index: 0,
          handle: 'Z:\\One.mp3',
          absolutePath: 'Z:\\One.mp3',
          title: 'One',
          artist: 'Before',
          album: 'OldAlb',
          duration: 100,
        },
        {
          index: 1,
          handle: 'Z:\\Two.mp3',
          absolutePath: 'Z:\\Two.mp3',
          title: 'Two',
          artist: 'Keep',
          album: 'KeepAlb',
          duration: 120,
        },
      ];

      mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 2 });
      mocks.getPlaylistTracksAt.mockResolvedValue({ success: false, code: 'NOT_SUPPORTED' });
      mocks.getPlaylistTracks.mockImplementation(async (_pl: number, start: number, count: number) => ({
        success: true,
        playlist: 0,
        playlistGuid: '{G0}',
        start,
        count: Math.min(count, hostRows.length - start),
        total: hostRows.length,
        contentVersion: version,
        tracks: hostRows.slice(start, start + count),
      }));

      let latest: Array<{ artist: string; album: string }> = [];
      const bridge = new WebView2Bridge();
      await bridge.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: (_plId, list) => {
          latest = list.map((t) => ({ artist: t.artist, album: t.album }));
        },
      });

      // Fallback single-row getTracks(0, 0, 1) updates cleared artist + edited album
      hostRows[0] = { ...hostRows[0]!, artist: '', album: 'NewAlb' };
      mocks.getPlaylistTracks.mockClear();
      listeners.get('metadb:changed')?.({
        count: 1,
        handles: ['Z:\\One.mp3'],
        tracks: [{ handle: 'Z:\\One.mp3', path: 'Z:\\One.mp3', subsong: 0, title: 'One' }],
        truncated: false,
        fromHook: false,
      });
      await vi.advanceTimersByTimeAsync(150);

      expect(mocks.getPlaylistTracks).toHaveBeenCalledTimes(1);
      expect(mocks.getPlaylistTracks.mock.calls[0]?.[1]).toBe(0);
      expect(mocks.getPlaylistTracks.mock.calls[0]?.[2]).toBe(1);
      expect(latest[0]).toEqual({ artist: '', album: 'NewAlb' });

      // Now simulate structural drift (contentVersion changes concurrently) -> triggers full reload
      version = 'v2';
      hostRows[1] = { ...hostRows[1]!, artist: 'AfterDrift' };
      mocks.getPlaylistTracks.mockClear();
      listeners.get('metadb:changed')?.({
        count: 1,
        handles: ['Z:\\Two.mp3'],
        tracks: [{ handle: 'Z:\\Two.mp3', path: 'Z:\\Two.mp3', subsong: 0, title: 'Two' }],
        truncated: false,
        fromHook: false,
      });
      await vi.advanceTimersByTimeAsync(150);

      // First call fetched row 1 and detected v2 !== v1; second call performed authoritative full reload
      expect(mocks.getPlaylistTracks.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(latest[1]?.artist).toBe('AfterDrift');
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves playlist GUIDs and emits isPartial metadata during progressive loading', async () => {
    const total = 900;
    const allTracks = Array.from({ length: total }, (_, i) => ({
      index: i,
      handle: `Z:\\Music\\Track_${i}.flac`,
      absolutePath: `Z:\\Music\\Track_${i}.flac`,
      title: `Track ${i}`,
      artist: 'Artist',
      album: `Album ${Math.floor(i / 10)}`,
      duration: 180,
    }));

    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        {
          index: 0,
          guid: '{12345678-90AB-CDEF-1234-567890ABCDEF}',
          name: 'Big Library',
          trackCount: total,
        },
      ],
    });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: total });
    mocks.getPlaylistTracks.mockImplementation(async (pl: number, start: number, count: number) => ({
      success: true,
      playlist: pl,
      playlistGuid: '{12345678-90AB-CDEF-1234-567890ABCDEF}',
      start,
      count: Math.min(count, total - start),
      total,
      contentVersion: 'v1',
      tracks: allTracks.slice(start, start + count),
    }));

    const emissions: Array<{ count: number; isPartial?: boolean; totalTracks?: number }> = [];
    const bridge = new WebView2Bridge();
    const init = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, list, meta) => {
        emissions.push({
          count: list.length,
          isPartial: meta?.isPartial,
          totalTracks: meta?.totalTracks,
        });
      },
    });

    expect(init.playlists[0]?.guid).toBe('{12345678-90AB-CDEF-1234-567890ABCDEF}');
    expect(emissions).toHaveLength(2);
    expect(emissions[0]).toEqual({ count: 400, isPartial: true, totalTracks: 900 });
    expect(emissions[1]).toEqual({ count: 900, isPartial: false, totalTracks: 900 });
    bridge.dispose();
  });

  it('tracks foobar2000 Cursor follows playback setting and bumps trackChangeSeq only on genuine track changes', async () => {
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    });
    mocks.getCursorFollowPlayback.mockResolvedValue({ success: true, enabled: true, value: true });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: 0 });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, found: true, playlist: 0, index: 6 });
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      found: true,
      track: { handle: 'Z:\\t6.flac', absolutePath: 'Z:\\t6.flac', title: 'Track 7', duration: 200 },
    });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 10 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      playlist: 0,
      start: 0,
      count: 10,
      total: 10,
      contentVersion: 'v1',
      tracks: Array.from({ length: 10 }, (_, i) => ({
        index: i,
        handle: `Z:\\t${i}.flac`,
        absolutePath: `Z:\\t${i}.flac`,
        title: `Track ${i + 1}`,
        duration: 200,
      })),
    });

    const states: Array<{ cursorFollowsPlayback: boolean; trackChangeSeq: number; playingTrackIndex: number | null }> = [];
    const bridge = new WebView2Bridge();
    const init = await bridge.init({
      onPlaybackChange: (pb) =>
        states.push({
          cursorFollowsPlayback: pb.cursorFollowsPlayback,
          trackChangeSeq: pb.trackChangeSeq,
          playingTrackIndex: pb.playingTrackIndex,
        }),
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    // Cold boot reads foobar2000's Cursor follows playback=true with trackChangeSeq=0 (no startup yank)
    expect(init.playback.cursorFollowsPlayback).toBe(true);
    expect(init.playback.trackChangeSeq).toBe(0);
    expect(init.playback.playingTrackIndex).toBe(6);

    // Genuine track transition to Track 8 (index 7) bumps trackChangeSeq -> 1
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, found: true, playlist: 0, index: 7 });
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      found: true,
      track: { handle: 'Z:\\t7.flac', absolutePath: 'Z:\\t7.flac', title: 'Track 8', duration: 177 },
    });
    listeners.get('playback:trackChanged')?.({});
    await vi.waitFor(() => {
      expect(states[states.length - 1]).toEqual({
        cursorFollowsPlayback: true,
        trackChangeSeq: 1,
        playingTrackIndex: 7,
      });
    });

    // Live foobar2000 menu toggle updates cursorFollowsPlayback immediately without bumping trackChangeSeq
    listeners.get('playback:cursorFollowChanged')?.({ enabled: false });
    expect(states[states.length - 1]).toEqual({
      cursorFollowsPlayback: false,
      trackChangeSeq: 1,
      playingTrackIndex: 7,
    });

    // Toggling from SpotiFoo UI calls fb.config.setCursorFollowPlayback(true) and updates state
    await bridge.setCursorFollowsPlayback(true);
    expect(mocks.setCursorFollowPlayback).toHaveBeenCalledWith(true);
    expect(states[states.length - 1]).toEqual({
      cursorFollowsPlayback: true,
      trackChangeSeq: 1,
      playingTrackIndex: 7,
    });

    // Non-track-change refresh (e.g. playlist:itemsReordered) must NOT bump trackChangeSeq
    const beforeCount = states.length;
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, found: true, playlist: 0, index: 4 });
    listeners.get('playlist:itemsReordered')?.({ playlist: 0 });
    await vi.waitFor(() => {
      expect(states.length).toBeGreaterThan(beforeCount);
    });
    expect(states[states.length - 1]).toEqual({
      cursorFollowsPlayback: true,
      trackChangeSeq: 1,
      playingTrackIndex: 4,
    });

    bridge.dispose();
  });

  it('preserves pending trackChangeSeq when a concurrent non-track-change refresh overtakes an earlier playback:trackChanged refresh', async () => {
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    });
    mocks.getCursorFollowPlayback.mockResolvedValue({ success: true, enabled: true, value: true });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: 0 });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, found: true, playlist: 0, index: 0 });
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      found: true,
      track: { handle: 'Z:\\t0.flac', absolutePath: 'Z:\\t0.flac', title: 'Track 1', duration: 200 },
    });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 4 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      playlist: 0,
      start: 0,
      count: 4,
      total: 4,
      contentVersion: 'v1',
      tracks: Array.from({ length: 4 }, (_, i) => ({
        index: i,
        handle: `Z:\\t${i}.flac`,
        absolutePath: `Z:\\t${i}.flac`,
        title: `Track ${i + 1}`,
        duration: 200,
      })),
    });

    let latestSeq = 0;
    let latestIdx: number | null = null;
    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: (pb) => {
        latestSeq = pb.trackChangeSeq;
        latestIdx = pb.playingTrackIndex;
      },
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    // Make first refresh (from playback:trackChanged) slow, second refresh (from itemsReordered) fast
    let resolveSlow!: (v: unknown) => void;
    let callNum = 0;
    mocks.getCurrentTrackIndex.mockImplementation(() => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise((resolve) => {
          resolveSlow = resolve;
        });
      }
      return Promise.resolve({ success: true, found: true, playlist: 0, index: 2 });
    });

    listeners.get('playback:trackChanged')?.({});
    listeners.get('playlist:itemsReordered')?.({ playlist: 0 });

    await vi.waitFor(() => {
      expect(latestIdx).toBe(2);
      expect(latestSeq).toBe(1);
    });

    // Slow older refresh resolves later with stale index 1 -> fenced off!
    resolveSlow({ success: true, found: true, playlist: 0, index: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(latestIdx).toBe(2);
    expect(latestSeq).toBe(1);

    bridge.dispose();
  });

  it('handles legacy getCursorFollowPlayback envelopes without success, retries transient missing track index, detects missed trackChanged via track ID, and never stalls cursor-follow on slow artwork', async () => {
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    });
    // Legacy foo_ui_webview2 v1.x returns { enabled, value } without `success: true`
    mocks.getCursorFollowPlayback.mockResolvedValue({ enabled: true, value: true });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: 0 });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, found: true, playlist: 0, index: 0 });
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      found: true,
      track: { handle: 'Z:\\t0.flac', absolutePath: 'Z:\\t0.flac', title: 'Track 1', duration: 200 },
    });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 5 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      playlist: 0,
      start: 0,
      count: 5,
      total: 5,
      contentVersion: 'v1',
      tracks: Array.from({ length: 5 }, (_, i) => ({
        index: i,
        handle: `Z:\\t${i}.flac`,
        absolutePath: `Z:\\t${i}.flac`,
        title: `Track ${i + 1}`,
        duration: 200,
      })),
    });

    const states: Array<{
      cursorFollowsPlayback: boolean;
      trackChangeSeq: number;
      playingTrackIndex: number | null;
      artworkUrl?: string;
    }> = [];
    const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    let resolveArt: ((v: { kind: 'ok'; bytes: Uint8Array; mimeType: string }) => void) | null = null;
    let holdSlowArt = false;
    const bridge = new WebView2Bridge({
      artworkFetcher: async (trackPath) => {
        if (holdSlowArt && trackPath === 'Z:\\t3.flac') {
          return new Promise((resolve) => {
            resolveArt = resolve;
          });
        }
        return { kind: 'ok', bytes: validJpeg, mimeType: 'image/jpeg' };
      },
      createObjectUrl: () => 'blob:t3.flac',
      revokeObjectUrl: () => {},
    });
    const init = await bridge.init({
      onPlaybackChange: (pb) =>
        states.push({
          cursorFollowsPlayback: pb.cursorFollowsPlayback,
          trackChangeSeq: pb.trackChangeSeq,
          playingTrackIndex: pb.playingTrackIndex,
          artworkUrl: pb.currentTrack?.artworkUrl,
        }),
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    expect(init.playback.cursorFollowsPlayback).toBe(true);
    expect(init.playback.trackChangeSeq).toBe(0);

    // 1. Transient missing index on playback:trackChanged -> retains pending and retries cleanly
    let idxAttempt = 0;
    mocks.getCurrentTrackIndex.mockImplementation(async () => {
      idxAttempt += 1;
      if (idxAttempt === 1) {
        return { success: true, found: false, playlist: null, index: null };
      }
      return { success: true, found: true, playlist: 0, index: 3 };
    });
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      found: true,
      track: { handle: 'Z:\\t3.flac', absolutePath: 'Z:\\t3.flac', title: 'Track 4', duration: 210 },
    });
    // Hold slow uncached artwork unresolved to prove cursor-follow emits IMMEDIATELY without stalling
    holdSlowArt = true;

    listeners.get('playback:trackChanged')?.({});
    await vi.waitFor(
      () => {
        expect(states[states.length - 1]).toMatchObject({
          cursorFollowsPlayback: true,
          trackChangeSeq: 1,
          playingTrackIndex: 3,
        });
      },
      { timeout: 1000 },
    );

    // Late artwork resolves and attaches without bumping trackChangeSeq again
    await vi.waitFor(() => {
      expect(resolveArt).not.toBeNull();
    });
    resolveArt!({
      kind: 'ok',
      bytes: validJpeg,
      mimeType: 'image/jpeg',
    });
    await vi.waitFor(() => {
      expect(states[states.length - 1]?.artworkUrl).toContain('t3.flac');
    });
    expect(states[states.length - 1]?.trackChangeSeq).toBe(1);

    // 2. Track identity change observed on refresh even without playback:trackChanged -> bumps seq
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, found: true, playlist: 0, index: 4 });
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      found: true,
      track: { handle: 'Z:\\t4.flac', absolutePath: 'Z:\\t4.flac', title: 'Track 5', duration: 190 },
    });
    listeners.get('playlist:itemsReordered')?.({ playlist: 0 });
    await vi.waitFor(() => {
      expect(states[states.length - 1]).toMatchObject({
        trackChangeSeq: 2,
        playingTrackIndex: 4,
      });
    });

    // 3. cursorFollowChanged legacy `{ value: false }` payload also updates setting
    listeners.get('playback:cursorFollowChanged')?.({ value: false });
    expect(states[states.length - 1]?.cursorFollowsPlayback).toBe(false);

    bridge.dispose();
  });

  it('syncs Playback follows cursor live with foobar2000 (epoch-fenced) and coalesces latest-wins syncPlaylistCursor calls', async () => {
    const listeners = new Map<string, (data?: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data?: unknown) => void) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    });
    mocks.getPlaybackFollowCursor.mockResolvedValue({ success: true, enabled: true, value: true });
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        { index: 0, name: 'Default', trackCount: 5 },
        { index: 1, name: 'Second', trackCount: 3 },
      ],
    });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      total: 5,
      tracks: Array.from({ length: 5 }, (_, i) => ({
        handle: `Z:\\t${i}.flac`,
        absolutePath: `Z:\\t${i}.flac`,
        title: `Track ${i}`,
        duration: 180,
      })),
    });

    const bridge = new WebView2Bridge();
    const pfcHistory: boolean[] = [];
    const init = await bridge.init({
      onPlaybackChange: (pb) => pfcHistory.push(pb.playbackFollowsCursor),
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    expect(init.playback.playbackFollowsCursor).toBe(true);

    // Live foobar2000 menu toggle updates state immediately, and a slow in-flight
    // refreshPlayback() returning the old value MUST NOT clobber it (epoch fence).
    let resolveStalePfc!: (v: { success: boolean; enabled: boolean }) => void;
    mocks.getPlaybackFollowCursor.mockImplementationOnce(
      () => new Promise((res) => { resolveStalePfc = res; }),
    );
    listeners.get('playback:trackChanged')?.({});
    listeners.get('playback:followCursorChanged')?.({ enabled: false });
    expect(pfcHistory[pfcHistory.length - 1]).toBe(false);
    resolveStalePfc({ success: true, enabled: true });
    await vi.waitFor(() => {
      expect(mocks.getPlaybackFollowCursor).toHaveBeenCalledTimes(2);
    });
    expect(pfcHistory[pfcHistory.length - 1]).toBe(false);

    // Toggling from SpotiFoo Settings calls fb.config.setPlaybackFollowCursor(true)
    await bridge.setPlaybackFollowsCursor(true);
    expect(mocks.setPlaybackFollowCursor).toHaveBeenCalledWith(true);
    expect(pfcHistory[pfcHistory.length - 1]).toBe(true);

    // syncPlaylistCursor pushes setFocused BEFORE setSelection and uses O(1) selectAll/deselectAll
    const callOrder: string[] = [];
    mocks.setFocused.mockImplementation(async (pl: number, idx: number) => {
      callOrder.push(`focus:${pl}:${idx}`);
      return { success: true };
    });
    mocks.setSelection.mockImplementation(async (pl: number, indices: number[]) => {
      callOrder.push(`sel:${pl}:${indices.join(',')}`);
      return { success: true };
    });
    mocks.selectAll.mockImplementation(async (pl: number) => {
      callOrder.push(`selAll:${pl}`);
      return { success: true };
    });
    mocks.deselectAll.mockImplementation(async (pl: number) => {
      callOrder.push(`deselAll:${pl}`);
      return { success: true };
    });

    await bridge.syncPlaylistCursor(0, 3, [3], 5);
    expect(callOrder).toEqual(['focus:0:3', 'sel:0:3']);

    callOrder.length = 0;
    await bridge.syncPlaylistCursor(0, 0, [0, 1, 2, 3, 4], 5);
    expect(callOrder).toEqual(['focus:0:0', 'selAll:0']);

    callOrder.length = 0;
    await bridge.syncPlaylistCursor(0, null, [], 5);
    expect(callOrder).toEqual(['focus:0:-1', 'deselAll:0']);

    // Coalesced latest-wins serialization: rapid clicks 1 -> 2 -> 4 while call 1 is in flight
    // must deliver 1 then skip 2 and land directly on 4 (never out-of-order stale overwrite).
    const deliveredFocus: number[] = [];
    let releaseFirstFocus!: () => void;
    mocks.setFocused.mockImplementationOnce(async (_pl: number, idx: number) => {
      deliveredFocus.push(idx);
      await new Promise<void>((r) => { releaseFirstFocus = r; });
      return { success: true };
    });
    mocks.setFocused.mockImplementation(async (_pl: number, idx: number) => {
      deliveredFocus.push(idx);
      return { success: true };
    });

    const p1 = bridge.syncPlaylistCursor(0, 1, [1], 5);
    const p2 = bridge.syncPlaylistCursor(0, 2, [2], 5);
    const p3 = bridge.syncPlaylistCursor(0, 4, [4], 5);
    releaseFirstFocus();
    await Promise.all([p1, p2, p3]);
    expect(deliveredFocus).toEqual([1, 4]);

    // Switching playlists cancels pending cursor sync from the old playlist
    deliveredFocus.length = 0;
    let releaseBeforeSwitch!: () => void;
    mocks.setFocused.mockImplementationOnce(async (_pl: number, idx: number) => {
      deliveredFocus.push(idx);
      await new Promise<void>((r) => { releaseBeforeSwitch = r; });
      return { success: true };
    });
    mocks.setActivePlaylist.mockResolvedValue({ success: true });
    const ps1 = bridge.syncPlaylistCursor(0, 2, [2], 5);
    const ps2 = bridge.syncPlaylistCursor(0, 3, [3], 5);
    const switchPromise = bridge.selectPlaylist(1);
    releaseBeforeSwitch();
    await Promise.all([ps1, ps2, switchPromise]);
    expect(deliveredFocus).toEqual([2]);

    bridge.dispose();
  });

  it('opens track/album context menu via zero-disk-I/O mode:selection after linearizable selection sync, with safe handles fallback', async () => {
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        { index: 0, guid: '{PL-0}', name: 'Main', trackCount: 5 },
        { index: 1, guid: '{PL-1}', name: 'Second', trackCount: 2 },
      ],
    });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 5 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      playlist: 0,
      playlistGuid: '{PL-0}',
      contentVersion: 'v1',
      total: 5,
      tracks: Array.from({ length: 5 }, (_, i) => ({
        handle: `M:\\Music\\Album\\0${i + 1}.flac`,
        absolutePath: `M:\\Music\\Album\\0${i + 1}.flac`,
        title: `Track ${i + 1}`,
        artist: 'Opeth',
        album: 'Blackwater Park',
        trackNumber: i + 1,
        duration: 300,
      })),
    });

    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    // 1. Happy path: syncs focus + selection FIRST, then calls showNativePopup({ mode: 'selection' })
    //    with ZERO handles passed (eliminating per-file PathSecurity/NAS disk checks).
    const events: string[] = [];
    mocks.setFocused.mockImplementation(async (pl: number, idx: number) => {
      events.push(`focus:${pl}:${idx}`);
      return { success: true };
    });
    mocks.setSelection.mockImplementation(async (pl: number, indices: number[]) => {
      events.push(`sel:${pl}:${indices.join(',')}`);
      return { success: true };
    });
    mocks.showNativePopup.mockImplementation(async (params: Record<string, unknown>) => {
      events.push(`popup:${String(params.mode)}:${Array.isArray(params.handles) ? params.handles.length : 0}`);
      return { success: true };
    });

    await bridge.showTrackContextMenu(
      ['M:\\Music\\Album\\01.flac', 'M:\\Music\\Album\\02.flac', 'M:\\Music\\Album\\03.flac'],
      220,
      160,
      { playlistId: 0, trackIndices: [0, 1, 2], focusTrackIndex: 0, totalTracksCount: 5 },
    );
    expect(events).toEqual(['focus:0:0', 'sel:0:0,1,2', 'popup:selection:0']);

    // 2. Linearizability under in-flight prior cursor sync: must wait for the new selection
    //    to finish draining BEFORE opening mode:'selection' popup.
    events.length = 0;
    let releaseSlowFocus!: () => void;
    mocks.setFocused.mockImplementationOnce(async (pl: number, idx: number) => {
      events.push(`slowFocus:${pl}:${idx}`);
      await new Promise<void>((r) => { releaseSlowFocus = r; });
      return { success: true };
    });
    const slowCursor = bridge.syncPlaylistCursor(0, 4, [4], 5);
    const ctxPopup = bridge.showTrackContextMenu(
      ['M:\\Music\\Album\\01.flac', 'M:\\Music\\Album\\02.flac'],
      240,
      180,
      { playlistId: 0, trackIndices: [0, 1], focusTrackIndex: 0, totalTracksCount: 5 },
    );
    releaseSlowFocus();
    await Promise.all([slowCursor, ctxPopup]);
    expect(events).toEqual([
      'slowFocus:0:4',
      'sel:0:4',
      'focus:0:0',
      'sel:0:0,1',
      'popup:selection:0',
    ]);

    // 3. Fallback safety: if setSelection fails, never open mode:'selection' on stale selection;
    //    fall back cleanly to mode:'handles'.
    events.length = 0;
    mocks.setSelection.mockResolvedValueOnce({ success: false, error: 'LOCKED' });
    await bridge.showTrackContextMenu(
      ['M:\\Music\\Album\\01.flac', 'M:\\Music\\Album\\02.flac'],
      240,
      180,
      { playlistId: 0, trackIndices: [0, 1], focusTrackIndex: 0, totalTracksCount: 5 },
    );
    expect(events).toEqual(['focus:0:0', 'popup:handles:2']);

    // 4. Playlist switch race fence: switching playlist while selection sync is awaiting aborts popup.
    events.length = 0;
    let releaseBeforeSwitch!: () => void;
    mocks.setFocused.mockImplementationOnce(async (pl: number, idx: number) => {
      events.push(`preSwitchFocus:${pl}:${idx}`);
      await new Promise<void>((r) => { releaseBeforeSwitch = r; });
      return { success: true };
    });
    mocks.setActivePlaylist.mockResolvedValue({ success: true });
    const racingPopup = bridge.showTrackContextMenu(
      ['M:\\Music\\Album\\01.flac'],
      240,
      180,
      { playlistId: 0, trackIndices: [0], focusTrackIndex: 0, totalTracksCount: 5 },
    );
    const sw = bridge.selectPlaylist(1);
    releaseBeforeSwitch();
    await Promise.all([racingPopup, sw]);
    expect(events).toEqual(['preSwitchFocus:0:0']);

    bridge.dispose();
  });

  it('syncs viewport artwork into cache and clears cache cleanly', async () => {
    const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const fetched: Array<{ path: string; bucket: number }> = [];
    const revoked: string[] = [];
    const bridge = new WebView2Bridge({
      artworkFetcher: async (trackPath, bucket) => {
        fetched.push({ path: trackPath, bucket });
        return { kind: 'ok', bytes: validJpeg, mimeType: 'image/jpeg' };
      },
      createObjectUrl: () => 'blob:viewport-art-1',
      revokeObjectUrl: (url) => {
        revoked.push(url);
      },
    });

    await bridge.syncArtworkViewport(['Z:\\Musik\\A\\01.flac'], [], 120, { deferHostFetch: false });
    await vi.waitFor(() => {
      expect(bridge.getCachedArtworkUrl('Z:\\Musik\\A\\01.flac', 96)).toBe('blob:viewport-art-1');
    });
    expect(fetched).toEqual([{ path: 'Z:\\Musik\\A\\01.flac', bucket: 128 }]);

    const cleared = await bridge.clearArtworkCache();
    expect(cleared.ok).toBe(true);
    expect(bridge.getCachedArtworkUrl('Z:\\Musik\\A\\01.flac', 128)).toBeUndefined();
    expect(revoked).toContain('blob:viewport-art-1');
    bridge.dispose();
  });

  it('warms local album covers active-playlist-first across playlists and reports monotonic progress', async () => {
    const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const fetchedOrder: string[] = [];
    const storedRecords = new Map<string, unknown>();
    const fakeStore = {
      isPersistent: true,
      hasKeys: async (keys: readonly string[]) => {
        const hit = new Set<string>();
        for (const k of keys) {
          if (storedRecords.has(k)) hit.add(k);
        }
        return hit;
      },
      getBatch: async (keys: readonly string[]) => {
        const out = new Map<string, never>();
        for (const k of keys) {
          const rec = storedRecords.get(k);
          if (rec) out.set(k, rec as never);
        }
        return out;
      },
      put: async (rec: { key: string; byteSize: number }) => {
        storedRecords.set(rec.key, rec);
      },
      deleteKeys: async (keys: readonly string[]) => {
        for (const k of keys) storedRecords.delete(k);
      },
      deleteByPathKeys: async () => {},
      clear: async () => {
        storedRecords.clear();
      },
      getStats: async () => ({
        persistent: true,
        entryCount: storedRecords.size,
        totalBytes: storedRecords.size * validJpeg.byteLength,
        maxEntries: 12_000,
        maxBytes: 96 * 1024 * 1024,
      }),
      close: () => {},
    };

    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        { index: 0, guid: '{PL-0}', name: 'Archive', trackCount: 2 },
        { index: 1, guid: '{PL-1}', name: 'Current Mix', trackCount: 3 },
        { index: 2, guid: '{PL-2}', name: 'Empty', trackCount: 0 },
      ],
    });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 1 });
    mocks.getPlaylistCount.mockImplementation(async (pl: number) => ({
      success: true,
      count: pl === 1 ? 3 : pl === 0 ? 2 : 0,
    }));
    mocks.getPlaylistTracks.mockImplementation(async (pl: number) => {
      if (pl === 1) {
        return {
          success: true,
          total: 3,
          playlistGuid: '{PL-1}',
          contentVersion: 'v1',
          tracks: [
            { index: 0, handle: 'Z:\\Active\\Alb1\\01.flac', absolutePath: 'Z:\\Active\\Alb1\\01.flac', albumArtist: 'Artist A', album: 'Album 1' },
            { index: 1, handle: 'Z:\\Active\\Alb1\\02.flac', absolutePath: 'Z:\\Active\\Alb1\\02.flac', albumArtist: 'Artist A', album: 'Album 1' },
            { index: 2, handle: 'Z:\\Shared\\Alb2\\01.flac', absolutePath: 'Z:\\Shared\\Alb2\\01.flac', albumArtist: 'Artist B', album: 'Album 2' },
          ],
        };
      }
      if (pl === 0) {
        return {
          success: true,
          total: 2,
          playlistGuid: '{PL-0}',
          contentVersion: 'v1',
          tracks: [
            { index: 0, handle: 'Z:\\Shared\\Alb2\\01.flac', absolutePath: 'Z:\\Shared\\Alb2\\01.flac', albumArtist: 'Artist B', album: 'Album 2' },
            { index: 1, handle: 'Z:\\Other\\Alb3\\01.flac', absolutePath: 'Z:\\Other\\Alb3\\01.flac', albumArtist: 'Artist C', album: 'Album 3' },
          ],
        };
      }
      return { success: true, total: 0, tracks: [] };
    });

    const bridge = new WebView2Bridge({
      artworkStore: fakeStore,
      artworkFetcher: async (trackPath) => {
        fetchedOrder.push(trackPath);
        return { kind: 'ok', bytes: validJpeg, mimeType: 'image/jpeg' };
      },
    });

    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    const progressUpdates: Array<{ phase: string; processed: number; total: number }> = [];
    const unsub = bridge.subscribeArtworkWarmProgress((p) => {
      progressUpdates.push({ phase: p.phase, processed: p.processed, total: p.total });
    });

    const firstRun = await bridge.warmArtworkCache();
    expect(firstRun.ok).toBe(true);
    expect(firstRun.count).toBe(3);
    // Active playlist #1 covers come BEFORE background playlist #0, with shared Album 2 deduplicated
    expect(fetchedOrder).toEqual([
      'Z:\\Active\\Alb1\\01.flac',
      'Z:\\Shared\\Alb2\\01.flac',
      'Z:\\Other\\Alb3\\01.flac',
    ]);
    expect(progressUpdates[0]?.phase).toBe('scanning');
    expect(progressUpdates.some((u) => u.phase === 'warming' && u.total === 3)).toBe(true);
    expect(progressUpdates[progressUpdates.length - 1]?.phase).toBe('idle');

    // Second run sees all 3 already in L2 -> 0 host fetches
    fetchedOrder.length = 0;
    const secondRun = await bridge.warmArtworkCache();
    expect(secondRun.ok).toBe(true);
    expect(secondRun.count).toBe(0);
    expect(fetchedOrder).toEqual([]);

    unsub();
    bridge.dispose();
  });

  it('returns to the previously active MRU playlist before removing an active playlist (and rolls back on remove failure)', async () => {
    const callOrder: string[] = [];
    let hostPlaylists = [
      { index: 0, guid: '{PL-0}', name: 'Library', trackCount: 10 },
      { index: 1, guid: '{PL-1}', name: 'Jazz', trackCount: 5 },
      { index: 2, guid: '{PL-2}', name: 'Bottom', trackCount: 3 },
    ];
    let hostActive = 0;

    mocks.getAllPlaylists.mockImplementation(async () => ({
      success: true,
      playlists: hostPlaylists.map((p, idx) => ({ ...p, index: idx })),
    }));
    mocks.getActivePlaylist.mockImplementation(async () => ({
      success: true,
      index: hostActive,
    }));
    mocks.getPlayingPlaylistMeta.mockResolvedValue({ success: true, index: -1 });
    mocks.getPlaylistTracks.mockResolvedValue({ success: true, total: 0, tracks: [] });
    mocks.setActivePlaylist.mockImplementation(async (idx: number) => {
      callOrder.push(`setActive:${idx}`);
      hostActive = idx;
      return { success: true };
    });
    mocks.createPlaylist.mockImplementation(async (name: string) => {
      callOrder.push(`create:${name}`);
      const nextIdx = hostPlaylists.length;
      hostPlaylists.push({ index: nextIdx, guid: `{PL-NEW-${nextIdx}}`, name, trackCount: 0 });
      return { success: true, index: nextIdx };
    });
    mocks.removePlaylist.mockImplementation(async (idx: number) => {
      callOrder.push(`remove:${idx}`);
      hostPlaylists.splice(idx, 1);
      hostPlaylists = hostPlaylists.map((p, i) => ({ ...p, index: i }));
      if (hostActive === idx) {
        hostActive = Math.min(idx, hostPlaylists.length - 1);
      } else if (hostActive > idx) {
        hostActive -= 1;
      }
      return { success: true };
    });

    const bridge = new WebView2Bridge();
    const latestPlaylists: Array<Array<{ id: number; name: string; isActive: boolean }>> = [];
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: (pls) => latestPlaylists.push(pls),
      onActivePlaylistTracksChange: () => {},
    });

    // User starts on Library (0), switches to Jazz (1), creates new playlist (3 at bottom), then closes it
    await bridge.selectPlaylist(1);
    callOrder.length = 0;

    const created = await bridge.createPlaylist('Test');
    expect(created.ok).toBe(true);
    expect(hostActive).toBe(3);

    callOrder.length = 0;
    const removed = await bridge.removePlaylist(3);
    expect(removed.ok).toBe(true);
    // Must switch back to Jazz (1) BEFORE removing (3) so Bottom (2) never activates
    expect(callOrder).toEqual(['setActive:1', 'remove:3']);
    expect(hostActive).toBe(1);
    expect(latestPlaylists[latestPlaylists.length - 1]?.find((p) => p.isActive)?.name).toBe('Jazz');

    // Now test failure rollback: closing Jazz (1) pre-switches to Library (0), remove fails -> rolls back to Jazz (1)
    callOrder.length = 0;
    mocks.removePlaylist.mockResolvedValueOnce({ success: false, code: 'LOCKED', error: 'Locked' });
    const failed = await bridge.removePlaylist(1);
    expect(failed.ok).toBe(false);
    expect(callOrder).toEqual(['setActive:0', 'setActive:1']);
    expect(hostActive).toBe(1);

    bridge.dispose();
  });

  it('applies reorderTracks and removeTracks surgically in-place via moveTracks/contentVersion with 0 reloads and 0 partial flicker', async () => {
    const TOTAL = 1200;
    const handlers = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      handlers.set(event, cb);
      return () => handlers.delete(event);
    });

    const buildHostTracks = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        index: i,
        handle: `Z:\\Musik\\t${i}.flac`,
        absolutePath: `Z:\\Musik\\t${i}.flac`,
        title: `Track ${i}`,
        artist: 'Artist',
        album: 'Album',
        duration: 180,
        playCount: 1,
      }));

    let hostTracks = buildHostTracks(TOTAL);
    let hostVer = 'v1';

    mocks.getAllPlaylists.mockImplementation(async () => ({
      success: true,
      playlists: [{ index: 0, guid: '{PL-0}', name: 'Default', trackCount: hostTracks.length }],
    }));
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlayingPlaylistMeta.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: 0 });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, index: 900 });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
    mocks.getPlaylistCount.mockImplementation(async () => ({
      success: true,
      count: hostTracks.length,
    }));
    mocks.getPlaylistTracks.mockImplementation(async (_pl: number, start: number, count: number) => ({
      success: true,
      playlist: 0,
      playlistGuid: '{PL-0}',
      start,
      count: Math.min(count, hostTracks.length - start),
      total: hostTracks.length,
      contentVersion: hostVer,
      tracks: hostTracks.slice(start, start + count),
    }));

    // Event arrives BEFORE RPC resolves (Ordering 1)
    mocks.moveTracks.mockImplementation(
      async (_pl: number, indices: number[], delta: number, expectedVersion?: string) => {
        expect(expectedVersion).toBe(hostVer);
        const nextVer = `v${Number(hostVer.slice(1)) + 1}`;
        // Apply block move on host copy
        const moved = indices.map((idx) => hostTracks[idx]!);
        const remaining = hostTracks.filter((_, idx) => !indices.includes(idx));
        const insertAt = Math.max(0, Math.min(remaining.length, indices[0]! + delta));
        remaining.splice(insertAt, 0, ...moved);
        hostTracks = remaining.map((t, i) => ({ ...t, index: i }));
        hostVer = nextVer;
        handlers.get('playlist:itemsReordered')?.({
          playlist: 0,
          playlistGuid: '{PL-0}',
          count: hostTracks.length,
          contentVersion: nextVer,
        });
        return { success: true, contentVersion: nextVer };
      },
    );

    mocks.removeTracks.mockImplementation(
      async (_pl: number, indices: number[], expectedVersion?: string) => {
        expect(expectedVersion).toBe(hostVer);
        const nextVer = `v${Number(hostVer.slice(1)) + 1}`;
        const set = new Set(indices);
        hostTracks = hostTracks.filter((_, i) => !set.has(i)).map((t, i) => ({ ...t, index: i }));
        hostVer = nextVer;
        return { success: true, contentVersion: nextVer };
      },
    );

    const bridge = new WebView2Bridge();
    const emissions: Array<{ length: number; isPartial: boolean }> = [];
    let latestTracks: Array<{ id: string; playlistIndex: number }> = [];
    let latestPlayingIdx: number | null = null;

    await bridge.init({
      onPlaybackChange: (pb) => {
        latestPlayingIdx = pb.playingTrackIndex;
      },
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, tracks, meta) => {
        latestTracks = tracks;
        emissions.push({ length: tracks.length, isPartial: meta?.isPartial === true });
      },
    });

    // Clear counters after cold init
    mocks.getPlaylistTracks.mockClear();
    mocks.reorderPlaylist.mockClear();
    mocks.moveTracks.mockClear();
    emissions.length = 0;

    // 1. Move playing track #900 up by 1 -> uses moveTracks([900], -1, 'v1'), 0 getTracks calls!
    const orderUp = Array.from({ length: TOTAL }, (_, i) => i);
    orderUp[899] = 900;
    orderUp[900] = 899;

    const r1 = await bridge.reorderTracks(0, orderUp);
    expect(r1.ok).toBe(true);
    expect(mocks.moveTracks).toHaveBeenCalledTimes(1);
    expect(mocks.moveTracks).toHaveBeenCalledWith(0, [900], -1, 'v1');
    expect(mocks.reorderPlaylist).not.toHaveBeenCalled();
    expect(mocks.getPlaylistTracks).not.toHaveBeenCalled();
    expect(latestTracks[899]?.id).toBe('Z:\\Musik\\t900.flac');
    expect(latestTracks[900]?.id).toBe('Z:\\Musik\\t899.flac');
    expect(latestPlayingIdx).toBe(899);
    expect(emissions).toEqual([{ length: TOTAL, isPartial: false }]);

    // 2. Echo event arriving AFTER RPC resolves (Ordering 2) must ALSO trigger 0 reloads
    handlers.get('playlist:itemsReordered')?.({
      playlist: 0,
      playlistGuid: '{PL-0}',
      count: TOTAL,
      contentVersion: 'v2',
    });
    await Promise.resolve();
    expect(mocks.getPlaylistTracks).not.toHaveBeenCalled();

    // 3. Rapid back-to-back Up tap passes 'v2' -> 'v3' cleanly with 0 reloads
    const orderUp2 = Array.from({ length: TOTAL }, (_, i) => i);
    orderUp2[898] = 899;
    orderUp2[899] = 898;
    const r2 = await bridge.reorderTracks(0, orderUp2);
    expect(r2.ok).toBe(true);
    expect(mocks.moveTracks).toHaveBeenLastCalledWith(0, [899], -1, 'v2');
    expect(mocks.getPlaylistTracks).not.toHaveBeenCalled();
    expect(latestTracks[898]?.id).toBe('Z:\\Musik\\t900.flac');
    expect(latestPlayingIdx).toBe(898);

    // 4. Surgical removeTracks updates in-place with 0 reloads & ignores matching echo event
    const delRes = await bridge.removeTracks(0, [898]);
    expect(delRes.ok).toBe(true);
    expect(mocks.getPlaylistTracks).not.toHaveBeenCalled();
    expect(latestTracks).toHaveLength(TOTAL - 1);
    handlers.get('playlist:itemsRemoved')?.({
      playlist: 0,
      playlistGuid: '{PL-0}',
      oldCount: TOTAL,
      newCount: TOTAL - 1,
      contentVersion: 'v4',
    });
    await Promise.resolve();
    expect(mocks.getPlaylistTracks).not.toHaveBeenCalled();

    // 5. Truly external reorder on already-displayed playlist reloads atomically (0 partial 400-row frames!)
    emissions.length = 0;
    hostVer = 'v5-external';
    handlers.get('playlist:itemsReordered')?.({
      playlist: 0,
      playlistGuid: '{PL-0}',
      count: hostTracks.length,
      contentVersion: 'v5-external',
    });
    await vi.waitFor(() => {
      expect(emissions.length).toBeGreaterThan(0);
    });
    expect(emissions.every((e) => !e.isPartial && e.length === hostTracks.length)).toBe(true);

    bridge.dispose();
  });

  it('hydrates warm startup from persistent L2 snapshot with 0 bulk IPC pages and emits tracks before slow getAll completes', async () => {
    const TOTAL = 600;
    const savedTracks = Array.from({ length: TOTAL }, (_, i) => ({
      playlistIndex: i,
      id: `Z:\\Musik\\warm_${i}.flac`,
      path: `Z:\\Musik\\warm_${i}.flac`,
      title: `Warm Track ${i}`,
      artist: 'Opeth',
      albumArtist: 'Opeth',
      album: 'Heritage',
      trackNumber: i + 1,
      discNumber: 1,
      date: '2011',
      genre: 'Progressive Rock',
      duration: 240,
      bitrate: 1000,
      codec: 'FLAC',
      rating: 0,
      playCount: 0,
    }));

    const storeMap = new Map<string, {
      playlistGuid: string;
      contentVersion: string;
      total: number;
      tracks: typeof savedTracks;
      savedAtMs: number;
    }>([
      [
        '{PL-WARM}',
        {
          playlistGuid: '{PL-WARM}',
          contentVersion: 'ver-42',
          total: TOTAL,
          tracks: savedTracks,
          savedAtMs: Date.now(),
        },
      ],
    ]);

    let putCalls = 0;
    const fakeStore = {
      isPersistent: true,
      warmup: vi.fn(),
      getLatest: vi.fn(async () => {
        let best: {
          playlistGuid: string;
          playlistId?: number;
          contentVersion: string;
          total: number;
          tracks: typeof savedTracks;
          savedAtMs: number;
        } | null = null;
        for (const v of storeMap.values()) {
          if (!best || v.savedAtMs > best.savedAtMs) best = v;
        }
        return best;
      }),
      get: vi.fn(async (guid: string) => storeMap.get(guid) ?? null),
      put: vi.fn(async (snap: {
        playlistGuid: string;
        contentVersion: string;
        total: number;
        tracks: readonly typeof savedTracks[number][];
        savedAtMs: number;
      }) => {
        putCalls += 1;
        storeMap.set(snap.playlistGuid, {
          ...snap,
          tracks: [...snap.tracks],
        });
      }),
      delete: vi.fn(async (guid: string) => {
        storeMap.delete(guid);
      }),
      clear: vi.fn(async () => {
        storeMap.clear();
      }),
      close: vi.fn(),
    };

    const orderLog: string[] = [];
    let releaseGetAll!: () => void;
    const getAllGate = new Promise<void>((resolve) => {
      releaseGetAll = resolve;
    });

    mocks.getAllPlaylists.mockImplementation(async () => {
      await getAllGate;
      orderLog.push('getAll:done');
      return {
        success: true,
        playlists: [{ index: 0, guid: '{PL-WARM}', name: 'Default', trackCount: TOTAL }],
      };
    });

    let currentHostVersion = 'ver-42';
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: TOTAL });
    mocks.getPlaylistTracks.mockImplementation(
      async (_pl: number, offset: number, count: number) => ({
        success: true,
        total: TOTAL,
        playlistGuid: '{PL-WARM}',
        contentVersion: currentHostVersion,
        tracks: Array.from({ length: Math.min(count, TOTAL - offset) }, (_, i) => ({
          index: offset + i,
          handle: `Z:\\Musik\\fresh_${offset + i}.flac`,
          path: `Z:\\Musik\\fresh_${offset + i}.flac`,
          title: `Fresh Track ${offset + i}`,
          artist: 'Opeth',
          album: 'Heritage',
          duration: 240,
        })),
      }),
    );

    const bridge = new WebView2Bridge({ playlistStore: fakeStore });
    let emittedGuid: string | undefined;
    const initPromise = bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, tracks, meta) => {
        orderLog.push(`tracks:${tracks.length}:partial=${Boolean(meta?.isPartial)}`);
        emittedGuid = meta?.playlistGuid;
      },
    });

    // Tracks must arrive from L2 snapshot BEFORE slow getAll() resolves!
    await vi.waitFor(() => {
      expect(orderLog).toContain(`tracks:${TOTAL}:partial=false`);
    });
    expect(emittedGuid).toBe('{PL-WARM}');
    expect(orderLog).not.toContain('getAll:done');
    // Only the 1-track SoR probe should have been sent (0 bulk pages!)
    expect(mocks.getPlaylistTracks).toHaveBeenCalledTimes(1);
    expect(mocks.getPlaylistTracks).toHaveBeenCalledWith(0, 0, 1, undefined, ['handle']);

    releaseGetAll();
    const initial = await initPromise;
    expect(initial.tracks).toHaveLength(TOTAL);
    expect(initial.tracks[0]?.title).toBe('Warm Track 0');
    bridge.dispose();

    // Now simulate playlist version drift: stale L2 snapshot must be rejected and overwritten
    currentHostVersion = 'ver-43-changed';
    mocks.getPlaylistTracks.mockClear();
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [{ index: 0, guid: '{PL-WARM}', name: 'Default', trackCount: TOTAL }],
    });

    const bridge2 = new WebView2Bridge({ playlistStore: fakeStore });
    const init2 = await bridge2.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    expect(init2.tracks).toHaveLength(TOTAL);
    expect(init2.tracks[0]?.title).toBe('Fresh Track 0');
    expect(putCalls).toBeGreaterThanOrEqual(1);
    expect(storeMap.get('{PL-WARM}')?.contentVersion).toBe('ver-43-changed');
    bridge2.dispose();
  });

  it('paints optimistically from L2 before slow getActive() barrier and silently reconciles cross-restart contentVersion drift', async () => {
    const TOTAL = 120;
    const savedTracks = Array.from({ length: TOTAL }, (_, i) => ({
      playlistIndex: i,
      id: `Z:\\Musik\\track_${i}.flac`,
      path: `Z:\\Musik\\track_${i}.flac`,
      title: `Track ${i}`,
      artist: 'Opeth',
      albumArtist: 'Opeth',
      album: 'Watershed',
      trackNumber: i + 1,
      discNumber: 1,
      date: '2008',
      genre: 'Progressive Metal',
      duration: 300,
      bitrate: 1000,
      codec: 'FLAC',
      rating: 0,
      playCount: 0,
    }));
    const savedPlaylists = [
      { id: 0, guid: '{PL-0}', name: 'Default', trackCount: 10, isActive: false, isPlaying: false },
      { id: 18, guid: '{PL-18}', name: 'All Music', trackCount: TOTAL, isActive: true, isPlaying: false },
    ];

    const storedSnap = {
      playlistGuid: '{PL-18}',
      playlistId: 18,
      contentVersion: 'OLD-PROCESS-GUID',
      total: TOTAL,
      tracks: savedTracks,
      playlists: savedPlaylists,
      savedAtMs: Date.now(),
    };

    const fakeStore = {
      isPersistent: true,
      warmup: vi.fn(),
      getLatest: vi.fn(async () => storedSnap),
      get: vi.fn(async (guid: string) => (guid === '{PL-18}' ? storedSnap : null)),
      put: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
      close: vi.fn(),
    };

    const events: string[] = [];
    let releaseGetActive!: () => void;
    const getActiveGate = new Promise<void>((resolve) => {
      releaseGetActive = resolve;
    });

    mocks.getActivePlaylist.mockImplementation(async () => {
      await getActiveGate;
      events.push('getActive:done');
      return { success: true, index: 18 };
    });
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        { index: 0, guid: '{PL-0}', name: 'Default', trackCount: 10 },
        { index: 18, guid: '{PL-18}', name: 'All Music', trackCount: TOTAL },
      ],
    });

    // Simulate a middle track whose title changed while foobar2000 was closed,
    // while handles at 0, mid, and last still match (ephemeral new contentVersion).
    mocks.getPlaylistTracks.mockImplementation(
      async (_pl: number, offset: number, count: number) => ({
        success: true,
        total: TOTAL,
        playlistGuid: '{PL-18}',
        contentVersion: 'NEW-PROCESS-GUID',
        tracks: Array.from({ length: Math.min(count, TOTAL - offset) }, (_, i) => {
          const idx = offset + i;
          return {
            index: idx,
            handle: `Z:\\Musik\\track_${idx}.flac`,
            path: `Z:\\Musik\\track_${idx}.flac`,
            title: idx === 50 ? 'Track 50 (Retagged)' : `Track ${idx}`,
            artist: 'Opeth',
            albumArtist: 'Opeth',
            album: 'Watershed',
            trackNumber: idx + 1,
            discNumber: 1,
            date: '2008',
            genre: 'Progressive Metal',
            duration: 300,
            bitrate: 1000,
            codec: 'FLAC',
          };
        }),
      }),
    );

    const trackEmissions: Array<{ plId: number; len: number; t50: string }> = [];
    const playlistEmissions: number[] = [];
    const bridge = new WebView2Bridge({ playlistStore: fakeStore });
    const initPromise = bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: (pls) => {
        playlistEmissions.push(pls.length);
        events.push(`playlists:${pls.length}`);
      },
      onActivePlaylistTracksChange: (plId, tracks) => {
        trackEmissions.push({ plId, len: tracks.length, t50: tracks[50]?.title ?? '' });
        events.push(`tracks:${plId}:${tracks.length}`);
      },
    });

    // Both sidebar playlists AND all tracks must be emitted BEFORE getActive() resolves!
    await vi.waitFor(() => {
      expect(events).toContain(`tracks:18:${TOTAL}`);
      expect(events).toContain('playlists:2');
    });
    expect(events).not.toContain('getActive:done');

    // Now unblock foobar2000's slow getActive() barrier
    releaseGetActive();
    const initial = await initPromise;
    expect(initial.activePlaylistId).toBe(18);
    expect(initial.tracks).toHaveLength(TOTAL);

    // Background reconciliation detects the retagged middle track and updates UI cleanly
    await vi.waitFor(() => {
      expect(trackEmissions.some((e) => e.t50 === 'Track 50 (Retagged)')).toBe(true);
    });
    expect(fakeStore.put).toHaveBeenCalled();
    bridge.dispose();
  });

  it('uses file-tag $meta(rating) as the single System of Record, ignoring conflicting foo_playcount ratings', async () => {
    mocks.getPlaylistTracks.mockImplementation(
      async (_pl: number, _offset: number, _count: number, formats?: Record<string, string>) => {
        expect(formats?._p).toContain('$meta(rating)');
        return {
          success: true,
          total: 3,
          playlistGuid: '{PL-RATING-SOR}',
          contentVersion: 'VER-RATING-SOR',
          tracks: [
            {
              index: 0,
              handle: 'Z:\\Musik\\a.flac',
              path: 'Z:\\Musik\\a.flac',
              title: 'File Tag Wins Over Stats',
              rating: 5, // stale foo_playcount value
              formats: { _p: '0\x1f2' },
            },
            {
              index: 1,
              handle: 'Z:\\Musik\\b.flac',
              path: 'Z:\\Musik\\b.flac',
              title: 'Cleared File Tag Does Not Resurrect Zombie Stats',
              rating: 4, // stale foo_playcount value
              formats: { _p: '0\x1f' },
            },
            {
              index: 2,
              handle: 'Z:\\Musik\\c.flac',
              path: 'Z:\\Musik\\c.flac',
              title: 'Unset Tag Question Mark',
              rating: 3,
              formats: { _p: '0\x1f?' },
            },
          ],
        };
      },
    );

    const bridge = new WebView2Bridge();
    const initial = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    expect(initial.tracks.map((t) => t.rating)).toEqual([2, 0, 0]);
    bridge.dispose();
  });

  it('never clobbers an explicit user selectPlaylist() during optimistic L2 cold boot', async () => {
    const snapTracks: import('../src/domain/types').Track[] = [
      {
        id: 'Z:\\Pl0\\01.flac',
        playlistIndex: 0,
        path: 'Z:\\Pl0\\01.flac',
        title: 'Pl0 Track',
        artist: 'Artist 0',
        albumArtist: 'Artist 0',
        album: 'Album 0',
        trackNumber: 1,
        discNumber: 1,
        date: '2020',
        genre: 'Rock',
        duration: 200,
        bitrate: 900,
        codec: 'FLAC',
        rating: 0,
        playCount: 0,
      },
    ];
    const fakeStore = {
      isPersistent: true,
      warmup: vi.fn(),
      get: vi.fn(async () => null),
      getLatest: vi.fn(async () => ({
        playlistGuid: '{GUID-PL0}',
        playlistId: 0,
        contentVersion: 'VER-PL0',
        total: 1,
        tracks: snapTracks,
        playlists: [
          { id: 0, guid: '{GUID-PL0}', name: 'Default', trackCount: 1, isActive: true },
          { id: 1, guid: '{GUID-PL1}', name: 'House', trackCount: 1, isActive: false },
        ],
        savedAtMs: Date.now(),
      })),
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      clear: vi.fn(async () => undefined),
      close: vi.fn(),
    };

    let releaseGetActive!: () => void;
    const getActiveGate = new Promise<void>((r) => {
      releaseGetActive = r;
    });
    let hostActive = 0;
    let getActiveCalls = 0;

    mocks.getActivePlaylist.mockImplementation(async () => {
      getActiveCalls += 1;
      if (getActiveCalls === 1) {
        await getActiveGate;
        return { success: true, index: 0 }; // stale pre-switch host index!
      }
      return { success: true, index: hostActive };
    });
    mocks.setActivePlaylist.mockImplementation(async (id: number) => {
      hostActive = id;
      return { success: true };
    });
    mocks.getAllPlaylists.mockImplementation(async () => ({
      success: true,
      playlists: [
        { index: 0, guid: '{GUID-PL0}', name: 'Default', itemCount: 1, isActive: hostActive === 0 },
        { index: 1, guid: '{GUID-PL1}', name: 'House', itemCount: 1, isActive: hostActive === 1 },
      ],
    }));
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 1 });
    mocks.getPlaylistTracks.mockImplementation(async (pl: number) => ({
      success: true,
      total: 1,
      playlistGuid: pl === 1 ? '{GUID-PL1}' : '{GUID-PL0}',
      contentVersion: pl === 1 ? 'VER-PL1' : 'VER-PL0',
      tracks: [
        {
          index: 0,
          handle: pl === 1 ? 'Z:\\Pl1\\01.flac' : 'Z:\\Pl0\\01.flac',
          path: pl === 1 ? 'Z:\\Pl1\\01.flac' : 'Z:\\Pl0\\01.flac',
          title: pl === 1 ? 'House Track' : 'Pl0 Track',
        },
      ],
    }));

    const bridge = new WebView2Bridge({
      playlistStore: fakeStore as unknown as import('../src/bridge/playlistIdbStore').PersistentPlaylistStore,
    });

    const emittedPlIds: number[] = [];
    const initPromise = bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (plId) => {
        emittedPlIds.push(plId);
      },
    });

    // Wait for optimistic L2 emit of playlist 0
    await vi.waitFor(() => {
      expect(emittedPlIds).toContain(0);
    });

    // User clicks playlist 1 BEFORE slow getActive() finishes
    await bridge.selectPlaylist(1);
    releaseGetActive();

    const initial = await initPromise;
    expect(initial.activePlaylistId).toBe(1);
    expect(initial.tracks[0]?.title).toBe('House Track');
    bridge.dispose();
  });

  it('reserves all Ctrl/Alt/F-key theme shortcuts (including F2 and F3) with foo_ui_webview2 on init', async () => {
    mocks.getPlaylistTracks.mockResolvedValue({ success: true, tracks: [], total: 0 });
    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    expect(mocks.setReservedKeys).toHaveBeenCalledTimes(1);
    const reservedArg = mocks.setReservedKeys.mock.calls[0]?.[0] as string[];
    expect(Array.isArray(reservedArg)).toBe(true);
    expect(reservedArg).toContain('F2');
    expect(reservedArg).toContain('F3');
    expect(reservedArg).toContain('Ctrl+F');
    expect(reservedArg).toContain('Ctrl+K');
    expect(reservedArg).toContain('F1');
    expect(reservedArg).toContain('F4');
    expect(reservedArg).toContain('F11');
    bridge.dispose();
  });

  it('falls back to core alphanumeric/function reserved keys if host rejects full list with INVALID_PARAMS', async () => {
    mocks.getPlaylistTracks.mockResolvedValue({ success: true, tracks: [], total: 0 });
    mocks.setReservedKeys
      .mockResolvedValueOnce({ success: false, code: 'INVALID_PARAMS', error: 'bad punctuation' })
      .mockResolvedValueOnce({ success: true });
    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    expect(mocks.setReservedKeys).toHaveBeenCalledTimes(2);
    const fallbackArg = mocks.setReservedKeys.mock.calls[1]?.[0] as string[];
    expect(fallbackArg).toContain('F2');
    expect(fallbackArg).toContain('F3');
    expect(fallbackArg).toContain('Ctrl+F');
    bridge.dispose();
  });

  it('resolves online album metadata immediately during Optimistic L2 cold boot before host playlist IPC finishes', async () => {
    let releaseGetActive!: () => void;
    const getActiveGate = new Promise<void>((resolve) => {
      releaseGetActive = resolve;
    });
    let firstGetActive = true;
    mocks.getActivePlaylist.mockImplementation(async () => {
      if (firstGetActive) {
        firstGetActive = false;
        await getActiveGate;
      }
      return { success: true, index: 0 };
    });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 1 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      playlistGuid: '{COLD-BOOT-PL0}',
      contentVersion: 'v1',
      total: 1,
      tracks: [
        {
          index: 0,
          handle: 'Z:\\Musik\\The Indelicates - American Demo\\01 New Art Theme.flac',
          absolutePath: 'Z:\\Musik\\The Indelicates - American Demo\\01 New Art Theme.flac',
          title: 'New Art Theme',
          artist: 'The Indelicates',
          albumArtist: 'The Indelicates',
          album: 'American Demo',
          duration: 85,
        },
      ],
    });

    const trackPath = 'Z:\\Musik\\The Indelicates - American Demo\\01 New Art Theme.flac';
    const fakePlaylistStore = {
      isPersistent: true,
      warmup: () => {},
      getLatest: async () => ({
        playlistGuid: '{COLD-BOOT-PL0}',
        playlistId: 0,
        contentVersion: 'v1',
        total: 1,
        savedAtMs: Date.now(),
        playlists: [{ id: 0, guid: '{COLD-BOOT-PL0}', name: 'Default', trackCount: 1, isActive: true, isPlaying: false }],
        tracks: [
          {
            id: trackPath,
            playlistIndex: 0,
            title: 'New Art Theme',
            artist: 'The Indelicates',
            albumArtist: 'The Indelicates',
            album: 'American Demo',
            trackNumber: 1,
            discNumber: 1,
            date: '2008',
            genre: 'Alternative',
            duration: 85,
            bitrate: 767,
            codec: 'FLAC',
            rating: 0,
            playCount: 9,
            path: trackPath,
          },
        ],
      }),
      get: async () => null,
      put: async () => {},
      delete: async () => {},
      clear: async () => {},
      close: () => {},
    };

    const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const originalFetch = globalThis.fetch;
    const onlineQueries: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://fb2k-routes.invalid/fb2k-artwork/')) {
        return new Response('', { status: 404 });
      }
      if (url.startsWith('https://itunes.apple.com/search')) {
        onlineQueries.push(url);
        return new Response(
          JSON.stringify({
            resultCount: 1,
            results: [
              {
                artistName: 'The Indelicates',
                collectionName: 'American Demo',
                artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/cb/100x100bb.jpg',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }) as typeof fetch;

    try {
      const bridge = new WebView2Bridge({
        playlistStore: fakePlaylistStore,
      });

      let emittedOptimistic = false;
      const initPromise = bridge.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: () => {
          emittedOptimistic = true;
        },
      });

      await vi.waitFor(() => expect(emittedOptimistic).toBe(true));

      // PlaylistView mounts at ~25ms while getActive() host IPC is STILL blocked:
      // online cover lookup MUST find track metadata from displayedTracks instead of poisoning negative cache!
      await bridge.syncArtworkViewport([trackPath], [], 128, { deferHostFetch: false });
      await vi.waitFor(() => {
        expect(typeof bridge.getCachedArtworkUrl(trackPath, 128)).toBe('string');
      });
      expect(onlineQueries.length).toBe(1);

      releaseGetActive();
      await initPromise;
      bridge.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('converts viewport CSS coordinates to physical screen coordinates for windowShowSystemMenu (normal, HiDPI, and maximized)', async () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    try {
      const bridge = new WebView2Bridge();

      // 1. Normal window on 150% HiDPI display
      (globalThis as { window?: unknown }).window = {
        devicePixelRatio: 1.5,
        innerWidth: 1200,
        innerHeight: 800,
        screenX: 400,
        screenY: 200,
      };
      mocks.getBounds.mockResolvedValueOnce({
        success: true,
        x: 600,
        y: 300,
        width: 1800,
        height: 1200,
      });
      await bridge.windowShowSystemMenu(750, 25);
      expect(mocks.showSystemMenu).toHaveBeenLastCalledWith(1725, 338);

      // 2. Maximized window with Windows' invisible 8 DIP (12 physical px) border
      (globalThis as { window?: unknown }).window = {
        devicePixelRatio: 1.5,
        innerWidth: 2560,
        innerHeight: 1400,
        screenX: 0,
        screenY: 0,
      };
      mocks.getBounds.mockResolvedValueOnce({
        success: true,
        x: -12,
        y: -12,
        width: 3864,
        height: 2124,
      });
      await bridge.windowShowSystemMenu(750, 25);
      expect(mocks.showSystemMenu).toHaveBeenLastCalledWith(1125, 38);

      // 3. Fallback when getBounds fails
      (globalThis as { window?: unknown }).window = {
        devicePixelRatio: 2,
        innerWidth: 1000,
        innerHeight: 700,
        screenX: 100,
        screenY: 50,
      };
      mocks.getBounds.mockResolvedValueOnce({ success: false });
      await bridge.windowShowSystemMenu(16, 44);
      expect(mocks.showSystemMenu).toHaveBeenLastCalledWith(232, 188);

      bridge.dispose();
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = origWindow;
      }
    }
  });

  it('resolves init and wires events when cold-boot host RPCs reject', async () => {
    mocks.getPlayerState.mockRejectedValue(new Error('channel not ready'));
    mocks.getAllPlaylists.mockRejectedValue(new Error('channel not ready'));
    mocks.getPlaylistCount.mockRejectedValue(new Error('channel not ready'));
    mocks.getPlaylistTracks.mockRejectedValue(new Error('channel not ready'));

    const bridge = new WebView2Bridge();
    const init = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    expect(init.tracks).toEqual([]);
    expect(init.playlists).toEqual([]);
    expect(init.playback.status).toBe('stopped');
    expect(mocks.on).toHaveBeenCalled();
    bridge.dispose();
  });

  it('fences the background L2 reconcile so a metadb patch landing mid-reconcile is not overwritten', async () => {
    const TOTAL = 10;
    const row = (idx: number, opts: { title?: string; rating?: string } = {}) => ({
      index: idx,
      handle: `Z:\\Musik\\fence_${idx}.flac`,
      path: `Z:\\Musik\\fence_${idx}.flac`,
      title: opts.title ?? `Track ${idx}`,
      artist: 'Artist',
      albumArtist: 'Artist',
      album: 'Album',
      trackNumber: idx + 1,
      discNumber: 1,
      date: '2001',
      genre: 'Rock',
      duration: 200,
      bitrate: 900,
      codec: 'FLAC',
      formats: { tagRating: opts.rating ?? '' },
    });
    const savedTracks = Array.from({ length: TOTAL }, (_, i) => ({
      playlistIndex: i,
      id: `Z:\\Musik\\fence_${i}.flac`,
      path: `Z:\\Musik\\fence_${i}.flac`,
      subsong: 0,
      title: `Track ${i}`,
      artist: 'Artist',
      albumArtist: 'Artist',
      album: 'Album',
      trackNumber: i + 1,
      discNumber: 1,
      date: '2001',
      genre: 'Rock',
      duration: 200,
      bitrate: 900,
      codec: 'FLAC',
      rating: 0,
      playCount: 0,
    }));
    const storedSnap = {
      playlistGuid: '{PL-FENCE}',
      playlistId: 0,
      contentVersion: 'OLD-PROCESS',
      total: TOTAL,
      tracks: savedTracks,
      playlists: [{ id: 0, guid: '{PL-FENCE}', name: 'Fence', trackCount: TOTAL, isPlaying: false }],
      savedAtMs: Date.now(),
    };
    const fakeStore = {
      isPersistent: true,
      warmup: vi.fn(),
      getLatest: vi.fn(async () => storedSnap),
      get: vi.fn(async (guid: string) => (guid === '{PL-FENCE}' ? storedSnap : null)),
      put: vi.fn(async () => {}),
      close: vi.fn(),
    };
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    });
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [{ index: 0, guid: '{PL-FENCE}', name: 'Fence', trackCount: TOTAL }],
    });

    // The reconcile page was read before the user's rating edit (stale view, plus a
    // retag of row 5 that would otherwise trigger an emit).
    let releaseBulk!: () => void;
    const bulkGate = new Promise<void>((resolve) => {
      releaseBulk = resolve;
    });
    let bulkCalls = 0;
    mocks.getPlaylistTracks.mockImplementation(async (_pl: number, offset: number, count: number) => {
      if (count >= 3000) {
        bulkCalls += 1;
        await bulkGate;
      }
      return {
        success: true,
        total: TOTAL,
        playlistGuid: '{PL-FENCE}',
        contentVersion: 'NEW-PROCESS',
        tracks: Array.from({ length: Math.min(count, TOTAL - offset) }, (_, i) =>
          row(offset + i, offset + i === 5 ? { title: 'Track 5 (Retagged)' } : {}),
        ),
      };
    });
    mocks.getPlaylistTracksAt.mockImplementation(async (_pl: number, rows: number[]) => ({
      success: true,
      playlistGuid: '{PL-FENCE}',
      contentVersion: 'NEW-PROCESS',
      tracks: rows.map((r) => row(r, r === 2 ? { rating: '5' } : {})),
    }));

    const emissions: Array<{ r2: number; t5: string }> = [];
    const bridge = new WebView2Bridge({ playlistStore: fakeStore as never });
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, tracks) => {
        emissions.push({ r2: tracks[2]?.rating ?? -1, t5: tracks[5]?.title ?? '' });
      },
    });
    await vi.waitFor(() => expect(bulkCalls).toBe(1));

    listeners.get('metadb:changed')?.({
      count: 1,
      handles: ['Z:\\Musik\\fence_2.flac'],
      truncated: false,
      fromHook: false,
    });
    await vi.waitFor(() => expect(emissions[emissions.length - 1]?.r2).toBe(5));
    fakeStore.put.mockClear();

    releaseBulk();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(emissions[emissions.length - 1]).toEqual({ r2: 5, t5: 'Track 5' });
    expect(emissions.some((e) => e.t5 === 'Track 5 (Retagged)')).toBe(false);
    expect(fakeStore.put).not.toHaveBeenCalled();
    bridge.dispose();
  });

  it('routes clearPlaylist through the displayed-tracks bookkeeping', async () => {
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 1 });
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [{ index: 0, guid: '{PL-CLEAR}', name: 'Clear', trackCount: 1 }],
    });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      total: 1,
      playlistGuid: '{PL-CLEAR}',
      contentVersion: 'v1',
      tracks: [{ index: 0, handle: 'Z:\\Musik\\c.flac', path: 'Z:\\Musik\\c.flac', title: 'C' }],
    });
    const clearMock = vi.fn().mockResolvedValue({ success: true });
    const fbMod = (await import('foo-webview-sdk')).default as unknown as { playlist: Record<string, unknown> };
    const prevClear = fbMod.playlist.clear;
    fbMod.playlist.clear = clearMock;
    const bridge = new WebView2Bridge();
    const emitted: number[] = [];
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (_plId, tracks) => {
        emitted.push(tracks.length);
      },
    });
    const internals = bridge as unknown as { displayedTracks: unknown[]; displayedPlaylistId: number | null };
    expect(internals.displayedTracks).toHaveLength(1);
    const res = await bridge.clearPlaylist(0);
    expect(res.ok).toBe(true);
    expect(emitted[emitted.length - 1]).toBe(0);
    expect(internals.displayedTracks).toHaveLength(0);
    expect(internals.displayedPlaylistId).toBe(0);
    fbMod.playlist.clear = prevClear;
    bridge.dispose();
  });

  it('creates tray icon in standalone mode, updates tooltip cleanly, and skips tray in panel mode', async () => {
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => {
        listeners.delete(event);
      };
    });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'stopped' });

    const standalone = new WebView2Bridge();
    await standalone.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    expect(mocks.trayCreate).toHaveBeenCalledTimes(1);
    expect(mocks.trayCreate).toHaveBeenCalledWith({ tooltip: 'SpotiFoo Next' });

    // LocatedTrack event updates tooltip without duplicate calls and clamps at 127 UTF-16 chars
    const longTitle = 'A'.repeat(140);
    listeners.get('playback:trackChanged')?.({
      handle: 'Z:\\Musik\\long.flac',
      path: 'Z:\\Musik\\long.flac',
      title: longTitle,
      artist: 'Opeth',
      album: 'Blackwater Park',
      duration: 300,
      playlist: 0,
      index: 0,
    });
    expect(mocks.traySetTooltip).toHaveBeenCalledTimes(1);
    const clampedTooltip = mocks.traySetTooltip.mock.calls[0]?.[0] as string;
    expect(clampedTooltip.length).toBe(127);
    expect(clampedTooltip.startsWith('Opeth — AAA')).toBe(true);
    expect(clampedTooltip.endsWith('…')).toBe(true);

    // Stopping resets tooltip to default
    listeners.get('playback:stateChanged')?.({ state: 'stopped', position: 0, duration: 0 });
    expect(mocks.traySetTooltip).toHaveBeenLastCalledWith('SpotiFoo Next');

    standalone.dispose();
    expect(mocks.trayDestroy).toHaveBeenCalledTimes(1);

    // Panel mode must NOT register a tray icon
    vi.clearAllMocks();
    mocks.getMode.mockResolvedValue({ success: true, mode: 'panel' });
    mocks.getState.mockResolvedValue({ success: true, maximized: false, focused: true, fullscreen: false });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'stopped' });
    mocks.getPosition.mockResolvedValue({ success: true, position: 0, duration: 0 });
    mocks.getCurrentTrack.mockResolvedValue({ success: true, track: null });
    mocks.getVolume.mockResolvedValue({ success: true, volume: 100, isMuted: false });
    mocks.getOrder.mockResolvedValue({ success: true, order: 0 });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: -1 });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, index: -1 });
    mocks.getQueue.mockResolvedValue({ success: true, items: [], count: 0 });
    mocks.getAllPlaylists.mockResolvedValue({ success: true, playlists: [] });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlayingPlaylistMeta.mockResolvedValue({ success: true, index: -1 });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 0 });
    mocks.getPlaylistTracks.mockResolvedValue({ success: true, total: 0, tracks: [] });
    mocks.getCursorFollowPlayback.mockResolvedValue({ success: true, enabled: false });
    mocks.getPlaybackFollowCursor.mockResolvedValue({ success: true, enabled: false });

    const panel = new WebView2Bridge();
    await panel.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    expect(mocks.trayCreate).not.toHaveBeenCalled();
    panel.dispose();
    expect(mocks.trayDestroy).not.toHaveBeenCalled();
  });

  it('applies v2.4 LocatedTrack playback:trackChanged without a 9-IPC refreshPlayback burst, and falls back on pre-v2.4 payloads', async () => {
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => {
        listeners.delete(event);
      };
    });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
    mocks.getPosition.mockResolvedValue({ success: true, position: 12, duration: 240 });
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      track: {
        handle: 'Z:\\Musik\\track1.flac',
        path: 'Z:\\Musik\\track1.flac',
        title: 'Track 1',
        artist: 'Band',
        album: 'Album',
        duration: 240,
      },
    });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: 0 });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, playlist: 0, index: 0 });

    const playbackUpdates: Array<{
      title: string | null;
      pl: number | null;
      idx: number | null;
      seq: number;
      status: string;
    }> = [];
    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: (pb) => {
        playbackUpdates.push({
          title: pb.currentTrack?.title ?? null,
          pl: pb.playingPlaylistId,
          idx: pb.playingTrackIndex,
          seq: pb.trackChangeSeq,
          status: pb.status,
        });
      },
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    const stateCallsBefore = mocks.getPlayerState.mock.calls.length;
    const trackCallsBefore = mocks.getCurrentTrack.mock.calls.length;
    const idxCallsBefore = mocks.getCurrentTrackIndex.mock.calls.length;

    // v2.4 LocatedTrack payload: 0 extra IPC calls
    listeners.get('playback:trackChanged')?.({
      handle: 'Z:\\Musik\\track2.flac',
      path: 'Z:\\Musik\\track2.flac',
      title: 'Track 2',
      artist: 'Band',
      album: 'Album',
      duration: 198,
      playlist: 2,
      playlistGuid: '{PL-2}',
      index: 17,
    });

    expect(mocks.getPlayerState).toHaveBeenCalledTimes(stateCallsBefore);
    expect(mocks.getCurrentTrack).toHaveBeenCalledTimes(trackCallsBefore);
    expect(mocks.getCurrentTrackIndex).toHaveBeenCalledTimes(idxCallsBefore);
    expect(playbackUpdates[playbackUpdates.length - 1]).toEqual({
      title: 'Track 2',
      pl: 2,
      idx: 17,
      seq: 1,
      status: 'playing',
    });

    // Pre-v2.4 payload without playlist/index falls back cleanly to refreshPlayback()
    mocks.getCurrentTrack.mockResolvedValueOnce({
      success: true,
      track: {
        handle: 'Z:\\Musik\\track3.flac',
        path: 'Z:\\Musik\\track3.flac',
        title: 'Track 3',
        artist: 'Band',
        album: 'Album',
        duration: 210,
      },
    });
    mocks.getPlayingPlaylist.mockResolvedValueOnce({ success: true, playlist: 0 });
    mocks.getCurrentTrackIndex.mockResolvedValueOnce({ success: true, playlist: 0, index: 4 });

    listeners.get('playback:trackChanged')?.({
      handle: 'Z:\\Musik\\track3.flac',
      path: 'Z:\\Musik\\track3.flac',
      title: 'Track 3',
    });
    await vi.waitFor(() => expect(mocks.getCurrentTrack).toHaveBeenCalledTimes(trackCallsBefore + 1));
    await vi.waitFor(() =>
      expect(playbackUpdates[playbackUpdates.length - 1]).toEqual({
        title: 'Track 3',
        pl: 0,
        idx: 4,
        seq: 2,
        status: 'playing',
      }),
    );

    bridge.dispose();
  });

  it('acquires SDK PlaybackClock lazily, forwards position/onChange, and disposes on bridge teardown', () => {
    let clockPos = 42.37;
    const changeListeners = new Set<(change: { reason: 'start' | 'seek' | 'state' | 'track' | 'resync'; state: 'playing'; position: number }) => void>();
    const clockDispose = vi.fn();
    mocks.playbackClockCtor.mockImplementationOnce(() => ({
      position: () => clockPos,
      onChange: (cb: (change: { reason: 'start' | 'seek' | 'state' | 'track' | 'resync'; state: 'playing'; position: number }) => void) => {
        changeListeners.add(cb);
        return () => changeListeners.delete(cb);
      },
      dispose: clockDispose,
    }));

    const bridge = new WebView2Bridge();
    const handle = bridge.acquirePlaybackClock();
    expect(handle).not.toBeNull();
    expect(handle!.position()).toBe(42.37);

    const reasons: string[] = [];
    const unsub = handle!.onChange((reason) => reasons.push(reason));
    clockPos = 63.98;
    for (const cb of changeListeners) {
      cb({ reason: 'seek', state: 'playing', position: 63.98 });
    }
    expect(reasons).toEqual(['seek']);
    expect(handle!.position()).toBe(63.98);
    unsub();

    // Bridge dispose tears down any still-active PlaybackClock handles idempotently
    bridge.dispose();
    expect(clockDispose).toHaveBeenCalledTimes(1);
    handle!.dispose();
    expect(clockDispose).toHaveBeenCalledTimes(1);

    // Disposed bridge refuses new clock acquisitions
    expect(bridge.acquirePlaybackClock()).toBeNull();
  });

  it('coalesces rapid setVolume drags, applies optimistic reads, suppresses stale echoes, and rolls back on failure', async () => {
    const listeners = new Map<string, (data: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data: unknown) => void) => {
      listeners.set(event, cb);
      return () => {
        listeners.delete(event);
      };
    });
    mocks.getVolume.mockResolvedValue({ success: true, volume: 25, isMuted: false });

    const pendingRpcs: Array<{ vol: number; resolve: (res: { success: boolean }) => void }> = [];
    mocks.setVolume.mockImplementation(
      (vol: number) =>
        new Promise<{ success: boolean }>((resolve) => {
          pendingRpcs.push({ vol, resolve });
        }),
    );
    mocks.toggleMute.mockResolvedValue({ success: true });

    const observed: Array<{ volume: number; isMuted: boolean }> = [];
    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: (pb) => {
        observed.push({ volume: pb.volume, isMuted: pb.isMuted });
      },
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    observed.length = 0;

    // Rapid drag 24 -> 23 -> 22 -> 21 -> 20: only first (24) dispatches immediately;
    // intermediate values coalesce so only final (20) flushes after 24 settles.
    const p1 = bridge.setVolume(24);
    const p2 = bridge.setVolume(23);
    const p3 = bridge.setVolume(22);
    const p4 = bridge.setVolume(21);
    const p5 = bridge.setVolume(20);

    expect(observed.map((o) => o.volume)).toEqual([24, 23, 22, 21, 20]);
    expect(pendingRpcs.map((r) => r.vol)).toEqual([24]);

    // Stale echo for 24 arrives mid-drag -> must NOT yank UI back from 20
    listeners.get('playback:volumeChanged')?.({ volume: 24, isMuted: false });
    expect(observed[observed.length - 1]).toEqual({ volume: 20, isMuted: false });

    // Resolve first RPC (24) -> coalesced final RPC (20) dispatches next
    pendingRpcs[0]!.resolve({ success: true });
    await vi.waitFor(() => expect(pendingRpcs.length).toBe(2));
    expect(pendingRpcs[1]!.vol).toBe(20);

    // Resolve final RPC (20) and converge via host event
    pendingRpcs[1]!.resolve({ success: true });
    await Promise.all([p1, p2, p3, p4, p5]);
    listeners.get('playback:volumeChanged')?.({ volume: 20, isMuted: false });
    expect(observed[observed.length - 1]).toEqual({ volume: 20, isMuted: false });

    // Failed RPC rolls back honestly to last confirmed host value (20)
    const failP = bridge.setVolume(35);
    expect(observed[observed.length - 1]).toEqual({ volume: 35, isMuted: false });
    pendingRpcs[2]!.resolve({ success: false });
    await failP;
    expect(observed[observed.length - 1]).toEqual({ volume: 20, isMuted: false });

    // toggleMute clears any pending fence so host mute events apply immediately
    await bridge.toggleMute();
    listeners.get('playback:volumeChanged')?.({ volume: 20, isMuted: true });
    expect(observed[observed.length - 1]).toEqual({ volume: 20, isMuted: true });

    bridge.dispose();
  });

  it('serializes undoPlaylist, redoPlaylist, and clearPlaylist strictly behind in-flight reorderTracks and maps LOCKED errors', async () => {
    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [{ index: 0, guid: '{PL-0}', name: 'Default', trackCount: 2 }],
    });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, playlist: 0 });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 2 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      total: 2,
      contentVersion: 'v1',
      tracks: [
        { handle: 'Z:\\a.flac', path: 'Z:\\a.flac', title: 'B', artist: 'Art', album: 'Alb', duration: 100 },
        { handle: 'Z:\\b.flac', path: 'Z:\\b.flac', title: 'A', artist: 'Art', album: 'Alb', duration: 100 },
      ],
    });
    mocks.moveTracks.mockResolvedValue({ success: false, code: 'NOT_SUPPORTED' });

    const callOrder: string[] = [];
    let releaseReorder!: (res: { success: boolean; contentVersion?: string; code?: string }) => void;
    mocks.reorderPlaylist.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          callOrder.push('reorder:start');
          releaseReorder = resolve;
        }),
    );
    mocks.undoPlaylist.mockImplementationOnce(async () => {
      callOrder.push('undo:start');
      return { success: true };
    });
    mocks.redoPlaylist.mockImplementationOnce(async () => {
      callOrder.push('redo:start');
      return { success: true };
    });
    mocks.clearPlaylist.mockImplementationOnce(async () => {
      callOrder.push('clear:start');
      return { success: true };
    });

    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    // Fire reorder, undo, redo, clear back-to-back without awaiting:
    // undo MUST wait until reorder settles (zero overlapping host mutations).
    const pReorder = bridge.reorderTracks(0, [1, 0]);
    const pUndo = bridge.undoPlaylist(0);
    const pRedo = bridge.redoPlaylist(0);
    const pClear = bridge.clearPlaylist(0);

    await vi.waitFor(() => expect(callOrder).toEqual(['reorder:start']));
    expect(mocks.undoPlaylist).not.toHaveBeenCalled();
    expect(mocks.redoPlaylist).not.toHaveBeenCalled();
    expect(mocks.clearPlaylist).not.toHaveBeenCalled();

    releaseReorder({ success: true, contentVersion: 'v2' });
    const [r1, r2, r3, r4] = await Promise.all([pReorder, pUndo, pRedo, pClear]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(r4.ok).toBe(true);
    expect(callOrder).toEqual(['reorder:start', 'undo:start', 'redo:start', 'clear:start']);

    // LOCKED playlist error maps to friendly localized message
    mocks.reorderPlaylist.mockResolvedValueOnce({ success: false, code: 'LOCKED' });
    const lockedRes = await bridge.reorderTracks(0, [1, 0]);
    expect(lockedRes.ok).toBe(false);
    expect(lockedRes.message.toLowerCase()).toContain('locked');

    bridge.dispose();
  });

  it('resolves multi-disc Now Playing artwork on Disc 6 from Disc 1 even with MBID/folder split, cold-boot hydration race, and metadb updates', async () => {
    const DISC1_PATH = 'D:\\Music\\Gamma Ray\\Ultimate Collection\\Disc 1\\01 Welcome.flac';
    const DISC6_PATH = 'D:\\Music\\Gamma Ray\\Ultimate Collection\\Disc 6\\02 Razorblade Sigh.flac';
    const MB_RG = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const PACKED_ROW = ['', '0', '', MB_RG, '', '16', 'Noise Records', 'NOBOX001', 'CD', 'Europe', '2001', '', '', '', '', '', '-8.60 dB', '0.99'].join('\x1f');

    let disc1Art = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x10, 0x20, 0x30, 0x40]);
    const artworkCalls: string[] = [];
    const eventListeners = new Map<string, (data?: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data?: unknown) => void) => {
      eventListeners.set(event, cb);
      return () => {};
    });

    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        { index: 0, guid: '{PL-DEFAULT}', name: 'Default', trackCount: 2 },
        { index: 1, guid: '{PL-FAV}', name: 'Rating 4 & 5', trackCount: 1 },
      ],
    });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: 0 });
    mocks.getPlayingPlaylistMeta.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
    mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, playlist: 0, index: 1 });
    // Real foo_ui_webview2 behavior: getCurrentTrack() has NO packed TF formats (no mbReleaseGroupId/catalogNumber)
    mocks.getCurrentTrack.mockResolvedValue({
      success: true,
      track: {
        handle: DISC6_PATH,
        absolutePath: DISC6_PATH,
        path: DISC6_PATH,
        title: 'Razorblade Sigh',
        artist: 'Gamma Ray',
        albumArtist: 'Gamma Ray',
        album: 'Ultimate Collection',
        discNumber: 6,
        trackNumber: 2,
        duration: 301,
      },
    });

    // Delay playlist tracks slightly so refreshPlayback() runs BEFORE displayedTracks hydrates (cold-boot race!)
    let releaseTracks!: (res: unknown) => void;
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 2 });
    mocks.getPlaylistTracks.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseTracks = resolve;
        }),
    );

    const observedArtwork: Array<string | undefined> = [];
    const bridge = new WebView2Bridge({
      artworkFetcher: async (trackPath, bucket) => {
        artworkCalls.push(`${bucket}:${trackPath}`);
        if (trackPath === DISC1_PATH) {
          return { kind: 'ok', bytes: disc1Art, mimeType: 'image/jpeg' };
        }
        return { kind: 'not-found' };
      },
      createObjectUrl: (blob) => `blob:test-${blob.size}-${artworkCalls.length}`,
      revokeObjectUrl: () => {},
    });
    bridge.setOnlineArtworkEnabled(false);

    const initPromise = bridge.init({
      onPlaybackChange: (pb) => {
        if (pb.currentTrack?.path === DISC6_PATH) {
          observedArtwork.push(pb.currentTrack.artworkUrl);
        }
      },
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    // Wait until refreshPlayback() already probed Disc 6 (404 before playlist tracks arrived)
    await vi.waitFor(() => {
      expect(artworkCalls).toContain(`512:${DISC6_PATH}`);
    });

    // Now release the playlist tracks containing Disc 1 + Disc 6 with packed MBID/catalog tags
    releaseTracks({
      success: true,
      total: 2,
      contentVersion: 'v1',
      tracks: [
        {
          handle: DISC1_PATH,
          absolutePath: DISC1_PATH,
          path: DISC1_PATH,
          title: 'Welcome',
          artist: 'Gamma Ray',
          albumArtist: 'Gamma Ray',
          album: 'Ultimate Collection',
          discNumber: 1,
          trackNumber: 1,
          duration: 57,
          formats: { _p: PACKED_ROW },
        },
        {
          handle: DISC6_PATH,
          absolutePath: DISC6_PATH,
          path: DISC6_PATH,
          title: 'Razorblade Sigh',
          artist: 'Gamma Ray',
          albumArtist: 'Gamma Ray',
          album: 'Ultimate Collection',
          discNumber: 6,
          trackNumber: 2,
          duration: 301,
          formats: { _p: PACKED_ROW },
        },
      ],
    });

    await initPromise;

    // Cold-boot reconciliation MUST discover Disc 1's 512px cover and attach it to currentTrack!
    await vi.waitFor(() => {
      const latest = observedArtwork[observedArtwork.length - 1];
      expect(latest).toBeTruthy();
    });
    const firstCoverUrl = observedArtwork[observedArtwork.length - 1];
    expect(artworkCalls).toContain(`512:${DISC1_PATH}`);

    // Now simulate metadb:changed replacing Disc 1's cover art on disk -> Disc 6 Now Playing MUST refresh!
    disc1Art = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
    eventListeners.get('metadb:changed')?.({ handles: [DISC1_PATH], fromHook: false });

    await vi.waitFor(() => {
      const latest = observedArtwork[observedArtwork.length - 1];
      expect(latest).toBeTruthy();
      expect(latest).not.toBe(firstCoverUrl);
    });

    bridge.dispose();
  });

  it('guards init() against mid-flight dispose() without wiring zombie listeners or leaking tray icons (F7)', async () => {
    let releasePlaylists!: (v: unknown) => void;
    let releaseTray!: (v: unknown) => void;
    const trayDestroy = vi.fn().mockResolvedValue({ success: true });
    const fbGlobal = (await import('foo-webview-sdk')).default as unknown as {
      tray?: { create: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> };
    };
    const prevTray = fbGlobal.tray;
    fbGlobal.tray = {
      create: vi.fn().mockImplementation(() => new Promise((r) => { releaseTray = r; })),
      destroy: trayDestroy,
    };

    try {
      mocks.getMode.mockResolvedValueOnce({ success: true, mode: 'standalone' });
      mocks.getAllPlaylists.mockImplementationOnce(() => new Promise((r) => { releasePlaylists = r; }));
      mocks.on.mockClear();

      const bridge = new WebView2Bridge();
      const initPromise = bridge.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: () => {},
      });

      await vi.waitFor(() => expect(fbGlobal.tray!.create).toHaveBeenCalledTimes(1));
      bridge.dispose();

      releasePlaylists({ success: true, playlists: [] });
      releaseTray({ success: true });
      await initPromise;

      expect(mocks.on).not.toHaveBeenCalled();
      expect(trayDestroy).toHaveBeenCalledTimes(1);
    } finally {
      fbGlobal.tray = prevTray;
    }
  });

  it('caps pending track-change retries on non-playlist playback instead of looping forever (F6)', async () => {
    vi.useFakeTimers();
    try {
      const eventListeners = new Map<string, (data?: unknown) => void>();
      mocks.on.mockImplementation((event: string, cb: (data?: unknown) => void) => {
        eventListeners.set(event, cb);
        return () => {};
      });
      mocks.getPlayerState.mockResolvedValue({ success: true, state: 'playing' });
      mocks.getPlayingPlaylist.mockResolvedValue({ success: true, playlist: -1 });
      mocks.getCurrentTrackIndex.mockResolvedValue({ success: true, playlist: -1, index: -1 });

      const bridge = new WebView2Bridge();
      await bridge.init({
        onPlaybackChange: () => {},
        onPlaylistsChange: () => {},
        onActivePlaylistTracksChange: () => {},
      });

      mocks.getPlayerState.mockClear();
      eventListeners.get('playback:trackChanged')?.({});
      await vi.advanceTimersByTimeAsync(1000);

      // 1 initial refresh + at most 3 retries = 4 calls total (never 12.5 Hz infinite loop)
      expect(mocks.getPlayerState.mock.calls.length).toBeLessThanOrEqual(4);
      bridge.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains queued setVolume(70) after setVolume(50) -> toggleMute() without stranding VolumeFence (F8)', async () => {
    let releaseFirst!: (v: unknown) => void;
    const sentVolumes: number[] = [];
    mocks.setVolume.mockImplementation((v: number) => {
      sentVolumes.push(v);
      if (sentVolumes.length === 1) {
        return new Promise((r) => { releaseFirst = r; });
      }
      return Promise.resolve({ success: true });
    });

    const bridge = new WebView2Bridge();
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });

    const p1 = bridge.setVolume(50);
    await vi.waitFor(() => expect(sentVolumes).toEqual([50]));
    await bridge.toggleMute();
    const p2 = bridge.setVolume(70);

    releaseFirst({ success: true });
    await Promise.all([p1, p2]);

    expect(sentVolumes).toEqual([50, 70]);
    bridge.dispose();
  });

  it('serializes queue mutations, keeps queueContentVersion coupled to queue.items, and fences stale refreshQueue polls (F4)', async () => {
    const queueVersionsSent: Array<string | undefined> = [];
    let releaseGet1!: (v: unknown) => void;
    let queueGetCall = 0;

    mocks.getQueue.mockImplementation(() => {
      queueGetCall += 1;
      if (queueGetCall === 1) {
        return Promise.resolve({
          success: true,
          contentVersion: 'qv1',
          count: 3,
          items: [
            { queueIndex: 0, handle: 'A', path: 'A.flac', title: 'A', playlist: 0, playlistItem: 0 },
            { queueIndex: 1, handle: 'B', path: 'B.flac', title: 'B', playlist: 0, playlistItem: 1 },
            { queueIndex: 2, handle: 'C', path: 'C.flac', title: 'C', playlist: 0, playlistItem: 2 },
          ],
        });
      }
      if (queueGetCall === 2) {
        // Delayed refresh after first remove
        return new Promise((r) => { releaseGet1 = r; });
      }
      return Promise.resolve({
        success: true,
        contentVersion: 'qv3',
        count: 1,
        items: [{ queueIndex: 0, handle: 'C', path: 'C.flac', title: 'C', playlist: 0, playlistItem: 2 }],
      });
    });

    mocks.removeFromQueue.mockImplementation((_idx: number, ver?: string) => {
      queueVersionsSent.push(ver);
      return Promise.resolve({ success: true, contentVersion: `after-${ver}` });
    });

    const bridge = new WebView2Bridge();
    const queueUpdates: number[] = [];
    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
      onQueueChange: (q) => queueUpdates.push(q.count),
    });

    const pRem1 = bridge.removeFromQueue(0);
    // Second remove queued concurrently MUST NOT execute until first remove + refreshQueue complete!
    const pRem2 = bridge.removeFromQueue(0);

    await vi.waitFor(() => expect(queueGetCall).toBe(2));
    expect(queueVersionsSent).toEqual(['qv1']);

    releaseGet1({
      success: true,
      contentVersion: 'qv2',
      count: 2,
      items: [
        { queueIndex: 0, handle: 'B', path: 'B.flac', title: 'B', playlist: 0, playlistItem: 1 },
        { queueIndex: 1, handle: 'C', path: 'C.flac', title: 'C', playlist: 0, playlistItem: 2 },
      ],
    });

    await Promise.all([pRem1, pRem2]);
    expect(queueVersionsSent).toEqual(['qv1', 'qv2']);
    expect(queueUpdates[queueUpdates.length - 1]).toBe(1);
    bridge.dispose();
  });

  it('re-emits shifted activePlaylistId on playlist:reordered, fences rapid selectPlaylist, drains deferred events on failed mutation, and syncs metadb patches to L2 (F2/F10/F11/F12/F24)', async () => {
    const eventListeners = new Map<string, (data?: unknown) => void>();
    mocks.on.mockImplementation((event: string, cb: (data?: unknown) => void) => {
      eventListeners.set(event, cb);
      return () => {};
    });

    const l2Saved: Array<{ playlistGuid: string; tracks: Array<{ rating: number }> }> = [];
    const fakeStore = {
      isPersistent: true,
      warmup: () => {},
      getLatest: async () => null,
      get: async () => null,
      put: async (snap: { playlistGuid: string; tracks: Array<{ rating: number }> }) => {
        l2Saved.push(snap);
      },
      delete: async () => {},
      close: () => {},
    };

    mocks.getAllPlaylists.mockResolvedValue({
      success: true,
      playlists: [
        { index: 0, guid: '{PL-A}', name: 'A', trackCount: 1 },
        { index: 1, guid: '{PL-B}', name: 'B', trackCount: 1 },
      ],
    });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 0 });
    mocks.getPlaylistCount.mockResolvedValue({ success: true, count: 1 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      total: 1,
      playlistGuid: '{PL-A}',
      contentVersion: 'v1',
      tracks: [{ index: 0, handle: 'D:\\a.flac', path: 'D:\\a.flac', title: 'A', rating: 2 }],
    });

    const emittedPlaylists: number[] = [];
    const bridge = new WebView2Bridge({
      playlistStore: fakeStore as unknown as import('../src/bridge/playlistIdbStore').PersistentPlaylistStore,
    });

    // F24: warmArtworkCache marks active synchronously before getStats() resolves
    const warmObserved: boolean[] = [];
    bridge.subscribeArtworkWarmProgress((p) => warmObserved.push(p.active));
    const warmPromise = bridge.warmArtworkCache();
    expect(bridge.getArtworkWarmProgress().active).toBe(true);
    bridge.cancelArtworkWarm();
    await warmPromise;
    expect(warmObserved[0]).toBe(true);

    await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: (plId) => emittedPlaylists.push(plId),
    });

    // F2: host reorders playlists so active playlist shifts from index 0 -> index 1
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 1 });
    mocks.getPlaylistTracks.mockResolvedValueOnce({
      success: true,
      total: 1,
      playlistGuid: '{PL-A}',
      contentVersion: 'v1',
      tracks: [{ index: 0, handle: 'D:\\a.flac', path: 'D:\\a.flac', title: 'A', rating: 2 }],
    });
    eventListeners.get('playlist:reordered')?.({});
    await vi.waitFor(() => expect(emittedPlaylists[emittedPlaylists.length - 1]).toBe(1));

    // F12: metadb:changed persists patched snapshot into L2 IDB store
    l2Saved.length = 0;
    mocks.getPlaylistTracksAt.mockResolvedValueOnce({
      success: true,
      playlistGuid: '{PL-A}',
      contentVersion: 'v1',
      tracks: [{ index: 0, handle: 'D:\\a.flac', path: 'D:\\a.flac', title: 'A', rating: 5 }],
    });
    eventListeners.get('metadb:changed')?.({ handles: ['D:\\a.flac'], fromHook: false });
    await vi.waitFor(() => expect(l2Saved.length).toBeGreaterThan(0));
    expect(l2Saved[l2Saved.length - 1]!.tracks[0]!.rating).toBe(5);

    // F11: failed LOCKED mutation still drains deferred external itemsRemoved event
    let releaseLocked!: (v: unknown) => void;
    mocks.reorderPlaylist.mockClear();
    mocks.reorderPlaylist.mockImplementationOnce(() => new Promise((r) => { releaseLocked = r; }));
    const pLocked = bridge.reorderTracks(1, [0]);
    await vi.waitFor(() => expect(mocks.reorderPlaylist).toHaveBeenCalledTimes(1));
    eventListeners.get('playlist:itemsRemoved')?.({ playlist: 1, contentVersion: 'v2-external' });
    mocks.getPlaylistTracks.mockResolvedValueOnce({
      success: true,
      total: 1,
      playlistGuid: '{PL-A}',
      contentVersion: 'v2-external',
      tracks: [{ index: 0, handle: 'D:\\a.flac', path: 'D:\\a.flac', title: 'A', rating: 5 }],
    });
    releaseLocked({ success: false, code: 'LOCKED' });
    const lockedRes = await pLocked;
    expect(lockedRes.ok).toBe(false);
    expect(mocks.getPlaylistTracks).toHaveBeenCalled();

    // F10: rapid selectPlaylist(0) -> selectPlaylist(1) suppresses stale playlist:activated(0)
    // and never lets select(0) abort select(1)'s newer load.
    let releaseSetActive0!: (v: unknown) => void;
    mocks.setActivePlaylist.mockImplementationOnce(() => new Promise((r) => { releaseSetActive0 = r; }));
    mocks.setActivePlaylist.mockResolvedValueOnce({ success: true });
    mocks.getActivePlaylist.mockResolvedValue({ success: true, index: 1 });
    mocks.getPlaylistTracks.mockResolvedValue({
      success: true,
      total: 1,
      playlistGuid: '{PL-B}',
      contentVersion: 'vb1',
      tracks: [{ index: 0, handle: 'D:\\b.flac', path: 'D:\\b.flac', title: 'B', rating: 0 }],
    });
    const pSel0 = bridge.selectPlaylist(0);
    const pSel1 = bridge.selectPlaylist(1);
    // Stale host activation for playlist 0 arrives while select(1) is active
    eventListeners.get('playlist:activated')?.({ newIndex: 0 });
    releaseSetActive0({ success: true });
    const [, tracks1] = await Promise.all([pSel0, pSel1]);
    expect(tracks1[0]?.title).toBe('B');
    expect(emittedPlaylists[emittedPlaylists.length - 1]).toBe(1);

    bridge.dispose();
  });
});
