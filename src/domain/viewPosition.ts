import type { DisplayRow, LayoutMetrics } from './types';
import { rowHeightFor, type VirtualIndex } from './virtualList';

/**
 * Temporary, reversible view projections over a playlist.
 * - `filter`: live search query filtering (transient: resets on playlist switch).
 * - `sort`: column-header tri-state sort (persistent: survives playlist switch).
 */
export type ViewOverlayKind = 'filter' | 'sort';

const TRANSIENT_OVERLAYS: ReadonlySet<ViewOverlayKind> = new Set(['filter']);

/**
 * Semantic + pixel viewport anchor inside a playlist's display rows.
 *
 * Captures both exact pixel `scrollTop` (for zero-drift restoration when layout
 * is unchanged) and semantic row identity (`trackId`, `playlistIndex`, `groupKey`,
 * `groupSig`, `firstTrackPath`, `offsetRatio`) so returning from search/sort or
 * toggling grouping/zoom/collapse keeps the exact same track/album in view.
 */
export interface ViewportAnchor {
  /** Exact scrollTop in px at capture time (>= 0). */
  readonly scrollTop: number;
  readonly rowKind: 'track' | 'group' | null;
  /** Stable track identifier (`track.id`) when anchored to a track row. */
  readonly trackId: string | null;
  /** Original 0-based playlistIndex (tie-breaker for duplicate track IDs). */
  readonly playlistIndex: number | null;
  /** Exact group key (`g:<run>:<sig>`) of the row or enclosing album group. */
  readonly groupKey: string | null;
  /** Run-index-independent group signature (`<sig>`) that survives index shifts. */
  readonly groupSig: string | null;
  /** First track path of an anchored album group header (survives grouping OFF). */
  readonly firstTrackPath: string | null;
  /** Fractional offset [0, 1) inside the anchored row (preserves sub-row offset across zoom). */
  readonly offsetRatio: number;
  /** Exact pixel offset inside the anchored row at capture time. */
  readonly offsetPx: number;
  /**
   * Visual distance from the top of the viewport to the top of the anchored row
   * (`rowTop - scrollTop >= 0`) when anchored inside the viewport (Locus of Attention:
   * visible focused row or viewport focal point). Zero for top-edge/clipped rows.
   */
  readonly viewportOffsetPx: number;
  /** Row height in px at capture time. */
  readonly capturedRowHeightPx: number;
}

export interface CaptureAnchorOptions {
  /** Visible viewport height in px (enables Locus-of-Attention anchoring). */
  readonly viewportHeight?: number;
  /** Display-row index of the currently focused/selected row, if any. */
  readonly focusedDisplayIndex?: number | null;
}

export interface OverlayEntry {
  readonly kind: ViewOverlayKind;
  /** Viewport anchor immediately before this overlay was entered. */
  readonly returnAnchor: ViewportAnchor;
}

export type RestoreReason = 'hydration' | 'playlist-switch' | 'overlay-exit' | 'layout-preserve';

export type ViewPositionPhase = 'unhydrated' | 'ready';

export interface PendingRestore {
  readonly playlistKey: string;
  readonly anchor: ViewportAnchor;
  readonly reason: RestoreReason;
}

export interface ViewPositionState {
  /**
   * Lifecycle phase:
   * - `unhydrated`: mounted before host bridge delivered playlists/active playlist.
   *   All scroll/restore/persist mutations are fenced off so cold startup can
   *   never wipe persisted baseline anchors.
   * - `ready`: bound to an authoritative `activePlaylistKey`.
   */
  readonly phase: ViewPositionPhase;
  readonly activePlaylistKey: string | null;
  /** Authoritative per-playlist baseline anchor (never polluted by active overlays, LRU-ordered). */
  readonly baselineByPlaylist: ReadonlyMap<string, ViewportAnchor>;
  /** Per-playlist stack of active temporary overlays (bottom = first entered). */
  readonly overlayStackByPlaylist: ReadonlyMap<string, readonly OverlayEntry[]>;
  /** Last live anchor while an overlay is active (used for A -> B -> A while sorted). */
  readonly overlayViewAnchorByPlaylist: ReadonlyMap<string, ViewportAnchor>;
  /** Authoritative current logical anchor of the active playlist view. */
  readonly currentAnchor: ViewportAnchor;
  /** Pending synchronous layout restoration, or null if settled. */
  readonly pendingRestore: PendingRestore | null;
  /** Monotonic generation counter for fencing stale restores/echoes. */
  readonly generation: number;
}

export interface RestoreEvaluationInput {
  readonly anchor: ViewportAnchor;
  readonly resolved: ResolvedAnchor;
  readonly maxScroll: number;
  readonly tracksComplete: boolean;
  readonly domViewportHeight: number;
  readonly domScrollHeight: number;
  readonly actualDomScrollTop: number;
}

export interface RestoreEvaluation {
  readonly satisfied: boolean;
}

export interface ResolvedAnchor {
  readonly scrollTop: number;
  /** True when the semantic anchor (track/group) was found in the current displayRows. */
  readonly matched: boolean;
  /** Row kind that matched, if any. */
  readonly matchedKind: 'track' | 'group' | null;
  /** True when the ideal row+offset position had to be clamped to `[0, maxScroll]`. */
  readonly clamped: boolean;
}

