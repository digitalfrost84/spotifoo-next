import { describe, expect, it } from 'vitest';
import { buildDisplayRows, normalizeDisplayDate } from '../src/domain/grouping';
import { SeekFence } from '../src/domain/seekFence';
import type { Track } from '../src/domain/types';

function makeTrack(index: number, overrides: Partial<Track> = {}): Track {
  return {
    id: `t:${index}`,
    playlistIndex: index,
    path: `D:\\Music\\Artist\\Album\\track-${index}.flac`,
    title: `Track ${index}`,
    artist: '',
    albumArtist: '',
    album: '',
    trackNumber: 0,
    discNumber: 1,
    date: '',
    genre: '',
    duration: 240,
    bitrate: 960,
    codec: 'FLAC',
    rating: 0,
    playCount: 0,
    ...overrides,
  };
}

describe('SeekFence hostile interleavings', () => {
  it('holds optimistic seek target and rejects stale pre-seek ticks and transient 0 glitches', () => {
    const fence = new SeekFence(2500);
    // Start playing at 10s
    expect(fence.onHostPosition(10, 300, true, 1000)).toEqual({ position: 10, accepted: true });

    // User seeks forward to 120s
    const { epoch, position } = fence.beginSeek(120, 300, 1100);
    expect(position).toBe(120);
    expect(fence.isPending).toBe(true);

    // Stale playback:time ticks arriving before RPC completes (old pos + transient 0)
    expect(fence.onHostPosition(10.4, 300, true, 1150)).toEqual({ position: 120, accepted: false });
    expect(fence.onHostPosition(0, 300, true, 1200)).toEqual({ position: 120, accepted: false });

    // RPC resolves with actualPosition=120 (even though SDK's newPosition may still lag)
    expect(fence.onSeekRpcResult(epoch, true, 120, 300)).toBe(120);

    // Trailing stale tick right after RPC / playback:seeked (documented in foo-webview-sdk)
    expect(fence.onHostSeeked(120, 300, 1250)).toBe(120);
    expect(fence.onHostPosition(11.0, 300, true, 1300)).toEqual({ position: 120, accepted: false });

    // First settled host tick near 120 + elapsed -> converges and releases fence
    expect(fence.onHostPosition(120.7, 300, true, 1800)).toEqual({ position: 120.7, accepted: true });
    expect(fence.isPending).toBe(false);
  });

  it('fences out-of-order RPC responses and stale playback:seeked from rapid double-seeks', () => {
    const fence = new SeekFence(2500);
    fence.onHostPosition(10, 300, true, 100);

    const first = fence.beginSeek(60, 300, 200);
    const second = fence.beginSeek(200, 300, 250);
    expect(second.position).toBe(200);

    // Late RPC completion & playback:seeked from first seek (60s) must be ignored
    expect(fence.onSeekRpcResult(first.epoch, true, 60, 300)).toBeNull();
    expect(fence.onSeekRpcResult(first.epoch, false, 60, 300)).toBeNull();
    expect(fence.onHostSeeked(60, 300, 280)).toBeNull();
    expect(fence.position).toBe(200);
    expect(fence.isPending).toBe(true);

    // Second seek completes and settles
    expect(fence.onSeekRpcResult(second.epoch, true, 200, 300)).toBe(200);
    expect(fence.onHostPosition(200.4, 300, true, 600)).toEqual({ position: 200.4, accepted: true });
    expect(fence.isPending).toBe(false);
  });

  it('reverts honestly to System of Record when active seek RPC fails (non-seekable stream)', () => {
    const fence = new SeekFence(2500);
    fence.onHostPosition(15, 300, true, 100);

    const { epoch } = fence.beginSeek(140, 300, 200);
    // Live tick advances host pos to 16 while RPC fails
    fence.onHostPosition(16, 300, true, 240);

    expect(fence.onSeekRpcResult(epoch, false, 140, 300)).toBe(16);
    expect(fence.isPending).toBe(false);
    expect(fence.position).toBe(16);
  });

  it('guarantees bounded liveness by reconciling after monotonic settle timeout', () => {
    const fence = new SeekFence(2500);
    fence.onHostPosition(10, 300, true, 1000);
    const { epoch } = fence.beginSeek(150, 300, 1100);
    fence.onSeekRpcResult(epoch, true, 150, 300);

    // Even if codec clamped seek far away, once 2500ms passes the host wins
    expect(fence.onHostPosition(80, 300, true, 3599)).toEqual({ position: 150, accepted: false });
    expect(fence.onHostPosition(80, 300, true, 3600)).toEqual({ position: 80, accepted: true });
    expect(fence.isPending).toBe(false);
  });

  it('handles small forward and backward seeks without accepting pre-seek ticks', () => {
    const fence = new SeekFence(2500);
    fence.onHostPosition(10, 300, true, 0);
    const { epoch } = fence.beginSeek(11, 300, 100);
    fence.onSeekRpcResult(epoch, true, 11, 300);

    // 10.2 is closer to origin (10) than target (11) -> fenced out
    expect(fence.onHostPosition(10.2, 300, true, 200)).toEqual({ position: 11, accepted: false });
    // 11.1 is closer to target -> accepted
    expect(fence.onHostPosition(11.1, 300, true, 300)).toEqual({ position: 11.1, accepted: true });
  });

  it('clears active fence immediately on reset (track change / stop)', () => {
    const fence = new SeekFence(2500);
    fence.onHostPosition(50, 300, true, 0);
    fence.beginSeek(180, 300, 100);
    expect(fence.isPending).toBe(true);

    expect(fence.reset(0, 220)).toBe(0);
    expect(fence.isPending).toBe(false);
    expect(fence.onHostPosition(2, 220, true, 200)).toEqual({ position: 2, accepted: true });
  });

  it('bumps epoch on reset and external playback:seeked so delayed Track 1 RPC cannot clobber Track 2', () => {
    const fence = new SeekFence(2500);
    fence.onHostPosition(10, 300, true, 0);
    const t1 = fence.beginSeek(120, 300, 100);

    // Track changes to Track 2, then an external hotkey seeks Track 2 to 30s (arming pending=true)
    expect(fence.reset(0, 180)).toBe(0);
    expect(fence.onHostSeeked(30, 180, 150)).toBe(30);
    expect(fence.isPending).toBe(true);

    // Delayed Track 1 RPC resolves with old epoch -> MUST be rejected
    expect(fence.onSeekRpcResult(t1.epoch, true, 120, 180)).toBeNull();
    expect(fence.position).toBe(30);
  });

  it('accepts subsequent ±1s external seeks while paused after own seek settles', () => {
    const fence = new SeekFence(2500);
    fence.onHostPosition(10, 300, false, 0);
    const s = fence.beginSeek(100, 300, 100);
    expect(fence.onSeekRpcResult(s.epoch, true, 100, 300)).toBe(100);
    expect(fence.onHostSeeked(100, 300, 120)).toBe(100);

    // While paused, no playback:time ticks arrive; user triggers +1s external hotkey
    expect(fence.onHostSeeked(101, 300, 200)).toBe(101);
    expect(fence.position).toBe(101);
  });
});

