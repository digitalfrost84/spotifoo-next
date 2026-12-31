import {
  normalizeArtistForComparison,
  normalizeForComparison,
  stripArtistParentheticals,
  stripEditionNoise,
  stripNonQualifierParentheticals,
} from '../domain/albumNormalize';
import { MAX_LYRICS_CHARS, parseLyrics } from '../domain/lyrics';

export interface OnlineLyricsQuery {
  readonly artist: string;
  readonly title: string;
  readonly album?: string;
  readonly durationSec?: number;
  /** Explicit caller opt-in override (avoids child-before-parent effect ordering races). */
  readonly allowOnline?: boolean;
}

export type OnlineLyricsOutcome =
  | { readonly kind: 'synced'; readonly lrc: string }
  | { readonly kind: 'plain'; readonly text: string }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'transient-error' }
  | { readonly kind: 'circuit-open' }
  | { readonly kind: 'unqueryable' };

export type LyricsCircuitState = 'closed' | 'open' | 'half-open';

export interface OnlineLyricsProviderOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  maxPositiveEntries?: number;
  maxNegativeEntries?: number;
  negativeTtlMs?: number;
  maxDurationDeltaSec?: number;
  monoNow?: () => number;
}

interface LrcLibRecord {
  readonly trackName?: string;
  readonly artistName?: string;
  readonly albumName?: string;
  readonly duration?: number;
  readonly instrumental?: boolean;
  readonly plainLyrics?: string | null;
  readonly syncedLyrics?: string | null;
}

const DEFAULT_LYRICS_TIMEOUT_MS = 4_500;
const DEFAULT_LYRICS_BREAKER_THRESHOLD = 3;
const DEFAULT_LYRICS_BREAKER_COOLDOWN_MS = 60_000;
const DEFAULT_LYRICS_MAX_POSITIVE = 256;
const DEFAULT_LYRICS_MAX_NEGATIVE = 512;
const DEFAULT_LYRICS_NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LYRICS_MAX_DURATION_DELTA_SEC = 5;

const RECORDING_QUALIFIER_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['live', /\blive\b/i],
  ['acoustic', /\bacoustic\b/i],
  ['unplugged', /\bunplugged\b/i],
  ['session', /\bsessions?\b/i],
  ['demo', /\bdemos?\b/i],
  ['remix', /\bremix(es|ed)?\b/i],
  ['instrumental', /\binstrumentals?\b/i],
  ['karaoke', /\bkaraoke\b/i],
  ['symphonic', /\bsymphonic\b/i],
  ['orchestral', /\borchestral\b/i],
  ['alternate', /\b(alternate|alt\.?)\s+(take|version|mix)\b/i],
  ['outtake', /\bouttakes?\b/i],
  ['radio-edit', /\bradio\s+edit\b/i],
];

function extractRecordingQualifiers(text: string): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  for (const [tag, re] of RECORDING_QUALIFIER_PATTERNS) {
    if (re.test(text)) out.add(tag);
  }
  return out;
}

function cleanAlbumForLookup(album: string | undefined): string {
  if (!album) return '';
  const trimmed = album.trim();
  if (!trimmed) return '';
  return stripNonQualifierParentheticals(trimmed) || trimmed;
}

function canonicalLyricsKey(q: OnlineLyricsQuery): string {
  const normArtist = normalizeArtistForComparison(q.artist);
  const normTitle = normalizeForComparison(stripEditionNoise(q.title));
  if (!normArtist || !normTitle) return '';
  const normAlbum = normalizeForComparison(cleanAlbumForLookup(q.album));
  const durBucket =
    typeof q.durationSec === 'number' && Number.isFinite(q.durationSec) && q.durationSec > 0
      ? Math.round(q.durationSec)
      : 0;
  return `${normArtist}|||${normTitle}|||${normAlbum}|||${durBucket}`;
}

function clampLyricsText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_LYRICS_CHARS ? trimmed.slice(0, MAX_LYRICS_CHARS) : trimmed;
}

function isDurationCompatible(
  queryDurationSec: number | undefined,
  candidateDurationSec: unknown,
  maxDeltaSec: number,
): boolean {
  if (
    typeof queryDurationSec !== 'number' ||
    !Number.isFinite(queryDurationSec) ||
    queryDurationSec <= 0
  ) {
    return true;
  }
  if (
    typeof candidateDurationSec !== 'number' ||
    !Number.isFinite(candidateDurationSec) ||
    candidateDurationSec <= 0
  ) {
    return true;
  }
  return Math.abs(queryDurationSec - candidateDurationSec) <= maxDeltaSec;
}