export const ZERO_ANCHOR: ViewportAnchor = Object.freeze({
  scrollTop: 0,
  rowKind: null,
  trackId: null,
  playlistIndex: null,
  groupKey: null,
  groupSig: null,
  firstTrackPath: null,
  offsetRatio: 0,
  offsetPx: 0,
  viewportOffsetPx: 0,
  capturedRowHeightPx: 0,
});

export function createPixelAnchor(scrollTop: number): ViewportAnchor {
  const safeTop = Number.isFinite(scrollTop) && scrollTop > 0 ? Math.round(scrollTop) : 0;
  if (safeTop === 0) return ZERO_ANCHOR;
  return {
    ...ZERO_ANCHOR,
    scrollTop: safeTop,
  };
}

/** Strips the leading `g:<runIndex>:` prefix from an album group key. */
function extractGroupSignature(groupKey: string | null | undefined): string | null {
  if (!groupKey || groupKey === 'flat') return null;
  if (!groupKey.startsWith('g:')) return groupKey;
  const secondColon = groupKey.indexOf(':', 2);
  if (secondColon < 0 || secondColon + 1 >= groupKey.length) return groupKey;
  return groupKey.slice(secondColon + 1);
}

/**
 * Captures a semantic + pixel viewport anchor at `scrollTop` in O(log N) using
 * the prefix-sum `VirtualIndex`.
 *
 * When `options.viewportHeight` is provided, applies focus-preserving
 * viewport anchoring priority:
 *  1. If `options.focusedDisplayIndex` points to a row that is meaningfully
 *     visible inside `[scrollTop, scrollTop + viewportHeight]` (>= 50% of its
 *     height in view), anchor to that row at its current visual `viewportOffsetPx`.
 *  2. Otherwise, if `scrollTop === 0`, stay pinned to the top of the playlist.
 *  3. Otherwise (`scrollTop > 0`), anchor to the row at the viewport's reading
 *     focal point (~45% down from the top) rather than a partially clipped sliver
 *     at `y = 0`, preserving its visual `viewportOffsetPx` so bulk layout changes
 *     (`Alben <-> Offen <-> Liste`, zoom, density) expand/collapse around what the
 *     user is looking at while unchanged-layout restores stay 0 px exact.
 */
export function captureViewportAnchor(
  rows: readonly DisplayRow[],
  index: VirtualIndex,
  metrics: LayoutMetrics,
  scrollTop: number,
  options?: CaptureAnchorOptions,
): ViewportAnchor {
  const safeTop = Number.isFinite(scrollTop) && scrollTop > 0 ? Math.round(scrollTop) : 0;
  const count = rows.length;
  if (count === 0 || index.offsets.length !== count + 1) {
    return createPixelAnchor(safeTop);
  }

  const vpH =
    options?.viewportHeight !== undefined &&
    Number.isFinite(options.viewportHeight) &&
    options.viewportHeight > 0
      ? options.viewportHeight
      : 0;

  let chosenIdx = -1;

  // Priority 1: Meaningful in-viewport focused/selected row (never yank off-screen selection)
  if (
    vpH > 0 &&
    options?.focusedDisplayIndex !== undefined &&
    options.focusedDisplayIndex !== null &&
    Number.isInteger(options.focusedDisplayIndex) &&
    options.focusedDisplayIndex >= 0 &&
    options.focusedDisplayIndex < count
  ) {
    const fIdx = options.focusedDisplayIndex;
    const fRow = rows[fIdx]!;
    const fTop = index.offsets[fIdx] ?? 0;
    const fH = Math.max(1, rowHeightFor(fRow, metrics));
    const fBottom = fTop + fH;
    const visibleOverlap = Math.min(fBottom, safeTop + vpH) - Math.max(fTop, safeTop);
    if (visibleOverlap >= fH * 0.5) {
      chosenIdx = fIdx;
    }
  }

  // Priority 2 / 3: Top-of-list at scrollTop === 0, or 45% focal row when scrolled
  if (chosenIdx < 0) {
    const targetY =
      vpH > 0 && safeTop > 0
        ? Math.min(Math.max(0, index.totalHeight - 1), safeTop + Math.round(vpH * 0.45))
        : safeTop;

    // Binary search smallest i where offsets[i + 1] > targetY
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (index.offsets[mid + 1]! <= targetY) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    chosenIdx = lo;
  }

  const row = rows[chosenIdx]!;
  const rowTop = index.offsets[chosenIdx] ?? 0;
  const rowH = Math.max(1, rowHeightFor(row, metrics));

  // Maintain exact identity: `rowTop + offsetPx - viewportOffsetPx === safeTop`
  let offsetPx = 0;
  let offsetRatio = 0;
  let viewportOffsetPx = 0;
  if (rowTop >= safeTop) {
    viewportOffsetPx = Math.round(rowTop - safeTop);
  } else {
    const rawOffset = Math.max(0, safeTop - rowTop);
    offsetPx = Math.min(rawOffset, Math.max(0, rowH - 1));
    offsetRatio = Math.min(0.999, Math.max(0, offsetPx / rowH));
  }

  if (row.kind === 'track') {
    const groupKey = row.groupKey !== 'flat' ? row.groupKey : null;
    return {
      scrollTop: safeTop,
      rowKind: 'track',
      trackId: row.track.id,
      playlistIndex: row.track.playlistIndex,
      groupKey,
      groupSig: extractGroupSignature(groupKey),
      firstTrackPath: row.track.path,
      offsetRatio,
      offsetPx,
      viewportOffsetPx,
      capturedRowHeightPx: rowH,
    };
  }

  if (row.kind === 'disc') {
    return {
      scrollTop: safeTop,
      rowKind: 'group',
      trackId: null,
      playlistIndex: row.firstPlaylistIndex,
      groupKey: row.groupKey,
      groupSig: extractGroupSignature(row.groupKey),
      firstTrackPath: row.firstTrackPath,
      offsetRatio,
      offsetPx,
      viewportOffsetPx,
      capturedRowHeightPx: rowH,
    };
  }

  return {
    scrollTop: safeTop,
    rowKind: 'group',
    trackId: null,
    playlistIndex: row.trackIndices[0] ?? null,
    groupKey: row.key,
    groupSig: extractGroupSignature(row.key),
    firstTrackPath: row.firstTrackPath,
    offsetRatio,
    offsetPx,
    viewportOffsetPx,
    capturedRowHeightPx: rowH,
  };
}

