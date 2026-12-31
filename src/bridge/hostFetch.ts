import fb from 'foo-webview-sdk';

export const SPOTIFOO_ONLINE_USER_AGENT = 'SpotiFooNext/1.0 (foobar2000)';

type HostFetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const UNSUPPORTED_HOST_CODES = new Set(['METHOD_NOT_FOUND', 'NOT_SUPPORTED']);

/**
 * Checks whether a `major.minor.patch` plugin version string is at least
 * `(minMajor, minMinor, minPatch)`. Returns `false` for missing or unparseable
 * values so callers fail safe on unknown/stub hosts.
 */
export function isPluginVersionAtLeast(
  version: unknown,
  minMajor: number,
  minMinor: number,
  minPatch = 0,
): boolean {
  if (typeof version !== 'string') return false;
  const match = version.trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return false;
  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  const patch = match[3] ? Number.parseInt(match[3], 10) : 0;
  if (major !== minMajor) return major > minMajor;
  if (minor !== minMinor) return minor > minMinor;
  return patch >= minPatch;
}

function isHostFetchUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const cause = (err as { cause?: unknown }).cause;
  if (!cause || typeof cause !== 'object') return false;
  const code = (cause as { code?: unknown }).code;
  return typeof code === 'string' && UNSUPPORTED_HOST_CODES.has(code);
}

async function probeHostHttpFetchCapability(): Promise<boolean> {
  try {
    const configApi = (
      fb as unknown as {
        config?: {
          getVersionInfo?: () => Promise<{
            success?: boolean;
            plugin?: { version?: unknown };
          }>;
        };
      }
    ).config;
    if (typeof configApi?.getVersionInfo !== 'function') return false;
    const res = await configApi.getVersionInfo();
    return Boolean(res?.success && isPluginVersionAtLeast(res.plugin?.version, 2, 4, 0));
  } catch {
    return false;
  }
}

export interface CreateHostOnlineFetchOptions {
  /** Override host `fb.http.fetch` implementation (for deterministic tests). */
  hostFetch?: HostFetchFn | null;
  /** Override browser `fetch` fallback (for deterministic tests). */
  browserFetch?: typeof fetch | null;
  /** Override host v2.4+ capability probe (defaults to `fb.config.getVersionInfo()`). */
  checkHostSupported?: () => Promise<boolean>;
  /** Custom User-Agent header sent via WinHTTP host transport. */
  userAgent?: string;
}

/**
 * Returns a WHATWG `fetch`-compatible transport that prefers `foo_ui_webview2`'s
 * WinHTTP `fb.http.fetch` (v2.4+) so external requests carry a compliant app
 * `User-Agent` and benefit from host-enforced SSRF/redirect checks.
 *
 * Capability-gates via `config.getVersionInfo()` (`plugin.version >= 2.4.0`, coalesced
 * once per bridge) and falls back cleanly to browser `fetch` on older hosts (`v2.2`/`v2.3`)
 * or if the host reports `METHOD_NOT_FOUND` / `NOT_SUPPORTED`. Real network, timeout,
 * abort, or SSRF (`PERMISSION_DENIED`) errors propagate directly without falling back.
 */
export function createHostOnlineFetch(
  options: CreateHostOnlineFetchOptions = {},
): typeof fetch | undefined {
  const resolveHostFetch = (): HostFetchFn | null => {
    if (options.hostFetch !== undefined) return options.hostFetch;
    const httpNs = (fb as unknown as { http?: { fetch?: unknown } }).http;
    return typeof httpNs?.fetch === 'function' ? (httpNs.fetch as HostFetchFn) : null;
  };
  const browserFetch: typeof fetch | null =
    options.browserFetch !== undefined
      ? options.browserFetch
      : typeof fetch === 'function'
        ? fetch.bind(globalThis)
        : null;
  const userAgent = options.userAgent ?? SPOTIFOO_ONLINE_USER_AGENT;
  const checkHostSupported =
    options.checkHostSupported ??
    (options.hostFetch !== undefined
      ? () => Promise.resolve(true)
      : probeHostHttpFetchCapability);

  let hostMode: 'untested' | 'supported' | 'unsupported' = 'untested';
  let capabilityProbe: Promise<boolean> | null = null;

  if (!resolveHostFetch() && !browserFetch) {
    return undefined;
  }

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let hostFetch = hostMode === 'unsupported' ? null : resolveHostFetch();
    if (hostFetch && hostMode === 'untested') {
      if (!capabilityProbe) {
        capabilityProbe = checkHostSupported().catch(() => false);
      }
      const supported = await capabilityProbe;
      if (!supported) {
        hostMode = 'unsupported';
        hostFetch = null;
      }
    }

    if (!hostFetch) {
      if (!browserFetch) {
        throw new TypeError('No fetch implementation available');
      }
      return browserFetch(input, init);
    }

    const headers = new Headers(init?.headers);
    if (userAgent && !headers.has('user-agent')) {
      headers.set('User-Agent', userAgent);
    }
    const hostInit: RequestInit = { ...init, headers };

    try {
      const response = await hostFetch(input, hostInit);
      hostMode = 'supported';
      return response;
    } catch (err) {
      if (hostMode !== 'supported' && isHostFetchUnsupportedError(err)) {
        hostMode = 'unsupported';
        if (!browserFetch) throw err;
        return browserFetch(input, init);
      }
      throw err;
    }
  };
}
