import { describe, expect, it } from 'vitest';
import {
  createStartupPerfTrackerForTest,
  formatStartupPerfReport,
} from '../src/domain/startupPerf';

describe('startupPerf', () => {
  it('records first-occurrence milestones and phases without later overwrites', () => {
    const tracker = createStartupPerfTrackerForTest();
    tracker.setVersion('v1.0.0');
    tracker.setMode('webview2');
    tracker.recordHtmlHead(12.34);
    tracker.recordHtmlHead(99.9); // ignored
    tracker.markJsBoot(45.67);
    tracker.markAppMount(52.1);
    tracker.recordPhase('uiMeta', 55, 65.2);
    tracker.recordPhase('uiMeta', 500, 900); // ignored (only startup counts)
    tracker.recordPhase('tracksAll', 120, 480.5, {
      total: 27774,
      pages: 10,
      ipcMs: 310.4,
      mapMs: 49.8,
    });
    tracker.markBridgeReady(485);
    tracker.markFirstTracksPaint(170);
    tracker.markAllTracksPaint(27774, 510);
    tracker.setCounts({ playlistCount: 25, totalTracks: 27774 });

    const snap = tracker.getSnapshot();
    expect(snap.htmlHeadMs).toBe(12.3);
    expect(snap.jsBootMs).toBe(45.7);
    expect(snap.phases.uiMeta).toEqual({ startMs: 55, endMs: 65.2, durMs: 10.2 });
    expect(snap.phases.tracksAll?.meta).toEqual({
      total: 27774,
      pages: 10,
      ipcMs: 310.4,
      mapMs: 49.8,
    });

    const report = formatStartupPerfReport(snap);
    expect(report).toContain('SpotiFoo Startup Perf (v1.0.0 · mode=webview2)');
    expect(report).toContain('counts: playlists=25 tracks=27774');
    expect(report).toContain('paint: firstTracks=170 ms allTracks=510 ms bridgeReady=485 ms');
    expect(report).toContain('phase.tracksAll: 360.5 ms [120..480.5] (total=27774, pages=10, ipcMs=310.4, mapMs=49.8)');
  });
});