/**
 * Resolves a `ViewportAnchor` against a target `(rows, index, metrics, viewportHeight)`.
 *
 * Resolution priority:
 *  1. Exact top-of-list shortcut (`scrollTop === 0` and row 0 / unanchored).
 *  2. Exact semantic match (`trackId + playlistIndex` or exact `groupKey`).
 *  3. Same `trackId` at closest `playlistIndex` (survives insertions/deletions above).
 *  4. Group fallback (`groupKey` / `groupSig` / `firstTrackPath` — survives collapse or
 *     toggling group headers on/off).
 *  5. Clamped pixel fallback `clamp(anchor.scrollTop, 0, maxScroll)`.
 */
export function resolveViewportAnchor(
  anchor: ViewportAnchor,
  rows: readonly DisplayRow[],
  index: VirtualIndex,
  metrics: LayoutMetrics,
  viewportHeight: number,
): ResolvedAnchor {
  const count = rows.length;
  if (count === 0 || index.offsets.length !== count + 1) {
    return { scrollTop: 0, matched: false, matchedKind: null, clamped: false };
  }

  const maxScroll = Math.max(0, index.totalHeight - Math.max(0, viewportHeight));

  if (anchor.scrollTop <= 0 && anchor.offsetPx === 0 && anchor.rowKind === null) {
    return { scrollTop: 0, matched: true, matchedKind: null, clamped: false };
  }

  let matchIdx = -1;

  if (anchor.rowKind === 'track' && anchor.trackId !== null) {
    // 1. Exact (trackId, playlistIndex) or closest duplicate trackId
    let bestDupIdx = -1;
    let bestDupDist = Infinity;
    const targetPlIdx = anchor.playlistIndex ?? 0;

    for (let i = 0; i < count; i++) {
      const r = rows[i]!;
      if (r.kind !== 'track') continue;
      if (r.track.id === anchor.trackId) {
        if (anchor.playlistIndex !== null && r.track.playlistIndex === anchor.playlistIndex) {
          matchIdx = i;
          break;
        }
        const dist = Math.abs(r.track.playlistIndex - targetPlIdx);
        if (dist < bestDupDist) {
          bestDupDist = dist;
          bestDupIdx = i;
        }
      }
    }
    if (matchIdx < 0 && bestDupIdx >= 0) {
      matchIdx = bestDupIdx;
    }

    // 2. Fallback: track's enclosing group header (e.g. group was collapsed)
    if (matchIdx < 0 && (anchor.groupKey || anchor.groupSig)) {
      let sigMatch = -1;
      for (let i = 0; i < count; i++) {
        const r = rows[i]!;
        if (r.kind !== 'group') continue;
        if (anchor.groupKey && r.key === anchor.groupKey) {
          matchIdx = i;
          break;
        }
        if (sigMatch < 0 && anchor.groupSig && extractGroupSignature(r.key) === anchor.groupSig) {
          sigMatch = i;
        }
      }
      if (matchIdx < 0 && sigMatch >= 0) {
        matchIdx = sigMatch;
      }
    }
  } else if (anchor.rowKind === 'group') {
    // 1. Exact groupKey -> 2. Same groupSig -> 3. Group with same firstTrackPath ->
    // 4. Flat track fallback (Alben/Offen -> Liste): exact (firstTrackPath, playlistIndex),
    //    then closest playlistIndex with matching firstTrackPath (disambiguates duplicate
    //    tracks & multi-subsong CUE containers), then direct playlistIndex, then first path match.
    let sigMatch = -1;
    let pathGroupMatch = -1;
    let bestPathTrackIdx = -1;
    let bestPathTrackDist = Infinity;
    let directPlTrackIdx = -1;
    let firstPathTrackIdx = -1;
    const targetPlIdx = anchor.playlistIndex;

    for (let i = 0; i < count; i++) {
      const r = rows[i]!;
      if (r.kind === 'group') {
        if (anchor.groupKey && r.key === anchor.groupKey) {
          matchIdx = i;
          break;
        }
        if (sigMatch < 0 && anchor.groupSig && extractGroupSignature(r.key) === anchor.groupSig) {
          sigMatch = i;
        }
        if (pathGroupMatch < 0 && anchor.firstTrackPath && r.firstTrackPath === anchor.firstTrackPath) {
          pathGroupMatch = i;
        }
      } else if (r.kind === 'track') {
        const pathMatches = Boolean(anchor.firstTrackPath && r.track.path === anchor.firstTrackPath);
        if (pathMatches) {
          if (firstPathTrackIdx < 0) firstPathTrackIdx = i;
          if (targetPlIdx !== null) {
            if (r.track.playlistIndex === targetPlIdx) {
              bestPathTrackIdx = i;
              bestPathTrackDist = 0;
            } else {
              const dist = Math.abs(r.track.playlistIndex - targetPlIdx);
              if (dist < bestPathTrackDist) {
                bestPathTrackDist = dist;
                bestPathTrackIdx = i;
              }
            }
          }
        }
        if (directPlTrackIdx < 0 && targetPlIdx !== null && r.track.playlistIndex === targetPlIdx) {
          directPlTrackIdx = i;
        }
      }
    }

    if (matchIdx < 0) {
      const pathTrackMatch =
        bestPathTrackIdx >= 0
          ? bestPathTrackIdx
          : directPlTrackIdx >= 0
            ? directPlTrackIdx
            : firstPathTrackIdx;
      matchIdx = sigMatch >= 0 ? sigMatch : pathGroupMatch >= 0 ? pathGroupMatch : pathTrackMatch;
    }
  }

  if (matchIdx >= 0) {
    const matchedRow = rows[matchIdx]!;
    const rowTop = index.offsets[matchIdx] ?? 0;
    const rowH = Math.max(1, rowHeightFor(matchedRow, metrics));
    const subOffset =
      matchedRow.kind === anchor.rowKind && rowH === anchor.capturedRowHeightPx
        ? anchor.offsetPx
        : matchedRow.kind === anchor.rowKind
          ? Math.round(anchor.offsetRatio * rowH)
          : 0;
    const rawVpOffset =
      Number.isFinite(anchor.viewportOffsetPx) && anchor.viewportOffsetPx > 0
        ? anchor.viewportOffsetPx
        : 0;
    // Clamp viewportOffsetPx inside current viewport height when shrunk so the
    // anchored row stays visibly on screen after resize/zoom.
    const maxVpOffset = viewportHeight > rowH ? Math.max(0, viewportHeight - rowH) : rawVpOffset;
    const vpOffset = Math.min(rawVpOffset, maxVpOffset);
    const unclamped = Math.round(rowTop + subOffset - vpOffset);
    const target = Math.max(0, Math.min(maxScroll, unclamped));
    return {
      scrollTop: target,
      matched: true,
      matchedKind: matchedRow.kind === 'track' ? 'track' : 'group',
      clamped: target !== unclamped,
    };
  }

  const unclamped = Math.round(anchor.scrollTop);
  const target = Math.max(0, Math.min(maxScroll, unclamped));
  return {
    scrollTop: target,
    matched: false,
    matchedKind: null,
    clamped: target !== unclamped,
  };
}

