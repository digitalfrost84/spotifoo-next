import { memo } from 'preact/compat';
import { useEffect, useState } from 'preact/hooks';
import { ARTWORK_THUMB_BUCKET } from '../bridge/artworkCache';
import type { PlayerBridge } from '../bridge/types';
import { formatBitrate, formatDurationSummary, formatTime } from '../domain/format';
import { buildNavigableRows, type NavigableRowItem } from '../domain/playlistOps';
import {
  formatReleaseLabelCatalog,
  formatReleaseMediumLabel,
  formatReplayGainPeak,
  formatSignedDb,
} from '../domain/releaseInfo';
import { overflowTooltipProps, tooltipProps } from '../domain/tooltipPolicy';
import type { AlbumGroupHeaderRow, DiscDividerRow, DisplayRow, Track } from '../domain/types';
import { ChevronIcon, PlayIcon, VinylIcon } from './Icons';
import { useI18n } from './I18nContext';

export function subscribeArtworkWithSnapshot(
  bridge: Pick<PlayerBridge, 'subscribeArtwork' | 'getCachedArtworkUrl'>,
  trackPath: string,
  renderedUrl: string | null | undefined,
  onChange: () => void,
): (() => void) | undefined {
  if (!bridge.subscribeArtwork) return undefined;
  let notifiedDuringSetup = false;
  const unsub = bridge.subscribeArtwork(trackPath, ARTWORK_THUMB_BUCKET, () => {
    notifiedDuringSetup = true;
    onChange();
  });
  // Close the render-to-effect lost-wakeup window: if the pipeline resolved or
  // updated L1 after render and before subscribeArtwork registered (for example
  // a fast local 404 -> L2 online hit or a 512px Now-Playing broadcast), notify now.
  if (!notifiedDuringSetup) {
    const latest = bridge.getCachedArtworkUrl?.(trackPath, ARTWORK_THUMB_BUCKET);
    if (latest !== renderedUrl) {
      onChange();
    }
  }
  return unsub;
}

