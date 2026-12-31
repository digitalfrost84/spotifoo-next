import { computeScrollTopForRow } from './virtualList';

export type CursorFollowDecision =
  | { readonly action: 'noop' }
  | { readonly action: 'consume-only'; readonly nextConsumedSeq: number }
  | { readonly action: 'defer' }
  | { readonly action: 'expand-and-defer'; readonly groupKey: string }
  | { readonly action: 'follow'; readonly nextConsumedSeq: number; readonly visiblePos: number };

export interface CursorFollowInput {
  readonly cursorFollowsPlayback: boolean;
  readonly trackChangeSeq: number;
  readonly lastConsumedSeq: number;
  readonly playlistHydrated: boolean;
  readonly tracksComplete: boolean;
  readonly isDragging: boolean;
  readonly activePlaylistId: number;
  readonly playingPlaylistId: number | null;
  readonly playingTrackIndex: number | null;
  readonly visiblePos: number | undefined;
  /**
   * False when the playlist scroller is not laid out yet (e.g. `clientHeight === 0`
   * while WebView2 is minimized/hidden). Defers follow without consuming `trackChangeSeq`
   * so writing `scrollTop` into a 0x0 viewport cannot wipe `pendingRestore` or persisted baseline.
   */
  readonly viewportReady?: boolean;
  /**
   * Key of a collapsed album group owning `playingTrackIndex` (when no search
   * filter is hiding the track). Allows Cursor follows playback to expand that
   * group and follow on the next synchronous commit.
   */
  readonly collapsedGroupKey?: string | null;
}

/**
 * Pure state-transition decision for foobar2000's "Cursor follows playback".
 *
 * Invariants:
 * 1. Cold boot (`trackChangeSeq === 0 === lastConsumedSeq`) and passive UI
 *    changes (scroll, collapse, filter, reorder, pause/resume, seek) never fire.
 * 2. When `cursorFollowsPlayback` is OFF, incoming `trackChangeSeq` values are
 *    consumed immediately so later enabling the option does not retroactively
 *    yank the cursor to an already-playing track.
 * 3. Only acts on the currently active playlist (`playingPlaylistId === activePlaylistId`),
 *    matching foobar2000 Default UI semantics (browsing another playlist is never yanked).
 * 4. Never interrupts an active drag-reorder or wipes an active search filter;
 *    if the target track sits inside a collapsed album group (and is not filtered out),
 *    expands that album group and follows on the next layout pass; while progressive
 *    playlist paging is still streaming (`!tracksComplete`), defers until the target row arrives.
 */
export function evaluateCursorFollow(input: CursorFollowInput): CursorFollowDecision {
  if (input.trackChangeSeq <= input.lastConsumedSeq) {
    return { action: 'noop' };
  }

  if (!input.playlistHydrated) {
    return { action: 'defer' };
  }

  if (!input.cursorFollowsPlayback) {
    return { action: 'consume-only', nextConsumedSeq: input.trackChangeSeq };
  }

  if (
    input.isDragging ||
    input.playingPlaylistId === null ||
    input.playingTrackIndex === null ||
    input.playingPlaylistId !== input.activePlaylistId
  ) {
    return { action: 'consume-only', nextConsumedSeq: input.trackChangeSeq };
  }

  if (input.viewportReady === false) {
    return { action: 'defer' };
  }

  if (input.visiblePos !== undefined) {
    return {
      action: 'follow',
      nextConsumedSeq: input.trackChangeSeq,
      visiblePos: input.visiblePos,
    };
  }

  if (input.collapsedGroupKey) {
    return { action: 'expand-and-defer', groupKey: input.collapsedGroupKey };
  }

  if (!input.tracksComplete) {
    return { action: 'defer' };
  }

  // Playlist is complete, yet row is hidden by active search filter:
  // consume without destroying the user's filter state.
  return { action: 'consume-only', nextConsumedSeq: input.trackChangeSeq };
}

/**
 * Computes the scrollTop needed to keep a cursor-followed playing row visible:
 * - Already fully inside `[currentScrollTop, currentScrollTop + viewportHeight]` -> `null` (0 px jump).
 * - Within 1 viewport above or below (sequential / adjacent playback) -> minimal scroll
 *   via `computeScrollTopForRow` (matches foobar2000 EnsureVisible).
 * - Farther away (e.g. Shuffle jumping thousands of tracks) -> comfortable 35%-from-top
 *   centering clamped to `[0, maxScroll]`.
 */
export function computeCursorFollowScrollTop(
  rowTop: number,
  rowHeight: number,
  currentScrollTop: number,
  viewportHeight: number,
  totalHeight: number,
): number | null {
  const safeTop = Math.max(0, rowTop);
  const safeHeight = Math.max(0, rowHeight);
  const safeScroll = Math.max(0, currentScrollTop);
  const safeViewport = Math.max(0, viewportHeight);
  const maxScroll = Math.max(0, totalHeight - safeViewport);

  const minimal = computeScrollTopForRow(safeTop, safeHeight, safeScroll, safeViewport);
  if (minimal === null) {
    return null;
  }

  if (safeViewport <= 0) {
    return Math.max(0, Math.min(maxScroll, Math.round(minimal)));
  }

  const rowBottom = safeTop + safeHeight;
  const isNearViewport =
    safeTop >= safeScroll - safeViewport && rowBottom <= safeScroll + 2 * safeViewport;

  if (isNearViewport) {
    return Math.max(0, Math.min(maxScroll, Math.round(minimal)));
  }

  const centered = Math.round(safeTop - safeViewport * 0.35);
  return Math.max(0, Math.min(maxScroll, centered));
}