function touchBaseline(
  map: ReadonlyMap<string, ViewportAnchor>,
  key: string,
  anchor: ViewportAnchor,
): Map<string, ViewportAnchor> {
  const next = new Map(map);
  next.delete(key);
  next.set(key, anchor);
  return next;
}

/**
 * Evaluates whether a pending viewport restore has truly settled on both the
 * data plane (all tracks loaded or unclamped exact match) and the DOM plane
 * (non-zero viewport layout and verified `scroller.scrollTop` read-back).
 */
export function evaluatePendingRestore(input: RestoreEvaluationInput): RestoreEvaluation {
  const domReady = Number.isFinite(input.domViewportHeight) && input.domViewportHeight > 0;
  if (!domReady) {
    return { satisfied: false };
  }

  const domMaxScroll = Math.max(0, input.domScrollHeight - input.domViewportHeight);
  const domCanvasUnlaidOut = input.resolved.scrollTop > 0 && domMaxScroll <= 0;
  const expectedDomTop = Math.min(input.resolved.scrollTop, domMaxScroll);
  const domApplied =
    !domCanvasUnlaidOut &&
    Number.isFinite(input.actualDomScrollTop) &&
    Math.abs(input.actualDomScrollTop - expectedDomTop) <= 2;

  const isSemantic = input.anchor.rowKind !== null;
  const dataReady = isSemantic
    ? (input.resolved.matched && !input.resolved.clamped) || input.tracksComplete
    : input.maxScroll >= input.anchor.scrollTop || input.tracksComplete;

  return {
    satisfied: domApplied && dataReady,
  };
}

/**
 * Creates a cold-start `unhydrated` ViewPositionState seeded from persisted
 * anchors. No restore or baseline mutation can occur until `hydrateViewPosition`
 * binds the authoritative active playlist from the host bridge.
 */
