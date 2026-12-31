/**
 * Lightweight, zero-dependency startup performance telemetry.
 *
 * Captures monotonic `performance.now()` milestones across HTML boot, JS load,
 * host IPC phases (separating IPC wait from JS mapping CPU time), and first
 * painted frames so startup optimizations can be guided by real measurements.
 */

export type StartupPhaseName =
  | 'uiMeta'
  | 'playback'
  | 'l2Optimistic'
  | 'activeIdx'
  | 'l2Probe'
  | 'playlists'
  | 'queue'
  | 'tracksCount'
  | 'tracksFirstPage'
  | 'tracksAll'
  | 'bridgeInit';

export interface StartupPhaseSpan {
  readonly startMs: number;
  readonly endMs: number;
  readonly durMs: number;
  readonly meta?: Readonly<Record<string, number | string>>;
}

export interface StartupPerfSnapshot {
  readonly version: string;
  readonly mode: string;
  readonly htmlHeadMs: number | null;
  readonly jsBootMs: number | null;
  readonly appMountMs: number | null;
  readonly bridgeReadyMs: number | null;
  readonly firstTracksPaintMs: number | null;
  readonly allTracksPaintMs: number | null;
  readonly firstArtworkMs: number | null;
  readonly domInteractiveMs: number | null;
  readonly domContentLoadedMs: number | null;
  readonly totalTracks: number | null;
  readonly playlistCount: number | null;
  readonly phases: Readonly<Partial<Record<StartupPhaseName, StartupPhaseSpan>>>;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function safeMark(name: string): void {
  try {
    if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
      performance.mark(`spotifoo:${name}`);
    }
  } catch {
    // Ignore environments without User Timing support
  }
}

function readNavigationTiming(): { domInteractiveMs: number | null; domContentLoadedMs: number | null } {
  try {
    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const entries = performance.getEntriesByType('navigation');
      const nav = entries[0] as
        | { domInteractive?: number; domContentLoadedEventEnd?: number }
        | undefined;
      if (nav) {
        return {
          domInteractiveMs:
            typeof nav.domInteractive === 'number' && nav.domInteractive > 0
              ? round1(nav.domInteractive)
              : null,
          domContentLoadedMs:
            typeof nav.domContentLoadedEventEnd === 'number' && nav.domContentLoadedEventEnd > 0
              ? round1(nav.domContentLoadedEventEnd)
              : null,
        };
      }
    }
  } catch {
    // Ignore restricted environments
  }
  return { domInteractiveMs: null, domContentLoadedMs: null };
}

class StartupPerfTracker {
  private version = 'unknown';
  private mode = 'unknown';
  private htmlHeadMs: number | null = null;
  private jsBootMs: number | null = null;
  private appMountMs: number | null = null;
  private bridgeReadyMs: number | null = null;
  private firstTracksPaintMs: number | null = null;
  private allTracksPaintMs: number | null = null;
  private firstArtworkMs: number | null = null;
  private totalTracks: number | null = null;
  private playlistCount: number | null = null;
  private phases: Partial<Record<StartupPhaseName, StartupPhaseSpan>> = {};

  setVersion(version: string): void {
    if (version) this.version = version;
  }

  setMode(mode: string): void {
    if (mode) this.mode = mode;
  }

  recordHtmlHead(ms: number | null | undefined): void {
    if (this.htmlHeadMs === null && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
      this.htmlHeadMs = round1(ms);
    }
  }

  markJsBoot(atMs = nowMs()): void {
    if (this.jsBootMs === null) {
      this.jsBootMs = round1(atMs);
      safeMark('js_boot');
    }
  }

  markAppMount(atMs = nowMs()): void {
    if (this.appMountMs === null) {
      this.appMountMs = round1(atMs);
      safeMark('app_mount');
    }
  }

  markBridgeReady(atMs = nowMs()): void {
    if (this.bridgeReadyMs === null) {
      this.bridgeReadyMs = round1(atMs);
      safeMark('bridge_ready');
    }
  }

  markFirstTracksPaint(atMs = nowMs()): void {
    if (this.firstTracksPaintMs === null) {
      this.firstTracksPaintMs = round1(atMs);
      safeMark('first_tracks_paint');
    }
  }

