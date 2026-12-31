/**
 * Precision volume-slider interaction & optimistic IPC fence domain logic.
 *
 * Pure, framework- and SDK-free module covering:
 *   1. Exact track/thumb geometry (`computeVolumeTrackMetrics`) so clicking the
 *      thumb never teleports the volume on pointerdown, while clicking the track
 *      jumps accurately to the clicked percentage (LTR & RTL).
 *   2. Seamless relative dragging with a 4x fine-precision quasimode (`Shift`)
 *      that can be engaged or released mid-drag with zero value jump.
 *   3. Cross-platform scroll-wheel stepping: fixes Windows Chromium's `Shift+Wheel`
 *      axis swap (`deltaX` when `deltaY === 0`), aligns coarse `±5%` ticks cleanly
 *      to multiples of 5 (e.g. `21% -> 20% / 25%`), and steps strictly `±1%` with `Shift`.
 *   4. Monotonic `VolumeFence` to suppress stale in-flight `playback:volumeChanged`
 *      echoes during rapid slider drags while preserving bounded liveness for external
 *      volume changes (global hotkeys, tray slider, foobar2000 UI).
 */

export const VOLUME_MIN = 0;
export const VOLUME_MAX = 100;

/** Pointer sensitivity multiplier when holding Shift (4x finer control). */
export const VOLUME_FINE_FACTOR = 0.25;

/** Coarse wheel grid size (normal scroll aligns to multiples of 5%). */
export const VOLUME_WHEEL_COARSE_STEP = 5;

/** Fine wheel step when holding Shift. */
export const VOLUME_WHEEL_FINE_STEP = 1;

/** Minimum half-width in CSS pixels for grabbing the thumb without jumping. */
const THUMB_HIT_MIN_HALF_PX = 10;
const THUMB_HIT_GRACE_PX = 2;

const DEFAULT_SETTLE_TIMEOUT_MS = 350;
const IN_FLIGHT_HARD_TIMEOUT_MS = 1500;

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return VOLUME_MIN;
  const rounded = Math.round(value);
  if (rounded <= VOLUME_MIN) return VOLUME_MIN;
  if (rounded >= VOLUME_MAX) return VOLUME_MAX;
  return rounded;
}

export function clampVolumeFloat(value: number): number {
  if (!Number.isFinite(value)) return VOLUME_MIN;
  if (value <= VOLUME_MIN) return VOLUME_MIN;
  if (value >= VOLUME_MAX) return VOLUME_MAX;
  return value;
}

export interface VolumeTrackMetrics {
  rectLeft: number;
  rectWidth: number;
  effectiveThumb: number;
  travelPx: number;
  isRtl: boolean;
}

export function computeVolumeTrackMetrics(
  rectLeft: number,
  rectWidth: number,
  thumbWidth: number,
  isRtl = false,
): VolumeTrackMetrics {
  const safeWidth = Number.isFinite(rectWidth) && rectWidth > 0 ? rectWidth : 1;
  const safeThumb = Number.isFinite(thumbWidth) && thumbWidth > 0 ? thumbWidth : 0;
  const effectiveThumb = Math.min(safeThumb, safeWidth * 0.5);
  const travelPx = Math.max(1, safeWidth - effectiveThumb);
  return {
    rectLeft: Number.isFinite(rectLeft) ? rectLeft : 0,
    rectWidth: safeWidth,
    effectiveThumb,
    travelPx,
    isRtl: Boolean(isRtl),
  };
}

export function volumeThumbCenterX(metrics: VolumeTrackMetrics, volume: number): number {
  const ratio = clampVolumeFloat(volume) / VOLUME_MAX;
  const halfThumb = metrics.effectiveThumb / 2;
  if (metrics.isRtl) {
    return metrics.rectLeft + metrics.rectWidth - halfThumb - ratio * metrics.travelPx;
  }
  return metrics.rectLeft + halfThumb + ratio * metrics.travelPx;
}

export function volumeValueAtClientX(metrics: VolumeTrackMetrics, clientX: number): number {
  const halfThumb = metrics.effectiveThumb / 2;
  const offsetPx = metrics.isRtl
    ? metrics.rectLeft + metrics.rectWidth - halfThumb - clientX
    : clientX - (metrics.rectLeft + halfThumb);
  return clampVolumeFloat((offsetPx / metrics.travelPx) * VOLUME_MAX);
}

