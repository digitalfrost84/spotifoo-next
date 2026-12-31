/**
 * Epoch-fenced position coordinator between the UI derived view and foobar2000's
 * asynchronous playback System of Record.
 *
 * Prevents the classic Read-Your-Own-Writes snap-back when seeking:
 *   1. Optimistically commits the clamped target synchronously on `beginSeek`.
 *   2. Fences stale pre-seek host ticks (`playback:time`, `playback:stateChanged`,
 *      slow `refreshPlayback` polls) and transient `0` glitches while foobar2000's
 *      output buffer settles (documented in `foo-webview-sdk` `PlaybackSetPositionSuccess`
 *      and `PlaybackSeekedPayload`).
 *   3. Rejects out-of-order RPC responses and stale `playback:seeked` events from
 *      superseded seek epochs.
 *   4. Uses a monotonic clock (`performance.now()`, never wall-clock `Date.now()`)
 *      with a bounded settle deadline so the fence can never get stuck permanently.
 */

const DEFAULT_SEEK_SETTLE_TIMEOUT_MS = 2500;

export function clampPlaybackPosition(position: number, duration: number): number {
  if (!Number.isFinite(position) || position <= 0) return 0;
  if (Number.isFinite(duration) && duration > 0 && position > duration) {
    return duration;
  }
  return position;
}

function isHostPositionConverged(
  hostPos: number,
  targetPos: number,
  originPos: number,
  elapsedMs: number,
  isPlaying: boolean,
): boolean {
  const elapsedSec = isPlaying ? Math.max(0, elapsedMs / 1000) : 0;
  const low = targetPos - 1.5;
  const high = targetPos + elapsedSec + 3.0;
  if (hostPos < low || hostPos > high) {
    return false;
  }
  // When the seek moved meaningfully, reject ticks still closer to the pre-seek origin.
  if (Math.abs(targetPos - originPos) > 0.25) {
    if (Math.abs(hostPos - originPos) + 0.05 < Math.abs(hostPos - targetPos)) {
      return false;
    }
  }
  return true;
}

export interface HostPositionDecision {
  /** Position to expose to the UI. */
  position: number;
  /** True when the host tick was accepted (fence idle, converged, or timed out). */
  accepted: boolean;
}

export class SeekFence {
  private readonly settleTimeoutMs: number;
  private pending = false;
  private currentEpoch = 0;
  private targetPos = 0;
  private originPos = 0;
  private startedAtMs = 0;
  private rpcDone = false;
  private seekedSeen = false;
  private displayedPos = 0;
  private lastHostPos = 0;

  constructor(settleTimeoutMs = DEFAULT_SEEK_SETTLE_TIMEOUT_MS) {
    this.settleTimeoutMs = Math.max(250, settleTimeoutMs);
  }

  get isPending(): boolean {
    return this.pending;
  }

  get position(): number {
    return this.displayedPos;
  }

  /**
   * Synchronously starts a user-initiated seek and returns the monotonic fence
   * epoch plus the clamped target position for immediate Read-Your-Own-Writes UI.
   */
  beginSeek(
    rawTarget: number,
    duration: number,
    nowMs: number,
  ): { epoch: number; position: number } {
    const target = clampPlaybackPosition(rawTarget, duration);
    this.currentEpoch += 1;
    this.pending = true;
    this.originPos = this.lastHostPos;
    this.targetPos = target;
    this.startedAtMs = nowMs;
    this.rpcDone = false;
    this.seekedSeen = false;
    this.displayedPos = target;
    return { epoch: this.currentEpoch, position: target };
  }

  /**
   * Handles completion or failure of an async seek RPC.
   * Returns the resolved display position if the UI should update, or `null` if
   * the RPC belonged to a superseded epoch (fenced out).
   */
  onSeekRpcResult(
    rpcEpoch: number,
    ok: boolean,
    actualPosition: number,
    duration: number,
  ): number | null {
    if (!this.pending || rpcEpoch !== this.currentEpoch) {
      return null;
    }
    if (!ok) {
      // Honest rollback to the System of Record on rejected seek (e.g. non-seekable stream)
      this.pending = false;
      this.rpcDone = false;
      this.seekedSeen = false;
      this.targetPos = this.lastHostPos;
      this.originPos = this.lastHostPos;
      this.displayedPos = this.lastHostPos;
      return this.displayedPos;
    }
    const clamped = clampPlaybackPosition(actualPosition, duration);
    this.rpcDone = true;
    this.targetPos = clamped;
    this.displayedPos = clamped;
    return this.displayedPos;
  }