const AlbumCoverThumb = memo(function AlbumCoverThumb({
  bridge,
  firstTrackPath,
  artworkUrl,
}: {
  bridge: PlayerBridge;
  firstTrackPath: string;
  artworkUrl?: string;
}) {
  const [, setSubRev] = useState(0);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [fallbackAsync, setFallbackAsync] = useState<{
    path: string;
    url: string | null | undefined;
  }>(() => ({ path: firstTrackPath, url: undefined }));

  const hasCoordinatedPipeline =
    typeof bridge.subscribeArtwork === 'function' &&
    typeof bridge.syncArtworkViewport === 'function';

  const cachedSync =
    artworkUrl ?? bridge.getCachedArtworkUrl?.(firstTrackPath, ARTWORK_THUMB_BUCKET);

  // Subscribe only to this single cover key so L2 IndexedDB hits and host fetches
  // re-render just this <img> without re-rendering PlaylistView or sibling rows.
  useEffect(() => {
    if (artworkUrl !== undefined || !hasCoordinatedPipeline || !bridge.subscribeArtwork) return;
    return subscribeArtworkWithSnapshot(bridge, firstTrackPath, cachedSync, () => {
      setFailedUrl(null);
      setSubRev((r) => r + 1);
    });
  }, [bridge, firstTrackPath, artworkUrl, hasCoordinatedPipeline]);

  // Fallback for bridges without coordinated viewport pipeline (e.g. MockBridge)
  useEffect(() => {
    if (artworkUrl !== undefined || hasCoordinatedPipeline) return;
    const syncHit = bridge.getCachedArtworkUrl?.(firstTrackPath, ARTWORK_THUMB_BUCKET);
    if (syncHit !== undefined) {
      if (syncHit !== cachedSync) {
        setFailedUrl(null);
        setSubRev((r) => r + 1);
      }
      return;
    }
    let cancelled = false;
    void bridge.getArtworkUrl(firstTrackPath, ARTWORK_THUMB_BUCKET).then((resolved) => {
      if (!cancelled) {
        setFallbackAsync({ path: firstTrackPath, url: resolved });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [bridge, firstTrackPath, artworkUrl, hasCoordinatedPipeline]);

  const effectiveUrl =
    cachedSync !== undefined
      ? cachedSync
      : fallbackAsync.path === firstTrackPath
        ? fallbackAsync.url
        : undefined;
  // Key error state on the exact failing URL (never path alone) so pooled DOM slot
  // recycling (A -> B -> A) or refreshed blob URLs can never lock a cover on ♪.
  const failed = typeof effectiveUrl === 'string' && failedUrl === effectiveUrl;

  if (failed || effectiveUrl === null) {
    return (
      <div className="sf-group-cover-fallback" aria-hidden="true">
        ♪
      </div>
    );
  }
  if (effectiveUrl === undefined) {
    return <div className="sf-group-cover-loading" aria-hidden="true" />;
  }
  return (
    <img
      src={effectiveUrl}
      alt=""
      decoding="async"
      className="sf-group-cover"
      onError={(e) => {
        if (e.currentTarget.getAttribute('src') === effectiveUrl) {
          setFailedUrl(effectiveUrl);
        }
      }}
    />
  );
});

export const AlbumGroupRowView = memo(function AlbumGroupRowView({
  bridge,
  row,
  topPx,
  showCoverArt,
  showReleaseInfo,
  isSelected,
  isFocused,
  onHeaderClick,
  onHeaderContextMenu,
  onToggleGroup,
}: {
  bridge: PlayerBridge;
  row: AlbumGroupHeaderRow;
  topPx: number;
  showCoverArt: boolean;
  showReleaseInfo: boolean;
  isSelected: boolean;
  isFocused: boolean;
  onHeaderClick: (event: MouseEvent, groupKey: string) => void;
  onHeaderContextMenu: (event: MouseEvent, groupKey: string) => void;
  onToggleGroup: (groupKey: string, returnFocus?: boolean) => void;
}) {
  const { t, plural } = useI18n();
  const firstIdx = row.trackIndices[0];
  const release = showReleaseInfo ? row.releaseInfo : undefined;
  const displayYear =
    release?.originalYear && row.date
      ? `${release.originalYear} → ${row.date}`
      : row.date || release?.originalYear || '';
  const releaseLabelCatalog = release ? formatReleaseLabelCatalog(release) : '';
  const rg = release?.replayGain;
  let rgTooltip: string | undefined;
  if (rg) {
    const gainDetail = rg.isMixed
      ? `${formatSignedDb(rg.minGainDb, 2).slice(0, -3)}\u2026${formatSignedDb(rg.maxGainDb, 2)}`
      : formatSignedDb(rg.minGainDb, 2);
    const parts = [t('playlist.rgTooltipGain', { gain: gainDetail })];
    if (rg.maxPeak !== undefined) {
      parts.push(
        t(rg.isMixed ? 'playlist.rgTooltipMaxPeak' : 'playlist.rgTooltipPeak', {
          peak: formatReplayGainPeak(rg.maxPeak),
        }),
      );
    }
    if (rg.isPartial) {
      parts.push(
        t('playlist.rgTooltipTagged', {
          tagged: rg.taggedCount,
          total: rg.totalCount,
        }),
      );
    }
    rgTooltip = parts.join(' \u00b7 ');
  }
  return (
    <div
      id={row.collapsed && firstIdx !== undefined ? `sf-group-row-${firstIdx}` : undefined}
      role={row.collapsed ? 'option' : undefined}
      aria-selected={row.collapsed ? isSelected : undefined}
      data-group-key={row.key}
      data-collapsed={row.collapsed ? '1' : '0'}
      className={`sf-group-row ${row.collapsed ? 'is-collapsed' : ''} ${isSelected ? 'is-selected' : ''} ${isFocused ? 'is-focused' : ''}`}
      style={{ transform: `translateY(${topPx}px)` }}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        if (e.detail > 1) return;
        onHeaderClick(e, row.key);
      }}
      onDblClick={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
        onToggleGroup(row.key, true);
      }}
      onContextMenu={(e) => onHeaderContextMenu(e, row.key)}
    >
      <button
        type="button"
        className="sf-group-toggle"
        aria-expanded={!row.collapsed}
        aria-label={t(
          row.collapsed ? 'playlist.groupExpandLabel' : 'playlist.groupCollapseLabel',
          { artist: row.albumArtist, album: row.album },
        )}
        {...tooltipProps(
          'icon-control',
          t(row.collapsed ? 'playlist.groupExpandTitle' : 'playlist.groupCollapseTitle'),
        )}
        onClick={(e) => onToggleGroup(row.key, e.detail > 0)}
        onDblClick={(e) => e.stopPropagation()}
      >
        <ChevronIcon open={!row.collapsed} size="1em" />
      </button>

      {showCoverArt && (
        <div className="sf-group-cover-wrap">
          <AlbumCoverThumb
            bridge={bridge}
            firstTrackPath={row.firstTrackPath}
            artworkUrl={row.artworkUrl}
          />
        </div>
      )}

      <div className="sf-group-info">
        <div className="sf-group-top">
          <span className="sf-group-artist" {...overflowTooltipProps()}>
            {row.albumArtist}
          </span>
          {displayYear && <span className="sf-group-year">{displayYear}</span>}
          {row.genre && <span className="sf-group-genre">{row.genre}</span>}
          {release?.medium && (
            <span
              className={`sf-group-badge ${release.medium === 'vinyl' ? 'is-vinyl' : 'is-medium'}`}
              data-release-medium={release.medium}
            >
              {release.medium === 'vinyl' && <VinylIcon size="0.95em" />}
              {formatReleaseMediumLabel(release.medium)}
            </span>
          )}
          {release?.hiResLabel && (
            <span className="sf-group-badge is-hires">{release.hiResLabel}</span>
          )}
          {releaseLabelCatalog && (
            <span className="sf-group-badge sf-group-release" {...overflowTooltipProps()}>
              {releaseLabelCatalog}
            </span>
          )}
          {release?.dynamicRange && (
            <span className="sf-group-badge is-dr">{release.dynamicRange}</span>
          )}
          {rg && (
            <span
              className={`sf-group-badge is-rg${rg.isPartial ? ' is-partial' : ''}`}
              data-replaygain-state={
                rg.isPartial ? 'partial' : rg.isMixed ? 'mixed' : 'uniform'
              }
              {...tooltipProps('labeled-extra', rgTooltip)}
            >
              {rg.badgeLabel}
            </span>
          )}
        </div>
        <div className="sf-group-album" {...overflowTooltipProps()}>
          {row.album}
        </div>
      </div>

      <div className="sf-group-stats">
        <span>{plural(row.trackCount, 'playlist.trackCountOne', 'playlist.trackCountOther')}</span>
        <span>{formatDurationSummary(row.totalDuration)}</span>
      </div>
    </div>
  );
});

export const DiscDividerRowView = memo(function DiscDividerRowView({
  row,
  topPx,
}: {
  row: DiscDividerRow;
  topPx: number;
}) {
  const { plural } = useI18n();
  return (
    <div
      className="sf-disc-row"
      data-disc-key={row.key}
      data-group-key={row.groupKey}
      style={{ transform: `translateY(${topPx}px)` }}
    >
      <span className="sf-disc-label">{row.label}</span>
      {row.subtitle && (
        <span className="sf-disc-subtitle" {...overflowTooltipProps()}>
          {row.subtitle}
        </span>
      )}
      <span className="sf-disc-rule" aria-hidden="true" />
      <span className="sf-disc-stats">
        {plural(row.trackCount, 'playlist.trackCountOne', 'playlist.trackCountOther')} ·{' '}
        {formatDurationSummary(row.totalDuration)}
      </span>
    </div>
  );
});

export const TrackRowView = memo(function TrackRowView({
  track,
  stripeAlt,
  topPx,
  isCurrent,
  isPlayingAudio,
  isSelected,
  isFocused,
  isDragging,
  canReorder,
  reorderDisabledReason,
  showRating,
  showPlayCount,
  onRowClick,
  onRowContextMenu,
  onPlayTrack,
  onAddToQueueSingle,
  onRateTrack,
  onStartHandleDrag,
}: {
  track: Track;
  stripeAlt: boolean;
  topPx: number;
  isCurrent: boolean;
  isPlayingAudio: boolean;
  isSelected: boolean;
  isFocused: boolean;
  isDragging: boolean;
  canReorder: boolean;
  reorderDisabledReason?: 'filtered' | 'sorted' | null;
  showRating: boolean;
  showPlayCount: boolean;
  onRowClick: (event: MouseEvent, track: Track) => void;
  onRowContextMenu: (event: MouseEvent, track: Track) => void;
  onPlayTrack: (playlistIndex: number) => void;
  onAddToQueueSingle: (playlistIndex: number) => void;
  onRateTrack: (track: Track, rating: number) => void;
  onStartHandleDrag: (event: PointerEvent, track: Track) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      id={`sf-track-row-${track.playlistIndex}`}
      role="option"
      aria-selected={isSelected}
      data-playlist-index={track.playlistIndex}
      data-track-id={track.id}
      className={`sf-track-row ${stripeAlt ? 'is-alt' : ''} ${isSelected ? 'is-selected' : ''} ${isFocused ? 'is-focused' : ''} ${isCurrent ? 'is-current' : ''} ${isDragging ? 'is-dragging' : ''}`}
      style={{ transform: `translateY(${topPx}px)` }}
      onClick={(e) => onRowClick(e, track)}
      onDblClick={() => onPlayTrack(track.playlistIndex)}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onAddToQueueSingle(track.playlistIndex);
        }
      }}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      onContextMenu={(e) => onRowContextMenu(e, track)}
    >
      <span
        role="button"
        aria-disabled={!canReorder}
        className={`sf-col-grip sf-drag-handle${canReorder ? '' : ' is-disabled'}`}
        aria-label={t('playlist.dragHandleLabel', { title: track.title })}
        {...tooltipProps(
          'icon-control',
          canReorder
            ? t('playlist.dragHandleTitle')
            : reorderDisabledReason === 'sorted'
              ? t('playlist.dragHandleSortedDisabledTitle')
              : t('playlist.dragHandleDisabledTitle'),
        )}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          if (canReorder) onStartHandleDrag(e, track);
        }}
      >
        <span className="sf-drag-glyph" aria-hidden="true">
          ⋮⋮
        </span>
      </span>

      <span
        role="button"
        className="sf-col-num sf-row-play-trigger"
        aria-label={t('playlist.playTrackLabel', { title: track.title, artist: track.artist })}
        onClick={(e) => {
          e.stopPropagation();
          onPlayTrack(track.playlistIndex);
        }}
      >
        {isCurrent ? (
          <span className="sf-playing-mark" aria-hidden="true">
            <PlayIcon size="0.85em" />
          </span>
        ) : track.trackNumber > 0 ? (
          String(track.trackNumber).padStart(2, '0')
        ) : (
          '—'
        )}
      </span>

      <span className="sf-col-title">
        <span className="sf-col-title-text" {...overflowTooltipProps()}>
          {track.title}
        </span>
        {isCurrent && (
          <span className="sf-playing-pill">
            {isPlayingAudio ? t('playlist.statusPlaying') : t('playlist.statusPaused')}
          </span>
        )}
      </span>

      <span className="sf-col-artist" {...overflowTooltipProps()}>
        {track.artist || '—'}
      </span>

      {showRating && (
        <span className="sf-col-rating">
          <span
            role="slider"
            className="sf-rating-bar"
            aria-label={t('playlist.ratingLabel', { title: track.title })}
            aria-valuemin={0}
            aria-valuemax={5}
            aria-valuenow={track.rating}
            {...tooltipProps('icon-control', t('playlist.ratingTitle'))}
            onClick={(e) => {
              e.stopPropagation();
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
              const star = Math.max(1, Math.min(5, Math.ceil(ratio * 5)));
              onRateTrack(track, track.rating === star ? 0 : star);
            }}
          >
            ☆☆☆☆☆
            <span
              className="sf-rating-bar-fill"
              style={{ width: `${track.rating * 20}%` }}
              aria-hidden="true"
            >
              ★★★★★
            </span>
          </span>
        </span>
      )}

      {showPlayCount && (
        <span className="sf-col-plays">{track.playCount > 0 ? track.playCount : '·'}</span>
      )}

      <span className="sf-col-codec">{formatBitrate(track.codec, track.bitrate)}</span>

      <span className="sf-col-dur">{formatTime(track.duration)}</span>
    </div>
  );
});

