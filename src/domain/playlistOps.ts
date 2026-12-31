import type { DisplayRow, PlaylistSortState, SortColumn, SortDirection, Track } from './types';

export interface SelectionState {
  /** Selected playlist track indices (0-based in the owning playlist). */
  selected: ReadonlySet<number>;
  /** Focused position inside the currently visible track list (0..visibleCount-1). */
  focusPos: number | null;
  /** Range anchor position inside the currently visible track list. */
  anchorPos: number | null;
}

export const EMPTY_SELECTION: SelectionState = {
  selected: new Set<number>(),
  focusPos: null,
  anchorPos: null,
};

export type NavDirection = 'up' | 'down' | 'pageUp' | 'pageDown' | 'home' | 'end';

export interface ReorderPlan {
  /** Permutation array where `order[newIndex] = oldIndex`. */
  order: number[];
  /** New playlist indices of the moved tracks (sorted ascending). */
  newSelectedIndices: number[];
  /** Whether the permutation actually moves at least one track. */
  changed: boolean;
}

function clampPos(pos: number, count: number): number {
  return Math.max(0, Math.min(count - 1, pos));
}

export function pruneSelection(
  state: SelectionState,
  visiblePlaylistIndices: readonly number[],
  validPlaylistIndices: readonly number[] = visiblePlaylistIndices,
  semanticRemap?: {
    readonly playlistIndexToNavPos: ReadonlyMap<number, number>;
    readonly prevFocusPlaylistIndex: number | null;
    readonly prevAnchorPlaylistIndex: number | null;
  },
): SelectionState {
  if (validPlaylistIndices.length === 0) return EMPTY_SELECTION;

  const valid = new Set<number>(validPlaylistIndices);
  const nextSelected = new Set<number>();
  for (const idx of state.selected) {
    if (valid.has(idx)) nextSelected.add(idx);
  }
  if (state.selected.size > 0 && nextSelected.size === 0) {
    return EMPTY_SELECTION;
  }

  const visCount = visiblePlaylistIndices.length;
  const resolvePos = (oldPos: number | null, prevPlIdx: number | null): number | null => {
    if (visCount <= 0 || oldPos === null) return null;
    if (semanticRemap && prevPlIdx !== null) {
      const mapped = semanticRemap.playlistIndexToNavPos.get(prevPlIdx);
      if (mapped !== undefined) return mapped;
    }
    return clampPos(oldPos, visCount);
  };

  const focusPos = resolvePos(state.focusPos, semanticRemap?.prevFocusPlaylistIndex ?? null);
  const anchorPos = resolvePos(state.anchorPos, semanticRemap?.prevAnchorPlaylistIndex ?? null);
  return {
    selected: nextSelected,
    focusPos,
    anchorPos,
  };
}

export function getSortedSelectedIndices(
  selected: ReadonlySet<number>,
  totalCount: number,
): number[] {
  const out: number[] = [];
  for (const idx of selected) {
    if (Number.isInteger(idx) && idx >= 0 && idx < totalCount) {
      out.push(idx);
    }
  }
  out.sort((a, b) => a - b);
  return out;
}

export function isValidPermutation(order: readonly number[], length: number): boolean {
  if (order.length !== length) return false;
  const seen = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const v = order[i];
    if (v === undefined || !Number.isInteger(v) || v < 0 || v >= length) {
      return false;
    }
    if (seen[v] === 1) return false;
    seen[v] = 1;
  }
  return true;
}

/**
 * Computes a guaranteed-bijective reorder permutation moving `selectedIndices`
 * (preserving their relative order) to sit directly before `insertBeforeIndex`
 * in the original index space `0..totalCount`.
 */
