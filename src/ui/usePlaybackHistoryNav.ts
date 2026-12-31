import { useCallback, useEffect, useRef } from 'preact/hooks';
import type { PlayerBridge } from '../bridge/types';
import {
  buildPlaybackHistoryEntry,
  clearPendingPlaybackNavigation,
  createPlaybackHistoryState,
  markPendingFallbackBack,
  recordPlaybackHistoryEntry,
  stepPlaybackHistory,
  type PlaybackHistoryState,
} from '../domain/playbackHistory';
import type { PlaybackState, PlaylistSummary, Track } from '../domain/types';

interface UsePlaybackHistoryNavOptions {
  bridge: PlayerBridge;
  playback: PlaybackState;
  activePlaylistId: number;
  modalOpen: boolean;
  playbackRef: { current: PlaybackState };
  activePlaylistIdRef: { current: number };
  playlistsRef: { current: readonly PlaylistSummary[] };
  tracksRef: { current: readonly Track[] };
  onClearSearch: () => void;
  onTriggerJumpToPlaying: () => void;
}

/**
 * Browser-style Back / Forward playback navigation (Mouse buttons 3/4 and Alt+Left/Right),
 * recording played tracks and revealing targets cleanly across playlist switches.
 */
export function usePlaybackHistoryNav({
  bridge,
  playback,
  activePlaylistId,
  modalOpen,
  playbackRef,
  activePlaylistIdRef,
  playlistsRef,
  tracksRef,
  onClearSearch,
  onTriggerJumpToPlaying,
}: UsePlaybackHistoryNavOptions) {
  const playbackHistoryRef = useRef<PlaybackHistoryState>(createPlaybackHistoryState());
  const pendingHistoryNavTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingHistoryRevealRef = useRef<
    | { kind: 'exact'; playlistId: number; trackIndex: number }
    | { kind: 'any-change'; baseSeq: number }
    | null
  >(null);
  const lastMouseHistoryAtRef = useRef(0);

  const cancelPendingHistoryNav = useCallback(() => {
    if (pendingHistoryNavTimerRef.current !== null) {
      clearTimeout(pendingHistoryNavTimerRef.current);
      pendingHistoryNavTimerRef.current = null;
    }
    playbackHistoryRef.current = clearPendingPlaybackNavigation(playbackHistoryRef.current);
    pendingHistoryRevealRef.current = null;
  }, []);

  useEffect(() => {
    return cancelPendingHistoryNav;
  }, [cancelPendingHistoryNav]);

  // Record playing tracks into browser-style playback history (Back / Forward).
  useEffect(() => {
    if (
      playback.playingPlaylistId === null ||
      playback.playingTrackIndex === null ||
      !playback.currentTrack
    ) {
      return;
    }
    const pl = playlistsRef.current.find((p) => p.id === playback.playingPlaylistId) ?? null;
    const entry = buildPlaybackHistoryEntry(
      pl,
      playback.playingPlaylistId,
      playback.playingTrackIndex,
      playback.currentTrack.id,
    );
    const prev = playbackHistoryRef.current;
    const next = recordPlaybackHistoryEntry(prev, entry);
    playbackHistoryRef.current = next;
    if (
      (prev.pendingNavigation !== null && next.pendingNavigation === null) ||
      (prev.pendingFallbackBack && !next.pendingFallbackBack)
    ) {
      if (pendingHistoryNavTimerRef.current !== null) {
        clearTimeout(pendingHistoryNavTimerRef.current);
        pendingHistoryNavTimerRef.current = null;
      }
      // If a brand-new external track aborted a pending exact navigation, also clear the
      // reveal ref so it cannot survive without a timer and yank the UI later.
      const pendingReveal = pendingHistoryRevealRef.current;
      if (
        prev.pendingNavigation !== null &&
        next.pendingNavigation === null &&
        pendingReveal?.kind === 'exact' &&
        (pendingReveal.playlistId !== playback.playingPlaylistId ||
          pendingReveal.trackIndex !== playback.playingTrackIndex)
      ) {
        pendingHistoryRevealRef.current = null;
      }
    }
  }, [
    playback.playingPlaylistId,
    playback.playingTrackIndex,
    playback.currentTrack?.id,
    playback.trackChangeSeq,
    playlistsRef,
  ]);

  // After a Mouse Back / Forward playback switch, reveal the target track in the playlist.
  useEffect(() => {
    const pending = pendingHistoryRevealRef.current;
    if (!pending) return;
    if (pending.kind === 'exact') {
      if (
        playback.playingPlaylistId === pending.playlistId &&
        playback.playingTrackIndex === pending.trackIndex
      ) {
        if (activePlaylistId !== pending.playlistId) {
          onClearSearch();
          void bridge.selectPlaylist(pending.playlistId);
          return;
        }
        pendingHistoryRevealRef.current = null;
        onTriggerJumpToPlaying();
      }
      return;
    }
    if (
      playback.trackChangeSeq > pending.baseSeq &&
      playback.playingPlaylistId !== null &&
      playback.playingTrackIndex !== null
    ) {
      if (activePlaylistId !== playback.playingPlaylistId) {
        pendingHistoryRevealRef.current = {
          kind: 'exact',
          playlistId: playback.playingPlaylistId,
          trackIndex: playback.playingTrackIndex,
        };
        onClearSearch();
        void bridge.selectPlaylist(playback.playingPlaylistId);
        return;
      }
      pendingHistoryRevealRef.current = null;
      onTriggerJumpToPlaying();
    }
  }, [
    bridge,
    playback.playingPlaylistId,
    playback.playingTrackIndex,
    playback.trackChangeSeq,
    activePlaylistId,
    onClearSearch,
    onTriggerJumpToPlaying,
  ]);

  const handlePlaybackHistoryStep = useCallback(
    (direction: -1 | 1) => {
      const res = stepPlaybackHistory(
        playbackHistoryRef.current,
        direction,
        playlistsRef.current,
        activePlaylistIdRef.current,
        tracksRef.current,
      );
      if (res.target) {
        playbackHistoryRef.current = res.state;
        if (pendingHistoryNavTimerRef.current !== null) {
          clearTimeout(pendingHistoryNavTimerRef.current);
        }
        pendingHistoryNavTimerRef.current = setTimeout(() => {
          cancelPendingHistoryNav();
        }, 2000);

        const { playlistId, trackIndex } = res.target;
        pendingHistoryRevealRef.current = { kind: 'exact', playlistId, trackIndex };
        if (playlistId !== activePlaylistIdRef.current) {
          onClearSearch();
          void bridge.selectPlaylist(playlistId);
        }
        void bridge.playTrack(playlistId, trackIndex);
        if (
          playbackRef.current.playingPlaylistId === playlistId &&
          playbackRef.current.playingTrackIndex === trackIndex &&
          activePlaylistIdRef.current === playlistId
        ) {
          pendingHistoryRevealRef.current = null;
          onTriggerJumpToPlaying();
        }
        return;
      }

      if (direction === -1 && res.fallbackPrev) {
        if (!playbackRef.current.currentTrack && tracksRef.current.length === 0) return;
        playbackHistoryRef.current = markPendingFallbackBack(res.state);
        if (pendingHistoryNavTimerRef.current !== null) {
          clearTimeout(pendingHistoryNavTimerRef.current);
        }
        pendingHistoryNavTimerRef.current = setTimeout(() => {
          cancelPendingHistoryNav();
        }, 2000);
        pendingHistoryRevealRef.current = {
          kind: 'any-change',
          baseSeq: playbackRef.current.trackChangeSeq,
        };
        void bridge.prev();
      }
    },
    [
      bridge,
      playlistsRef,
      activePlaylistIdRef,
      tracksRef,
      playbackRef,
      onClearSearch,
      onTriggerJumpToPlaying,
      cancelPendingHistoryNav,
    ],
  );

  // Mouse Back (button 3) / Mouse Forward (button 4) -> browser-style playback history
  useEffect(() => {
    const onMouseNav = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      if (event.type !== 'mouseup' || modalOpen) return;
      lastMouseHistoryAtRef.current = performance.now();
      handlePlaybackHistoryStep(event.button === 3 ? -1 : 1);
    };
    window.addEventListener('mousedown', onMouseNav, true);
    window.addEventListener('mouseup', onMouseNav, true);
    window.addEventListener('auxclick', onMouseNav, true);
    return () => {
      window.removeEventListener('mousedown', onMouseNav, true);
      window.removeEventListener('mouseup', onMouseNav, true);
      window.removeEventListener('auxclick', onMouseNav, true);
    };
  }, [modalOpen, handlePlaybackHistoryStep]);

  return {
    handlePlaybackHistoryStep,
    cancelPendingHistoryNav,
    lastMouseHistoryAtRef,
  };
}
