import {
  MIN_ACCEPTABLE_MATCH_SCORE,
  doesCandidateMatchEdition,
  extractEditionSignature,
  isCompilationArtist,
  isValidMusicBrainzId,
  resolveOnlineAlbumIdentity,
  scoreAlbumMatch,
  stripArtistParentheticals,
  type OnlineAlbumIdentity,
  type OnlineArtworkMetadata,
} from '../domain/albumNormalize';
import { validateImagePayload, type ArtworkBucket } from './artworkCache';
import { DEFAULT_MAX_SINGLE_BLOB_BYTES } from './artworkIdbStore';

const DEFAULT_ONLINE_MAX_CONCURRENCY = 2;
const DEFAULT_ONLINE_MIN_INTERVAL_MS = 3_100; // Sustained ~19 req/min (safely under Apple iTunes ~20 req/min limit)
const DEFAULT_ONLINE_BURST_TOKENS = 3; // Fast first-viewport resolution without tripping 429s
const DEFAULT_ONLINE_METADATA_TIMEOUT_MS = 4_500;
const DEFAULT_ONLINE_IMAGE_TIMEOUT_MS = 6_000;
const DEFAULT_ONLINE_BREAKER_THRESHOLD = 3;
const DEFAULT_ONLINE_BREAKER_COOLDOWN_MS = 20_000;
const DEFAULT_ONLINE_WIKIDATA_COOLDOWN_MS = 10_000;
const DEFAULT_ONLINE_URL_CACHE_MAX_ENTRIES = 512;
const DEFAULT_ONLINE_FAMILY_CACHE_MAX_ENTRIES = 512;
const DEFAULT_ONLINE_ITUNES_MISS_MAX_ENTRIES = 1_024;
const DEFAULT_ONLINE_NEGATIVE_MAX_ENTRIES = 4_096;
const DEFAULT_ONLINE_NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000; // 24h session TTL
const MAX_CAA_RELEASE_GROUP_PROBES = 3;
const ITUNES_SEARCH_LIMIT = 25;

export type OnlineRequestPriority = 'critical' | 'normal';

export interface OnlineResolveOptions {
  readonly signal?: AbortSignal;
  readonly priority?: OnlineRequestPriority;
  /**
   * When true, the caller already holds the parent `identity.baseKey` cover in
   * L1/L2 cache; if a Class 3 edition resolves to the same cover or lacks a
   * distinct catalog entry, `resolve()` returns `{ kind: 'inherited' }` without
   * re-downloading the image bytes.
   */
  readonly baseAlreadyCached?: boolean;
}

export type OnlineArtworkOutcome =
  | {
      readonly kind: 'ok';
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly provider: 'caa' | 'itunes';
      /** Canonical album key owning this image (`baseKey` when shared, `effectiveKey` when overridden). */
      readonly resolvedAlbumKey?: string;
    }
  | { readonly kind: 'inherited'; readonly targetAlbumKey: string }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'transient-error'; readonly retryAfterMs?: number }
  | { readonly kind: 'circuit-open' }
  | { readonly kind: 'unqueryable' };

export type OnlineCircuitState = 'closed' | 'open' | 'half-open';

export interface OnlineArtworkProviderStats {
  readonly circuitState: OnlineCircuitState;
  readonly consecutiveErrors: number;
  readonly requests: number;
  readonly hits: number;
  readonly misses: number;
  readonly errors: number;
  readonly negativeCacheSize: number;
}