export function computeReorderPermutation(
  totalCount: number,
  selectedIndices: readonly number[],
  insertBeforeIndex: number,
): ReorderPlan {
  const identity = Array.from({ length: totalCount }, (_, i) => i);
  if (totalCount <= 1) {
    return { order: identity, newSelectedIndices: [...selectedIndices], changed: false };
  }

  const selectedSet = new Set<number>();
  for (const idx of selectedIndices) {
    if (Number.isInteger(idx) && idx >= 0 && idx < totalCount) {
      selectedSet.add(idx);
    }
  }
  const selectedSorted = Array.from(selectedSet).sort((a, b) => a - b);

  if (selectedSorted.length === 0 || selectedSorted.length === totalCount) {
    return { order: identity, newSelectedIndices: selectedSorted, changed: false };
  }

  const target = Math.max(0, Math.min(totalCount, Math.floor(insertBeforeIndex)));
  const before: number[] = [];
  const after: number[] = [];

  for (let i = 0; i < totalCount; i++) {
    if (selectedSet.has(i)) continue;
    if (i < target) before.push(i);
    else after.push(i);
  }

  const order = [...before, ...selectedSorted, ...after];
  const startNew = before.length;
  const newSelectedIndices = selectedSorted.map((_, offset) => startNew + offset);
  const changed = order.some((oldIdx, newIdx) => oldIdx !== newIdx);

  return { order, newSelectedIndices, changed };
}

/**
 * Moves selected indices up (`delta = -1`) or down (`delta = +1`) by one slot
 * without colliding or going out of bounds (matches foobar2000 `moveTracks` semantics).
 */
export function computeStepMovePermutation(
  totalCount: number,
  selectedIndices: readonly number[],
  delta: -1 | 1,
): ReorderPlan {
  const order = Array.from({ length: totalCount }, (_, i) => i);
  if (totalCount <= 1) {
    return { order, newSelectedIndices: [...selectedIndices], changed: false };
  }

  const selectedSet = new Set<number>();
  for (const idx of selectedIndices) {
    if (Number.isInteger(idx) && idx >= 0 && idx < totalCount) {
      selectedSet.add(idx);
    }
  }
  if (selectedSet.size === 0 || selectedSet.size === totalCount) {
    return {
      order,
      newSelectedIndices: Array.from(selectedSet).sort((a, b) => a - b),
      changed: false,
    };
  }

  let changed = false;
  if (delta === -1) {
    for (let i = 1; i < totalCount; i++) {
      if (selectedSet.has(order[i]!) && !selectedSet.has(order[i - 1]!)) {
        const tmp = order[i - 1]!;
        order[i - 1] = order[i]!;
        order[i] = tmp;
        changed = true;
      }
    }
  } else {
    for (let i = totalCount - 2; i >= 0; i--) {
      if (selectedSet.has(order[i]!) && !selectedSet.has(order[i + 1]!)) {
        const tmp = order[i + 1]!;
        order[i + 1] = order[i]!;
        order[i] = tmp;
        changed = true;
      }
    }
  }

  const newSelectedIndices: number[] = [];
  for (let i = 0; i < totalCount; i++) {
    if (selectedSet.has(order[i]!)) {
      newSelectedIndices.push(i);
    }
  }

  return { order, newSelectedIndices, changed };
}

export interface ContiguousBlockMove {
  readonly indices: number[];
  readonly delta: number;
}

/**
 * Checks whether a permutation `order` is equivalent to moving one contiguous
 * block `[start..end]` by a non-zero `delta` while leaving all other items in
 * their original relative order.
 *
 * Used to route single-track and contiguous-block reorders (Up/Down buttons,
 * `Alt+Arrow`, single-item or album drag-and-drop) through `fb.playlist.moveTracks`
 * (~60 bytes IPC) instead of serializing a full N-element permutation array.
 * Prefers the smaller moving block when both directions describe the same swap.
 */