const derivedRowsIndexCache = new WeakMap<
  readonly DisplayRow[],
  {
    navItems: NavigableRowItem[];
    navPrimaryIndices: number[];
    playlistIndexToNavPos: Map<number, number>;
    visibleTrackIndexToNavPos: Map<number, number>;
    groupKeyToNavPos: Map<string, number>;
    allGroupKeys: string[];
  }
>();

const totalDurationCache = new WeakMap<readonly Track[], number>();

export function getDerivedRowsIndex(displayRows: readonly DisplayRow[]) {
  const cached = derivedRowsIndexCache.get(displayRows);
  if (cached) return cached;

  const navItems = buildNavigableRows(displayRows);
  const navPrimaryIndices: number[] = new Array(navItems.length);
  const playlistIndexToNavPos = new Map<number, number>();
  const visibleTrackIndexToNavPos = new Map<number, number>();
  const groupKeyToNavPos = new Map<string, number>();

  for (let pos = 0; pos < navItems.length; pos++) {
    const item = navItems[pos]!;
    navPrimaryIndices[pos] = item.primaryPlaylistIndex;
    for (const plIdx of item.trackIndices) {
      playlistIndexToNavPos.set(plIdx, pos);
    }
    if (item.kind === 'track') {
      visibleTrackIndexToNavPos.set(item.primaryPlaylistIndex, pos);
    } else {
      groupKeyToNavPos.set(item.groupKey, pos);
    }
  }

  const allGroupKeys: string[] = [];
  for (let i = 0; i < displayRows.length; i++) {
    const row = displayRows[i]!;
    if (row.kind === 'group') {
      allGroupKeys.push(row.key);
    }
  }

  const out = {
    navItems,
    navPrimaryIndices,
    playlistIndexToNavPos,
    visibleTrackIndexToNavPos,
    groupKeyToNavPos,
    allGroupKeys,
  };
  derivedRowsIndexCache.set(displayRows, out);
  return out;
}

export function getTotalDuration(tracks: readonly Track[]): number {
  const cached = totalDurationCache.get(tracks);
  if (cached !== undefined) return cached;
  let sum = 0;
  for (let i = 0; i < tracks.length; i++) {
    sum += tracks[i]!.duration;
  }
  totalDurationCache.set(tracks, sum);
  return sum;
}