export function createUnhydratedViewPositionState(
  savedAnchorsByKey: ReadonlyMap<string, ViewportAnchor>,
): ViewPositionState {
  return {
    phase: 'unhydrated',
    activePlaylistKey: null,
    baselineByPlaylist: new Map(savedAnchorsByKey),
    overlayStackByPlaylist: new Map(),
    overlayViewAnchorByPlaylist: new Map(),
    currentAnchor: ZERO_ANCHOR,
    pendingRestore: null,
    generation: 0,
  };
}

/**
 * Transitions an unhydrated state into `ready` once the host bridge delivers
 * the authoritative active playlist key, scheduling initial viewport restore
 * when a non-zero baseline exists.
 */
export function hydrateViewPosition(
  state: ViewPositionState,
  playlistKey: string,
): ViewPositionState {
  if (state.phase === 'ready') return state;
  const anchor = state.baselineByPlaylist.get(playlistKey) ?? ZERO_ANCHOR;
  const nextGen = state.generation + 1;
  const needsRestore = anchor.scrollTop > 0 || anchor.rowKind !== null;
  return {
    phase: 'ready',
    activePlaylistKey: playlistKey,
    baselineByPlaylist: state.baselineByPlaylist,
    overlayStackByPlaylist: state.overlayStackByPlaylist,
    overlayViewAnchorByPlaylist: state.overlayViewAnchorByPlaylist,
    currentAnchor: anchor,
    pendingRestore: needsRestore
      ? {
          playlistKey,
          anchor,
          reason: 'hydration',
        }
      : null,
    generation: nextGen,
  };
}

export function createInitialViewPositionState(
  initialPlaylistKey: string,
  savedAnchorsByKey: ReadonlyMap<string, ViewportAnchor>,
): ViewPositionState {
  return hydrateViewPosition(createUnhydratedViewPositionState(savedAnchorsByKey), initialPlaylistKey);
}

export function getActiveOverlayStack(state: ViewPositionState): readonly OverlayEntry[] {
  if (state.activePlaylistKey === null) return [];
  return state.overlayStackByPlaylist.get(state.activePlaylistKey) ?? [];
}

export function hasOverlay(state: ViewPositionState, kind: ViewOverlayKind): boolean {
  return getActiveOverlayStack(state).some((e) => e.kind === kind);
}

/**
 * Enters a temporary view overlay (`filter` or `sort`) on the active playlist.
 * Idempotent if `kind` is already active on the stack.
 */
export function enterViewOverlay(
  state: ViewPositionState,
  kind: ViewOverlayKind,
): { state: ViewPositionState; entered: boolean } {
  if (state.phase !== 'ready' || state.activePlaylistKey === null) {
    return { state, entered: false };
  }
  const pl = state.activePlaylistKey;
  const stack = state.overlayStackByPlaylist.get(pl) ?? [];
  if (stack.some((e) => e.kind === kind)) {
    return { state, entered: false };
  }

  // Capture authoritative logical anchor (if a restore is still pending on this playlist,
  // honor its target so rapid clear -> re-search never loses the original origin).
  const anchor =
    state.pendingRestore && state.pendingRestore.playlistKey === pl
      ? state.pendingRestore.anchor
      : state.currentAnchor;

  const baseline = stack.length === 0 ? touchBaseline(state.baselineByPlaylist, pl, anchor) : state.baselineByPlaylist;

  const stacks = new Map(state.overlayStackByPlaylist);
  stacks.set(pl, [...stack, { kind, returnAnchor: anchor }]);

  const overlayViews = new Map(state.overlayViewAnchorByPlaylist);
  overlayViews.set(pl, ZERO_ANCHOR);

  const nextGen = state.generation + 1;
  return {
    entered: true,
    state: {
      phase: 'ready',
      activePlaylistKey: pl,
      baselineByPlaylist: baseline,
      overlayStackByPlaylist: stacks,
      overlayViewAnchorByPlaylist: overlayViews,
      currentAnchor: ZERO_ANCHOR,
      pendingRestore: null,
      generation: nextGen,
    },
  };
}

/**
 * Exits a temporary view overlay (`filter` or `sort`), restoring its pre-overlay anchor.
 * Supports non-LIFO exit via anchor inheritance so Baseline Conservation holds unconditionally:
 * exiting all overlays in any order always returns to `baselineByPlaylist.get(pl)`.
 */