export function extractContiguousBlockMove(
  order: readonly number[],
): ContiguousBlockMove | null {
  const n = order.length;
  if (n <= 1) return null;

  let left = 0;
  while (left < n && order[left] === left) left++;
  if (left >= n) return null; // Identity permutation (no movement)

  let right = n - 1;
  while (right > left && order[right] === right) right--;
  if (right <= left) return null;

  // In [left..right], a contiguous block shift splits the window into two adjacent
  // increasing runs: `[A_start..right]` followed by `[left..A_start-1]`.
  const splitStart = order[left]!;
  if (splitStart <= left || splitStart > right) return null;

  const upLen = right - splitStart + 1;
  const downLen = splitStart - left;

  for (let i = 0; i < upLen; i++) {
    if (order[left + i] !== splitStart + i) return null;
  }
  for (let i = 0; i < downLen; i++) {
    if (order[left + upLen + i] !== left + i) return null;
  }

  // Both representations yield the exact same permutation:
  //   - moving [splitStart..right] up by -downLen
  //   - moving [left..splitStart-1] down by +upLen
  // Pick the smaller `indices` array to minimize IPC payload.
  if (upLen <= downLen) {
    const indices = new Array<number>(upLen);
    for (let i = 0; i < upLen; i++) indices[i] = splitStart + i;
    return { indices, delta: -downLen };
  }
  const indices = new Array<number>(downLen);
  for (let i = 0; i < downLen; i++) indices[i] = left + i;
  return { indices, delta: upLen };
}

/**
 * Applies a validated permutation to `tracks`, re-indexing `playlistIndex`
 * cleanly to `0..N-1` and remapping `playingTrackIndex`.
 */
export function applyReorderToTracks(
  tracks: readonly Track[],
  order: readonly number[],
  playingTrackIndex: number | null,
): {
  tracks: Track[];
  nextPlayingTrackIndex: number | null;
  oldToNew: Map<number, number>;
  applied: boolean;
} {
  const oldToNew = new Map<number, number>();
  if (!isValidPermutation(order, tracks.length)) {
    return {
      tracks: tracks as Track[],
      nextPlayingTrackIndex: playingTrackIndex,
      oldToNew,
      applied: false,
    };
  }

  const reordered = new Array<Track>(tracks.length);
  for (let newIdx = 0; newIdx < order.length; newIdx++) {
    const oldIdx = order[newIdx]!;
    oldToNew.set(oldIdx, newIdx);
    reordered[newIdx] = {
      ...tracks[oldIdx]!,
      playlistIndex: newIdx,
    };
  }

  const nextPlayingTrackIndex =
    playingTrackIndex !== null ? (oldToNew.get(playingTrackIndex) ?? null) : null;

  return {
    tracks: reordered,
    nextPlayingTrackIndex,
    oldToNew,
    applied: true,
  };
}

export interface RemoveResult {
  tracks: Track[];
  removedCount: number;
  nextPlayingTrackIndex: number | null;
  oldToNew: Map<number, number>;
  /** Suggested playlist index to focus next so repeated Del presses stay smooth. */
  nextFocusPlaylistIndex: number | null;
  changed: boolean;
}

/**
 * Removes the specified track indices from `tracks`, re-indexing `playlistIndex`
 * cleanly to `0..M-1` and remapping `playingTrackIndex`.
 */
export function applyRemoveToTracks(
  tracks: readonly Track[],
  indicesToRemove: readonly number[],
  playingTrackIndex: number | null,
): RemoveResult {
  const removeSet = new Set<number>();
  for (const idx of indicesToRemove) {
    if (Number.isInteger(idx) && idx >= 0 && idx < tracks.length) {
      removeSet.add(idx);
    }
  }
  const oldToNew = new Map<number, number>();
  if (removeSet.size === 0) {
    for (let i = 0; i < tracks.length; i++) oldToNew.set(i, i);
    return {
      tracks: tracks as Track[],
      removedCount: 0,
      nextPlayingTrackIndex: playingTrackIndex,
      oldToNew,
      nextFocusPlaylistIndex: null,
      changed: false,
    };
  }

  let firstRemoved = tracks.length;
  for (const idx of removeSet) {
    if (idx < firstRemoved) firstRemoved = idx;
  }

  const remaining: Track[] = [];
  for (let oldIdx = 0; oldIdx < tracks.length; oldIdx++) {
    if (removeSet.has(oldIdx)) continue;
    const newIdx = remaining.length;
    oldToNew.set(oldIdx, newIdx);
    remaining.push({
      ...tracks[oldIdx]!,
      playlistIndex: newIdx,
    });
  }

  const nextPlayingTrackIndex =
    playingTrackIndex !== null ? (oldToNew.get(playingTrackIndex) ?? null) : null;
  const nextFocusPlaylistIndex =
    remaining.length === 0 ? null : Math.min(firstRemoved, remaining.length - 1);

  return {
    tracks: remaining,
    removedCount: removeSet.size,
    nextPlayingTrackIndex,
    oldToNew,
    nextFocusPlaylistIndex,
    changed: true,
  };
}