export interface BeginVolumeDragParams {
  clientX: number;
  rectLeft: number;
  rectWidth: number;
  thumbWidth: number;
  isRtl?: boolean;
  currentVolume: number;
  currentMuted: boolean;
  shiftKey: boolean;
}

export interface VolumeDragState {
  /** Pre-drag volume stored for Escape cancellation. */
  originVolume: number;
  /** Pre-drag mute flag stored for Escape cancellation. */
  originMuted: boolean;
  metrics: VolumeTrackMetrics;
  anchorX: number;
  anchorValue: number;
  lastClientX: number;
  fineMode: boolean;
  currentFloat: number;
  currentValue: number;
  /** True when the initial pointerdown clicked the track outside the thumb. */
  jumpedOnDown: boolean;
}

export function beginVolumeDrag(params: BeginVolumeDragParams): VolumeDragState {
  const metrics = computeVolumeTrackMetrics(
    params.rectLeft,
    params.rectWidth,
    params.thumbWidth,
    params.isRtl ?? false,
  );
  const originVolume = clampVolume(params.currentVolume);
  const originMuted = Boolean(params.currentMuted);
  const effectiveCurrent = originMuted ? 0 : originVolume;

  const thumbCenter = volumeThumbCenterX(metrics, effectiveCurrent);
  const thumbHitHalf = Math.max(
    metrics.effectiveThumb / 2 + THUMB_HIT_GRACE_PX,
    THUMB_HIT_MIN_HALF_PX,
  );
  const grabbedThumb = Math.abs(params.clientX - thumbCenter) <= thumbHitHalf;

  const startFloat = grabbedThumb
    ? effectiveCurrent
    : Math.round(volumeValueAtClientX(metrics, params.clientX));

  return {
    originVolume,
    originMuted,
    metrics,
    anchorX: params.clientX,
    anchorValue: startFloat,
    lastClientX: params.clientX,
    fineMode: Boolean(params.shiftKey),
    currentFloat: startFloat,
    currentValue: clampVolume(startFloat),
    jumpedOnDown: !grabbedThumb,
  };
}

export function setVolumeDragFineMode(state: VolumeDragState, shiftKey: boolean): VolumeDragState {
  const nextFine = Boolean(shiftKey);
  if (nextFine === state.fineMode) return state;
  return {
    ...state,
    anchorX: state.lastClientX,
    anchorValue: state.currentFloat,
    fineMode: nextFine,
  };
}

export function updateVolumeDrag(
  state: VolumeDragState,
  clientX: number,
  shiftKey: boolean,
): VolumeDragState {
  const base = shiftKey !== state.fineMode ? setVolumeDragFineMode(state, shiftKey) : state;
  const dir = base.metrics.isRtl ? -1 : 1;
  const deltaPx = (clientX - base.anchorX) * dir;
  const scale = base.fineMode ? VOLUME_FINE_FACTOR : 1;
  const rawFloat = base.anchorValue + (deltaPx / base.metrics.travelPx) * VOLUME_MAX * scale;
  const clampedFloat = clampVolumeFloat(rawFloat);

  // In fine mode, prevent dead travel buildup past 0% or 100% so reversing responds immediately.
  const hitFineBoundary = base.fineMode && (rawFloat < VOLUME_MIN || rawFloat > VOLUME_MAX);

  return {
    ...base,
    anchorX: hitFineBoundary ? clientX : base.anchorX,
    anchorValue: hitFineBoundary ? clampedFloat : base.anchorValue,
    lastClientX: clientX,
    currentFloat: clampedFloat,
    currentValue: clampVolume(clampedFloat),
  };
}

/**
 * Extracts the directional wheel delta across OS/browser quirks.
 * On Windows Chromium/WebView2, holding Shift while turning a vertical mouse wheel
 * moves the delta into `deltaX` with `deltaY === 0`.
 */
export function extractWheelDelta(deltaY: number, deltaX: number): number {
  if (Number.isFinite(deltaY) && deltaY !== 0) return deltaY;
  if (Number.isFinite(deltaX) && deltaX !== 0) return deltaX;
  return 0;
}

/**
 * Computes the next volume percentage for one scroll-wheel tick.
 * - Normal wheel: snaps to the next multiple of 5% in the scroll direction
 *   (e.g. `21%` down -> `20%`, up -> `25%`; `20%` down -> `15%`, up -> `25%`).
 * - Shift+Wheel (`fine = true`): strict `±1%` precision step.
 */