function pickBestLrcLibCandidate(
  query: OnlineLyricsQuery,
  items: readonly LrcLibRecord[],
  maxDurationDeltaSec: number,
): LrcLibRecord | null {
  const qArtist = normalizeArtistForComparison(query.artist);
  const qTitle = normalizeForComparison(stripEditionNoise(query.title));
  const qAlbumRaw = normalizeForComparison(query.album ?? '');
  const qAlbum = normalizeForComparison(cleanAlbumForLookup(query.album));
  const qQualifiers = extractRecordingQualifiers(`${query.title} ${query.album ?? ''}`);

  let best: LrcLibRecord | null = null;
  let bestScore = -1;

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const synced = clampLyricsText(item.syncedLyrics);
    const plain = clampLyricsText(item.plainLyrics);
    if (!synced && !plain) continue;

    if (!isDurationCompatible(query.durationSec, item.duration, maxDurationDeltaSec)) {
      continue;
    }

    const rawArtist = typeof item.artistName === 'string' ? item.artistName : '';
    const rawTitle = typeof item.trackName === 'string' ? item.trackName : '';
    const rawAlbum = typeof item.albumName === 'string' ? item.albumName : '';

    const cArtist = normalizeArtistForComparison(rawArtist);
    const cTitle = normalizeForComparison(stripEditionNoise(rawTitle));
    if (!cArtist || !cTitle) continue;

    // Require strong artist and title match
    const artistExact = cArtist === qArtist;
    const artistContains = cArtist.includes(qArtist) || qArtist.includes(cArtist);
    if (!artistExact && !artistContains) continue;

    const titleExact = cTitle === qTitle;
    const titlePrefix = cTitle.startsWith(`${qTitle} `) || qTitle.startsWith(`${cTitle} `);
    if (!titleExact && !titlePrefix) continue;

    const cQualifiers = extractRecordingQualifiers(`${rawTitle} ${rawAlbum}`);
    let hasExtraCandidateQualifier = false;
    let hasMissingQueryQualifier = false;
    for (const q of cQualifiers) {
      if (!qQualifiers.has(q)) {
        hasExtraCandidateQualifier = true;
        break;
      }
    }
    for (const q of qQualifiers) {
      if (!cQualifiers.has(q)) {
        hasMissingQueryQualifier = true;
        break;
      }
    }

    let score = 0;
    if (synced && parseLyrics(synced).synced) score += 100;
    if (artistExact) score += 30;
    else score += 15;
    if (titleExact) score += 30;
    else score += 15;

    // Prefer candidates from the matching album so alternate recordings/compilations
    // with shifted tempo or intros never outrank the exact release.
    if (qAlbum && rawAlbum) {
      const cAlbum = normalizeForComparison(cleanAlbumForLookup(rawAlbum));
      const cAlbumRaw = normalizeForComparison(rawAlbum);
      if (cAlbum === qAlbum) {
        score += 25;
        if (qAlbumRaw && cAlbumRaw === qAlbumRaw) {
          score += 2;
        }
      } else if (
        !hasExtraCandidateQualifier &&
        !hasMissingQueryQualifier &&
        (cAlbum.startsWith(`${qAlbum} `) || qAlbum.startsWith(`${cAlbum} `))
      ) {
        score += 8;
      }
    }

    if (hasExtraCandidateQualifier) score -= 40;
    if (hasMissingQueryQualifier) score -= 25;

    if (
      typeof query.durationSec === 'number' &&
      typeof item.duration === 'number' &&
      Number.isFinite(item.duration)
    ) {
      score -= Math.min(10, Math.abs(query.durationSec - item.duration));
    }

    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best;
}

/**
 * Isolated LRCLIB online synced-lyrics fallback provider with:
 * - Bounded in-memory LRU positive cache & monotonic-TTL negative cache
 * - Single-flight request coalescing by canonical track key
 * - Explicit AbortController timeouts & Circuit Breaker (`closed -> open -> half-open`)
 * - Strict duration-delta matching so live/remix edits never desync
 */
export class OnlineLyricsProvider {
  private readonly fetchImpl: typeof fetch | null;
  private readonly timeoutMs: number;
  private readonly breakerThreshold: number;
  private readonly breakerCooldownMs: number;
  private readonly maxPositiveEntries: number;
  private readonly maxNegativeEntries: number;
  private readonly negativeTtlMs: number;
  private readonly maxDurationDeltaSec: number;
  private readonly monoNow: () => number;

  private circuitState: LyricsCircuitState = 'closed';
  private consecutiveErrors = 0;
  private breakerOpenedAtMonoMs = 0;
  private halfOpenProbeInFlight = false;