export interface EscapeContext {
  dragActive: boolean;
  settingsOpen: boolean;
  shortcutsOpen?: boolean;
  autoPopoverOpen?: boolean;
  inlineRenameOpen?: boolean;
  colMenuOpen?: boolean;
  sidebarMenuOpen?: boolean;
  orderFanoutOpen?: boolean;
  searchInputFocused: boolean;
  playlistSearchInputFocused?: boolean;
  hasSearchQuery: boolean;
  hasPlaylistSearchQuery?: boolean;
  lyricsOpen: boolean;
  queueOpen?: boolean;
  hasSelection: boolean;
}

export type EscapeAction =
  | 'cancel-drag'
  | 'close-settings'
  | 'close-shortcuts'
  | 'close-autopopover'
  | 'cancel-rename'
  | 'close-col-menu'
  | 'close-sidebar-menu'
  | 'close-order-fanout'
  | 'clear-search'
  | 'blur-search'
  | 'clear-playlist-search'
  | 'blur-playlist-search'
  | 'close-lyrics'
  | 'close-queue'
  | 'clear-selection'
  | 'none';

/**
 * Single authoritative Escape-unwind priority order: each press steps back
 * exactly one UI layer (most-transient overlay -> docked panels -> list selection).
 *
 * Docked panels (`Lyrics` / `Queue`) unwind BEFORE passive playlist track selection
 * so pressing `Esc` closes an open panel on the 1st press without destroying the
 * user's playlist selection.
 */
export function resolveEscapeAction(ctx: EscapeContext): EscapeAction {
  if (ctx.dragActive) return 'cancel-drag';
  if (ctx.shortcutsOpen) return 'close-shortcuts';
  if (ctx.settingsOpen) return 'close-settings';
  if (ctx.autoPopoverOpen) return 'close-autopopover';
  if (ctx.inlineRenameOpen) return 'cancel-rename';
  if (ctx.colMenuOpen) return 'close-col-menu';
  if (ctx.orderFanoutOpen) return 'close-order-fanout';
  if (ctx.sidebarMenuOpen) return 'close-sidebar-menu';
  if (ctx.searchInputFocused) {
    return ctx.hasSearchQuery ? 'clear-search' : 'blur-search';
  }
  if (ctx.playlistSearchInputFocused) {
    return ctx.hasPlaylistSearchQuery ? 'clear-playlist-search' : 'blur-playlist-search';
  }
  if (ctx.hasSearchQuery) return 'clear-search';
  if (ctx.hasPlaylistSearchQuery) return 'clear-playlist-search';
  if (ctx.lyricsOpen) return 'close-lyrics';
  if (ctx.queueOpen) return 'close-queue';
  if (ctx.hasSelection) return 'clear-selection';
  return 'none';
}

/**
 * Computes a valid index permutation moving one queue entry from `fromIndex` to `toIndex`.
 * Returns `null` for out-of-range indices or no-op moves.
 */
export function computeQueueMoveOrder(
  length: number,
  fromIndex: number,
  toIndex: number,
): number[] | null {
  if (
    !Number.isInteger(length) ||
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    length <= 1 ||
    fromIndex < 0 ||
    fromIndex >= length ||
    toIndex < 0 ||
    toIndex >= length ||
    fromIndex === toIndex
  ) {
    return null;
  }
  const order: number[] = [];
  for (let i = 0; i < length; i++) {
    order.push(i);
  }
  const [moved] = order.splice(fromIndex, 1);
  order.splice(toIndex, 0, moved!);
  return order;
}

/**
 * Tri-state column sort cycle:
 * unsorted (or other column) -> ascending -> descending -> unsorted (original order).
 */
export function nextSortState(
  current: PlaylistSortState | null,
  clickedColumn: SortColumn,
): PlaylistSortState | null {
  if (!current || current.column !== clickedColumn) {
    return { column: clickedColumn, direction: 'asc' };
  }
  if (current.direction === 'asc') {
    return { column: clickedColumn, direction: 'desc' };
  }
  return null;
}

