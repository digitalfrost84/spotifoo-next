import { useEffect, useRef, useState } from 'preact/hooks';
import { overflowTooltipProps, tooltipProps } from '../domain/tooltipPolicy';
import type { PlayerBridge } from '../bridge/types';
import { formatTime } from '../domain/format';
import type { MessageKey } from '../domain/i18n';
import { suggestPlaylistNameFromQuery } from '../domain/libraryQuery';
import { matchesShortcut } from '../domain/shortcuts';
import type { Track } from '../domain/types';
import { CloseIcon, SearchIcon } from './Icons';
import { useI18n } from './I18nContext';

interface LibrarySearchDialogProps {
  open: boolean;
  bridge: PlayerBridge;
  onNotify: (message: string, ok: boolean) => void;
  onClose: () => void;
}

const QUERY_PRESETS: { labelKey: MessageKey; nameKey: MessageKey; query: string }[] = [
  {
    labelKey: 'libsearch.preset.rating45.label',
    nameKey: 'libsearch.preset.rating45.name',
    query: '"$meta(rating)" IS 4 OR "$meta(rating)" IS 5',
  },
  {
    labelKey: 'libsearch.preset.rating35.label',
    nameKey: 'libsearch.preset.rating35.name',
    query: '"$meta(rating)" IS 3 OR "$meta(rating)" IS 4 OR "$meta(rating)" IS 5',
  },
  {
    labelKey: 'libsearch.preset.flac.label',
    nameKey: 'libsearch.preset.flac.name',
    query: '%codec% IS FLAC',
  },
  {
    labelKey: 'libsearch.preset.mostPlayed.label',
    nameKey: 'libsearch.preset.mostPlayed.name',
    query: '%play_count% GREATER 5',
  },
  {
    labelKey: 'libsearch.preset.recent30.label',
    nameKey: 'libsearch.preset.recent30.name',
    query: '%added% DURING LAST 30 DAYS',
  },
  {
    labelKey: 'libsearch.preset.unrated.label',
    nameKey: 'libsearch.preset.unrated.name',
    query: '"$meta(rating)" MISSING',
  },
];

const PREVIEW_LIMIT = 150;