  /**
   * Handles `playback:seeked` from foobar2000 (either confirming our own seek or
   * reporting an external seek via global hotkey).
   */
  onHostSeeked(rawPos: number, duration: number, nowMs: number): number | null {
    const pos = clampPlaybackPosition(rawPos, duration);
    if (this.pending) {
      const elapsedMs = Math.max(0, nowMs - this.startedAtMs);
      if (elapsedMs >= this.settleTimeoutMs) {
        // Fence expired (e.g. while paused where no playback:time ticks arrive)
        this.pending = false;
        this.rpcDone = false;
        this.seekedSeen = false;
        this.currentEpoch += 1;
      }
    }
    if (this.pending) {
      if (Math.abs(pos - this.targetPos) <= 2.0) {
        if (!this.rpcDone) {
          this.seekedSeen = true;
          this.targetPos = pos;
          this.displayedPos = pos;
        } else if (this.seekedSeen) {
          // Our own seek already finished RPC and received its seeked confirmation;
          // a subsequent nearby playback:seeked (e.g. ±1s hotkey while paused) is external.
          this.currentEpoch += 1;
          this.targetPos = pos;
          this.originPos = this.lastHostPos;
          this.startedAtMs = nowMs;
          this.displayedPos = pos;
        } else {
          this.seekedSeen = true;
        }
        return this.displayedPos;
      }
      if (!this.rpcDone) {
        // Delayed playback:seeked from an earlier superseded seek while newer RPC is in flight
        return null;
      }
      // Our RPC already completed and host jumped elsewhere -> adopt external seek
      this.currentEpoch += 1;
      this.targetPos = pos;
      this.originPos = this.lastHostPos;
      this.startedAtMs = nowMs;
      this.rpcDone = true;
      this.seekedSeen = true;
      this.displayedPos = pos;
      return this.displayedPos;
    }

    // External seek while idle: bump epoch so any stale earlier seek RPC can never match,
    // and fence briefly so trailing stale ticks don't flicker back.
    this.currentEpoch += 1;
    this.pending = true;
    this.targetPos = pos;
    this.originPos = this.lastHostPos;
    this.startedAtMs = nowMs;
    this.rpcDone = true;
    this.seekedSeen = true;
    this.displayedPos = pos;
    return this.displayedPos;
  }

  /**
   * Filters an incoming host position (`playback:time`, `playback:stateChanged`,
   * or `refreshPlayback`) against the active seek fence.
   */
  onHostPosition(
    rawPos: number,
    duration: number,
    isPlaying: boolean,
    nowMs: number,
  ): HostPositionDecision {
    const pos = clampPlaybackPosition(rawPos, duration);
    this.lastHostPos = pos;

    if (!this.pending) {
      this.targetPos = pos;
      this.originPos = pos;
      this.displayedPos = pos;
      return { position: pos, accepted: true };
    }

    const elapsedMs = Math.max(0, nowMs - this.startedAtMs);
    if (elapsedMs >= this.settleTimeoutMs) {
      // Bounded liveness: unconditionally reconcile to System of Record after deadline
      // and bump epoch so a late RPC response from the expired seek can never apply.
      this.currentEpoch += 1;
      this.pending = false;
      this.rpcDone = false;
      this.seekedSeen = false;
      this.targetPos = pos;
      this.originPos = pos;
      this.displayedPos = pos;
      return { position: pos, accepted: true };
    }

    if (
      (this.rpcDone || this.seekedSeen) &&
      isHostPositionConverged(pos, this.targetPos, this.originPos, elapsedMs, isPlaying)
    ) {
      this.pending = false;
      this.rpcDone = false;
      this.seekedSeen = false;
      this.targetPos = pos;
      this.originPos = pos;
      this.displayedPos = pos;
      return { position: pos, accepted: true };
    }

    // Stale pre-seek tick fenced out; keep displayed position pinned to target
    return { position: this.displayedPos, accepted: false };
  }

  /**
   * Drops any active seek fence immediately on track change, stop, or dispose,
   * bumping the monotonic epoch so delayed RPCs from the previous track can never apply.
   */
  reset(rawPos = 0, duration = 0): number {
    const pos = clampPlaybackPosition(rawPos, duration);
    this.currentEpoch += 1;
    this.pending = false;
    this.rpcDone = false;
    this.seekedSeen = false;
    this.targetPos = pos;
    this.originPos = pos;
    this.displayedPos = pos;
    this.lastHostPos = pos;
    return pos;
  }
}