/**
 * Extracts a normalized parent-folder key from `track.path` (falling back to
 * `track.directory`) so different pressings/editions of the same album title
 * never interleave tracks when sorting by artist or track number.
 */
function extractAlbumFolderKey(track: Track): string {
  const raw = track.path || '';
  const sep = Math.max(raw.lastIndexOf('\\'), raw.lastIndexOf('/'));
  if (sep > 0) {
    return raw.slice(0, sep).replace(/\\/g, '/').toLowerCase();
  }
  return (track.directory ?? '').trim().toLowerCase();
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function compareNatural(a: string, b: string): number {
  if (a === b) return 0;
  return NATURAL_COLLATOR.compare(a, b);
}

interface SortDecoratedTrack {
  readonly pos: number;
  readonly track: Track;
  readonly artist: string;
  readonly albumArtist: string;
  readonly album: string;
  readonly date: string;
  readonly title: string;
  readonly codec: string;
  readonly folder: string;
  /** 0-based copy index of identical `track.id` occurrences in input order. */
  readonly occIdx: number;
}

/**
 * Computes a guaranteed-bijective permutation `order` (`order[newPos] = oldPos`)
 * sorting `tracks` for non-destructive view projection or explicit playlist commit.
 *
 * Guarantees:
 * - Strict total order (irreflexive, asymmetric, transitive, deterministic via `pos`).
 * - Different pressings (`folder`) and duplicate album copies (`occIdx`) sit strictly
 *   above `discNumber` and `trackNumber`, so repeated albums never interleave as
 *   `01, 01, 02, 02`.
 * - Single comparator shared by live view sorting (`sortTracksForView`) and explicit
 *   save-to-playlist (`computeApplySortPermutation`) for 100% WYSIWYG parity.
 * - Commutes with track-intrinsic search filters: `sort(filter(T)) == filter(sort(T))`.
 */
export function computeViewSortOrder(
  tracks: readonly Track[],
  column: SortColumn,
  direction: SortDirection,
): number[] {
  const n = tracks.length;
  if (n <= 1) return n === 1 ? [0] : [];

  const occCounts = new Map<string, number>();
  const decorated = new Array<SortDecoratedTrack>(n);
  for (let i = 0; i < n; i++) {
    const t = tracks[i]!;
    const idKey = t.id || t.path;
    const occIdx = occCounts.get(idKey) ?? 0;
    occCounts.set(idKey, occIdx + 1);
    decorated[i] = {
      pos: i,
      track: t,
      artist: t.artist || '',
      albumArtist: t.albumArtist || t.artist || '',
      album: t.album || '',
      date: t.date || '',
      title: t.title || '',
      codec: t.codec || '',
      folder: extractAlbumFolderKey(t),
      occIdx,
    };
  }

  const dir = direction === 'desc' ? -1 : 1;

  const cmpAlbumTailAsc = (a: SortDecoratedTrack, b: SortDecoratedTrack): number =>
    compareNatural(a.date, b.date) ||
    compareNatural(a.album, b.album) ||
    compareNatural(a.folder, b.folder) ||
    a.occIdx - b.occIdx ||
    a.track.discNumber - b.track.discNumber ||
    a.track.trackNumber - b.track.trackNumber ||
    compareNatural(a.title, b.title);

  decorated.sort((a, b) => {
    let res = 0;
    switch (column) {
      case 'trackNumber': {
        // Flip the full album+track hierarchy while keeping folder & occIdx strictly
        // above disc/track so duplicate pressings/copies never interleave in asc or desc.
        const hier =
          compareNatural(a.albumArtist, b.albumArtist) ||
          compareNatural(a.date, b.date) ||
          compareNatural(a.album, b.album) ||
          compareNatural(a.folder, b.folder) ||
          a.occIdx - b.occIdx ||
          a.track.discNumber - b.track.discNumber ||
          a.track.trackNumber - b.track.trackNumber ||
          compareNatural(a.title, b.title);
        res = hier * dir;
        break;
      }
      case 'title':
        res =
          compareNatural(a.title, b.title) * dir ||
          compareNatural(a.artist, b.artist) ||
          compareNatural(a.album, b.album) ||
          compareNatural(a.folder, b.folder) ||
          a.occIdx - b.occIdx ||
          a.track.discNumber - b.track.discNumber ||
          a.track.trackNumber - b.track.trackNumber;
        break;
      case 'artist':
        // Flip primary artist order while keeping each artist's albums & tracks readable (01..N).
        res = compareNatural(a.artist, b.artist) * dir || cmpAlbumTailAsc(a, b);
        break;
      case 'rating':
        res =
          (a.track.rating - b.track.rating) * dir ||
          compareNatural(a.albumArtist, b.albumArtist) ||
          cmpAlbumTailAsc(a, b);
        break;
      case 'playCount':
        res =
          (a.track.playCount - b.track.playCount) * dir ||
          compareNatural(a.artist, b.artist) ||
          cmpAlbumTailAsc(a, b);
        break;
      case 'codec': {
        const primary =
          compareNatural(a.codec, b.codec) || a.track.bitrate - b.track.bitrate;
        res =
          primary * dir ||
          compareNatural(a.artist, b.artist) ||
          cmpAlbumTailAsc(a, b);
        break;
      }
      case 'duration':
        res =
          (a.track.duration - b.track.duration) * dir ||
          compareNatural(a.title, b.title) ||
          compareNatural(a.artist, b.artist);
        break;
    }
    return res !== 0 ? res : a.pos - b.pos;
  });

  const order = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    order[i] = decorated[i]!.pos;
  }
  return order;
}