export function LibrarySearchDialog({
  open,
  bridge,
  onNotify,
  onClose,
}: LibrarySearchDialogProps) {
  const { t, formatNumber } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const queryInputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const reqIdRef = useRef(0);

  const [query, setQuery] = useState('');
  const [playlistName, setPlaylistName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [sortPattern, setSortPattern] = useState('');
  const [keepSorted, setKeepSorted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Track[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => {
        queryInputRef.current?.focus();
        queryInputRef.current?.select();
      });
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Light-dismiss fallback when closedby is unsupported
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const handleBackdropClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) dialog.close();
    };
    dialog.addEventListener('click', handleBackdropClick);
    return () => dialog.removeEventListener('click', handleBackdropClick);
  }, []);

  // Debounced live library query preview
  const mountedRef = useRef(true);
  const creatingRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      reqIdRef.current += 1;
      setLoading(false);
      setError(null);
      setResults([]);
      setTotalMatches(0);
      return;
    }

    const myReq = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    const timer = setTimeout(() => {
      void bridge
        .queryLibrary(trimmed, { sort: sortPattern.trim() || undefined, limit: PREVIEW_LIMIT })
        .then((res) => {
          if (!mountedRef.current || myReq !== reqIdRef.current) return;
          setLoading(false);
          if (!res.ok) {
            setError(res.error || t('libsearch.invalidQuery'));
            setResults([]);
            setTotalMatches(0);
          } else {
            setError(null);
            setResults(res.tracks);
            setTotalMatches(res.total);
            if (previewRef.current) previewRef.current.scrollTop = 0;
          }
        })
        .catch(() => {
          if (!mountedRef.current || myReq !== reqIdRef.current) return;
          setLoading(false);
          setError(t('libsearch.invalidQuery'));
          setResults([]);
          setTotalMatches(0);
        });
    }, 220);

    return () => clearTimeout(timer);
  }, [open, query, sortPattern, bridge]);

  const effectiveName = playlistName.trim() || suggestPlaylistNameFromQuery(query);
  const canCreate = query.trim().length > 0 && !creating;

  const handleApplyPreset = (preset: { query: string; name: string }) => {
    setQuery(preset.query);
    setPlaylistName(preset.name);
    setNameTouched(true);
    queryInputRef.current?.focus();
  };

  const handleCreateAutoplaylist = async () => {
    if (!canCreate || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    try {
      const res = await bridge.createAutoplaylist(
        effectiveName,
        query.trim(),
        sortPattern.trim() || undefined,
        keepSorted,
      );
      if (res.message) onNotify(res.message, res.ok);
      if (res.ok && mountedRef.current) {
        dialogRef.current?.close();
      }
    } finally {
      creatingRef.current = false;
      if (mountedRef.current) setCreating(false);
    }
  };

  const handleCreateStaticPlaylist = async () => {
    if (!canCreate || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    try {
      const res = await bridge.createPlaylistFromLibraryQuery(
        effectiveName,
        query.trim(),
        sortPattern.trim() || undefined,
      );
      if (res.message) onNotify(res.message, res.ok);
      if (res.ok && mountedRef.current) {
        dialogRef.current?.close();
      }
    } finally {
      creatingRef.current = false;
      if (mountedRef.current) setCreating(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sf-dialog sf-library-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="sf-libsearch-heading"
      onClose={onClose}
      onKeyDown={(e) => {
        if (matchesShortcut(e, 'libCreate')) {
          e.preventDefault();
          void handleCreateAutoplaylist();
        }
      }}
    >
      <div className="sf-dialog-inner">
        <div className="sf-dialog-head">
          <h2 id="sf-libsearch-heading">{t('libsearch.heading')}</h2>
          <button
            type="button"
            className="sf-icon-btn"
            aria-label={t('libsearch.closeLabel')}
            {...tooltipProps('icon-control', t('libsearch.closeTitle'))}
            onClick={() => dialogRef.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="sf-dialog-body sf-libsearch-body">
          <div className="sf-libsearch-input-wrap">
            <label htmlFor="sf-libsearch-query" className="visually-hidden">
              {t('libsearch.queryLabel')}
            </label>
            <span className="sf-search-icon" aria-hidden="true">
              <SearchIcon />
            </span>
            <input
              ref={queryInputRef}
              id="sf-libsearch-query"
              data-testid="libsearch-query"
              className="sf-libsearch-input"
              type="search"
              value={query}
              placeholder={t('libsearch.queryPlaceholder')}
              spellcheck={false}
              onKeyDown={(e) => {
                // type="search" would consume Escape to clear the field; Escape closes the dialog
                // in one press, as the close button tooltip promises.
                if (e.key === 'Escape' && !e.isComposing && query) {
                  e.preventDefault();
                  dialogRef.current?.close();
                }
              }}
              onInput={(e) => {
                const next = (e.currentTarget as HTMLInputElement).value;
                setQuery(next);
                if (!nameTouched) {
                  setPlaylistName(next.trim() ? suggestPlaylistNameFromQuery(next) : '');
                }
              }}
            />
          </div>

          <div className="sf-libsearch-presets" role="group" aria-label={t('libsearch.presetsLabel')}>
            {QUERY_PRESETS.map((preset) => (
              <button
                key={preset.labelKey}
                type="button"
                className="sf-chip-btn"
                onClick={() =>
                  handleApplyPreset({ query: preset.query, name: t(preset.nameKey) })
                }
                {...tooltipProps('labeled-extra', preset.query)}
              >
                {t(preset.labelKey)}
              </button>
            ))}
          </div>

          <div className="sf-libsearch-options">
            <div className="sf-libsearch-field">
              <label htmlFor="sf-libsearch-name">{t('libsearch.playlistNameLabel')}</label>
              <input
                id="sf-libsearch-name"
                data-testid="libsearch-name"
                className="sf-text-input"
                type="text"
                value={playlistName}
                placeholder={suggestPlaylistNameFromQuery(query)}
                onInput={(e) => {
                  setPlaylistName((e.currentTarget as HTMLInputElement).value);
                  setNameTouched(true);
                }}
              />
            </div>

            <div className="sf-libsearch-field">
              <label htmlFor="sf-libsearch-sort">{t('libsearch.sortPatternLabel')}</label>
              <input
                id="sf-libsearch-sort"
                className="sf-text-input sf-mono-input"
                type="text"
                value={sortPattern}
                placeholder="%album artist% | %date% | %album% | %tracknumber%"
                spellcheck={false}
                onInput={(e) => setSortPattern((e.currentTarget as HTMLInputElement).value)}
              />
            </div>

            <label htmlFor="sf-libsearch-keepsorted" className="sf-check-label sf-libsearch-check">
              <input
                id="sf-libsearch-keepsorted"
                type="checkbox"
                checked={keepSorted}
                onChange={(e) =>
                  setKeepSorted((e.currentTarget as HTMLInputElement).checked)
                }
              />
              <span>{t('libsearch.keepSorted')}</span>
            </label>
          </div>

          <div className="sf-libsearch-status" role="status" data-testid="libsearch-status">
            {!query.trim() ? (
              <span>
                {t('libsearch.syntaxPrefix')} <code>IS</code>, <code>HAS</code>,{' '}
                <code>GREATER</code>, <code>LESS</code>, <code>MISSING</code>, <code>AND</code>,{' '}
                <code>OR</code>, <code>NOT</code>, <code>DURING LAST 30 DAYS</code>{' '}
                {t('libsearch.syntaxFields')} <code>%rating%</code>, <code>%artist%</code>,{' '}
                <code>%genre%</code>, <code>%date%</code>, <code>%codec%</code>,{' '}
                <code>%play_count%</code>.
              </span>
            ) : loading ? (
              <span>{t('libsearch.searching')}</span>
            ) : error ? (
              <span className="is-error">
                <span aria-hidden="true">⚠ </span>
                {error}
              </span>
            ) : (
              <span>
                <strong>{formatNumber(totalMatches)}</strong> {t('libsearch.matchesText')}
                {totalMatches > results.length
                  ? t('libsearch.previewTruncated', { shown: formatNumber(results.length) })
                  : ''}
              </span>
            )}
          </div>

          {results.length > 0 && (
            <div ref={previewRef} className="sf-libsearch-preview" data-testid="libsearch-preview">
              {results.map((tItem) => (
                <div key={`${tItem.id}:${tItem.playlistIndex}`} className="sf-libsearch-row">
                  <span className="sf-libsearch-row-title" {...overflowTooltipProps()}>
                    {tItem.title}
                  </span>
                  <span className="sf-libsearch-row-artist" {...overflowTooltipProps()}>
                    {tItem.artist || '—'}
                  </span>
                  <span className="sf-libsearch-row-album" {...overflowTooltipProps()}>
                    {tItem.album || '—'}
                  </span>
                  <span className="sf-libsearch-row-rating">
                    {tItem.rating > 0 ? '★'.repeat(tItem.rating) : ''}
                  </span>
                  <span className="sf-libsearch-row-dur">{formatTime(tItem.duration)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="sf-dialog-foot sf-libsearch-foot">
          <button
            type="button"
            className="sf-btn-secondary"
            onClick={() => {
              void bridge.showNativeLibrarySearch(query.trim() || undefined);
            }}
            {...tooltipProps('labeled-extra', t('libsearch.btnNativeTitle'))}
          >
            {t('libsearch.btnNative')}
          </button>

          <div className="sf-libsearch-foot-actions">
            <button
              type="button"
              className="sf-btn-secondary"
              data-testid="btn-create-static-playlist"
              disabled={!canCreate}
              onClick={() => void handleCreateStaticPlaylist()}
              {...tooltipProps('labeled-extra', t('libsearch.btnStaticTitle'))}
            >
              {t('libsearch.btnStatic')}
            </button>
            <button
              type="button"
              className="sf-btn-primary"
              data-testid="btn-create-autoplaylist"
              disabled={!canCreate}
              onClick={() => void handleCreateAutoplaylist()}
              {...tooltipProps('labeled-extra', t('libsearch.btnAutoTitle'))}
            >
              {t('libsearch.btnAuto')}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
