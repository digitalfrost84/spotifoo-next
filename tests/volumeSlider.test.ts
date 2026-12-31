import { describe, expect, it } from 'vitest';
import {
  VOLUME_FINE_FACTOR,
  VolumeFence,
  beginVolumeDrag,
  clampVolume,
  computeVolumeTrackMetrics,
  extractWheelDelta,
  setVolumeDragFineMode,
  stepVolumeWheel,
  updateVolumeDrag,
  volumeThumbCenterX,
} from '../src/domain/volumeSlider';

describe('volumeSlider pointer drag geometry & precision', () => {
  it('grabs the thumb off-center without jumping on pointerdown', () => {
    // 164px slider at left=100, 14px thumb -> travel=150px (1.5px per 1%)
    // Thumb center at 21% is 100 + 7 + 0.21 * 150 = 138.5px
    const metrics = computeVolumeTrackMetrics(100, 164, 14, false);
    const center = volumeThumbCenterX(metrics, 21);
    expect(center).toBeCloseTo(138.5, 4);

    // Click 5px to the right of thumb center (still on the thumb)
    const drag = beginVolumeDrag({
      clientX: center + 5,
      rectLeft: 100,
      rectWidth: 164,
      thumbWidth: 14,
      currentVolume: 21,
      currentMuted: false,
      shiftKey: false,
    });

    expect(drag.jumpedOnDown).toBe(false);
    expect(drag.currentValue).toBe(21);
    expect(drag.originVolume).toBe(21);

    // Nudging 1.5px left moves cleanly from 21% -> 20%
    const moved = updateVolumeDrag(drag, drag.anchorX - 1.5, false);
    expect(moved.currentValue).toBe(20);
  });

  it('jumps accurately when clicking on the track outside the thumb', () => {
    // Travel = 150px starting at 107 -> 50% is at 182px
    const drag = beginVolumeDrag({
      clientX: 182,
      rectLeft: 100,
      rectWidth: 164,
      thumbWidth: 14,
      currentVolume: 21,
      currentMuted: false,
      shiftKey: false,
    });

    expect(drag.jumpedOnDown).toBe(true);
    expect(drag.currentValue).toBe(50);
    expect(drag.originVolume).toBe(21);
  });

  it('applies 4x fine precision when Shift is held and toggles mid-drag without jumping', () => {
    // Travel = 150px -> normal = 1.5px per 1%, fine (0.25x) = 6.0px per 1%
    const drag = beginVolumeDrag({
      clientX: 138.5,
      rectLeft: 100,
      rectWidth: 164,
      thumbWidth: 14,
      currentVolume: 21,
      currentMuted: false,
      shiftKey: false,
    });

    // Move +6px normally -> +4% -> 25%
    const normalMoved = updateVolumeDrag(drag, 144.5, false);
    expect(normalMoved.currentValue).toBe(25);

    // Engage Shift mid-drag at 144.5 -> value stays exactly 25% (zero jump)
    const fineRebased = setVolumeDragFineMode(normalMoved, true);
    expect(fineRebased.fineMode).toBe(true);
    expect(fineRebased.currentValue).toBe(25);

    // Move +6px in fine mode -> only +1% (25% -> 26%)
    const fineMoved = updateVolumeDrag(fineRebased, 150.5, true);
    expect(fineMoved.currentValue).toBe(26);
    expect(fineMoved.currentFloat).toBeCloseTo(25 + (6 / 150) * 100 * VOLUME_FINE_FACTOR, 5);

    // Release Shift mid-drag -> value stays 26% (zero jump)
    const releasedShift = updateVolumeDrag(fineMoved, 150.5, false);
    expect(releasedShift.fineMode).toBe(false);
    expect(releasedShift.currentValue).toBe(26);
  });

  it('prevents dead travel buildup at 0% and 100% boundaries in fine mode', () => {
    const drag = beginVolumeDrag({
      clientX: 107,
      rectLeft: 100,
      rectWidth: 164,
      thumbWidth: 14,
      currentVolume: 0,
      currentMuted: false,
      shiftKey: true,
    });

    // Drag far left past 0%
    const farLeft = updateVolumeDrag(drag, -200, true);
    expect(farLeft.currentValue).toBe(0);

    // Reversing +6px right immediately steps to 1% without having to return to x=107
    const backRight = updateVolumeDrag(farLeft, -194, true);
    expect(backRight.currentValue).toBe(1);
  });

  it('supports RTL direction accurately', () => {
    // RTL: left=100, width=164, thumb=14 -> 0% at x=257, 100% at x=107
    const drag = beginVolumeDrag({
      clientX: 257,
      rectLeft: 100,
      rectWidth: 164,
      thumbWidth: 14,
      isRtl: true,
      currentVolume: 0,
      currentMuted: false,
      shiftKey: false,
    });
    expect(drag.jumpedOnDown).toBe(false);
    expect(drag.currentValue).toBe(0);

    // Moving left increases volume in RTL (-30px / 150px * 100 = +20%)
    const movedLeft = updateVolumeDrag(drag, 227, false);
    expect(movedLeft.currentValue).toBe(20);
  });

  it('treats muted state as effective 0% thumb start while preserving originVolume for Escape', () => {
    const drag = beginVolumeDrag({
      clientX: 107, // at 0% thumb
      rectLeft: 100,
      rectWidth: 164,
      thumbWidth: 14,
      currentVolume: 42,
      currentMuted: true,
      shiftKey: false,
    });
    expect(drag.jumpedOnDown).toBe(false);
    expect(drag.currentValue).toBe(0);
    expect(drag.originVolume).toBe(42);
    expect(drag.originMuted).toBe(true);
  });
});