export interface OnlineArtworkProviderOptions {
  fetchImpl?: typeof fetch;
  maxConcurrency?: number;
  minIntervalMs?: number;
  metadataTimeoutMs?: number;
  imageTimeoutMs?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  maxNegativeEntries?: number;
  negativeTtlMs?: number;
  maxSingleBlobBytes?: number;
  monoNow?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface ItunesSearchResult {
  readonly artistName?: string;
  readonly collectionName?: string;
  readonly artworkUrl100?: string;
}

interface ItunesSearchResponse {
  readonly resultCount?: number;
  readonly results?: readonly ItunesSearchResult[];
}

interface ItunesFamilyCandidate {
  readonly collectionName: string;
  readonly artworkUrl100: string;
  readonly assetIdentity: string;
  readonly editionSignature: string;
  readonly baseScore: number;
}

interface CachedItunesFamily {
  readonly baseCandidate: ItunesFamilyCandidate | null;
  readonly candidates: readonly ItunesFamilyCandidate[];
  readonly saturated: boolean;
}

interface WikidataSearchHit {
  readonly title?: string;
}

interface WikidataSearchResponse {
  readonly query?: {
    readonly search?: readonly WikidataSearchHit[];
  };
}

interface WikidataLangValue {
  readonly value?: string;
}

interface WikidataClaim {
  readonly rank?: string;
  readonly mainsnak?: {
    readonly datavalue?: {
      readonly value?: unknown;
    };
  };
}

interface WikidataEntity {
  readonly labels?: Readonly<Record<string, WikidataLangValue | undefined>>;
  readonly descriptions?: Readonly<Record<string, WikidataLangValue | undefined>>;
  readonly claims?: {
    readonly P436?: readonly WikidataClaim[];
  };
}

interface WikidataEntitiesResponse {
  readonly entities?: Readonly<Record<string, WikidataEntity | undefined>>;
}

const WIKIDATA_QID_REGEX = /^Q\d+$/;
// `(?<!\s)` pins the leading `\s*` to the start of a whitespace run so the scan
// cannot restart at every blank of a long run (quadratic backtracking).
const WIKI_DISAMBIG_SUFFIX_REGEX =
  /(?<!\s)\s*\((?:([^()]+?)\s+)?(?:studio\s+|live\s+|compilation\s+|remix\s+|soundtrack\s+|debut\s+)?(?:album|ep|single|song|soundtrack|mixtape|box\s+set|record|release|demo)\)\s*$/i;
const TRAILING_YEAR_PAREN_REGEX = /\s*\((?:19|20)\d{2}\)\s*$/;
const EN_DESC_BY_ARTIST_REGEX = /\bby\s+(.+)$/i;
const EN_DESC_FROM_CLAUSE_REGEX = /\s+\bfrom\b\s+(?:the\s+)?(?:album|ep|soundtrack|film|movie|single|musical)\b.*$/i;
const DE_DESC_VON_ARTIST_REGEX = /\bvon\s+(.+)$/i;
// The `[a-zäöüß-]*band` prefix must start at a word boundary; otherwise every
// position inside a long letter run restarts the scan (quadratic backtracking).
const DE_DESC_ROLE_ARTIST_REGEX =
  /(?:(?<![a-zäöüß-])[a-zäöüß-]*band|gruppe|sängerin|sängers|musikers|künstlers|duos|trios)\s+(.+)$/i;
const WIKIDATA_ALBUM_TYPE_REGEX = /\b(studio\s+album|live\s+album|compilation\s+album|soundtrack|album)\b/i;
const WIKIDATA_SINGLE_EP_TYPE_REGEX = /\b(ep|extended\s+play|single|mixtape|box\s+set)\b/i;
const GENERIC_ASSET_FILENAME_REGEX =
  /^(?:cover|source|folder|front|image|artwork|album|thumb|default|mzi\.|mzm\.|dj\.)/i;

function escapeSearchPhrase(value: string): string {
  return value.replace(/[\\"]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Upper bound for untrusted Wikidata strings fed into the suffix/description
 * regexes. Real labels and descriptions are far shorter; the cap keeps any
 * residual super-linear backtracking bounded on malformed or hostile payloads.
 */
const MAX_WIKI_TEXT_REGEX_INPUT = 512;

export function stripWikiDisambiguation(title: string): { readonly cleanTitle: string; readonly disambigArtist: string } {
  // The disambiguation pattern is end-anchored, so only the tail can match.
  const offset = Math.max(0, title.length - MAX_WIKI_TEXT_REGEX_INPUT);
  const m = WIKI_DISAMBIG_SUFFIX_REGEX.exec(offset > 0 ? title.slice(offset) : title);
  if (!m) {
    return { cleanTitle: title.trim(), disambigArtist: '' };
  }
  const cleanTitle = title.slice(0, offset + m.index).trim();
  const rawPrefix = (m[1] ?? '').trim();
  const disambigArtist = /^(?:19|20)\d{2}$/.test(rawPrefix) ? '' : rawPrefix;
  return {
    cleanTitle: cleanTitle.length >= 2 ? cleanTitle : title.trim(),
    disambigArtist,
  };
}

export function extractDescriptionArtists(rawDescEn: string, rawDescDe: string): readonly string[] {
  const descEn = rawDescEn.slice(0, MAX_WIKI_TEXT_REGEX_INPUT);
  const descDe = rawDescDe.slice(0, MAX_WIKI_TEXT_REGEX_INPUT);
  const out: string[] = [];
  const add = (candidate: string) => {
    const trimmed = candidate.replace(TRAILING_YEAR_PAREN_REGEX, '').trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };

  if (descEn) {
    const mEn = EN_DESC_BY_ARTIST_REGEX.exec(descEn);
    if (mEn?.[1]) {
      add(mEn[1]);
      const withoutFrom = mEn[1].replace(EN_DESC_FROM_CLAUSE_REGEX, '').trim();
      add(withoutFrom);
      const beforeSemicolon = withoutFrom.split(';')[0]?.trim() ?? '';
      add(beforeSemicolon);
    }
  }
  if (descDe) {
    const mVon = DE_DESC_VON_ARTIST_REGEX.exec(descDe);
    if (mVon?.[1]) {
      add(mVon[1]);
    }
    const mRole = DE_DESC_ROLE_ARTIST_REGEX.exec(descDe);
    if (mRole?.[1]) {
      add(mRole[1]);
    }
  }
  return out;
}

function extractValidReleaseGroupIds(claims: readonly WikidataClaim[] | undefined): readonly string[] {
  if (!Array.isArray(claims) || claims.length === 0) return [];
  const preferred: string[] = [];
  const normal: string[] = [];
  const seen = new Set<string>();

  for (const claim of claims) {
    if (!claim || claim.rank === 'deprecated') continue;
    const raw = claim.mainsnak?.datavalue?.value;
    if (typeof raw !== 'string' || !isValidMusicBrainzId(raw)) continue;
    const id = raw.trim().toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    if (claim.rank === 'preferred') preferred.push(id);
    else normal.push(id);
  }
  return [...preferred, ...normal];
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Rewrites an Apple mzstatic `100x100bb` thumbnail URL to the exact requested
 * cache bucket (`128x128bb.jpg` or `512x512bb.jpg`), rejecting non-HTTPS or
 * unexpected hostnames.
 */
export function buildSafeItunesArtworkUrl(rawUrl: string, bucket: ArtworkBucket): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'mzstatic.com' && !host.endsWith('.mzstatic.com')) {
    return null;
  }
  const rewrittenPath = parsed.pathname.replace(
    /\/\d+x\d+bb(\.[a-z0-9]+)$/i,
    `/${bucket}x${bucket}bb$1`,
  );
  parsed.pathname = rewrittenPath;
  return parsed.toString();
}

/**
 * Extracts a canonical master-image identity from an Apple `mzstatic.com` URL so
 * editions sharing the same UPC/ISRC master asset (even under distinct release
 * UUID directories) are recognized without downloading duplicate JPEG bytes.
 */
function extractItunesAssetIdentity(rawUrl: string): string {
  const safe = buildSafeItunesArtworkUrl(rawUrl, 512);
  if (!safe) return rawUrl.trim();
  try {
    const parsed = new URL(safe);
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const assetFile = parts[parts.length - 2]!;
      const stem = assetFile.replace(/(?:\.rgb)?\.[a-z0-9]+$/i, '');
      if (stem.length >= 10 && /\d/.test(stem) && !GENERIC_ASSET_FILENAME_REGEX.test(assetFile)) {
        return `asset:${assetFile.toLowerCase()}`;
      }
    }
    return `url:${parsed.hostname.toLowerCase()}${parsed.pathname}`;
  } catch {
    return safe;
  }
}

function selectEditionCandidateFromFamily(
  family: CachedItunesFamily | undefined,
  editionSignature: string,
): ItunesFamilyCandidate | null {
  if (!family || !editionSignature) return null;
  let best: ItunesFamilyCandidate | null = null;
  let bestRank = -1;

  for (const cand of family.candidates) {
    if (!doesCandidateMatchEdition(editionSignature, cand.collectionName)) continue;
    const exactSigBonus = cand.editionSignature === editionSignature ? 4 : 0;
    const rank = cand.baseScore + exactSigBonus;
    if (rank > bestRank) {
      bestRank = rank;
      best = cand;
    }
  }
  return best;
}

/**
 * Isolated online artwork resolver with:
 * - Separate bounded bulkhead + monotonic token-bucket pacing
 * - Circuit breaker (`closed -> open -> half-open`) for fast local failover when offline/rate-limited
 * - Single-flight request coalescing by effective album key
 * - 3-class album family inheritance: base studio query caches all editions in one
 *   `limit=25` call, folding Class 2 pressings directly onto `baseKey` and granting
 *   Class 3 editions (`Deluxe`, `Anniversary`, `Remix`, etc.) an override cover
 *   only when the catalog provides a distinct image (without polluting `baseKey`)
 * - Cascading Cover Art Archive (direct MBID) -> iTunes Family Search -> Wikidata P436 + Cover Art Archive
 * - Strict image payload validation (Content-Type + magic bytes + size ceiling)
 * - Bounded monotonic-TTL negative cache for confirmed misses only (never caches errors)
 */
export class OnlineArtworkProvider {
  private readonly fetchImpl: typeof fetch | null;
  private readonly maxConcurrency: number;
  private readonly minIntervalMs: number;
  private readonly metadataTimeoutMs: number;
  private readonly imageTimeoutMs: number;
  private readonly breakerThreshold: number;
  private readonly breakerCooldownMs: number;
  private readonly maxNegativeEntries: number;
  private readonly negativeTtlMs: number;
  private readonly maxSingleBlobBytes: number;
  private readonly monoNow: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  private circuitState: OnlineCircuitState = 'closed';
  private consecutiveErrors = 0;
  private breakerOpenedAtMonoMs = 0;
  private halfOpenProbeInFlight = false;
  /** Isolated cooldown for Wikidata 429/5xx so a fallback fault never trips the iTunes breaker. */
  private wikidataCooldownUntilMonoMs = 0;
  private tokens: number;
  private lastTokenRefillMonoMs: number;

  private activeCount = 0;
  private readonly waitQueue: Array<{ readonly priority: OnlineRequestPriority; readonly wake: () => void }> = [];
  private readonly inflightByKey = new Map<
    string,
    { readonly promise: Promise<OnlineArtworkOutcome>; priority: OnlineRequestPriority }
  >();
  /** Bounded LRU of resolved iTunes artworkUrl100 by effective/base album key. */
  private readonly resolvedUrlCache = new Map<string, string>();
  /** Bounded LRU of iTunes family responses keyed by normalized text/base album key. */
  private readonly familyCache = new Map<string, CachedItunesFamily>();
  /** Bounded LRU of resolved MusicBrainz release-group UUIDs by base album key. */
  private readonly resolvedCaaRgCache = new Map<string, string>();
  /** Bounded session LRU of albums confirmed absent from iTunes Search. */
  private readonly itunesMissCache = new Set<string>();
  private readonly negativeCache = new Map<string, number>();

  private requests = 0;
  private hits = 0;
  private misses = 0;
  private errors = 0;
  private disposed = false;

  constructor(options: OnlineArtworkProviderOptions = {}) {
    this.fetchImpl =
      options.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? DEFAULT_ONLINE_MAX_CONCURRENCY));
    this.minIntervalMs = Math.max(0, Math.floor(options.minIntervalMs ?? DEFAULT_ONLINE_MIN_INTERVAL_MS));
    this.metadataTimeoutMs = Math.max(
      500,
      Math.floor(options.metadataTimeoutMs ?? DEFAULT_ONLINE_METADATA_TIMEOUT_MS),
    );
    this.imageTimeoutMs = Math.max(
      500,
      Math.floor(options.imageTimeoutMs ?? DEFAULT_ONLINE_IMAGE_TIMEOUT_MS),
    );
    this.breakerThreshold = Math.max(
      1,
      Math.floor(options.breakerThreshold ?? DEFAULT_ONLINE_BREAKER_THRESHOLD),
    );
    this.breakerCooldownMs = Math.max(
      1_000,
      Math.floor(options.breakerCooldownMs ?? DEFAULT_ONLINE_BREAKER_COOLDOWN_MS),
    );
    this.maxNegativeEntries = Math.max(
      16,
      Math.floor(options.maxNegativeEntries ?? DEFAULT_ONLINE_NEGATIVE_MAX_ENTRIES),
    );
    this.negativeTtlMs = Math.max(
      1_000,
      Math.floor(options.negativeTtlMs ?? DEFAULT_ONLINE_NEGATIVE_TTL_MS),
    );
    this.maxSingleBlobBytes = Math.max(
      32 * 1024,
      Math.floor(options.maxSingleBlobBytes ?? DEFAULT_MAX_SINGLE_BLOB_BYTES),
    );
    this.monoNow =
      options.monoNow ??
      (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
    this.sleep = options.sleep ?? defaultSleep;
    this.tokens = DEFAULT_ONLINE_BURST_TOKENS;
    this.lastTokenRefillMonoMs = this.monoNow();
  }

  /** Resolves an album cover online using 3-class family inheritance, key coalescing, and priority bulkhead pacing. */
  async resolve(
    meta: OnlineArtworkMetadata,
    bucket: ArtworkBucket,
    signalOrOptions?: AbortSignal | OnlineResolveOptions,
  ): Promise<OnlineArtworkOutcome> {
    const isAbortSignal =
      signalOrOptions !== undefined &&
      typeof signalOrOptions === 'object' &&
      'aborted' in signalOrOptions;
    const opts: OnlineResolveOptions | undefined = isAbortSignal
      ? { signal: signalOrOptions as AbortSignal }
      : (signalOrOptions as OnlineResolveOptions | undefined);
    const signal = opts?.signal;
    const priority: OnlineRequestPriority = opts?.priority ?? 'normal';
    const baseAlreadyCached = Boolean(opts?.baseAlreadyCached);

    if (this.disposed || !this.fetchImpl || signal?.aborted) {
      return { kind: 'transient-error' };
    }

    const identity = resolveOnlineAlbumIdentity(meta);
    if (!identity.effectiveKey || !identity.baseKey) {
      return { kind: 'unqueryable' };
    }

    if (this.hasActiveNegative(identity.effectiveKey)) {
      return { kind: 'not-found' };
    }
    if (
      identity.variantClass !== 'edition-override' &&
      identity.effectiveKey !== identity.baseKey &&
      this.hasActiveNegative(identity.baseKey)
    ) {
      return { kind: 'not-found' };
    }

    const breaker = this.checkBreaker();
    if (breaker === 'open' || (breaker === 'half-open' && this.halfOpenProbeInFlight)) {
      return { kind: 'circuit-open' };
    }

    const flightKey = `${bucket}:${identity.effectiveKey}:${baseAlreadyCached ? '1' : '0'}`;
    const existing = this.inflightByKey.get(flightKey);
    if (existing) {
      if (priority === 'critical' && existing.priority !== 'critical') {
        existing.priority = 'critical';
      }
      return existing.promise;
    }

    const claimedHalfOpenProbe = breaker === 'half-open';
    if (claimedHalfOpenProbe) {
      this.halfOpenProbeInFlight = true;
    }

    const entry = {
      priority,
      promise: Promise.resolve({ kind: 'transient-error' } as OnlineArtworkOutcome),
    };
    const promise = this.runWithBulkhead(
      identity,
      meta,
      bucket,
      baseAlreadyCached,
      signal,
      () => entry.priority,
      claimedHalfOpenProbe,
    ).finally(() => {
      if (claimedHalfOpenProbe) {
        this.halfOpenProbeInFlight = false;
      }
      this.inflightByKey.delete(flightKey);
    });
    entry.promise = promise;
    this.inflightByKey.set(flightKey, entry);
    return promise;
  }

  clearNegativeCache(): void {
    this.negativeCache.clear();
    this.resolvedUrlCache.clear();
    this.familyCache.clear();
    this.resolvedCaaRgCache.clear();
    this.itunesMissCache.clear();
    this.wikidataCooldownUntilMonoMs = 0;
  }

  resetCircuitBreaker(): void {
    this.circuitState = 'closed';
    this.consecutiveErrors = 0;
    this.breakerOpenedAtMonoMs = 0;
    this.halfOpenProbeInFlight = false;
    this.wikidataCooldownUntilMonoMs = 0;
  }

  getStats(): OnlineArtworkProviderStats {
    return {
      circuitState: this.checkBreaker(),
      consecutiveErrors: this.consecutiveErrors,
      requests: this.requests,
      hits: this.hits,
      misses: this.misses,
      errors: this.errors,
      negativeCacheSize: this.negativeCache.size,
    };
  }

  /** Remaining ms until an open circuit breaker transitions to half-open (0 when closed/half-open). */
  getRetryAfterMs(): number {
    if (this.checkBreaker() !== 'open') return 0;
    const elapsed = Math.max(0, this.monoNow() - this.breakerOpenedAtMonoMs);
    return Math.max(0, this.breakerCooldownMs - elapsed);
  }

  dispose(): void {
    this.disposed = true;
    this.halfOpenProbeInFlight = false;
    this.negativeCache.clear();
    this.resolvedUrlCache.clear();
    this.familyCache.clear();
    this.resolvedCaaRgCache.clear();
    this.itunesMissCache.clear();
    this.inflightByKey.clear();
    while (this.waitQueue.length > 0) {
      const next = this.waitQueue.shift();
      next?.wake();
    }
  }

  private hasActiveNegative(key: string): boolean {
    const negExp = this.negativeCache.get(key);
    if (negExp === undefined) return false;
    if (this.monoNow() < negExp) return true;
    this.negativeCache.delete(key);
    return false;
  }

  private checkBreaker(): OnlineCircuitState {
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
    this.errors += 1;
    this.consecutiveErrors += 1;
    if (this.circuitState === 'half-open' || this.consecutiveErrors >= this.breakerThreshold) {
      this.circuitState = 'open';
      this.breakerOpenedAtMonoMs = this.monoNow();
      this.halfOpenProbeInFlight = false;
    }
  }

  private putNegative(albumKey: string): void {
    const now = this.monoNow();
    if (this.negativeCache.size >= this.maxNegativeEntries && !this.negativeCache.has(albumKey)) {
      for (const [k, exp] of this.negativeCache.entries()) {
        if (now >= exp) this.negativeCache.delete(k);
      }
      if (this.negativeCache.size >= this.maxNegativeEntries) {
        const oldest = this.negativeCache.keys().next().value;
        if (oldest !== undefined) this.negativeCache.delete(oldest);
      }
    }
    this.negativeCache.set(albumKey, now + this.negativeTtlMs);
  }

  private async acquireSlot(priority: OnlineRequestPriority): Promise<void> {
    const limit = priority === 'critical' ? this.maxConcurrency + 1 : this.maxConcurrency;
    if (this.activeCount < limit) {
      this.activeCount += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      const waiter = { priority, wake: resolve };
      if (priority === 'critical') {
        const firstNormalIdx = this.waitQueue.findIndex((w) => w.priority !== 'critical');
        if (firstNormalIdx === -1) {
          this.waitQueue.push(waiter);
        } else {
          this.waitQueue.splice(firstNormalIdx, 0, waiter);
        }
      } else {
        this.waitQueue.push(waiter);
      }
    });
    this.activeCount += 1;
  }

