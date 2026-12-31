import { useEffect, useRef, useState } from 'preact/hooks';
import {
  ADAPTIVE_COVER_SAMPLE_PX,
  ADAPTIVE_THEME_DECODE_TIMEOUT_MS,
  ADAPTIVE_THEME_MISSING_GRACE_MS,
  ADAPTIVE_THEME_SKIP_DEBOUNCE_MS,
  AdaptivePaletteCache,
  areAdaptivePalettesClose,
  extractAdaptiveCoverPalette,
  type AdaptiveCoverPalette,
  type RgbaPixelSurface,
} from '../domain/adaptiveCoverTheme';
import type { SurfaceMode } from '../domain/themeEngine';
import type { AdaptiveThemeStatus } from '../domain/themes';
import type { ThemePresetId, Track } from '../domain/types';

export interface AdaptiveCoverThemeState {
  readonly status: AdaptiveThemeStatus;
  readonly palette: AdaptiveCoverPalette | null;
  readonly sourceLabel: string | null;
  readonly extractMs: number | null;
}

const IDLE_OFF_STATE: AdaptiveCoverThemeState = {
  status: 'off',
  palette: null,
  sourceLabel: null,
  extractMs: null,
};

const IDLE_FALLBACK_STATE: AdaptiveCoverThemeState = {
  status: 'fallback',
  palette: null,
  sourceLabel: null,
  extractMs: null,
};

let sharedSampleCanvas: HTMLCanvasElement | null = null;
let sharedSampleCtx: CanvasRenderingContext2D | null = null;

function getSampleContext(size: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!sharedSampleCanvas) {
    sharedSampleCanvas = document.createElement('canvas');
  }
  if (sharedSampleCanvas.width !== size) sharedSampleCanvas.width = size;
  if (sharedSampleCanvas.height !== size) sharedSampleCanvas.height = size;
  if (!sharedSampleCtx) {
    sharedSampleCtx = sharedSampleCanvas.getContext('2d', { willReadFrequently: true });
  }
  return sharedSampleCtx;
}

function formatTrackSourceLabel(track: Track | null): string | null {
  if (!track) return null;
  const artist = (track.albumArtist || track.artist || '').trim();
  const album = (track.album || track.title || '').trim();
  if (artist && album) return `${artist} — ${album}`;
  return album || artist || null;
}

/**
 * Decodes a same-origin `blob:` or `data:` cover URL onto a tiny offscreen canvas (`40x40`)
 * with an explicit timeout and abort guard. Never throws on corrupt, empty, or tainted images.
 */
function decodeArtworkToRgbaSurface(
  url: string,
  size: number,
  isCancelled: () => boolean,
): Promise<RgbaPixelSurface | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || isCancelled()) {
      resolve(null);
      return;
    }

    const img = new Image();
    img.decoding = 'async';
    if (/^https?:\/\//i.test(url)) {
      img.crossOrigin = 'anonymous';
    }

    let settled = false;
    const finish = (result: RgbaPixelSurface | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), ADAPTIVE_THEME_DECODE_TIMEOUT_MS);

    img.onload = () => {
      if (isCancelled()) {
        finish(null);
        return;
      }
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (w <= 0 || h <= 0) {
          finish(null);
          return;
        }
        const ctx = getSampleContext(size);
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        const imageData = ctx.getImageData(0, 0, size, size);
        finish({ data: imageData.data, width: size, height: size });
      } catch {
        // SecurityError on cross-origin tainted image or broken canvas context: fail cleanly.
        finish(null);
      }
    };

    img.onerror = () => finish(null);
    img.src = url;
  });
}

interface UseAdaptiveCoverThemeOptions {
  readonly enabled: boolean;
  readonly currentTrack: Track | null;
  readonly baseThemeId: ThemePresetId;
  readonly surfaceMode: SurfaceMode;
}

/**
 * Humble UI/Canvas shell around the pure OKLCH cover extractor (`src/domain/adaptiveCoverTheme.ts`).
 *
 * Guarantees:
 * - Instant feedback (`0 ms` debounce) on toggle-on, cold-start hydration, or fallback->cover recovery.
 * - `100 ms` debounce on rapid track-to-track skips so Next/Prev mashing never strobes the UI.
 * - `450 ms` missing-artwork grace window holding the last adaptive palette while host/IDB cover
 *   loads attach asynchronously, preventing Cover A -> Static Base -> Cover B double-flashes.
 * - Strict monotonic generation fencing (`genRef`) so slow stale decodes never clobber newer tracks.
 * - Bounded 64-entry LRU cache that never stores failures, empty buffers, or decode errors.
 */
