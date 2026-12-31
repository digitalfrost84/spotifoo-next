import { useEffect, useRef } from 'preact/hooks';
import type { PlayerBridge } from '../bridge/types';
import type { SpectrumFrame } from '../domain/types';

interface SpectrumCanvasProps {
  bridge: PlayerBridge;
  active: boolean;
  accentColor: string;
  /** Peak-cap colour; strong theme text so caps stay visible on light and dark surfaces. */
  peakColor: string;
}

const BAND_COUNT = 28;

/**
 * Low-overhead HiDPI Canvas spectrum analyzer (opt-in via Settings).
 * Automatically stops subscribing when paused, hidden, or disabled
 * (WCAG 2.2.2 Pause, Stop, Hide + prefers-reduced-motion respect).
 */
export function SpectrumCanvas({ bridge, active, accentColor, peakColor }: SpectrumCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const peaksRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const barsRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const sizeRef = useRef<{ cssW: number; cssH: number }>({ cssW: 168, cssH: 42 });
  // Keep palette colors in a ref so adaptive cover transitions update draw colors
  // seamlessly without tearing down and resubscribing the 30fps host FFT stream.
  const colorsRef = useRef({ accentColor, peakColor });
  colorsRef.current = { accentColor, peakColor };

  // Measure canvas CSS dimensions only on resize (never inside 30fps draw, avoiding forced layouts)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const syncSize = () => {
      const cssW = canvas.clientWidth || 168;
      const cssH = canvas.clientHeight || 42;
      sizeRef.current = { cssW, cssH };
    };
    syncSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncSize);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const clearCanvas = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const { cssW, cssH } = sizeRef.current;
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      barsRef.current.fill(0);
      peaksRef.current.fill(0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const draw = (bands: Float32Array) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const { cssW, cssH } = sizeRef.current;
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      const { accentColor: liveAccent, peakColor: livePeak } = colorsRef.current;
      const n = bands.length;
      const gap = 2;
      const barW = Math.max(2, (cssW - gap * (n - 1)) / n);
      const peaks = peaksRef.current;
      const smooth = barsRef.current;

      for (let i = 0; i < n; i++) {
        const raw = bands[i] ?? 0;
        const prev = smooth[i] ?? 0;
        const val = reducedMotion ? raw * 0.65 : prev * 0.52 + raw * 0.48;
        smooth[i] = val < 0.002 ? 0 : val;

        const peak = Math.max(smooth[i]!, (peaks[i] ?? 0) - 0.022);
        peaks[i] = peak < 0.002 ? 0 : peak;

        const x = i * (barW + gap);

        if (smooth[i]! > 0) {
          const h = Math.max(1, Math.round(smooth[i]! * (cssH - 4)));
          const y = cssH - h;
          ctx.fillStyle = liveAccent;
          ctx.globalAlpha = 0.88;
          ctx.fillRect(x, y, barW, h);
        }

        // Classic SpotiFoo peak cap (only while signal/peak is non-zero)
        if (peaks[i]! > 0) {
          const peakY = Math.max(1, Math.round(cssH - peaks[i]! * (cssH - 4)) - 2);
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = livePeak;
          ctx.fillRect(x, peakY, barW, 1.5);
        }
      }
      ctx.restore();
    };

    if (!active) {
      // Clear canvas and decay buffers completely: zero bars/peaks when off or paused
      clearCanvas();
      return;
    }

    let rafId = 0;
    let latest: SpectrumFrame | null = null;
    let unsub: (() => void) | null = null;

    const stopStream = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      latest = null;
      if (unsub) {
        unsub();
        unsub = null;
      }
    };

    const startStream = () => {
      if (unsub || document.hidden) return;
      unsub = bridge.subscribeSpectrum(
        (frame) => {
          latest = frame;
          if (!document.hidden && rafId === 0) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              if (!document.hidden && latest) draw(latest.bands);
            });
          }
        },
        BAND_COUNT,
        reducedMotion ? 8 : 30,
      );
    };

    const onVis = () => {
      if (document.hidden) {
        stopStream();
      } else {
        startStream();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    startStream();

    return () => {
      document.removeEventListener('visibilitychange', onVis);
      stopStream();
    };
  }, [bridge, active]);

  return (
    <div className="sf-spectrum-wrap">
      <canvas
        ref={canvasRef}
        className="sf-spectrum-canvas"
        aria-hidden="true"
      />
    </div>
  );
}