export function stepVolumeWheel(
  currentVolume: number,
  direction: 1 | -1,
  fine: boolean,
): number {
  const cur = clampVolume(currentVolume);
  if (fine) {
    return clampVolume(cur + direction * VOLUME_WHEEL_FINE_STEP);
  }
  const step = VOLUME_WHEEL_COARSE_STEP;
  if (direction > 0) {
    return Math.min(VOLUME_MAX, (Math.floor(cur / step) + 1) * step);
  }
  return Math.max(VOLUME_MIN, (Math.ceil(cur / step) - 1) * step);
}

export interface VolumeReading {
  volume: number;
  isMuted: boolean;
}

export interface HostVolumeDecision extends VolumeReading {
  accepted: boolean;
}

/**
 * Monotonic optimistic fence for volume writes over asynchronous WebView2 IPC.
 * Prevents stale `playback:volumeChanged` events from earlier drag frames from
 * yanking the slider thumb backwards while keeping external host changes responsive.
 */
export class VolumeFence {
  private readonly settleTimeoutMs: number;
  private pending = false;
  private inFlight = false;
  private targetVolume = 100;
  private targetMuted = false;
  private startedAtMs = 0;
  private lastHostVolume = 100;
  private lastHostMuted = false;

  constructor(settleTimeoutMs = DEFAULT_SETTLE_TIMEOUT_MS) {
    this.settleTimeoutMs = Math.max(100, settleTimeoutMs);
  }

  get isPending(): boolean {
    return this.pending;
  }

  beginSet(rawVolume: number, nowMs: number): VolumeReading {
    const target = clampVolume(rawVolume);
    const muted = target === 0;
    this.pending = true;
    this.inFlight = true;
    this.targetVolume = target;
    this.targetMuted = muted;
    this.startedAtMs = nowMs;
    return { volume: target, isMuted: muted };
  }

  onRpcFinished(
    ok: boolean,
    nowMs: number,
    stillHasQueuedWrite: boolean,
  ): VolumeReading | null {
    if (!this.pending) return null;
    if (stillHasQueuedWrite) {
      this.inFlight = true;
      this.startedAtMs = nowMs;
      return null;
    }
    if (!ok) {
      this.pending = false;
      this.inFlight = false;
      this.targetVolume = this.lastHostVolume;
      this.targetMuted = this.lastHostMuted;
      return { volume: this.lastHostVolume, isMuted: this.lastHostMuted };
    }
    this.inFlight = false;
    this.startedAtMs = nowMs;
    return null;
  }

  onHostVolume(rawVolume: number, isMuted: boolean, nowMs: number): HostVolumeDecision {
    const hostVol = clampVolume(rawVolume);
    const hostMuted = Boolean(isMuted);
    this.lastHostVolume = hostVol;
    this.lastHostMuted = hostMuted;

    if (!this.pending) {
      this.targetVolume = hostVol;
      this.targetMuted = hostMuted;
      return { volume: hostVol, isMuted: hostMuted, accepted: true };
    }

    if (hostVol === this.targetVolume && hostMuted === this.targetMuted) {
      if (!this.inFlight) {
        this.pending = false;
      }
      return { volume: hostVol, isMuted: hostMuted, accepted: true };
    }

    const limitMs = this.inFlight ? IN_FLIGHT_HARD_TIMEOUT_MS : this.settleTimeoutMs;
    if (Math.max(0, nowMs - this.startedAtMs) >= limitMs) {
      this.pending = false;
      this.inFlight = false;
      this.targetVolume = hostVol;
      this.targetMuted = hostMuted;
      return { volume: hostVol, isMuted: hostMuted, accepted: true };
    }

    return { volume: this.targetVolume, isMuted: this.targetMuted, accepted: false };
  }

  clear(): void {
    this.pending = false;
    this.inFlight = false;
  }

  reset(rawVolume: number, isMuted: boolean): VolumeReading {
    const vol = clampVolume(rawVolume);
    const muted = Boolean(isMuted);
    this.pending = false;
    this.inFlight = false;
    this.targetVolume = vol;
    this.targetMuted = muted;
    this.lastHostVolume = vol;
    this.lastHostMuted = muted;
    return { volume: vol, isMuted: muted };
  }
}