export function useAdaptiveCoverTheme({
  enabled,
  currentTrack,
  baseThemeId,
  surfaceMode,
}: UseAdaptiveCoverThemeOptions): AdaptiveCoverThemeState {
  const [state, setState] = useState<AdaptiveCoverThemeState>(() =>
    enabled ? IDLE_FALLBACK_STATE : IDLE_OFF_STATE,
  );

  const cacheRef = useRef<AdaptivePaletteCache | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = new AdaptivePaletteCache();
  }

  const genRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const missingGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeStateRef = useRef<AdaptiveCoverThemeState>(state);
  activeStateRef.current = state;
  const lastCommittedKeyRef = useRef<string | null>(null);

  const artworkUrl = currentTrack?.artworkUrl;
  const trackSourceLabel = formatTrackSourceLabel(currentTrack);
  const hasTrack = currentTrack !== null;
  const effectiveSurfaceMode: SurfaceMode = surfaceMode === 'aaa' ? 'aaa' : 'standard';

  useEffect(() => {
    const clearTimers = () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (missingGraceTimerRef.current !== null) {
        clearTimeout(missingGraceTimerRef.current);
        missingGraceTimerRef.current = null;
      }
    };

    clearTimers();
    // Unconditionally advance the generation fence on EVERY effect run (including
    // same-key returns and 100 ms debounce windows) so an earlier in-flight decode
    // from Track B can NEVER land after returning to Track A or skipping to Track C.
    const effectGen = ++genRef.current;

    const cleanupEffect = () => {
      clearTimers();
      genRef.current += 1;
    };

    if (!enabled) {
      lastCommittedKeyRef.current = null;
      setState((prev) => (prev.status === 'off' && prev.palette === null ? prev : IDLE_OFF_STATE));
      return cleanupEffect;
    }

    if (!hasTrack) {
      lastCommittedKeyRef.current = null;
      setState((prev) =>
        prev.status === 'fallback' && prev.palette === null ? prev : IDLE_FALLBACK_STATE,
      );
      return cleanupEffect;
    }

    // Track is active, but artwork is either still loading asynchronously or genuinely absent.
    if (!artworkUrl) {
      if (activeStateRef.current.status === 'cover' && activeStateRef.current.palette !== null) {
        missingGraceTimerRef.current = setTimeout(() => {
          missingGraceTimerRef.current = null;
          if (effectGen !== genRef.current) return;
          lastCommittedKeyRef.current = null;
          setState(IDLE_FALLBACK_STATE);
        }, ADAPTIVE_THEME_MISSING_GRACE_MS);
      } else {
        lastCommittedKeyRef.current = null;
        setState((prev) =>
          prev.status === 'fallback' && prev.palette === null ? prev : IDLE_FALLBACK_STATE,
        );
      }
      return cleanupEffect;
    }

    const cacheKey = `${effectiveSurfaceMode}:${artworkUrl}`;

    // Same cover URL & surface mode already applied (e.g. Track 2 of the same album): update label only.
    if (
      activeStateRef.current.status === 'cover' &&
      activeStateRef.current.palette !== null &&
      lastCommittedKeyRef.current === cacheKey
    ) {
      if (activeStateRef.current.sourceLabel !== trackSourceLabel) {
        setState((prev) => ({ ...prev, sourceLabel: trackSourceLabel }));
      }
      return cleanupEffect;
    }

    const commitPalette = (extracted: AdaptiveCoverPalette, extractMs: number) => {
      lastCommittedKeyRef.current = cacheKey;
      setState((prev) => {
        if (
          prev.status === 'cover' &&
          prev.palette !== null &&
          areAdaptivePalettesClose(prev.palette, extracted)
        ) {
          return prev.sourceLabel === trackSourceLabel
            ? prev
            : { ...prev, sourceLabel: trackSourceLabel };
        }
        return {
          status: 'cover',
          palette: extracted,
          sourceLabel: trackSourceLabel,
          extractMs,
        };
      });
    };

    const runExtraction = () => {
      if (effectGen !== genRef.current) return;
      const cache = cacheRef.current!;
      const cached = cache.get(cacheKey);
      if (cached) {
        commitPalette(cached, 0);
        return;
      }

      const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      void decodeArtworkToRgbaSurface(
        artworkUrl,
        ADAPTIVE_COVER_SAMPLE_PX,
        () => effectGen !== genRef.current,
      ).then((surface) => {
        if (effectGen !== genRef.current) return;
        if (!surface) {
          lastCommittedKeyRef.current = null;
          setState(IDLE_FALLBACK_STATE);
          return;
        }
        const extracted = extractAdaptiveCoverPalette(surface, {
          baseThemeId,
          surfaceMode: effectiveSurfaceMode,
        });
        if (effectGen !== genRef.current) return;
        if (!extracted) {
          lastCommittedKeyRef.current = null;
          setState(IDLE_FALLBACK_STATE);
          return;
        }
        const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const elapsedMs = Math.round(Math.max(0, endMs - startMs) * 10) / 10;
        cache.set(cacheKey, extracted);
        commitPalette(extracted, elapsedMs);
      });
    };

    // Debounce track-to-track transitions when already displaying an adaptive cover; apply
    // immediately (0 ms) on initial toggle-on or recovery from fallback so Settings feels instant.
    const shouldDebounce =
      activeStateRef.current.status === 'cover' && activeStateRef.current.palette !== null;

    if (shouldDebounce) {
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        runExtraction();
      }, ADAPTIVE_THEME_SKIP_DEBOUNCE_MS);
    } else {
      runExtraction();
    }

    return cleanupEffect;
  }, [enabled, hasTrack, artworkUrl, trackSourceLabel, baseThemeId, effectiveSurfaceMode]);

  return state;
}
