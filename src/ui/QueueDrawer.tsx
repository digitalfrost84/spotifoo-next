import { useMemo, useRef } from 'preact/hooks';
import { formatDurationSummary, formatTime } from '../domain/format';
import type { QueueEntry, QueueState } from '../domain/types';
import { overflowTooltipProps, tooltipProps } from '../domain/tooltipPolicy';
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, TrashIcon } from './Icons';
import { useI18n } from './I18nContext';

interface QueueDrawerProps {
  queue: QueueState;
  canEscapeClose?: boolean;
  onMoveItem: (fromIndex: number, toIndex: number) => void;
  onRemoveItem: (queueIndex: number) => void;
  onClearQueue: () => void;
  onSelectPlaylist?: (playlistId: number) => void;
  onClose: () => void;
}

export function QueueDrawer({
  queue,
  canEscapeClose = true,
  onMoveItem,
  onRemoveItem,
  onClearQueue,
  onSelectPlaylist,
  onClose,
}: QueueDrawerProps) {
  const { t, plural } = useI18n();
  const drawerRef = useRef<HTMLElement>(null);
  const totalDuration = useMemo(() => {
    let sum = 0;
    for (let i = 0; i < queue.items.length; i++) {
      sum += queue.items[i]!.track.duration;
    }
    return sum;
  }, [queue.items]);

  const handleOpenSourcePlaylist = (entry: QueueEntry) => {
    if (entry.playlistId !== null && onSelectPlaylist) {
      onSelectPlaylist(entry.playlistId);
    }
  };

  const focusQueueControlAfterAction = (selector: string) => {
    requestAnimationFrame(() => {
      const root = drawerRef.current;
      if (!root) return;
      const next =
        root.querySelector<HTMLElement>(selector) ??
        root.querySelector<HTMLElement>('[data-testid="btn-close-queue-drawer"]');
      if (next && !next.hasAttribute('disabled')) {
        next.focus({ preventScroll: true });
      }
    });
  };

  return (
    <aside
      ref={drawerRef}
      className="sf-lyrics-drawer sf-queue-drawer"
      aria-label={t('queue.drawerLabel')}
      data-testid="queue-drawer"
    >
      <div className="sf-drawer-head">
        <div className="sf-drawer-head-title">
          <h2>{t('queue.heading')}</h2>
          {queue.count > 0 && (
            <span className="sf-drawer-count" data-testid="queue-drawer-count">
              {queue.count}
            </span>
          )}
        </div>
        <div className="sf-drawer-head-actions">
          <button
            type="button"
            className="sf-chip-btn sf-queue-clear-btn"
            data-testid="btn-queue-drawer-clear"
            disabled={queue.count === 0}
            onClick={onClearQueue}
            {...tooltipProps('labeled-plain')}
          >
            <TrashIcon size="0.9em" />
            <span>{t('queue.clear')}</span>
          </button>
          <button
            type="button"
            className="sf-icon-btn"
            data-testid="btn-close-queue-drawer"
            aria-label={t('queue.closeLabel')}
            {...tooltipProps(
              'icon-control',
              t(canEscapeClose ? 'queue.closeTitle' : 'queue.closeTitleNoEsc'),
            )}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      {queue.items.length > 0 ? (
        <>
          <div className="sf-queue-summary">
            <span>
              {plural(queue.items.length, 'playlist.trackCountOne', 'playlist.trackCountOther')} ·{' '}
              {formatDurationSummary(totalDuration)}
            </span>
            <span className="sf-queue-summary-hint">{t('queue.upNext')}</span>
          </div>

          <ol className="sf-queue-list" data-testid="queue-list">
            {queue.items.map((entry, idx) => {
              const isFirst = idx === 0;
              const isLast = idx === queue.items.length - 1;
              const { track } = entry;
              const subtitle = [track.artist || t('nowplaying.unknownArtist'), track.album]
                .filter(Boolean)
                .join(' · ');

              return (
                <li
                  key={entry.id}
                  className={`sf-queue-item ${isFirst ? 'is-next' : ''}`}
                  data-testid={`queue-item-${idx}`}
                >
                  <span
                    className="sf-queue-pos"
                    aria-label={isFirst ? t('queue.posNextTitle') : undefined}
                  >
                    {idx + 1}
                  </span>

                  {entry.playlistId !== null ? (
                    <button
                      type="button"
                      className="sf-queue-meta is-clickable"
                      onClick={() => handleOpenSourcePlaylist(entry)}
                      {...tooltipProps('labeled-extra', t('queue.openPlaylistTitle'))}
                    >
                      <span className="sf-queue-title">{track.title}</span>
                      <span className="sf-queue-sub">{subtitle}</span>
                    </button>
                  ) : (
                    <div className="sf-queue-meta">
                      <div className="sf-queue-title" {...overflowTooltipProps()}>
                        {track.title}
                      </div>
                      <div className="sf-queue-sub" {...overflowTooltipProps()}>
                        {subtitle}
                      </div>
                    </div>
                  )}

                  <span className="sf-queue-dur">{formatTime(track.duration)}</span>

                  <div
                    className="sf-queue-item-actions"
                    role="group"
                    aria-label={t('queue.itemActionsLabel', { title: track.title })}
                  >
                    <button
                      type="button"
                      className="sf-icon-btn sf-queue-action-btn"
                      data-testid={`btn-queue-up-${idx}`}
                      disabled={isFirst}
                      aria-label={t('queue.moveUpLabel', { title: track.title })}
                      {...tooltipProps('icon-control', idx === 1 ? t('queue.moveTopTitle') : t('queue.moveUpTitle'))}
                      onClick={() => {
                        onMoveItem(idx, idx - 1);
                        if (idx === 1) {
                          focusQueueControlAfterAction('[data-testid="btn-queue-down-0"]');
                        }
                      }}
                    >
                      <ArrowUpIcon size="0.9em" />
                    </button>
                    <button
                      type="button"
                      className="sf-icon-btn sf-queue-action-btn"
                      data-testid={`btn-queue-down-${idx}`}
                      disabled={isLast}
                      aria-label={t('queue.moveDownLabel', { title: track.title })}
                      {...tooltipProps('icon-control', t('queue.moveDownTitle'))}
                      onClick={() => onMoveItem(idx, idx + 1)}
                    >
                      <ArrowDownIcon size="0.9em" />
                    </button>
                    <button
                      type="button"
                      className="sf-icon-btn sf-queue-action-btn sf-queue-remove-btn"
                      data-testid={`btn-queue-remove-${idx}`}
                      aria-label={t('queue.removeLabel', { title: track.title })}
                      {...tooltipProps('icon-control', t('queue.removeTitle'))}
                      onClick={() => {
                        const remaining = queue.items.length - 1;
                        onRemoveItem(idx);
                        if (remaining > 0) {
                          const targetIdx = Math.min(idx, remaining - 1);
                          focusQueueControlAfterAction(`[data-testid="btn-queue-remove-${targetIdx}"]`);
                        } else {
                          focusQueueControlAfterAction('[data-testid="btn-close-queue-drawer"]');
                        }
                      }}
                    >
                      <CloseIcon size="0.9em" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <div className="sf-queue-empty" data-testid="queue-empty">
          <p className="sf-queue-empty-title">{t('queue.emptyTitle')}</p>
          <p className="sf-muted">{t('queue.emptyHint')}</p>
        </div>
      )}
    </aside>
  );
}