  private releaseSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    if (this.waitQueue.length === 0) return;
    const head = this.waitQueue[0]!;
    const limit = head.priority === 'critical' ? this.maxConcurrency + 1 : this.maxConcurrency;
    if (this.activeCount < limit) {
      this.waitQueue.shift();
      head.wake();
    }
  }

  private async paceRequest(
    signal: AbortSignal | undefined,
    priority: OnlineRequestPriority,
  ): Promise<void> {
    if (this.minIntervalMs <= 0) return;
    const now = this.monoNow();
    const elapsed = Math.max(0, now - this.lastTokenRefillMonoMs);
    if (elapsed > 0) {
      this.tokens = Math.min(
        DEFAULT_ONLINE_BURST_TOKENS,
        this.tokens + elapsed / this.minIntervalMs,
      );
      this.lastTokenRefillMonoMs = now;
    }
    const requiredTokens = priority === 'critical' ? 0 : 1;
    // Reserve token atomically BEFORE awaiting sleep to eliminate TOCTOU concurrency bursts.
    const deficit = Math.max(0, requiredTokens - this.tokens);
    this.tokens = Math.max(-DEFAULT_ONLINE_BURST_TOKENS, this.tokens - 1);
    if (deficit <= 0) {
      return;
    }
    const waitMs = Math.ceil(deficit * this.minIntervalMs);
    await this.sleep(waitMs, signal);
  }

  private putItunesMiss(albumKey: string): void {
    if (this.itunesMissCache.has(albumKey)) {
      this.itunesMissCache.delete(albumKey);
    } else if (this.itunesMissCache.size >= DEFAULT_ONLINE_ITUNES_MISS_MAX_ENTRIES) {
      const oldest = this.itunesMissCache.values().next().value;
      if (oldest !== undefined) this.itunesMissCache.delete(oldest);
    }
    this.itunesMissCache.add(albumKey);
  }

  private putResolvedUrl(albumKey: string, artworkUrl100: string): void {
    if (this.resolvedUrlCache.has(albumKey)) {
      this.resolvedUrlCache.delete(albumKey);
    } else if (this.resolvedUrlCache.size >= DEFAULT_ONLINE_URL_CACHE_MAX_ENTRIES) {
      const oldest = this.resolvedUrlCache.keys().next().value;
      if (oldest !== undefined) this.resolvedUrlCache.delete(oldest);
    }
    this.resolvedUrlCache.set(albumKey, artworkUrl100);
  }

  private putFamily(familyKey: string, family: CachedItunesFamily): void {
    if (this.familyCache.has(familyKey)) {
      this.familyCache.delete(familyKey);
    } else if (this.familyCache.size >= DEFAULT_ONLINE_FAMILY_CACHE_MAX_ENTRIES) {
      const oldest = this.familyCache.keys().next().value;
      if (oldest !== undefined) this.familyCache.delete(oldest);
    }
    this.familyCache.set(familyKey, family);
  }

  private getFamily(familyKey: string): CachedItunesFamily | undefined {
    const existing = this.familyCache.get(familyKey);
    if (existing) {
      this.familyCache.delete(familyKey);
      this.familyCache.set(familyKey, existing);
    }
    return existing;
  }

  private putResolvedCaaRg(albumKey: string, releaseGroupId: string): void {
    if (this.resolvedCaaRgCache.has(albumKey)) {
      this.resolvedCaaRgCache.delete(albumKey);
    } else if (this.resolvedCaaRgCache.size >= DEFAULT_ONLINE_URL_CACHE_MAX_ENTRIES) {
      const oldest = this.resolvedCaaRgCache.keys().next().value;
      if (oldest !== undefined) this.resolvedCaaRgCache.delete(oldest);
    }
    this.resolvedCaaRgCache.set(albumKey, releaseGroupId);
  }

  private async fetchAndCommitItunesUrl(
    artworkUrl100: string,
    bucket: ArtworkBucket,
    ownerAlbumKey: string,
    signal: AbortSignal | undefined,
  ): Promise<OnlineArtworkOutcome | null> {
    const sizedUrl = buildSafeItunesArtworkUrl(artworkUrl100, bucket);
    if (!sizedUrl) return null;
    const imgRes = await this.fetchValidatedImage(sizedUrl, 'itunes', signal);
    if (imgRes.kind === 'ok') {
      this.putResolvedUrl(ownerAlbumKey, artworkUrl100);
      this.recordSuccess();
      this.hits += 1;
      return { ...imgRes, resolvedAlbumKey: ownerAlbumKey };
    }
    if (imgRes.kind === 'transient-error') {
      this.recordTransientError();
      return imgRes;
    }
    return null;
  }

  private async runWithBulkhead(
    identity: OnlineAlbumIdentity,
    meta: OnlineArtworkMetadata,
    bucket: ArtworkBucket,
    baseAlreadyCached: boolean,
    signal: AbortSignal | undefined,
    getPriority: () => OnlineRequestPriority,
    ownsHalfOpenProbe = false,
  ): Promise<OnlineArtworkOutcome> {
    await this.acquireSlot(getPriority());
    try {
      if (this.disposed || signal?.aborted) {
        return { kind: 'transient-error' };
      }
      const liveBreaker = this.checkBreaker();
      if (
        liveBreaker === 'open' ||
        (liveBreaker === 'half-open' && !ownsHalfOpenProbe && this.halfOpenProbeInFlight)
      ) {
        return { kind: 'circuit-open' };
      }

      this.requests += 1;
      const { baseKey, effectiveKey, variantClass } = identity;
      const familyKey = identity.secondaryBaseKey ?? baseKey;
      const caaSize = bucket >= 512 ? 'front-500' : 'front-250';

      // Stage 1: Direct Cover Art Archive lookup when MusicBrainz ID is tagged.
      // Does not touch itunes.apple.com, so it does not consume iTunes search rate-limit tokens.
      let caaTransientError = false;
      if (variantClass === 'edition-override' && isValidMusicBrainzId(meta.mbAlbumId)) {
        const relUrl = `https://coverartarchive.org/release/${meta.mbAlbumId.trim().toLowerCase()}/${caaSize}`;
        const relRes = await this.fetchValidatedImage(relUrl, 'caa', signal);
        if (relRes.kind === 'ok') {
          this.recordSuccess();
          this.hits += 1;
          return { ...relRes, resolvedAlbumKey: effectiveKey };
        }
        if (relRes.kind === 'transient-error') {
          caaTransientError = true;
        } else if (isValidMusicBrainzId(meta.mbReleaseGroupId)) {
          if (baseAlreadyCached) {
            this.recordSuccess();
            this.hits += 1;
            return { kind: 'inherited', targetAlbumKey: baseKey };
          }
          const rgUrl = `https://coverartarchive.org/release-group/${meta.mbReleaseGroupId.trim().toLowerCase()}/${caaSize}`;
          const rgRes = await this.fetchValidatedImage(rgUrl, 'caa', signal);
          if (rgRes.kind === 'ok') {
            this.recordSuccess();
            this.hits += 1;
            return { ...rgRes, resolvedAlbumKey: baseKey };
          }
          if (rgRes.kind === 'transient-error') {
            caaTransientError = true;
          }
        }
      } else if (isValidMusicBrainzId(meta.mbReleaseGroupId) || isValidMusicBrainzId(meta.mbAlbumId)) {
        const caaUrl = isValidMusicBrainzId(meta.mbReleaseGroupId)
          ? `https://coverartarchive.org/release-group/${meta.mbReleaseGroupId.trim().toLowerCase()}/${caaSize}`
          : `https://coverartarchive.org/release/${meta.mbAlbumId!.trim().toLowerCase()}/${caaSize}`;

        const caaRes = await this.fetchValidatedImage(caaUrl, 'caa', signal);
        if (caaRes.kind === 'ok') {
          this.recordSuccess();
          this.hits += 1;
          return { ...caaRes, resolvedAlbumKey: effectiveKey };
        }
        if (caaRes.kind === 'transient-error') {
          caaTransientError = true;
        }
      }

      // Stage 2: Fast-path already-resolved URL for this exact effectiveKey
      const cachedDirectUrl = this.resolvedUrlCache.get(effectiveKey);
      if (cachedDirectUrl) {
        const directRes = await this.fetchAndCommitItunesUrl(
          cachedDirectUrl,
          bucket,
          effectiveKey,
          signal,
        );
        if (directRes) return directRes;
      }

      // Fast-path cached CAA Release Group for non-override albums
      if (variantClass !== 'edition-override') {
        const cachedCaaRg = this.resolvedCaaRgCache.get(baseKey);
        if (cachedCaaRg) {
          const caaUrl = `https://coverartarchive.org/release-group/${cachedCaaRg}/${caaSize}`;
          const imgRes = await this.fetchValidatedImage(caaUrl, 'caa', signal);
          if (imgRes.kind === 'ok') {
            this.recordSuccess();
            this.hits += 1;
            return { ...imgRes, resolvedAlbumKey: baseKey };
          }
          if (imgRes.kind === 'transient-error') {
            this.recordTransientError();
            return imgRes;
          }
        }
      }

      const baseAlbumTitle = identity.baseAlbumTitle.trim();
      if (!baseAlbumTitle) {
        if (caaTransientError) {
          this.recordTransientError();
          return { kind: 'transient-error' };
        }
        this.recordSuccess();
        this.misses += 1;
        this.putNegative(effectiveKey);
        return { kind: 'not-found' };
      }

      // Populate or reuse the single-query iTunes Album Family for `familyKey`
      let family = this.getFamily(familyKey);
      if (!family && !this.itunesMissCache.has(familyKey)) {
        if (this.disposed || signal?.aborted) {
          return { kind: 'transient-error' };
        }
        await this.paceRequest(signal, getPriority());
        const famRes = await this.searchItunesFamily(meta.artist, baseAlbumTitle, signal);
        if (famRes.kind === 'transient-error') {
          this.recordTransientError();
          return { kind: 'transient-error' };
        }
        family = famRes.family;
        this.putFamily(familyKey, family);
        if (!family.baseCandidate && family.candidates.length === 0 && !family.saturated) {
          this.putItunesMiss(familyKey);
        }
      }

      if (variantClass !== 'edition-override') {
        // Class 1 (base / distinct work) & Class 2 (inherited pressing): use baseCandidate directly
        if (family?.baseCandidate) {
          const commitRes = await this.fetchAndCommitItunesUrl(
            family.baseCandidate.artworkUrl100,
            bucket,
            baseKey,
            signal,
          );
          if (commitRes) return commitRes;
        }
      } else {
        // Class 3 (edition override): check family for a distinct edition cover first (0 extra search calls!)
        let overrideCand = selectEditionCandidateFromFamily(family, identity.editionSignature);

        // Only issue a targeted edition query if the 25-result base response was saturated
        // (prolific artist catalog) or had no base match and we haven't queried this edition yet.
        if (
          !overrideCand &&
          (family?.saturated || !family?.baseCandidate) &&
          identity.editionAlbumTitle &&
          identity.editionAlbumTitle !== baseAlbumTitle &&
          !this.itunesMissCache.has(effectiveKey)
        ) {
          if (this.disposed || signal?.aborted) {
            return { kind: 'transient-error' };
          }
          await this.paceRequest(signal, getPriority());
          const edRes = await this.searchItunesFamily(meta.artist, identity.editionAlbumTitle, signal);
          if (edRes.kind === 'transient-error') {
            this.recordTransientError();
            return { kind: 'transient-error' };
          }
          overrideCand =
            selectEditionCandidateFromFamily(edRes.family, identity.editionSignature) ??
            (family?.baseCandidate ? null : edRes.family.baseCandidate);
          if (!overrideCand) {
            this.putItunesMiss(effectiveKey);
          }
        }

        const baseCand = family?.baseCandidate ?? null;
        if (
          overrideCand &&
          (!baseCand || overrideCand.assetIdentity !== baseCand.assetIdentity)
        ) {
          // Distinct edition cover found -> store strictly under `effectiveKey` (no upward pollution!)
          const overrideRes = await this.fetchAndCommitItunesUrl(
            overrideCand.artworkUrl100,
            bucket,
            effectiveKey,
            signal,
          );
          if (overrideRes) return overrideRes;
        }

        if (baseCand) {
          // Edition shares identical master cover or has no distinct override -> inherit `baseKey`!
          this.putResolvedUrl(baseKey, baseCand.artworkUrl100);
          if (baseAlreadyCached) {
            this.recordSuccess();
            this.hits += 1;
            return { kind: 'inherited', targetAlbumKey: baseKey };
          }
          const inheritedRes = await this.fetchAndCommitItunesUrl(
            baseCand.artworkUrl100,
            bucket,
            baseKey,
            signal,
          );
          if (inheritedRes) return inheritedRes;
        }
      }

      // Stage 3: Wikidata P436 (MusicBrainz release-group ID) -> Cover Art Archive fallback.
      const cachedRgAfterItunes = this.resolvedCaaRgCache.get(baseKey);
      if (cachedRgAfterItunes) {
        if (baseAlreadyCached) {
          this.recordSuccess();
          this.hits += 1;
          return { kind: 'inherited', targetAlbumKey: baseKey };
        }
        const caaUrl = `https://coverartarchive.org/release-group/${cachedRgAfterItunes}/${caaSize}`;
        const imgRes = await this.fetchValidatedImage(caaUrl, 'caa', signal);
        if (imgRes.kind === 'ok') {
          this.recordSuccess();
          this.hits += 1;
          return { ...imgRes, resolvedAlbumKey: baseKey };
        }
        if (imgRes.kind === 'transient-error') {
          this.recordTransientError();
          return imgRes;
        }
      }

      let fallbackTransientError = false;
      let fallbackRetryAfterMs = 0;
      const nowBeforeWd = this.monoNow();
      if (nowBeforeWd < this.wikidataCooldownUntilMonoMs) {
        fallbackTransientError = true;
        fallbackRetryAfterMs = Math.max(0, Math.ceil(this.wikidataCooldownUntilMonoMs - nowBeforeWd));
      } else {
        if (this.disposed || signal?.aborted) {
          return { kind: 'transient-error' };
        }
        const wdOutcome = await this.searchWikidataReleaseGroups(
          meta.artist,
          baseAlbumTitle,
          signal,
        );
        if (wdOutcome.kind === 'transient-error') {
          this.wikidataCooldownUntilMonoMs = this.monoNow() + DEFAULT_ONLINE_WIKIDATA_COOLDOWN_MS;
          fallbackTransientError = true;
          fallbackRetryAfterMs = DEFAULT_ONLINE_WIKIDATA_COOLDOWN_MS;
        } else if (wdOutcome.kind === 'ok') {
          for (const rgId of wdOutcome.releaseGroupIds) {
            if (this.disposed || signal?.aborted) {
              return { kind: 'transient-error' };
            }
            const caaUrl = `https://coverartarchive.org/release-group/${rgId}/${caaSize}`;
            const imgRes = await this.fetchValidatedImage(caaUrl, 'caa', signal);
            if (imgRes.kind === 'ok') {
              this.putResolvedCaaRg(baseKey, rgId);
              this.recordSuccess();
              this.hits += 1;
              return { ...imgRes, resolvedAlbumKey: baseKey };
            }
            if (imgRes.kind === 'transient-error') {
              fallbackTransientError = true;
            }
          }
        }
      }

      if (caaTransientError) {
        this.recordTransientError();
        return { kind: 'transient-error' };
      }

      if (fallbackTransientError) {
        return fallbackRetryAfterMs > 0
          ? { kind: 'transient-error', retryAfterMs: fallbackRetryAfterMs }
          : { kind: 'transient-error' };
      }

      // Confirmed not found across all stages
      this.recordSuccess();
      this.misses += 1;
      this.putNegative(baseKey);
      if (effectiveKey !== baseKey) {
        this.putNegative(effectiveKey);
      }
      return { kind: 'not-found' };
    } finally {
      this.releaseSlot();
    }
  }

  private async searchItunesFamily(
    artist: string,
    baseAlbum: string,
    outerSignal?: AbortSignal,
  ): Promise<
    | { readonly kind: 'ok'; readonly family: CachedItunesFamily }
    | { readonly kind: 'transient-error' }
  > {
    if (!this.fetchImpl) return { kind: 'transient-error' };
    const cleanArtist = stripArtistParentheticals(artist);
    const lowerArtist = cleanArtist.toLowerCase();
    const searchArtist =
      lowerArtist === 'va' ||
      lowerArtist === 'v/a' ||
      lowerArtist === 'v.a.' ||
      lowerArtist === 'v. a.'
        ? 'Various Artists'
        : cleanArtist;
    const term = searchArtist ? `${searchArtist} ${baseAlbum}` : baseAlbum;
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&limit=${ITUNES_SEARCH_LIMIT}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.metadataTimeoutMs);
    const onOuterAbort = () => controller.abort();
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        mode: 'cors',
        signal: controller.signal,
      });
      if (res.status === 429 || res.status >= 500) {
        return { kind: 'transient-error' };
      }
      if (!res.ok) {
        return {
          kind: 'ok',
          family: { baseCandidate: null, candidates: [], saturated: false },
        };
      }
      let data: ItunesSearchResponse;
      try {
        data = (await res.json()) as ItunesSearchResponse;
      } catch {
        return { kind: 'transient-error' };
      }

      const results = Array.isArray(data.results) ? data.results : [];
      const candidates: ItunesFamilyCandidate[] = [];
      let bestBase: ItunesFamilyCandidate | null = null;
      let bestBaseRank = -1;

      for (const item of results) {
        if (!item || typeof item.artworkUrl100 !== 'string' || !item.artworkUrl100) continue;
        if (!buildSafeItunesArtworkUrl(item.artworkUrl100, 512)) continue;
        const collectionName = typeof item.collectionName === 'string' ? item.collectionName : '';
        const artistName = typeof item.artistName === 'string' ? item.artistName : '';
        const baseScore = scoreAlbumMatch(
          { artist: cleanArtist, album: baseAlbum },
          { artistName, collectionName },
        );
        if (baseScore < MIN_ACCEPTABLE_MATCH_SCORE) continue;

        const editionSignature = extractEditionSignature(collectionName);
        const cand: ItunesFamilyCandidate = {
          collectionName,
          artworkUrl100: item.artworkUrl100,
          assetIdentity: extractItunesAssetIdentity(item.artworkUrl100),
          editionSignature,
          baseScore,
        };
        candidates.push(cand);

        // Prefer unadorned studio/remaster releases (+2 bonus) over special/deluxe
        // editions for `baseCandidate`, while still accepting an Expanded/Deluxe
        // entry as `baseCandidate` when it is the only catalog release available.
        const baseRank = baseScore + (editionSignature === '' ? 2 : 0);
        if (baseRank > bestBaseRank) {
          bestBaseRank = baseRank;
          bestBase = cand;
        }
      }

      return {
        kind: 'ok',
        family: {
          baseCandidate: bestBase,
          candidates,
          saturated: results.length >= ITUNES_SEARCH_LIMIT,
        },
      };
    } catch {
      return { kind: 'transient-error' };
    } finally {
      clearTimeout(timer);
      outerSignal?.removeEventListener('abort', onOuterAbort);
    }
  }

  private async fetchJsonWithTimeout<T>(
    url: string,
    outerSignal?: AbortSignal,
  ): Promise<
    | { readonly kind: 'ok'; readonly data: T }
    | { readonly kind: 'not-found' }
    | { readonly kind: 'transient-error' }
  > {
    if (!this.fetchImpl) return { kind: 'transient-error' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.metadataTimeoutMs);
    const onOuterAbort = () => controller.abort();
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        mode: 'cors',
        signal: controller.signal,
      });
      if (res.status === 429 || res.status >= 500) {
        return { kind: 'transient-error' };
      }
      if (!res.ok) {
        return { kind: 'not-found' };
      }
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

  private async searchWikidataReleaseGroups(
    artist: string,
    album: string,
    outerSignal?: AbortSignal,
  ): Promise<
    | { readonly kind: 'ok'; readonly releaseGroupIds: readonly string[] }
    | { readonly kind: 'not-found' }
    | { readonly kind: 'transient-error' }
  > {
    if (!this.fetchImpl) return { kind: 'transient-error' };
    const safeAlbum = escapeSearchPhrase(album);
    if (!safeAlbum) return { kind: 'not-found' };

    const cleanArtist = stripArtistParentheticals(artist);
    const safeArtist = escapeSearchPhrase(cleanArtist);
    const isCompilation = !safeArtist || isCompilationArtist(safeArtist);

    const srsearch = isCompilation
      ? `"${safeAlbum}" haswbstatement:P436`
      : `"${safeAlbum}" "${safeArtist}" haswbstatement:P436`;
    const searchUrl =
      `https://www.wikidata.org/w/api.php?action=query&list=search` +
      `&srsearch=${encodeURIComponent(srsearch)}&srlimit=5&format=json&origin=*`;

    const searchRes = await this.fetchJsonWithTimeout<WikidataSearchResponse>(searchUrl, outerSignal);
    if (searchRes.kind !== 'ok') {
      return searchRes;
    }

    const hits = Array.isArray(searchRes.data.query?.search) ? searchRes.data.query!.search! : [];
    const qids: string[] = [];
    for (const hit of hits) {
      const title = typeof hit?.title === 'string' ? hit.title.trim() : '';
      if (WIKIDATA_QID_REGEX.test(title) && !qids.includes(title)) {
        qids.push(title);
      }
    }
    if (qids.length === 0) {
      return { kind: 'not-found' };
    }

    if (this.disposed || outerSignal?.aborted) {
      return { kind: 'transient-error' };
    }

    const entitiesUrl =
      `https://www.wikidata.org/w/api.php?action=wbgetentities` +
      `&ids=${encodeURIComponent(qids.join('|'))}` +
      `&props=labels|descriptions|claims&languages=en|de&languagefallback=1&format=json&origin=*`;

    const entitiesRes = await this.fetchJsonWithTimeout<WikidataEntitiesResponse>(
      entitiesUrl,
      outerSignal,
    );
    if (entitiesRes.kind !== 'ok') {
      return entitiesRes;
    }

    const entityMap = entitiesRes.data.entities ?? {};
    const ranked: Array<{ readonly ids: readonly string[]; readonly score: number; readonly rank: number }> = [];

    qids.forEach((qid, idx) => {
      const entity = entityMap[qid];
      if (!entity) return;
      const rgIds = extractValidReleaseGroupIds(entity.claims?.P436);
      if (rgIds.length === 0) return;

      const labelEn = typeof entity.labels?.en?.value === 'string' ? entity.labels.en.value.trim() : '';
      const labelDe = typeof entity.labels?.de?.value === 'string' ? entity.labels.de.value.trim() : '';
      const descEn =
        typeof entity.descriptions?.en?.value === 'string' ? entity.descriptions.en.value.trim() : '';
      const descDe =
        typeof entity.descriptions?.de?.value === 'string' ? entity.descriptions.de.value.trim() : '';

      const titleVariants: string[] = [];
      const artistVariants: string[] = [...extractDescriptionArtists(descEn, descDe)];

      for (const rawLabel of [labelEn, labelDe]) {
        if (!rawLabel) continue;
        if (!titleVariants.includes(rawLabel)) titleVariants.push(rawLabel);
        const { cleanTitle, disambigArtist } = stripWikiDisambiguation(rawLabel);
        if (cleanTitle && !titleVariants.includes(cleanTitle)) titleVariants.push(cleanTitle);
        if (disambigArtist && !artistVariants.includes(disambigArtist)) {
          artistVariants.push(disambigArtist);
        }
      }
      if (isCompilation && !artistVariants.includes('')) {
        artistVariants.push('');
      }
      if (titleVariants.length === 0 || artistVariants.length === 0) return;

      let bestScore = 0;
      for (const collectionName of titleVariants) {
        for (const artistName of artistVariants) {
          const score = scoreAlbumMatch({ artist: cleanArtist, album }, { artistName, collectionName });
          if (score > bestScore) bestScore = score;
        }
      }
      if (bestScore < MIN_ACCEPTABLE_MATCH_SCORE) return;

      const combinedDesc = `${descEn} ${descDe}`;
      const typeBonus = WIKIDATA_ALBUM_TYPE_REGEX.test(combinedDesc)
        ? 3
        : WIKIDATA_SINGLE_EP_TYPE_REGEX.test(combinedDesc)
          ? 2
          : 0;
      ranked.push({ ids: rgIds, score: bestScore + typeBonus, rank: idx });
    });

    if (ranked.length === 0) {
      return { kind: 'not-found' };
    }
    ranked.sort((a, b) => b.score - a.score || a.rank - b.rank);

    const outIds: string[] = [];
    for (const entry of ranked) {
      for (const rgId of entry.ids) {
        if (!outIds.includes(rgId)) {
          outIds.push(rgId);
          if (outIds.length >= MAX_CAA_RELEASE_GROUP_PROBES) {
            return { kind: 'ok', releaseGroupIds: outIds };
          }
        }
      }
    }
    return outIds.length > 0 ? { kind: 'ok', releaseGroupIds: outIds } : { kind: 'not-found' };
  }

  private async fetchValidatedImage(
    url: string,
    provider: 'caa' | 'itunes',
    outerSignal?: AbortSignal,
  ): Promise<OnlineArtworkOutcome> {
    if (!this.fetchImpl) return { kind: 'transient-error' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.imageTimeoutMs);
    const onOuterAbort = () => controller.abort();
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        mode: 'cors',
        signal: controller.signal,
      });
      if (res.status === 404) {
        return { kind: 'not-found' };
      }
      if (!res.ok) {
        return { kind: 'transient-error' };
      }
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const check = validateImagePayload(
        res.headers.get('content-type'),
        bytes,
        this.maxSingleBlobBytes,
      );
      if (!check.valid) {
        return { kind: 'transient-error' };
      }
      return {
        kind: 'ok',
        bytes,
        mimeType: check.mimeType,
        provider,
      };
    } catch {
      return { kind: 'transient-error' };
    } finally {
      clearTimeout(timer);
      outerSignal?.removeEventListener('abort', onOuterAbort);
    }
  }
}