export function exitViewOverlay(
  state: ViewPositionState,
  kind: ViewOverlayKind,
): { state: ViewPositionState; exited: boolean } {
  if (state.phase !== 'ready' || state.activePlaylistKey === null) {
    return { state, exited: false };
  }
  const pl = state.activePlaylistKey;
  const stack = state.overlayStackByPlaylist.get(pl) ?? [];
  const idx = stack.findIndex((e) => e.kind === kind);
  if (idx < 0) {
    return { state, exited: false };
  }

  const entry = stack[idx]!;
  const stacks = new Map(state.overlayStackByPlaylist);
  const overlayViews = new Map(state.overlayViewAnchorByPlaylist);
  const nextGen = state.generation + 1;

  if (idx === stack.length - 1) {
    // LIFO pop: schedule restore to this overlay's returnAnchor
    const nextStack = stack.slice(0, -1);
    if (nextStack.length === 0) {
      stacks.delete(pl);
      overlayViews.delete(pl);
    } else {
      stacks.set(pl, nextStack);
      overlayViews.set(pl, entry.returnAnchor);
    }
    return {
      exited: true,
      state: {
        ...state,
        overlayStackByPlaylist: stacks,
        overlayViewAnchorByPlaylist: overlayViews,
        currentAnchor: entry.returnAnchor,
        pendingRestore: {
          playlistKey: pl,
          anchor: entry.returnAnchor,
          reason: 'overlay-exit',
        },
        generation: nextGen,
      },
    };
  }

  // Non-LIFO exit: next overlay above inherits this entry's returnAnchor
  const nextAbove = stack[idx + 1]!;
  const nextStack = [
    ...stack.slice(0, idx),
    { kind: nextAbove.kind, returnAnchor: entry.returnAnchor },
    ...stack.slice(idx + 2),
  ];
  stacks.set(pl, nextStack);
  return {
    exited: true,
    state: {
      ...state,
      overlayStackByPlaylist: stacks,
      generation: nextGen,
    },
  };
}

/**
 * Abandons a temporary overlay without jumping back (e.g. user manually dragged,
 * reordered, cleared, or undid the playlist while sorted).
 */
export function discardViewOverlay(
  state: ViewPositionState,
  kind: ViewOverlayKind,
  targetPlaylistKey?: string,
): ViewPositionState {
  if (state.phase !== 'ready' || state.activePlaylistKey === null) return state;
  const pl = targetPlaylistKey ?? state.activePlaylistKey;
  const stack = state.overlayStackByPlaylist.get(pl) ?? [];
  const idx = stack.findIndex((e) => e.kind === kind);
  if (idx < 0) return state;

  const stacks = new Map(state.overlayStackByPlaylist);
  const overlayViews = new Map(state.overlayViewAnchorByPlaylist);

  if (stack.length === 1) {
    stacks.delete(pl);
    overlayViews.delete(pl);
    const baseline =
      pl === state.activePlaylistKey
        ? touchBaseline(state.baselineByPlaylist, pl, state.currentAnchor)
        : state.baselineByPlaylist;
    return {
      ...state,
      baselineByPlaylist: baseline,
      overlayStackByPlaylist: stacks,
      overlayViewAnchorByPlaylist: overlayViews,
      pendingRestore:
        pl === state.activePlaylistKey && state.pendingRestore?.reason === 'overlay-exit'
          ? null
          : state.pendingRestore,
      generation: state.generation + 1,
    };
  }

  const nextStack =
    idx === 0
      ? [
          {
            kind: stack[1]!.kind,
            returnAnchor: state.baselineByPlaylist.get(pl) ?? stack[0]!.returnAnchor,
          },
          ...stack.slice(2),
        ]
      : [...stack.slice(0, idx), ...stack.slice(idx + 1)];
  stacks.set(pl, nextStack);
  return {
    ...state,
    overlayStackByPlaylist: stacks,
    generation: state.generation + 1,
  };
}

/**
 * Records a genuine user-initiated scroll or navigation.
 * Immediately cancels any pending restore (user always wins) and updates
 * `baselineByPlaylist` ONLY when hydrated and no temporary overlay is active.
 */
export function recordUserScroll(
  state: ViewPositionState,
  anchor: ViewportAnchor,
): ViewPositionState {
  if (state.phase !== 'ready' || state.activePlaylistKey === null) return state;
  const pl = state.activePlaylistKey;
  const stack = state.overlayStackByPlaylist.get(pl) ?? [];

  if (stack.length === 0) {
    const baseline = touchBaseline(state.baselineByPlaylist, pl, anchor);
    return {
      ...state,
      baselineByPlaylist: baseline,
      currentAnchor: anchor,
      pendingRestore: null,
    };
  }

  const overlayViews = new Map(state.overlayViewAnchorByPlaylist);
  overlayViews.set(pl, anchor);
  return {
    ...state,
    overlayViewAnchorByPlaylist: overlayViews,
    currentAnchor: anchor,
    pendingRestore: null,
  };
}

/** Cancels any pending restore on explicit user input (wheel/scrollbar/jump). */
export function cancelPendingRestore(state: ViewPositionState): ViewPositionState {
  if (state.pendingRestore === null) return state;
  return {
    ...state,
    pendingRestore: null,
  };
}

/**
 * Requests in-place preservation of the current viewport anchor across layout
 * transforms (grouping header toggle, zoom/density change, collapse/expand all).
 */
export function requestLayoutPreserve(
  state: ViewPositionState,
  overrideAnchor?: ViewportAnchor,
): ViewPositionState {
  if (state.phase !== 'ready' || state.activePlaylistKey === null) return state;
  const pl = state.activePlaylistKey;
  const anchor =
    overrideAnchor ??
    (state.pendingRestore && state.pendingRestore.playlistKey === pl
      ? state.pendingRestore.anchor
      : state.currentAnchor);
  const nextGen = state.generation + 1;
  return {
    ...state,
    currentAnchor: anchor,
    pendingRestore: {
      playlistKey: pl,
      anchor,
      reason: 'layout-preserve',
    },
    generation: nextGen,
  };
}