/**
 * Pure non-destructive view projection: returns `tracks` in `sortState` order while
 * keeping every `Track` reference and its authoritative host `playlistIndex` intact.
 */
export function sortTracksForView(
  tracks: readonly Track[],
  sortState: PlaylistSortState | null,
): readonly Track[] {
  if (!sortState || tracks.length <= 1) return tracks;
  const order = computeViewSortOrder(tracks, sortState.column, sortState.direction);
  const out = new Array<Track>(order.length);
  for (let i = 0; i < order.length; i++) {
    out[i] = tracks[order[i]!]!;
  }
  return out;
}

/**
 * Computes the exact WYSIWYG host reorder permutation (`order[newIdx] = oldIdx`)
 * to permanently save the current view sort onto the full host playlist via
 * serialized `bridge.reorderTracks()`.
 */
export function computeApplySortPermutation(
  hostTracks: readonly Track[],
  sortState: PlaylistSortState,
): { order: number[]; changed: boolean } {
  const order = computeViewSortOrder(hostTracks, sortState.column, sortState.direction);
  const changed = order.some((oldIdx, newIdx) => oldIdx !== newIdx);
  return { order, changed };
}

export interface NavigableRowItem {
  readonly kind: 'track' | 'collapsed-group';
  readonly displayIdx: number;
  /** All playlist indices represented by this row (1 for a track, N for a collapsed album). */
  readonly trackIndices: readonly number[];
  /** Representative playlist index (the track itself, or track 1 of a collapsed album). */
  readonly primaryPlaylistIndex: number;
  readonly groupKey: string;
  /** Primary & secondary display labels for Explorer-style type-ahead jump. */
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
  readonly tertiaryLabel: string;
}

/**
 * Projects rendered `displayRows` into a single total navigation sequence covering
 * BOTH expanded track rows and collapsed album header rows in exact visual order.
 *
 * Invariant:
 * Whenever `displayRows` contains any tracks (expanded, mixed, or all collapsed),
 * the returned list is non-empty, starts at the visual top, ends at the visual
 * bottom, and covers 100% of the playlist tracks currently represented in view.
 */