  private readonly positiveCache = new Map<string, { kind: 'synced'; lrc: string } | { kind: 'plain'; text: string }>();
  private readonly negativeCache = new Map<string, number>();
  private readonly inflight = new Map<
    string,
    { promise: Promise<OnlineLyricsOutcome>; controller: AbortController; waiters: number }
  >();
  private cacheGen = 0;
  private disposed = false;

  constructor(options: OnlineLyricsProviderOptions = {}) {
    this.fetchImpl =
      options.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.timeoutMs = Math.max(500, Math.floor(options.timeoutMs ?? DEFAULT_LYRICS_TIMEOUT_MS));
    this.breakerThreshold = Math.max(
      1,
      Math.floor(options.breakerThreshold ?? DEFAULT_LYRICS_BREAKER_THRESHOLD),
    );
    this.breakerCooldownMs = Math.max(
      1_000,
      Math.floor(options.breakerCooldownMs ?? DEFAULT_LYRICS_BREAKER_COOLDOWN_MS),
    );
    this.maxPositiveEntries = Math.max(
      8,
      Math.floor(options.maxPositiveEntries ?? DEFAULT_LYRICS_MAX_POSITIVE),
    );
    this.maxNegativeEntries = Math.max(
      8,
      Math.floor(options.maxNegativeEntries ?? DEFAULT_LYRICS_MAX_NEGATIVE),
    );
    this.negativeTtlMs = Math.max(
      1_000,
      Math.floor(options.negativeTtlMs ?? DEFAULT_LYRICS_NEGATIVE_TTL_MS),
    );
    this.maxDurationDeltaSec = Math.max(
      1,
      Math.floor(options.maxDurationDeltaSec ?? DEFAULT_LYRICS_MAX_DURATION_DELTA_SEC),
    );
    this.monoNow =
      options.monoNow ??
      (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  }

  async resolve(query: OnlineLyricsQuery, signal?: AbortSignal): Promise<OnlineLyricsOutcome> {
    if (this.disposed || !this.fetchImpl || signal?.aborted) {
      return { kind: 'transient-error' };
    }

    const key = canonicalLyricsKey(query);
    if (!key) {
      return { kind: 'unqueryable' };
    }

    const cached = this.positiveCache.get(key);
    if (cached) {
      this.positiveCache.delete(key);
      this.positiveCache.set(key, cached);
      return cached;
    }

    const negExp = this.negativeCache.get(key);
    if (negExp !== undefined) {
      if (this.monoNow() < negExp) {
        return { kind: 'not-found' };
      }
      this.negativeCache.delete(key);
    }

    const breaker = this.checkBreaker();
    if (breaker === 'open' || (breaker === 'half-open' && this.halfOpenProbeInFlight)) {
      return { kind: 'circuit-open' };
    }

    const existing = this.inflight.get(key);
    if (existing && !existing.controller.signal.aborted) {
      return this.awaitInflightWithCallerSignal(key, existing, signal);
    }

    const claimedHalfOpenProbe = breaker === 'half-open';
    if (claimedHalfOpenProbe) {
      this.halfOpenProbeInFlight = true;
    }

    const startGen = this.cacheGen;
    const controller = new AbortController();
    const entry: {
      promise: Promise<OnlineLyricsOutcome>;
      controller: AbortController;
      waiters: number;
    } = {
      promise: Promise.resolve({ kind: 'transient-error' }),
      controller,
      waiters: 0,
    };
    const promise = this.fetchFromLrcLib(key, query, startGen, controller.signal).finally(() => {
      if (claimedHalfOpenProbe) {
        this.halfOpenProbeInFlight = false;
      }
      if (this.inflight.get(key) === entry) {
        this.inflight.delete(key);
      }
    });
    entry.promise = promise;
    this.inflight.set(key, entry);
    return this.awaitInflightWithCallerSignal(key, entry, signal);
  }

  /**
   * Decouples per-caller AbortSignals from the shared single-flight HTTP fetch:
   * aborting caller 1 resolves only caller 1 while keeping the fetch alive for caller 2,
   * and aborts + evicts the shared fetch synchronously once the last waiter leaves.
   */
  private awaitInflightWithCallerSignal(
    key: string,
    entry: { promise: Promise<OnlineLyricsOutcome>; controller: AbortController; waiters: number },
    signal?: AbortSignal,
  ): Promise<OnlineLyricsOutcome> {
    if (signal?.aborted) {
      return Promise.resolve({ kind: 'transient-error' });
    }
    entry.waiters += 1;
    let settled = false;
    return new Promise<OnlineLyricsOutcome>((resolve) => {
      const releaseWaiter = (abortIfLast: boolean) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        entry.waiters = Math.max(0, entry.waiters - 1);
        if (abortIfLast && entry.waiters === 0) {
          if (this.inflight.get(key) === entry) {
            this.inflight.delete(key);
          }
          entry.controller.abort();
        }
      };

      const onAbort = () => {
        releaseWaiter(true);
        resolve({ kind: 'transient-error' });
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      void entry.promise.then(
        (outcome) => {
          if (settled) return;
          releaseWaiter(false);
          resolve(outcome);
        },
        () => {
          if (settled) return;
          releaseWaiter(false);
          resolve({ kind: 'transient-error' });
        },
      );
    });
  }

  clear(): void {
    this.cacheGen += 1;
    this.positiveCache.clear();
    this.negativeCache.clear();
    for (const entry of this.inflight.values()) {
      entry.controller.abort();
    }
    this.inflight.clear();
    this.circuitState = 'closed';
    this.consecutiveErrors = 0;
    this.breakerOpenedAtMonoMs = 0;
    this.halfOpenProbeInFlight = false;
  }

  getCircuitState(): LyricsCircuitState {
    return this.checkBreaker();
  }

  dispose(): void {
    this.disposed = true;
    this.cacheGen += 1;
    this.halfOpenProbeInFlight = false;
    this.positiveCache.clear();
    this.negativeCache.clear();
    for (const entry of this.inflight.values()) {
      entry.controller.abort();
    }
    this.inflight.clear();
  }

  private checkBreaker(): LyricsCircuitState {
    if (this.circuitState === 'open') {
      if (this.monoNow() - this.breakerOpenedAtMonoMs >= this.breakerCooldownMs) {
        this.circuitState = 'half-open';
      }
    }
    return this.circuitState;
  }

  private recordSuccess(): void {
    this.circuitState = 'closed';
    this.consecutiveErrors = 0;
    this.halfOpenProbeInFlight = false;
  }

  private recordTransientError(): void {
    this.consecutiveErrors += 1;
    if (this.circuitState === 'half-open' || this.consecutiveErrors >= this.breakerThreshold) {
      this.circuitState = 'open';
      this.breakerOpenedAtMonoMs = this.monoNow();
      this.halfOpenProbeInFlight = false;
    }
  }

  private putPositive(
    key: string,
    val: { kind: 'synced'; lrc: string } | { kind: 'plain'; text: string },
  ): void {
    if (this.positiveCache.has(key)) {
      this.positiveCache.delete(key);
    } else if (this.positiveCache.size >= this.maxPositiveEntries) {
      const oldest = this.positiveCache.keys().next().value;
      if (oldest !== undefined) this.positiveCache.delete(oldest);
    }
    this.positiveCache.set(key, val);
  }

  private putNegative(key: string): void {
    const now = this.monoNow();
    if (this.negativeCache.size >= this.maxNegativeEntries && !this.negativeCache.has(key)) {
      for (const [k, exp] of this.negativeCache.entries()) {
        if (now >= exp) this.negativeCache.delete(k);
      }
      if (this.negativeCache.size >= this.maxNegativeEntries) {
        const oldest = this.negativeCache.keys().next().value;
        if (oldest !== undefined) this.negativeCache.delete(oldest);
      }
    }
    this.negativeCache.set(key, now + this.negativeTtlMs);
  }

  private async fetchJson<T>(
    url: string,
    outerSignal?: AbortSignal,
  ): Promise<{ kind: 'ok'; data: T } | { kind: 'not-found' } | { kind: 'transient-error' }> {
    if (!this.fetchImpl) return { kind: 'transient-error' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onOuterAbort = () => controller.abort();
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        mode: 'cors',
        signal: controller.signal,
      });
      if (res.status === 404) return { kind: 'not-found' };
      if (res.status === 429 || res.status >= 500) return { kind: 'transient-error' };
      if (!res.ok) return { kind: 'not-found' };
      try {
        const data = (await res.json()) as T;
        return { kind: 'ok', data };
      } catch {
        return { kind: 'transient-error' };
      }
    } catch {
      return { kind: 'transient-error' };
    } finally {
      clearTimeout(timer);
      outerSignal?.removeEventListener('abort', onOuterAbort);
    }
  }

  private async fetchFromLrcLib(
    key: string,
    query: OnlineLyricsQuery,
    startGen: number,
    signal?: AbortSignal,
  ): Promise<OnlineLyricsOutcome> {
    const isFenced = () => this.disposed || this.cacheGen !== startGen;
    const cleanedArtist = stripArtistParentheticals(query.artist) || query.artist.trim();
    const cleanedAlbum = cleanAlbumForLookup(query.album);
    const params = new URLSearchParams({
      artist_name: cleanedArtist,
      track_name: query.title.trim(),
    });
    if (cleanedAlbum) {
      params.set('album_name', cleanedAlbum);
    }
    if (
      typeof query.durationSec === 'number' &&
      Number.isFinite(query.durationSec) &&
      query.durationSec > 0
    ) {
      params.set('duration', String(Math.round(query.durationSec)));
    }

    // Stage 1: Exact /api/get lookup
    const exactRes = await this.fetchJson<LrcLibRecord>(
      `https://lrclib.net/api/get?${params.toString()}`,
      signal,
    );
    if (isFenced() || signal?.aborted) return { kind: 'transient-error' };
    if (exactRes.kind === 'transient-error') {
      this.recordTransientError();
      return { kind: 'transient-error' };
    }

    let fallbackPlain: string | null = null;
    if (exactRes.kind === 'ok' && exactRes.data && typeof exactRes.data === 'object') {
      const synced = clampLyricsText(exactRes.data.syncedLyrics);
      if (synced && parseLyrics(synced).synced) {
        this.recordSuccess();
        const val = { kind: 'synced' as const, lrc: synced };
        this.putPositive(key, val);
        return val;
      }
      fallbackPlain = clampLyricsText(exactRes.data.plainLyrics);
    }

    const searchTrackName = stripEditionNoise(query.title) || query.title.trim();

    // Stage 2a: Album-scoped /api/search before broad search.
    // LRCLIB /api/get returns only the first row for an (artist, track, album, duration)
    // tuple (often an older plain-only entry), while /api/search caps at 20 rows and
    // drops the studio album entry when compilations/alternate sessions crowd the result set.
    if (cleanedAlbum) {
      const albumSearchParams = new URLSearchParams({
        artist_name: cleanedArtist,
        track_name: searchTrackName,
        album_name: cleanedAlbum,
      });
      const albumSearchRes = await this.fetchJson<readonly LrcLibRecord[]>(
        `https://lrclib.net/api/search?${albumSearchParams.toString()}`,
        signal,
      );
      if (isFenced() || signal?.aborted) return { kind: 'transient-error' };
      if (albumSearchRes.kind === 'transient-error') {
        this.recordTransientError();
        return { kind: 'transient-error' };
      }
      if (albumSearchRes.kind === 'ok' && Array.isArray(albumSearchRes.data)) {
        const bestAlbum = pickBestLrcLibCandidate(
          query,
          albumSearchRes.data,
          this.maxDurationDeltaSec,
        );
        if (bestAlbum) {
          const synced = clampLyricsText(bestAlbum.syncedLyrics);
          if (synced && parseLyrics(synced).synced) {
            this.recordSuccess();
            const val = { kind: 'synced' as const, lrc: synced };
            this.putPositive(key, val);
            return val;
          }
          if (!fallbackPlain) {
            fallbackPlain = clampLyricsText(bestAlbum.plainLyrics);
          }
        }
      }
    }

    // Stage 2b: Broad /api/search fallback (finds synced LRC when album/edition differs)
    const searchParams = new URLSearchParams({
      artist_name: cleanedArtist,
      track_name: searchTrackName,
    });
    const searchRes = await this.fetchJson<readonly LrcLibRecord[]>(
      `https://lrclib.net/api/search?${searchParams.toString()}`,
      signal,
    );
    if (isFenced() || signal?.aborted) return { kind: 'transient-error' };
    if (searchRes.kind === 'transient-error') {
      this.recordTransientError();
      return { kind: 'transient-error' };
    }

    if (searchRes.kind === 'ok' && Array.isArray(searchRes.data)) {
      const best = pickBestLrcLibCandidate(query, searchRes.data, this.maxDurationDeltaSec);
      if (best) {
        const synced = clampLyricsText(best.syncedLyrics);
        if (synced && parseLyrics(synced).synced) {
          this.recordSuccess();
          const val = { kind: 'synced' as const, lrc: synced };
          this.putPositive(key, val);
          return val;
        }
        if (!fallbackPlain) {
          fallbackPlain = clampLyricsText(best.plainLyrics);
        }
      }
    }

    this.recordSuccess();
    if (fallbackPlain) {
      const val = { kind: 'plain' as const, text: fallbackPlain };
      this.putPositive(key, val);
      return val;
    }

    this.putNegative(key);
    return { kind: 'not-found' };
  }
}