/**
 * Switches active playlist.
 * - Drops transient overlays (`filter`) from the old playlist while keeping its
 *   baseline anchor untouched and preserving persistent overlays (`sort`).
 * - Schedules restoration for the target playlist (its active overlay view if sorted,
 *   otherwise its baseline anchor, promoting any legacy `id:<index>` fallback).
 */
export function switchPlaylistView(
  state: ViewPositionState,
  targetPlaylistKey: string,
): ViewPositionState {
  if (state.phase !== 'ready' || state.activePlaylistKey === null) {
    return hydrateViewPosition(state, targetPlaylistKey);
  }
  if (targetPlaylistKey === state.activePlaylistKey) return state;

  const oldPl = state.activePlaylistKey;
  const oldStack = state.overlayStackByPlaylist.get(oldPl) ?? [];
  const stacks = new Map(state.overlayStackByPlaylist);
  const overlayViews = new Map(state.overlayViewAnchorByPlaylist);

  if (oldStack.length > 0) {
    const kept: OverlayEntry[] = [];
    let inheritedAnchor: ViewportAnchor | null = null;
    for (const entry of oldStack) {
      if (TRANSIENT_OVERLAYS.has(entry.kind)) {
        if (inheritedAnchor === null) inheritedAnchor = entry.returnAnchor;
      } else if (inheritedAnchor !== null) {
        kept.push({ kind: entry.kind, returnAnchor: inheritedAnchor });
        inheritedAnchor = null;
      } else {
        kept.push(entry);
      }
    }
    if (kept.length === 0) {
      stacks.delete(oldPl);
      overlayViews.delete(oldPl);
    } else {
      stacks.set(oldPl, kept);
    }
  }

  const targetBaseline = state.baselineByPlaylist.get(targetPlaylistKey) ?? ZERO_ANCHOR;

  const targetStack = stacks.get(targetPlaylistKey) ?? [];
  const targetAnchor =
    targetStack.length > 0
      ? (overlayViews.get(targetPlaylistKey) ?? targetBaseline)
      : targetBaseline;

  const nextGen = state.generation + 1;
  return {
    ...state,
    activePlaylistKey: targetPlaylistKey,
    baselineByPlaylist: state.baselineByPlaylist,
    overlayStackByPlaylist: stacks,
    overlayViewAnchorByPlaylist: overlayViews,
    currentAnchor: targetAnchor,
    pendingRestore: {
      playlistKey: targetPlaylistKey,
      anchor: targetAnchor,
      reason: 'playlist-switch',
    },
    generation: nextGen,
  };
}

/**
 * Completes a pending restore once applied to the DOM and satisfied.
 * Updates `currentAnchor` synchronously so immediate subsequent transitions
 * (e.g. rapid Escape -> re-search) capture the restored position without waiting
 * for an asynchronous DOM `scroll` event.
 */
export function completePendingRestore(
  state: ViewPositionState,
  appliedAnchor: ViewportAnchor,
  satisfied: boolean,
): ViewPositionState {
  if (state.phase !== 'ready' || state.activePlaylistKey === null) return state;
  if (!state.pendingRestore || !satisfied) return state;
  const pl = state.activePlaylistKey;
  const stack = state.overlayStackByPlaylist.get(pl) ?? [];
  if (stack.length === 0) {
    const baseline = touchBaseline(state.baselineByPlaylist, pl, appliedAnchor);
    return {
      ...state,
      baselineByPlaylist: baseline,
      currentAnchor: appliedAnchor,
      pendingRestore: null,
    };
  }
  const overlayViews = new Map(state.overlayViewAnchorByPlaylist);
  overlayViews.set(pl, appliedAnchor);
  return {
    ...state,
    overlayViewAnchorByPlaylist: overlayViews,
    currentAnchor: appliedAnchor,
    pendingRestore: null,
  };
}

/**
 * Computes the minimum virtual canvas height (`tailFloorPx`) needed so a localized
 * in-place content contraction (collapsing an album near the bottom, deleting a few
 * rows in view, or slight viewport growth) never forces Chromium to clamp `scrollTop`
 * upward and shift rows downward under the user's pointer.
 *
 * Geometric visibility guarantees:
 * - Returns `0` whenever `contentHeight <= 0`, `scrollTop <= 0`, or `contentHeight`
 *   already covers `scrollTop + viewportHeight`.
 * - Returns `0` whenever `scrollTop + min(contentHeight, minVisibleContentPx) > contentHeight`,
 *   preventing large contractions (Undo, mass delete, external reload) from stranding
 *   the viewport in blank white space below all real tracks.
 * - Caps the returned floor strictly at `contentHeight + viewportHeight - minVisible`
 *   so at least one row of real content remains visible and `< 1` viewport of cushion
 *   can ever exist.
 */