export function buildNavigableRows(displayRows: readonly DisplayRow[]): NavigableRowItem[] {
  const out: NavigableRowItem[] = [];
  for (let i = 0; i < displayRows.length; i++) {
    const row = displayRows[i]!;
    if (row.kind === 'track') {
      out.push({
        kind: 'track',
        displayIdx: i,
        trackIndices: [row.track.playlistIndex],
        primaryPlaylistIndex: row.track.playlistIndex,
        groupKey: row.groupKey,
        primaryLabel: row.track.title,
        secondaryLabel: row.track.artist,
        tertiaryLabel: row.track.album,
      });
    } else if (row.kind === 'group' && row.collapsed && row.trackIndices.length > 0) {
      out.push({
        kind: 'collapsed-group',
        displayIdx: i,
        trackIndices: row.trackIndices,
        primaryPlaylistIndex: row.trackIndices[0]!,
        groupKey: row.key,
        primaryLabel: row.albumArtist,
        secondaryLabel: row.album,
        tertiaryLabel: '',
      });
    }
  }
  return out;
}

export function selectNavItemAt(
  navItems: readonly NavigableRowItem[],
  pos: number,
): SelectionState {
  if (navItems.length === 0) return EMPTY_SELECTION;
  const safe = clampPos(pos, navItems.length);
  const item = navItems[safe]!;
  return {
    selected: new Set<number>(item.trackIndices),
    focusPos: safe,
    anchorPos: safe,
  };
}

export function toggleNavItemAt(
  state: SelectionState,
  navItems: readonly NavigableRowItem[],
  pos: number,
): SelectionState {
  if (navItems.length === 0) return EMPTY_SELECTION;
  const safe = clampPos(pos, navItems.length);
  const item = navItems[safe]!;
  const next = new Set<number>(state.selected);
  const allSelected = item.trackIndices.every((idx) => next.has(idx));
  for (const idx of item.trackIndices) {
    if (allSelected) next.delete(idx);
    else next.add(idx);
  }
  return {
    selected: next,
    focusPos: safe,
    anchorPos: safe,
  };
}

export function selectNavRangeTo(
  state: SelectionState,
  navItems: readonly NavigableRowItem[],
  targetPos: number,
): SelectionState {
  if (navItems.length === 0) return EMPTY_SELECTION;
  const safeTarget = clampPos(targetPos, navItems.length);
  const anchor =
    state.anchorPos !== null
      ? clampPos(state.anchorPos, navItems.length)
      : state.focusPos !== null
        ? clampPos(state.focusPos, navItems.length)
        : safeTarget;

  const lo = Math.min(anchor, safeTarget);
  const hi = Math.max(anchor, safeTarget);
  const next = new Set<number>();
  for (let i = lo; i <= hi; i++) {
    for (const idx of navItems[i]!.trackIndices) {
      next.add(idx);
    }
  }
  return {
    selected: next,
    focusPos: safeTarget,
    anchorPos: anchor,
  };
}

export interface GroupContextMenuResolution {
  /** Sorted playlist indices to pass to the native track context menu. */
  readonly targetIndices: number[];
  /** Updated selection state, or `null` when the existing selection is preserved as-is. */
  readonly nextSelection: SelectionState | null;
}

/**
 * Resolves selection and target playlist indices when right-clicking an album group header.
 *
 * - If every track of the clicked album is already selected (either this album alone or a
 *   multi-album selection), preserves the current selection and targets all selected tracks.
 * - Otherwise (no selection, another album selected, or only a subset of this album selected),
 *   selects every track belonging to the album (matching left-click on the album header) and
 *   targets those album tracks — producing the exact same native context menu as selecting
 *   all songs of the album and right-clicking them.
 */
export function resolveGroupHeaderContextMenuSelection(
  current: SelectionState,
  groupIndices: readonly number[],
  totalTracksCount: number,
  navItems: readonly NavigableRowItem[],
  collapsedNavPos: number | undefined,
  firstTrackNavPos: number | null,
): GroupContextMenuResolution {
  const validGroup = getSortedSelectedIndices(new Set(groupIndices), totalTracksCount);
  if (validGroup.length === 0) {
    return { targetIndices: [], nextSelection: null };
  }

  const allGroupSelected = validGroup.every((idx) => current.selected.has(idx));
  if (allGroupSelected) {
    return {
      targetIndices: getSortedSelectedIndices(current.selected, totalTracksCount),
      nextSelection: null,
    };
  }

  if (collapsedNavPos !== undefined) {
    const nextSelection = selectNavItemAt(navItems, collapsedNavPos);
    return {
      targetIndices: getSortedSelectedIndices(nextSelection.selected, totalTracksCount),
      nextSelection,
    };
  }

  const nextSelection: SelectionState = {
    selected: new Set<number>(validGroup),
    focusPos: firstTrackNavPos,
    anchorPos: firstTrackNavPos,
  };
  return {
    targetIndices: validGroup,
    nextSelection,
  };
}

