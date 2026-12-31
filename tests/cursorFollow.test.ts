import { describe, expect, it } from 'vitest';
import {
  computeCursorFollowScrollTop,
  evaluateCursorFollow,
  type CursorFollowInput,
} from '../src/domain/cursorFollow';

function baseInput(overrides: Partial<CursorFollowInput> = {}): CursorFollowInput {
  return {
    cursorFollowsPlayback: true,
    trackChangeSeq: 1,
    lastConsumedSeq: 0,
    playlistHydrated: true,
    tracksComplete: true,
    isDragging: false,
    activePlaylistId: 0,
    playingPlaylistId: 0,
    playingTrackIndex: 7,
    visiblePos: 7,
    ...overrides,
  };
}

describe('evaluateCursorFollow', () => {
  it('returns noop on cold boot (seq 0) and already-consumed transitions', () => {
    expect(evaluateCursorFollow(baseInput({ trackChangeSeq: 0, lastConsumedSeq: 0 }))).toEqual({
      action: 'noop',
    });
    expect(evaluateCursorFollow(baseInput({ trackChangeSeq: 3, lastConsumedSeq: 3 }))).toEqual({
      action: 'noop',
    });
  });

  it('follows the visible playing track when cursorFollowsPlayback is ON', () => {
    expect(evaluateCursorFollow(baseInput({ trackChangeSeq: 4, lastConsumedSeq: 3, visiblePos: 12 }))).toEqual({
      action: 'follow',
      nextConsumedSeq: 4,
      visiblePos: 12,
    });
  });

  it('consumes without moving cursor when cursorFollowsPlayback is OFF (no retroactive yank on later enable)', () => {
    expect(evaluateCursorFollow(baseInput({ cursorFollowsPlayback: false, trackChangeSeq: 2 }))).toEqual({
      action: 'consume-only',
      nextConsumedSeq: 2,
    });
  });

  it('consumes without yanking when user is browsing a different playlist', () => {
    expect(
      evaluateCursorFollow(baseInput({ activePlaylistId: 1, playingPlaylistId: 0, trackChangeSeq: 2 })),
    ).toEqual({
      action: 'consume-only',
      nextConsumedSeq: 2,
    });
  });

  it('consumes without interrupting an active drag-reorder or missing playing location', () => {
    expect(evaluateCursorFollow(baseInput({ isDragging: true, trackChangeSeq: 2 }))).toEqual({
      action: 'consume-only',
      nextConsumedSeq: 2,
    });
    expect(evaluateCursorFollow(baseInput({ playingTrackIndex: null, visiblePos: undefined }))).toEqual({
      action: 'consume-only',
      nextConsumedSeq: 1,
    });
  });

  it('defers while playlist is unhydrated, viewport is 0px hidden, or still streaming progressive chunks', () => {
    expect(evaluateCursorFollow(baseInput({ playlistHydrated: false }))).toEqual({
      action: 'defer',
    });
    expect(evaluateCursorFollow(baseInput({ viewportReady: false }))).toEqual({
      action: 'defer',
    });
    expect(
      evaluateCursorFollow(baseInput({ cursorFollowsPlayback: false, viewportReady: false, trackChangeSeq: 3 })),
    ).toEqual({
      action: 'consume-only',
      nextConsumedSeq: 3,
    });
    expect(
      evaluateCursorFollow(baseInput({ tracksComplete: false, visiblePos: undefined })),
    ).toEqual({
      action: 'defer',
    });
  });

  it('expands a collapsed album group before following when track is hidden only by collapse', () => {
    expect(
      evaluateCursorFollow(
        baseInput({
          tracksComplete: true,
          visiblePos: undefined,
          collapsedGroupKey: 'g:4:alb:electric wizard|||dopethrone|||1',
          trackChangeSeq: 5,
        }),
      ),
    ).toEqual({
      action: 'expand-and-defer',
      groupKey: 'g:4:alb:electric wizard|||dopethrone|||1',
    });
  });

  it('consumes without clearing active search filter when playlist is complete and track is hidden', () => {
    expect(
      evaluateCursorFollow(
        baseInput({
          tracksComplete: true,
          visiblePos: undefined,
          collapsedGroupKey: null,
          trackChangeSeq: 5,
        }),
      ),
    ).toEqual({
      action: 'consume-only',
      nextConsumedSeq: 5,
    });
  });
});

describe('computeCursorFollowScrollTop', () => {
  it('returns null (0 px jump) when playing row is already completely visible', () => {
    expect(computeCursorFollowScrollTop(200, 34, 100, 600, 10_000)).toBeNull();
    expect(computeCursorFollowScrollTop(100, 34, 100, 600, 10_000)).toBeNull();
    expect(computeCursorFollowScrollTop(666, 34, 100, 600, 10_000)).toBeNull();
  });

  it('uses minimal EnsureVisible scroll for rows immediately below or above the viewport', () => {
    // Row directly below viewport [100, 700]: [700, 734] -> scrolls by just 34 px to 134
    expect(computeCursorFollowScrollTop(700, 34, 100, 600, 10_000)).toBe(134);
    // Row directly above viewport [100, 700]: [66, 100] -> scrolls up by just 34 px to 66
    expect(computeCursorFollowScrollTop(66, 34, 100, 600, 10_000)).toBe(66);
  });

  it('centers comfortably at 35% from top for far shuffle jumps and clamps within [0, maxScroll]', () => {
    // Far jump to y=5000 from scrollTop=0 with viewportH=600 -> 5000 - 210 = 4790
    expect(computeCursorFollowScrollTop(5000, 34, 0, 600, 10_000)).toBe(4790);
    // Near end of list -> clamped to maxScroll (10000 - 600 = 9400)
    expect(computeCursorFollowScrollTop(9900, 34, 0, 600, 10_000)).toBe(9400);
    // Far jump upward near top -> clamped to 0
    expect(computeCursorFollowScrollTop(40, 34, 5000, 600, 10_000)).toBe(0);
  });
});