export function engageScrollFloor(
  currentFloorPx: number,
  contentHeight: number,
  scrollTop: number,
  viewportHeight: number,
  minVisibleContentPx = 24,
): number {
  const safeScroll = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
  const safeViewport = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  const safeContent = Number.isFinite(contentHeight) && contentHeight > 0 ? contentHeight : 0;
  if (safeScroll <= 0 || safeViewport <= 0 || safeContent <= 0) return 0;
  const needed = Math.ceil(safeScroll + safeViewport);
  if (safeContent >= needed) return 0;
  const rawMinVis = Number.isFinite(minVisibleContentPx) && minVisibleContentPx > 0 ? minVisibleContentPx : 1;
  const minVisible = Math.min(safeContent, Math.max(1, Math.min(safeViewport, Math.ceil(rawMinVis))));
  if (safeScroll + minVisible > safeContent) return 0;
  const maxSafeFloor = Math.floor(safeContent + Math.max(0, safeViewport - minVisible));
  if (maxSafeFloor <= safeContent) return 0;
  const prev = Number.isFinite(currentFloorPx) && currentFloorPx > 0 ? Math.ceil(currentFloorPx) : 0;
  return Math.min(Math.max(prev, needed), maxSafeFloor);
}

/**
 * Monotonically shrinks an active scroll-floor cushion as the user scrolls back up,
 * eliminating temporary bottom tail space with zero viewport jump (Steady State).
 * Returns `0` at `scrollTop <= 0`, once `contentHeight` naturally covers
 * `scrollTop + viewportHeight`, or if the floor would strand the viewport past content.
 */
export function ratchetScrollFloor(
  currentFloorPx: number,
  contentHeight: number,
  scrollTop: number,
  viewportHeight: number,
  minVisibleContentPx = 24,
): number {
  const prev = Number.isFinite(currentFloorPx) && currentFloorPx > 0 ? Math.ceil(currentFloorPx) : 0;
  if (prev <= 0) return 0;
  const safeScroll = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
  const safeViewport = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  const safeContent = Number.isFinite(contentHeight) && contentHeight > 0 ? contentHeight : 0;
  if (safeScroll <= 0 || safeViewport <= 0 || safeContent <= 0) return 0;
  const needed = Math.ceil(safeScroll + safeViewport);
  if (safeContent >= needed) return 0;
  const rawMinVis = Number.isFinite(minVisibleContentPx) && minVisibleContentPx > 0 ? minVisibleContentPx : 1;
  const minVisible = Math.min(safeContent, Math.max(1, Math.min(safeViewport, Math.ceil(rawMinVis))));
  if (safeScroll + minVisible > safeContent) return 0;
  const maxSafeFloor = Math.floor(safeContent + Math.max(0, safeViewport - minVisible));
  if (maxSafeFloor <= safeContent) return 0;
  return Math.min(prev, needed, maxSafeFloor);
}

/**
 * Measures the exact visual Y offset (`rowTop - scrollTop`, in px from the top of
 * the viewport) of `playlistIndex` inside a rendered display-row list, if that
 * track row is meaningfully visible (>= 50% of its height inside the viewport).
 *
 * Returns `null` when the track is absent or scrolled out of view so callers can
 * fall back cleanly to centered reveal positioning.
 */
export function captureVisibleTrackViewportOffset(
  rows: readonly DisplayRow[],
  index: VirtualIndex,
  metrics: LayoutMetrics,
  scrollTop: number,
  viewportHeight: number,
  playlistIndex: number,
): number | null {
  const count = rows.length;
  if (
    count === 0 ||
    index.offsets.length !== count + 1 ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  ) {
    return null;
  }

  const rowIdx = rows.findIndex(
    (r) => r.kind === 'track' && r.track.playlistIndex === playlistIndex,
  );
  if (rowIdx < 0) return null;

  const safeScroll = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
  const row = rows[rowIdx]!;
  const rowTop = index.offsets[rowIdx] ?? 0;
  const rowH = Math.max(1, rowHeightFor(row, metrics));
  const rowBottom = rowTop + rowH;
  const visibleOverlap = Math.min(rowBottom, safeScroll + viewportHeight) - Math.max(rowTop, safeScroll);
  if (visibleOverlap < rowH * 0.5) return null;

  const maxOffset = Math.max(0, viewportHeight - rowH);
  return Math.max(0, Math.min(maxOffset, Math.round(rowTop - safeScroll)));
}

/**
 * Computes the target `scrollTop` to reveal a track row at `rowTop`.
 *
 * When `preserveViewportOffsetPx` is provided (captured from the track's visual
 * position immediately before clearing a search filter), anchors the track at
 * that exact visual Y offset (`0 px` jump) whenever the full playlist's scroll
 * bounds `[0, maxScroll]` allow it; otherwise falls back to 35%-from-top centering.
 */
export function computeRevealScrollTop(
  rowTop: number,
  rowHeight: number,
  viewportHeight: number,
  totalHeight: number,
  preserveViewportOffsetPx?: number | null,
): number {
  const safeVp = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  const safeTotal = Number.isFinite(totalHeight) && totalHeight > 0 ? totalHeight : 0;
  const maxScroll = Math.max(0, safeTotal - safeVp);
  const safeRowH = Math.max(1, Number.isFinite(rowHeight) ? rowHeight : 1);
  const desiredOffset =
    preserveViewportOffsetPx !== undefined &&
    preserveViewportOffsetPx !== null &&
    Number.isFinite(preserveViewportOffsetPx)
      ? Math.max(0, Math.min(Math.max(0, safeVp - safeRowH), Math.round(preserveViewportOffsetPx)))
      : Math.round(safeVp * 0.35);
  return Math.max(0, Math.min(maxScroll, Math.round(rowTop - desiredOffset)));
}