export function selectAllNavItems(
  navItems: readonly NavigableRowItem[],
  currentFocusPos: number | null,
): SelectionState {
  const count = navItems.length;
  if (count === 0) return EMPTY_SELECTION;
  const next = new Set<number>();
  for (let i = 0; i < count; i++) {
    for (const idx of navItems[i]!.trackIndices) {
      next.add(idx);
    }
  }
  const focusPos = currentFocusPos !== null ? clampPos(currentFocusPos, count) : 0;
  return {
    selected: next,
    focusPos,
    anchorPos: 0,
  };
}

export function navigateNavItems(
  state: SelectionState,
  navItems: readonly NavigableRowItem[],
  direction: NavDirection,
  pageStep: number,
  extendRange: boolean,
): SelectionState {
  const count = navItems.length;
  if (count === 0) return EMPTY_SELECTION;

  const step = Math.max(1, Math.floor(pageStep));
  const cur = state.focusPos !== null ? clampPos(state.focusPos, count) : null;
  let nextPos: number;

  switch (direction) {
    case 'down':
      nextPos = cur === null ? 0 : Math.min(count - 1, cur + 1);
      break;
    case 'up':
      nextPos = cur === null ? count - 1 : Math.max(0, cur - 1);
      break;
    case 'pageDown':
      nextPos = cur === null ? Math.min(count - 1, step) : Math.min(count - 1, cur + step);
      break;
    case 'pageUp':
      nextPos = cur === null ? 0 : Math.max(0, cur - step);
      break;
    case 'home':
      nextPos = 0;
      break;
    case 'end':
      nextPos = count - 1;
      break;
  }

  if (extendRange) {
    return selectNavRangeTo(state, navItems, nextPos);
  }
  return selectNavItemAt(navItems, nextPos);
}

/**
 * Windows Explorer-style type-ahead jump across unified navigable rows
 * (matches track title/artist/album when expanded and albumArtist/album when collapsed).
 */
export function findNavTypeAheadMatch(
  navItems: readonly NavigableRowItem[],
  prefix: string,
  startPos: number,
): number | null {
  const needle = prefix.trim().toLowerCase();
  const count = navItems.length;
  if (!needle || count === 0) return null;

  const base = ((startPos % count) + count) % count;
  // Pass 1: prefix match on primary or secondary label
  for (let step = 0; step < count; step++) {
    const idx = (base + step) % count;
    const item = navItems[idx]!;
    if (
      item.primaryLabel.toLowerCase().startsWith(needle) ||
      item.secondaryLabel.toLowerCase().startsWith(needle)
    ) {
      return idx;
    }
  }
  // Pass 2: substring fallback for multi-char prefixes
  if (needle.length >= 2) {
    for (let step = 0; step < count; step++) {
      const idx = (base + step) % count;
      const item = navItems[idx]!;
      if (
        item.primaryLabel.toLowerCase().includes(needle) ||
        item.secondaryLabel.toLowerCase().includes(needle) ||
        (item.tertiaryLabel && item.tertiaryLabel.toLowerCase().includes(needle))
      ) {
        return idx;
      }
    }
  }
  return null;
}

/**
 * Parses clipboard text into candidate local paths or media URLs (one per line).
 */
export function parseClipboardPaths(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^"(.*)"$/, '$1');
    if (!line || line.length > 2048) continue;
    const looksPlayable =
      /^[a-zA-Z]:[\\/]/.test(line) ||
      line.startsWith('\\\\') ||
      line.startsWith('/') ||
      /^(https?|file|file-relative):\/\//i.test(line);
    if (looksPlayable) {
      out.push(line);
    }
  }
  return out;
}
