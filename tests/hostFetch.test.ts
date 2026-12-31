import { describe, expect, it, vi } from 'vitest';
import {
  createHostOnlineFetch,
  isPluginVersionAtLeast,
  SPOTIFOO_ONLINE_USER_AGENT,
} from '../src/bridge/hostFetch';

function makeHostError(message: string, code: string): TypeError {
  return Object.assign(new TypeError(message), {
    cause: { success: false, code, error: message },
  });
}

describe('createHostOnlineFetch', () => {
  it('routes requests through host fetch with the SpotiFoo User-Agent header', async () => {
    const hostFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('ok', { status: 200 }),
    );
    const browserFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('browser', { status: 200 }),
    );

    const transport = createHostOnlineFetch({ hostFetch, browserFetch });
    expect(transport).toBeDefined();

    const controller = new AbortController();
    const res = await transport!('https://lrclib.net/api/get', {
      method: 'GET',
      mode: 'cors',
      signal: controller.signal,
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
    expect(browserFetch).not.toHaveBeenCalled();
    expect(hostFetch).toHaveBeenCalledTimes(1);
    const init = hostFetch.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get('user-agent')).toBe(SPOTIFOO_ONLINE_USER_AGENT);
    expect(init?.signal).toBe(controller.signal);
  });

  it('preserves an explicit caller User-Agent header when provided', async () => {
    const hostFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('ok', { status: 200 }),
    );
    const transport = createHostOnlineFetch({ hostFetch, browserFetch: null });

    await transport!('https://www.wikidata.org/w/api.php', {
      headers: { 'User-Agent': 'CustomAgent/2.0' },
    });

    const init = hostFetch.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('user-agent')).toBe('CustomAgent/2.0');
  });

  it('latches fallback to browser fetch when host returns METHOD_NOT_FOUND (pre-v2.4)', async () => {
    const hostFetch = vi.fn(async () => {
      throw makeHostError('Unknown method http.fetch', 'METHOD_NOT_FOUND');
    });
    const browserFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('fallback', { status: 200 }),
    );

    const transport = createHostOnlineFetch({ hostFetch, browserFetch });

    // Two concurrent initial requests before fallback is latched both recover cleanly.
    const [r1, r2] = await Promise.all([
      transport!('https://itunes.apple.com/search?term=a', { method: 'GET', mode: 'cors' }),
      transport!('https://itunes.apple.com/search?term=b', { method: 'GET', mode: 'cors' }),
    ]);
    expect(await r1.text()).toBe('fallback');
    expect(await r2.text()).toBe('fallback');
    expect(hostFetch).toHaveBeenCalledTimes(2);
    expect(browserFetch).toHaveBeenCalledTimes(2);

    // Subsequent requests bypass hostFetch entirely and do not inject forbidden User-Agent.
    const r3 = await transport!('https://itunes.apple.com/search?term=c', { method: 'GET' });
    expect(await r3.text()).toBe('fallback');
    expect(hostFetch).toHaveBeenCalledTimes(2);
    expect(browserFetch).toHaveBeenCalledTimes(3);
    const fallbackInit = browserFetch.mock.calls[2]?.[1];
    expect(fallbackInit?.headers).toBeUndefined();
  });

  it('does NOT fall back to browser fetch on SSRF PERMISSION_DENIED, network, or abort errors', async () => {
    const browserFetch = vi.fn(async () => new Response('should-not-run', { status: 200 }));

    for (const err of [
      makeHostError('Private network blocked', 'PERMISSION_DENIED'),
      makeHostError('Connection timed out', 'TIMEOUT'),
      new DOMException('Aborted', 'AbortError'),
    ]) {
      const hostFetch = vi.fn(async () => {
        throw err;
      });
      const transport = createHostOnlineFetch({ hostFetch, browserFetch });
      await expect(transport!('https://coverartarchive.org/release/abc/front')).rejects.toBe(err);
    }

    expect(browserFetch).not.toHaveBeenCalled();
  });

  it('uses browser fetch directly when host fetch is absent', async () => {
    const browserFetch = vi.fn(async () => new Response('direct', { status: 200 }));
    const transport = createHostOnlineFetch({ hostFetch: null, browserFetch });
    const res = await transport!('https://lrclib.net/api/get');
    expect(await res.text()).toBe('direct');
    expect(browserFetch).toHaveBeenCalledTimes(1);
  });

  it('skips host fetch cleanly when capability probe reports pre-v2.4 host (coalesced once)', async () => {
    const hostFetch = vi.fn(async () => new Response('host', { status: 200 }));
    const browserFetch = vi.fn(async () => new Response('browser', { status: 200 }));
    const checkHostSupported = vi.fn(async () => false);

    const transport = createHostOnlineFetch({ hostFetch, browserFetch, checkHostSupported });
    const [r1, r2] = await Promise.all([
      transport!('https://itunes.apple.com/search?term=a'),
      transport!('https://itunes.apple.com/search?term=b'),
    ]);

    expect(await r1.text()).toBe('browser');
    expect(await r2.text()).toBe('browser');
    expect(checkHostSupported).toHaveBeenCalledTimes(1);
    expect(hostFetch).not.toHaveBeenCalled();
    expect(browserFetch).toHaveBeenCalledTimes(2);
  });
});

describe('isPluginVersionAtLeast', () => {
  it('compares major.minor.patch versions accurately and fails closed on invalid input', () => {
    expect(isPluginVersionAtLeast('2.4.0', 2, 4, 0)).toBe(true);
    expect(isPluginVersionAtLeast('v2.4.1', 2, 4, 0)).toBe(true);
    expect(isPluginVersionAtLeast('2.5.0', 2, 4, 0)).toBe(true);
    expect(isPluginVersionAtLeast('3.0.0', 2, 4, 0)).toBe(true);
    expect(isPluginVersionAtLeast('2.3.9', 2, 4, 0)).toBe(false);
    expect(isPluginVersionAtLeast('2.2.0', 2, 4, 0)).toBe(false);
    expect(isPluginVersionAtLeast(undefined, 2, 4, 0)).toBe(false);
    expect(isPluginVersionAtLeast('', 2, 4, 0)).toBe(false);
    expect(isPluginVersionAtLeast('dev', 2, 4, 0)).toBe(false);
  });
});