  markAllTracksPaint(totalTracks: number, atMs = nowMs()): void {
    if (this.allTracksPaintMs === null) {
      this.allTracksPaintMs = round1(atMs);
      if (this.totalTracks === null || totalTracks > this.totalTracks) {
        this.totalTracks = totalTracks;
      }
      safeMark('all_tracks_paint');
    }
  }

  markFirstArtwork(atMs = nowMs()): void {
    if (this.firstArtworkMs === null) {
      this.firstArtworkMs = round1(atMs);
      safeMark('first_artwork');
    }
  }

  setCounts(counts: { totalTracks?: number; playlistCount?: number }): void {
    if (typeof counts.totalTracks === 'number' && Number.isFinite(counts.totalTracks)) {
      this.totalTracks = counts.totalTracks;
    }
    if (typeof counts.playlistCount === 'number' && Number.isFinite(counts.playlistCount)) {
      this.playlistCount = counts.playlistCount;
    }
  }

  /**
   * Records a startup phase span once (first startup occurrence only so
   * subsequent playlist switches never overwrite startup baseline numbers).
   */
  recordPhase(
    name: StartupPhaseName,
    startMs: number,
    endMs = nowMs(),
    meta?: Readonly<Record<string, number | string>>,
  ): void {
    if (this.phases[name]) return;
    const cleanMeta = meta
      ? Object.fromEntries(
          Object.entries(meta).map(([k, v]) => [k, typeof v === 'number' ? round1(v) : v]),
        )
      : undefined;
    this.phases[name] = {
      startMs: round1(startMs),
      endMs: round1(endMs),
      durMs: round1(Math.max(0, endMs - startMs)),
      ...(cleanMeta ? { meta: cleanMeta } : {}),
    };
    safeMark(`phase_${name}_end`);
  }

  getSnapshot(): StartupPerfSnapshot {
    const nav = readNavigationTiming();
    return {
      version: this.version,
      mode: this.mode,
      htmlHeadMs: this.htmlHeadMs,
      jsBootMs: this.jsBootMs,
      appMountMs: this.appMountMs,
      bridgeReadyMs: this.bridgeReadyMs,
      firstTracksPaintMs: this.firstTracksPaintMs,
      allTracksPaintMs: this.allTracksPaintMs,
      firstArtworkMs: this.firstArtworkMs,
      domInteractiveMs: nav.domInteractiveMs,
      domContentLoadedMs: nav.domContentLoadedMs,
      totalTracks: this.totalTracks,
      playlistCount: this.playlistCount,
      phases: { ...this.phases },
    };
  }
}

export const startupPerf = new StartupPerfTracker();

const PHASE_ORDER: readonly StartupPhaseName[] = [
  'uiMeta',
  'playback',
  'l2Optimistic',
  'activeIdx',
  'l2Probe',
  'playlists',
  'queue',
  'tracksCount',
  'tracksFirstPage',
  'tracksAll',
  'bridgeInit',
];

function fmtMs(val: number | null): string {
  return val === null ? '—' : `${Math.round(val)} ms`;
}

export function formatStartupPerfReport(snap: StartupPerfSnapshot): string {
  const lines: string[] = [
    `SpotiFoo Startup Perf (${snap.version} · mode=${snap.mode})`,
    `counts: playlists=${snap.playlistCount ?? '—'} tracks=${snap.totalTracks ?? '—'}`,
    `boot: htmlHead=${fmtMs(snap.htmlHeadMs)} jsBoot=${fmtMs(snap.jsBootMs)} appMount=${fmtMs(snap.appMountMs)} domInteractive=${fmtMs(snap.domInteractiveMs)} dcl=${fmtMs(snap.domContentLoadedMs)}`,
    `paint: firstTracks=${fmtMs(snap.firstTracksPaintMs)} allTracks=${fmtMs(snap.allTracksPaintMs)} bridgeReady=${fmtMs(snap.bridgeReadyMs)} firstArt=${fmtMs(snap.firstArtworkMs)}`,
  ];

  for (const name of PHASE_ORDER) {
    const span = snap.phases[name];
    if (!span) continue;
    const metaStr = span.meta
      ? ` (${Object.entries(span.meta)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ')})`
      : '';
    lines.push(`phase.${name}: ${span.durMs} ms [${span.startMs}..${span.endMs}]${metaStr}`);
  }

  return lines.join('\n');
}

export function createStartupPerfTrackerForTest(): StartupPerfTracker {
  return new StartupPerfTracker();
}