describe('album grouping for embedded CUE sheets, Various Artists & untagged FLAC rips', () => {
  it('groups consecutive embedded-CUE subsongs from one FLAC into a single album even with varying artists or missing ALBUM tag', () => {
    const cueTracks: Track[] = [
      makeTrack(0, {
        id: 'D:\\Music\\The Sword\\thesword.warpriders.1stplay.flac|subsong:1',
        path: 'D:\\Music\\The Sword\\thesword.warpriders.1stplay.flac',
        subsong: 1,
        title: 'Acheron / Unearthing the Orb',
        artist: 'The Sword',
        album: '',
        trackNumber: 1,
      }),
      makeTrack(1, {
        id: 'D:\\Music\\The Sword\\thesword.warpriders.1stplay.flac|subsong:2',
        path: 'D:\\Music\\The Sword\\thesword.warpriders.1stplay.flac',
        subsong: 2,
        title: 'Tres Brujas',
        artist: 'The Sword (feat. Guest)',
        album: '',
        trackNumber: 2,
      }),
    ];

    const rows = buildDisplayRows(cueTracks, true, new Set());
    const groups = rows.filter((r) => r.kind === 'group');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.trackCount).toBe(2);
    expect(groups[0]!.albumArtist).toBe('Various Artists');
    expect(groups[0]!.album).toBe('thesword.warpriders.1stplay');
  });

  it('separates untagged standalone single-file FLAC rips instead of merging them into one Unknown Artist Single group', () => {
    const untagged: Track[] = [
      makeTrack(0, {
        id: 'D:\\Vinyl\\thesword.warpriders.1stplay.flac',
        path: 'D:\\Vinyl\\thesword.warpriders.1stplay.flac',
        title: 'thesword.warpriders.1stplay.flac',
        date: '2025-04-23T13:27:21+02:00',
        duration: 3317,
      }),
      makeTrack(1, {
        id: 'D:\\Vinyl\\The Gaslight Anthem - The \'59 Sound_declip_48.flac',
        path: 'D:\\Vinyl\\The Gaslight Anthem - The \'59 Sound_declip_48.flac',
        title: "The Gaslight Anthem - The '59 Sound_declip_48.flac",
        duration: 2497,
      }),
    ];

    const rows = buildDisplayRows(untagged, true, new Set());
    const groups = rows.filter((r) => r.kind === 'group');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.album).toBe('thesword.warpriders.1stplay');
    expect(groups[0]!.date).toBe('2025');
    expect(groups[1]!.album).toBe("The Gaslight Anthem - The '59 Sound_declip_48");
  });

  it('keeps Various Artists albums without ALBUM ARTIST tag unified inside the same folder', () => {
    const vaTracks: Track[] = [
      makeTrack(0, {
        path: 'D:\\Music\\Soundtracks\\Drive\\01.flac',
        artist: 'Kavinsky',
        album: 'Drive OST',
        trackNumber: 1,
      }),
      makeTrack(1, {
        path: 'D:\\Music\\Soundtracks\\Drive\\02.flac',
        artist: 'College',
        album: 'Drive OST',
        trackNumber: 2,
      }),
    ];

    const rows = buildDisplayRows(vaTracks, true, new Set());
    const groups = rows.filter((r) => r.kind === 'group');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.albumArtist).toBe('Various Artists');
    expect(groups[0]!.album).toBe('Drive OST');
  });

  it('normalizes ISO timestamps to 4-digit years', () => {
    expect(normalizeDisplayDate('2025-04-23T13:27:21+02:00')).toBe('2025');
    expect(normalizeDisplayDate('1998')).toBe('1998');
    expect(normalizeDisplayDate('')).toBe('');
  });
});
