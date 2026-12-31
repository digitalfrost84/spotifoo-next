import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PlayerBridge } from '../bridge/types';
import type { Translator } from '../domain/i18n';
import { computeApplySortPermutation, nextSortState } from '../domain/playlistOps';
import { PlaylistSortMemory, resolvePlaylistKey } from '../domain/playlistSortMemory';
import type { PlaylistSummary, SortColumn, Track } from '../domain/types';
import { playlistStorageKey } from '../domain/viewPositionStorage';

interface UsePlaylistSortOptions {
  bridge: PlayerBridge;
  activePlaylistId: number;
  /** Full, unfiltered host tracks in authoritative foobar2000 order (System of Record). */
  hostTracks: readonly Track[];
  tracksComplete: boolean;
  playlistsRef: { current: readonly PlaylistSummary[] };
  translatorRef: { current: Translator };
  showToast: (text: string, ok: boolean) => void;
}

/**
 * Manages per-playlist non-destructive view sorting and fenced explicit
 * "Save sort order to playlist" commits.
 *
 * Guarantees:
 * - Column header clicks (`handleSortColumn`) are 100% synchronous in-memory view
 *   projections and NEVER mutate the foobar2000 playlist or undo stack.
 * - Explicit saving (`handleApplySortToPlaylist`) computes the exact WYSIWYG
 *   bijective permutation from `hostTracks` and commits via serialized, CAS-checked
 *   `bridge.reorderTracks` (undoable with Ctrl+Z).
 * - Completion is fenced by `(targetKey, targetSort)` so switching sort columns or
 *   playlists while an apply RPC is in flight never clobbers the newer sort state.
 */
export function usePlaylistSort({
  bridge,
  activePlaylistId,
  hostTracks,
  tracksComplete,
  playlistsRef,
  translatorRef,
  showToast,
}: UsePlaylistSortOptions) {
  const [sortVersion, setSortVersion] = useState(0);
  const [applyingSortKeys, setApplyingSortKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [sortDiscardEvent, setSortDiscardEvent] = useState<{ tick: number; playlistKey: string }>({
    tick: 0,
    playlistKey: '',
  });
  const sortMemoryRef = useRef<PlaylistSortMemory | null>(null);
  if (sortMemoryRef.current === null) sortMemoryRef.current = new PlaylistSortMemory();
  const sortMemory = sortMemoryRef.current;
  const applyingKeysRef = useRef<Set<string>>(new Set());

  const playlists = playlistsRef.current;
  const activeKey = resolvePlaylistKey(playlists, activePlaylistId);
  const liveKeysSignature = playlists.map((p) => playlistStorageKey(p.id, p.guid)).join('\n');

  // Drop sort state of playlists that were closed.
  useEffect(() => {
    const current = playlistsRef.current;
    if (sortMemory.prune(current) > 0) setSortVersion((v) => v + 1);
  }, [liveKeysSignature, playlistsRef, sortMemory]);

  const sortState = useMemo(
    () => sortMemory.get(activeKey) ?? null,
    [activeKey, sortVersion, sortMemory],
  );
  const isSortedView = sortState !== null;
  const isApplyingSort = applyingSortKeys.has(activeKey);

  const handleSortColumn = useCallback(
    (column: SortColumn) => {
      const plKey = resolvePlaylistKey(playlistsRef.current, activePlaylistId);
      const currentSort = sortMemory.get(plKey) ?? null;
      const next = nextSortState(currentSort, column);
      if (next === null) {
        sortMemory.delete(plKey);
      } else {
        sortMemory.set(plKey, next);
      }
      setSortVersion((v) => v + 1);
    },
    [activePlaylistId, playlistsRef, sortMemory],
  );

  const handleClearSort = useCallback(() => {
    const plKey = resolvePlaylistKey(playlistsRef.current, activePlaylistId);
    if (sortMemory.delete(plKey)) {
      setSortVersion((v) => v + 1);
    }
  }, [activePlaylistId, playlistsRef, sortMemory]);

  const handleApplySortToPlaylist = useCallback(() => {
    const plId = activePlaylistId;
    const plKey = resolvePlaylistKey(playlistsRef.current, plId);
    const targetSort = sortMemory.get(plKey) ?? null;
    if (!targetSort || !tracksComplete || hostTracks.length <= 1) return;
    if (applyingKeysRef.current.has(plKey)) return;

    const { order, changed } = computeApplySortPermutation(hostTracks, targetSort);
    if (!changed) {
      // Host playlist is already in this exact order: discard view-sort overlay in place
      // without creating a no-op undo entry.
      sortMemory.delete(plKey);
      setSortVersion((v) => v + 1);
      setSortDiscardEvent((prev) => ({ tick: prev.tick + 1, playlistKey: plKey }));
      showToast(translatorRef.current.t('app.toastPlaylistAlreadySorted'), true);
      return;
    }

    applyingKeysRef.current.add(plKey);
    setApplyingSortKeys(new Set(applyingKeysRef.current));

    void bridge
      .reorderTracks(plId, order)
      .then((res) => {
        if (res.ok) {
          // Fenced completion (FixApplyFence): clear the view-sort overlay ONLY if this
          // playlist is still showing the exact sort that was just saved to foobar2000.
          const liveSort = sortMemory.get(plKey);
          if (
            liveSort &&
            liveSort.column === targetSort.column &&
            liveSort.direction === targetSort.direction
          ) {
            sortMemory.delete(plKey);
            setSortVersion((v) => v + 1);
            setSortDiscardEvent((prev) => ({ tick: prev.tick + 1, playlistKey: plKey }));
          }
          showToast(translatorRef.current.t('app.toastSortSavedToPlaylist'), true);
        } else if (res.message) {
          showToast(res.message, false);
        }
      })
      .catch(() => {
        // Ensure unexpected bridge rejections never leave the sort overlay permanently wedged
      })
      .finally(() => {
        applyingKeysRef.current.delete(plKey);
        setApplyingSortKeys(new Set(applyingKeysRef.current));
      });
  }, [activePlaylistId, hostTracks, tracksComplete, bridge, playlistsRef, sortMemory, showToast, translatorRef]);

  return {
    sortState,
    isSortedView,
    isApplyingSort,
    sortDiscardEvent,
    handleSortColumn,
    handleClearSort,
    handleApplySortToPlaylist,
  };
}
