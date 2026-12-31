import { describe, expect, it, vi } from 'vitest';
import { OnlineLyricsProvider } from '../src/bridge/onlineLyricsProvider';

const SAMPLE_SYNCED_LRC = [
  "[00:16.41] Revvin' up your engine",
  "[00:17.97] Listen to her howlin' roar",
  '[00:22.69] Metal under tension',
].join('\n');

describe('OnlineLyricsProvider (LRCLIB)', () => {
  it('resolves synced LRC via /api/get and serves subsequent hits from LRU cache', async () => {
    let fetches = 0;
    const provider = new OnlineLyricsProvider({
      fetchImpl: (async (input: RequestInfo | URL) => {
        fetches += 1;
        const url = String(input);
        expect(url).toContain('https://lrclib.net/api/get?');
        expect(url).toContain('album_name=Top+Gun');
        return new Response(
          JSON.stringify({
            artistName: 'Kenny Loggins',
            trackName: 'Danger Zone',
            duration: 215,
            syncedLyrics: SAMPLE_SYNCED_LRC,
            plainLyrics: 'plain fallback',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const query = {
      artist: 'Kenny Loggins',
      title: 'Danger Zone',
      album: 'Top Gun (Special Expanded Edition)',
      durationSec: 216,
    };

    const r1 = await provider.resolve(query);
    expect(r1).toEqual({ kind: 'synced', lrc: SAMPLE_SYNCED_LRC });
    expect(fetches).toBe(1);

    // Second lookup hits in-memory LRU cache (0 network calls)
    const r2 = await provider.resolve(query);
    expect(r2).toEqual({ kind: 'synced', lrc: SAMPLE_SYNCED_LRC });
    expect(fetches).toBe(1);
  });

  it('falls back to /api/search on 404 and rejects wrong-duration versions', async () => {
    const provider = new OnlineLyricsProvider({
      maxDurationDeltaSec: 5,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://lrclib.net/api/get')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(
          JSON.stringify([
            // Wrong duration (extended 7-minute remix) -> must be rejected
            {
              artistName: 'Kenny Loggins',
              trackName: 'Danger Zone',
              duration: 420,
              syncedLyrics: '[00:05.00] Wrong extended mix',
            },
            // Exact duration match -> must be chosen
            {
              artistName: 'Kenny Loggins',
              trackName: 'Danger Zone',
              duration: 215,
              syncedLyrics: SAMPLE_SYNCED_LRC,
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const res = await provider.resolve({
      artist: 'Kenny Loggins',
      title: 'Danger Zone',
      durationSec: 216,
    });
    expect(res).toEqual({ kind: 'synced', lrc: SAMPLE_SYNCED_LRC });
  });

  it('trips circuit breaker on repeated 5xx / corrupt JSON and never caches errors', async () => {
    let now = 1_000;
    let fetches = 0;
    const provider = new OnlineLyricsProvider({
      breakerThreshold: 2,
      breakerCooldownMs: 30_000,
      monoNow: () => now,
      fetchImpl: (async () => {
        fetches += 1;
        return new Response('<html>503</html>', { status: 503 });
      }) as typeof fetch,
    });

    const q = { artist: 'Pink Floyd', title: 'Time', durationSec: 413 };
    expect((await provider.resolve(q)).kind).toBe('transient-error');
    expect((await provider.resolve(q)).kind).toBe('transient-error');
    expect(provider.getCircuitState()).toBe('open');

    // Circuit open -> fails fast with zero fetches
    const before = fetches;
    expect((await provider.resolve(q)).kind).toBe('circuit-open');
    expect(fetches).toBe(before);

    // Cooldown expires -> half-open
    now += 31_000;
    expect(provider.getCircuitState()).toBe('half-open');
  });

  it('caches confirmed not-found in bounded negative cache and coalesces concurrent calls', async () => {
    let fetches = 0;
    const provider = new OnlineLyricsProvider({
      fetchImpl: (async (input: RequestInfo | URL) => {
        fetches += 1;
        const url = String(input);
        if (url.startsWith('https://lrclib.net/api/get')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }) as typeof fetch,
    });

    const q = { artist: 'Unknown Local Band', title: 'Instrumental Jam', durationSec: 180 };
    const [r1, r2] = await Promise.all([provider.resolve(q), provider.resolve(q)]);
    expect(r1.kind).toBe('not-found');
    expect(r2.kind).toBe('not-found');
    expect(fetches).toBe(2); // 1 /api/get + 1 /api/search, coalesced

    // Repeat call hits negative cache -> 0 additional fetches
    expect((await provider.resolve(q)).kind).toBe('not-found');
    expect(fetches).toBe(2);
  });

  it('fences in-flight fetches across clear() so stale LRCLIB responses never poison cache', async () => {
    let releaseFirst!: () => void;
    let fetches = 0;
    const provider = new OnlineLyricsProvider({
      fetchImpl: (async () => {
        fetches += 1;
        if (fetches === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
          return new Response(
            JSON.stringify({
              trackName: 'Stale Track',
              artistName: 'Band',
              duration: 200,
              syncedLyrics: SAMPLE_SYNCED_LRC,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            trackName: 'Fresh Track',
            artistName: 'Band',
            duration: 200,
            plainLyrics: 'Fresh plain lyrics after clear',
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });

    const q = { artist: 'Band', title: 'Stale Track', durationSec: 200 };
    const stalePromise = provider.resolve(q);
    await Promise.resolve();

    // Clear cache while first request is still in flight
    provider.clear();
    releaseFirst();
    const staleRes = await stalePromise;
    expect(staleRes.kind).toBe('transient-error');

    // Follow-up resolve MUST NOT read the fenced stale synced lyrics from positiveCache
    // (runs fresh /api/get + /api/search fallback -> 1 fenced + 2 fresh = 3 fetches)
    const freshRes = await provider.resolve(q);
    expect(freshRes).toEqual({ kind: 'plain', text: 'Fresh plain lyrics after clear' });
    expect(fetches).toBe(3);
  });

  it('runs album-scoped /api/search before broad search and prefers exact album over alternate sessions', async () => {
    const requestedUrls: string[] = [];
    const studioLrc = '[00:22.27] Well I wonder which song\n[01:03.98] When they came to carry you over?';
    const sessionsLrc = '[00:20.07] Well I wonder which song\n[01:01.84] When they came to carry you over?';

    const provider = new OnlineLyricsProvider({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.startsWith('https://lrclib.net/api/get')) {
          // Exact /api/get returns an older plain-only row for the studio album
          return new Response(
            JSON.stringify({
              artistName: 'The Gaslight Anthem',
              trackName: "The '59 Sound",
              albumName: "The '59 Sound",
              duration: 190,
              plainLyrics: 'Plain studio lyrics',
              syncedLyrics: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('album_name=')) {
          return new Response(
            JSON.stringify([
              {
                artistName: 'The Gaslight Anthem',
                trackName: "The '59 Sound",
                albumName: "The '59 Sound Sessions: 10 Year Anniversary Retrospective",
                duration: 190,
                syncedLyrics: sessionsLrc,
              },
              {
                artistName: 'The Gaslight Anthem',
                trackName: "The '59 Sound",
                albumName: 'The ’59 Sound',
                duration: 187.95,
                syncedLyrics: sessionsLrc,
              },
              {
                artistName: 'Gaslight Anthem, The',
                trackName: "The '59 Sound",
                albumName: "The '59 Sound",
                duration: 190,
                syncedLyrics: studioLrc,
              },
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        throw new Error('Broad album-less /api/search must not run when album-scoped search finds synced lyrics');
      }) as typeof fetch,
    });

    const res = await provider.resolve({
      artist: 'The Gaslight Anthem',
      title: "The '59 Sound",
      album: "The '59 Sound",
      durationSec: 189.99,
    });

    expect(res).toEqual({ kind: 'synced', lrc: studioLrc });
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain('/api/get?');
    expect(requestedUrls[1]).toContain('/api/search?');
    expect(requestedUrls[1]).toContain('album_name=The+%2759+Sound');
  });

  it('penalizes alternate recording qualifiers on broad search and isolates cache keys by album', async () => {
    const studioLrc = '[00:22.75] Studio recording timing';
    const sessionsLrc = '[00:20.09] Alternate sessions recording timing';
    let broadSearchCount = 0;

    const provider = new OnlineLyricsProvider({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://lrclib.net/api/get')) {
          return new Response('Not Found', { status: 404 });
        }
        if (url.includes('album_name=')) {
          // Simulate local compilation tag not indexed under album_name
          if (url.includes('Sessions')) {
            return new Response(
              JSON.stringify([
                {
                  artistName: 'The Gaslight Anthem',
                  trackName: "The '59 Sound",
                  albumName: "The '59 Sound Sessions",
                  duration: 190,
                  syncedLyrics: sessionsLrc,
                },
                {
                  artistName: 'The Gaslight Anthem',
                  trackName: "The '59 Sound",
                  albumName: "The '59 Sound",
                  duration: 190,
                  syncedLyrics: studioLrc,
                },
              ]),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify([]), { status: 200 });
        }
        broadSearchCount += 1;
        return new Response(
          JSON.stringify([
            // Appears first with identical duration, but is an alternate Sessions recording
            {
              artistName: 'The Gaslight Anthem',
              trackName: "The '59 Sound",
              albumName: "The '59 Sound Sessions: 10 Year Anniversary Retrospective",
              duration: 190,
              syncedLyrics: sessionsLrc,
            },
            // Compilation with studio recording timing -> must beat Sessions mismatch
            {
              artistName: 'The Gaslight Anthem',
              trackName: "The '59 Sound",
              albumName: 'Classic Rock Best Of 2008',
              duration: 190.5,
              syncedLyrics: studioLrc,
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const studioRes = await provider.resolve({
      artist: 'The Gaslight Anthem',
      title: "The '59 Sound",
      album: 'My Custom Rock Mix',
      durationSec: 190,
    });
    expect(studioRes).toEqual({ kind: 'synced', lrc: studioLrc });
    expect(broadSearchCount).toBe(1);

    // Same rounded duration but explicitly querying the Sessions album must NOT hit studio cache
    const sessionsRes = await provider.resolve({
      artist: 'The Gaslight Anthem',
      title: "The '59 Sound",
      album: "The '59 Sound Sessions",
      durationSec: 190,
    });
    expect(sessionsRes).toEqual({ kind: 'synced', lrc: sessionsLrc });
  });

  it('strips trailing collector tags on artist and album (e.g. Kristine (Fidelia), Blackwater Park (Fidelia3)) for LRCLIB queries', async () => {
    const requestedUrls: string[] = [];
    const kristineLrc = '[00:12.00] Neon lights across the bay\n[00:18.50] Driving through the city tonight';
    const provider = new OnlineLyricsProvider({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        expect(url).not.toContain('Fidelia');
        if (url.includes('artist_name=Kristine')) {
          return new Response(
            JSON.stringify({
              artistName: 'KRISTINE',
              trackName: 'The City',
              albumName: 'Kristine',
              duration: 240,
              syncedLyrics: kristineLrc,
              plainLyrics: 'Neon lights across the bay',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            artistName: 'Opeth',
            trackName: 'Bleak',
            albumName: 'Blackwater Park',
            duration: 555,
            syncedLyrics: '[00:45.00] Beating\n[00:48.00] Heart still beating for the cause',
            plainLyrics: 'Beating',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const kristineRes = await provider.resolve({
      artist: 'Kristine (Fidelia)',
      title: 'The City',
      album: 'Kristine',
      durationSec: 240,
    });
    expect(kristineRes).toEqual({ kind: 'synced', lrc: kristineLrc });
    expect(requestedUrls[0]).toContain('artist_name=Kristine');

    // Plain "Kristine" shares the exact canonical cache entry (0 extra network calls)
    const cachedRes = await provider.resolve({
      artist: 'Kristine',
      title: 'The City',
      album: 'Kristine',
      durationSec: 240,
    });
    expect(cachedRes).toEqual({ kind: 'synced', lrc: kristineLrc });
    expect(requestedUrls).toHaveLength(1);

    const opethRes = await provider.resolve({
      artist: 'Opeth',
      title: 'Bleak',
      album: 'Blackwater Park (Fidelia3)',
      durationSec: 555,
    });
    expect(opethRes.kind).toBe('synced');
    expect(requestedUrls[1]).toContain('album_name=Blackwater+Park');
  });

  it('decouples caller AbortSignals in single-flight coalescing and enforces single half-open probe (F17)', async () => {
    let releaseFirst!: () => void;
    let fetchCount = 0;
    const syncedLrc = '[00:05.00] Decoupled line\n[00:10.00] Second line';

    const provider = new OnlineLyricsProvider({
      breakerThreshold: 1,
      breakerCooldownMs: 1_000,
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        fetchCount += 1;
        await new Promise<void>((resolve, reject) => {
          releaseFirst = resolve;
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          });
        });
        return new Response(
          JSON.stringify({
            artistName: 'Decoupled Artist',
            trackName: 'Decoupled Song',
            albumName: 'Album',
            duration: 200,
            syncedLyrics: syncedLrc,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    // Order A: caller 1 aborts synchronously before caller 2 invokes resolve() -> caller 2 MUST NOT get poisoned
    const c1 = new AbortController();
    const p1 = provider.resolve({ artist: 'Decoupled Artist', title: 'Decoupled Song', durationSec: 200 }, c1.signal);
    await vi.waitFor(() => expect(fetchCount).toBe(1));
    c1.abort();
    const c2 = new AbortController();
    const p2 = provider.resolve({ artist: 'Decoupled Artist', title: 'Decoupled Song', durationSec: 200 }, c2.signal);
    await vi.waitFor(() => expect(fetchCount).toBe(2));
    releaseFirst();

    expect(await p1).toEqual({ kind: 'transient-error' });
    expect(await p2).toEqual({ kind: 'synced', lrc: syncedLrc });

    // Half-open circuit breaker allows at most ONE concurrent probe
    let mono = 10_000;
    let probeFetches = 0;
    let releaseProbe!: () => void;
    const breakerProvider = new OnlineLyricsProvider({
      breakerThreshold: 1,
      breakerCooldownMs: 1_000,
      monoNow: () => mono,
      fetchImpl: (async () => {
        probeFetches += 1;
        if (probeFetches === 1) {
          return new Response('err', { status: 503 });
        }
        await new Promise<void>((r) => { releaseProbe = r; });
        return new Response(
          JSON.stringify({ artistName: 'A', trackName: 'B', duration: 100, syncedLyrics: syncedLrc }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    expect(await breakerProvider.resolve({ artist: 'Trip', title: 'Now' })).toEqual({ kind: 'transient-error' });
    expect(breakerProvider.getCircuitState()).toBe('open');

    // Advance past cooldown -> half-open; dispatch 2 distinct tracks concurrently -> only 1 probe runs!
    mono += 1_500;
    const probe1 = breakerProvider.resolve({ artist: 'A', title: 'B' });
    const probe2 = breakerProvider.resolve({ artist: 'C', title: 'D' });
    expect(await probe2).toEqual({ kind: 'circuit-open' });
    expect(probeFetches).toBe(2); // 1 initial failure + 1 half-open probe
    releaseProbe();
    expect((await probe1).kind).toBe('synced');
  });
});