describe('volume wheel stepping & cross-platform delta extraction', () => {
  it('extracts deltaY normally and falls back to deltaX for Windows Shift+Wheel', () => {
    expect(extractWheelDelta(-100, 0)).toBe(-100);
    expect(extractWheelDelta(100, 0)).toBe(100);
    expect(extractWheelDelta(0, -100)).toBe(-100);
    expect(extractWheelDelta(0, 100)).toBe(100);
    expect(extractWheelDelta(0, 0)).toBe(0);
  });

  it('aligns coarse wheel ticks to 5% grid while staying strictly monotonic', () => {
    expect(stepVolumeWheel(21, -1, false)).toBe(20);
    expect(stepVolumeWheel(21, 1, false)).toBe(25);
    expect(stepVolumeWheel(24, -1, false)).toBe(20);
    expect(stepVolumeWheel(24, 1, false)).toBe(25);
    expect(stepVolumeWheel(20, -1, false)).toBe(15);
    expect(stepVolumeWheel(20, 1, false)).toBe(25);
    expect(stepVolumeWheel(0, -1, false)).toBe(0);
    expect(stepVolumeWheel(0, 1, false)).toBe(5);
    expect(stepVolumeWheel(100, 1, false)).toBe(100);
    expect(stepVolumeWheel(100, -1, false)).toBe(95);

    for (let v = 0; v <= 100; v++) {
      const up = stepVolumeWheel(v, 1, false);
      const down = stepVolumeWheel(v, -1, false);
      expect(up % 5).toBe(0);
      expect(down % 5).toBe(0);
      if (v < 100) expect(up).toBeGreaterThan(v);
      if (v > 0) expect(down).toBeLessThan(v);
    }
  });

  it('steps strictly by +-1% in fine Shift+Wheel mode', () => {
    expect(stepVolumeWheel(21, -1, true)).toBe(20);
    expect(stepVolumeWheel(21, 1, true)).toBe(22);
    expect(stepVolumeWheel(0, -1, true)).toBe(0);
    expect(stepVolumeWheel(100, 1, true)).toBe(100);
    expect(clampVolume(Number.NaN)).toBe(0);
  });
});

describe('VolumeFence optimistic IPC echo suppression', () => {
  it('suppresses stale mid-drag echoes and converges once host reports the target', () => {
    const fence = new VolumeFence(350);
    fence.reset(25, false);

    // User drags 25 -> 22 -> 20
    expect(fence.beginSet(22, 1000)).toEqual({ volume: 22, isMuted: false });
    expect(fence.beginSet(20, 1016)).toEqual({ volume: 20, isMuted: false });

    // Stale echo for 22 arrives while 20 is in flight -> suppressed
    expect(fence.onHostVolume(22, false, 1030)).toEqual({
      volume: 20,
      isMuted: false,
      accepted: false,
    });

    // RPC finishes -> short settle window begins
    expect(fence.onRpcFinished(true, 1040, false)).toBeNull();

    // Another late stale echo for 22 inside settle window -> still suppressed
    expect(fence.onHostVolume(22, false, 1100)).toEqual({
      volume: 20,
      isMuted: false,
      accepted: false,
    });

    // Target 20 arrives -> accepted and fence clears
    expect(fence.onHostVolume(20, false, 1120)).toEqual({
      volume: 20,
      isMuted: false,
      accepted: true,
    });
    expect(fence.isPending).toBe(false);

    // Subsequent external volume change (e.g. global hotkey) applies immediately
    expect(fence.onHostVolume(35, false, 1150)).toEqual({
      volume: 35,
      isMuted: false,
      accepted: true,
    });
  });

  it('rolls back honestly on failed RPC and enforces bounded settle timeout', () => {
    const fence = new VolumeFence(350);
    fence.reset(40, false);

    fence.beginSet(20, 1000);
    expect(fence.onRpcFinished(false, 1020, false)).toEqual({ volume: 40, isMuted: false });
    expect(fence.isPending).toBe(false);

    // Settle timeout bounded liveness: external jump after 350ms is accepted
    fence.beginSet(25, 2000);
    fence.onRpcFinished(true, 2010, false);
    expect(fence.onHostVolume(70, false, 2360)).toEqual({
      volume: 70,
      isMuted: false,
      accepted: true,
    });
    expect(fence.isPending).toBe(false);
  });
});
