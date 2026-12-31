import { memo } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { BridgeMode } from '../bridge/types';
import type { MessageKey } from '../domain/i18n';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  UI_SCALE_STEP,
  stepScale,
} from '../domain/scale';
import type { DensityMode, WindowChromeState } from '../domain/types';
import { tooltipProps } from '../domain/tooltipPolicy';
import { handleRadiogroupKeyDown } from './apgKeyboard';
import {
  ChevronIcon,
  CloseIcon,
  LibraryIcon,
  LyricsIcon,
  QueueIcon,
  SearchIcon,
  SettingsIcon,
  SidebarIcon,
} from './Icons';
import { useI18n } from './I18nContext';

const POPOVER_DENSITY_OPTIONS: { value: DensityMode; labelKey: MessageKey }[] = [
  { value: 'compact', labelKey: 'settings.densityCompact' },
  { value: 'normal', labelKey: 'settings.densityNormal' },
  { value: 'comfortable', labelKey: 'settings.densityComfortable' },
];

interface TopBarProps {
  mode: BridgeMode;
  supportsWindowControls: boolean;
  windowState: WindowChromeState;
  searchQuery: string;
  matchedTracksCount: number;
  totalTracksCount: number;
  canEscapeClearSearch?: boolean;
  onSearchChange: (value: string) => void;
  onScaleOpenChange?: (open: boolean) => void;
  uiScale: number;
  fontScale: number;
  density: DensityMode;
  rootFontPx: number;
  onUiScaleChange: (value: number) => void;
  onFontScaleChange: (value: number) => void;
  onDensityChange: (value: DensityMode) => void;
  onZoomStep: (delta: number) => void;
  onZoomReset: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  queueOpen: boolean;
  queueCount: number;
  onToggleQueue: () => void;
  lyricsOpen: boolean;
  onToggleLyrics: () => void;
  onOpenMainMenu: (screenX?: number, screenY?: number) => void;
  onOpenLibrarySearch: () => void;
  onOpenSettings: () => void;
  onWindowDrag: () => void;
  onWindowMinimize: () => void;
  onWindowToggleMaximize: () => void;
  onWindowShowSystemMenu: (clientX: number, clientY: number) => void;
  onWindowClose: () => void;
}

function TopBarInner(props: TopBarProps) {
  const { t, formatNumber } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const scaleTriggerRef = useRef<HTMLButtonElement>(null);
  const scalePopoverRef = useRef<HTMLDivElement>(null);
  const [scaleOpen, setScaleOpen] = useState(false);

  useEffect(() => {
    const pop = scalePopoverRef.current;
    if (!pop) return;

    // Snapshot fixed viewport coordinates ONCE on open so dragging the scale sliders
    // never shifts the popover or slider tracks under the user's pointer.
    const freezePopoverPosition = () => {
      const trigger = scaleTriggerRef.current;
      const popWidth = Math.min(320, Math.max(240, window.innerWidth - 24));
      if (!trigger) {
        pop.style.left = `${Math.max(12, window.innerWidth - popWidth - 16)}px`;
        pop.style.top = '52px';
        return;
      }
      const rect = trigger.getBoundingClientRect();
      const left = Math.max(12, Math.min(rect.right - popWidth, window.innerWidth - popWidth - 12));
      const top = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 260));
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    };

    let isOpen = false;
    const onResize = () => {
      if (isOpen) {
        freezePopoverPosition();
      }
    };

    const onToggle = (ev: Event) => {
      const nextOpen = (ev as ToggleEvent).newState === 'open';
      isOpen = nextOpen;
      setScaleOpen(nextOpen);
      props.onScaleOpenChange?.(nextOpen);
      if (nextOpen) {
        freezePopoverPosition();
      }
    };

    pop.addEventListener('toggle', onToggle);
    window.addEventListener('resize', onResize);
    return () => {
      pop.removeEventListener('toggle', onToggle);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const handleSearchKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      // IME-safe enter handling
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      props.onSearchChange(inputRef.current?.value ?? '');
    } else if (event.key === 'ArrowDown') {
      if (props.matchedTracksCount > 0) {
        event.preventDefault();
        const scroller = document.querySelector<HTMLElement>('.sf-scroller');
        scroller?.focus({ preventScroll: true });
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (props.searchQuery) {
        props.onSearchChange('');
      } else {
        inputRef.current?.blur();
        const scroller = document.querySelector<HTMLElement>('.sf-scroller');
        scroller?.focus({ preventScroll: true });
      }
    }
  };

  const scalePct = Math.round(props.uiScale * 100);
  const fontPct = Math.round(props.fontScale * 100);
  const uiSliderProgress = Math.max(
    0,
    Math.min(100, ((props.uiScale - UI_SCALE_MIN) / (UI_SCALE_MAX - UI_SCALE_MIN)) * 100),
  );
  const fontSliderProgress = Math.max(
    0,
    Math.min(100, ((props.fontScale - FONT_SCALE_MIN) / (FONT_SCALE_MAX - FONT_SCALE_MIN)) * 100),
  );
  const isCustomScale = scalePct !== 100 || fontPct !== 100;
  const hasFilter = props.searchQuery.trim().length > 0;

  const isInteractiveChromeTarget = (target: EventTarget | null) =>
    (target as HTMLElement | null)?.closest('button, input, a, form, [popover]') !== null;

  return (
    <header
      className={`sf-topbar ${props.supportsWindowControls ? 'has-win-controls' : ''} ${props.sidebarOpen ? 'has-sidebar' : ''}`}
      onMouseDown={(e) => {
        if (e.button !== 0 || isInteractiveChromeTarget(e.target)) {
          return;
        }
        // Clicking empty title-bar space while an auto-popover is open must dismiss
        // the popover instead of handing mouse capture to a native Win32 window drag
        // (which swallows pointerup and would otherwise leave the popover stuck open).
        const openPopover = document.querySelector<HTMLElement>('[popover="auto"]:popover-open');
        if (openPopover) {
          e.preventDefault();
          openPopover.hidePopover?.();
          return;
        }
        if (!props.supportsWindowControls) {
          return;
        }
        // Only start a native OS window drag on single-click (detail === 1);
        // on the 2nd click (detail === 2) prevent text selection and let `onDblClick`
        // fire `onWindowToggleMaximize` exactly once (avoiding double maximize/restore!).
        if (e.detail === 1) {
          props.onWindowDrag();
        } else if (e.detail === 2) {
          e.preventDefault();
        }
      }}
      onDblClick={(e) => {
        if (isInteractiveChromeTarget(e.target)) return;
        if (props.supportsWindowControls) {
          e.preventDefault();
          props.onWindowToggleMaximize();
        }
      }}
      onContextMenu={(e) => {
        if (!props.supportsWindowControls || isInteractiveChromeTarget(e.target)) return;
        e.preventDefault();
        props.onWindowShowSystemMenu(e.clientX, e.clientY);
      }}
    >
      <div className="sf-topbar-left">
        <button
          type="button"
          className="sf-icon-btn sf-sidebar-toggle"
          data-testid="btn-toggle-sidebar"
          aria-label={t('topbar.toggleSidebarLabel')}
          aria-expanded={props.sidebarOpen}
          aria-controls="sf-sidebar"
          onClick={props.onToggleSidebar}
          {...tooltipProps('icon-control', t('topbar.toggleSidebarTitle'))}
        >
          <SidebarIcon />
        </button>

        <button
          type="button"
          className="sf-brand"
          data-testid="btn-topbar-main-menu"
          aria-label={t('topbar.mainMenuLabel')}
          aria-haspopup="menu"
          onClick={(e) => {
            if (e.detail === 0) {
              props.onOpenMainMenu();
            } else {
              props.onOpenMainMenu(e.screenX, e.screenY);
            }
          }}
          {...tooltipProps('labeled-extra', t('topbar.mainMenuTitle'))}
        >
          <span className="sf-brand-name">SpotiFoo</span>
          {props.mode !== 'webview2' && (
            <span className="sf-brand-tag">{t('topbar.previewTag')}</span>
          )}
          <span className="sf-brand-caret" aria-hidden="true">
            <ChevronIcon open={true} size="0.8em" />
          </span>
        </button>
      </div>

      <div className="sf-topbar-search">
        <form
          className={`sf-search-form ${hasFilter ? 'has-filter' : ''}`}
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            props.onSearchChange(inputRef.current?.value ?? '');
          }}
        >
          <label htmlFor="sf-search-input" className="visually-hidden">
            {t('topbar.searchLabel')}
          </label>
          <span className="sf-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={inputRef}
            id="sf-search-input"
            className="sf-search-input"
            type="search"
            value={props.searchQuery}
            placeholder={t('topbar.searchPlaceholder')}
            {...tooltipProps('labeled-extra', t('topbar.searchTitle'))}
            onInput={(e) => props.onSearchChange((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={handleSearchKeyDown}
          />
          {hasFilter && (
            <span
              className={`sf-search-count ${props.matchedTracksCount === 0 ? 'is-empty' : ''}`}
              data-testid="search-match-count"
              aria-label={t('topbar.searchCountLabel', {
                matched: formatNumber(props.matchedTracksCount),
                total: formatNumber(props.totalTracksCount),
              })}
            >
              {formatNumber(props.matchedTracksCount)} / {formatNumber(props.totalTracksCount)}
            </span>
          )}
          {props.searchQuery && (
            <button
              type="button"
              className="sf-search-clear"
              aria-label={t('topbar.searchClearLabel')}
              {...tooltipProps(
                'icon-control',
                t(
                  props.canEscapeClearSearch !== false
                    ? 'topbar.searchClearTitle'
                    : 'topbar.searchClearLabel',
                ),
              )}
              onClick={() => {
                props.onSearchChange('');
                inputRef.current?.focus();
              }}
            >
              <CloseIcon size="0.9em" />
            </button>
          )}
        </form>

        <button
          type="button"
          className="sf-icon-btn sf-topbar-library-btn"
          data-testid="btn-open-library-search"
          aria-label={t('topbar.libraryLabel')}
          onClick={props.onOpenLibrarySearch}
          {...tooltipProps('icon-control', t('topbar.libraryTitle'))}
        >
          <LibraryIcon />
        </button>
      </div>

      <div className="sf-topbar-right">
        <button
          type="button"
          className={`sf-icon-btn sf-topbar-queue-btn ${props.queueOpen ? 'is-active' : ''}`}
          data-testid="btn-toggle-queue"
          aria-label={
            props.queueCount > 0
              ? t('topbar.queueLabelCount', { count: props.queueCount })
              : t('topbar.queueLabelEmpty')
          }
          aria-pressed={props.queueOpen}
          onClick={props.onToggleQueue}
          {...tooltipProps(
            'icon-control',
            props.queueCount > 0
              ? t('topbar.queueTitleCount', { count: props.queueCount })
              : t('topbar.queueTitleEmpty'),
          )}
        >
          <QueueIcon />
          {props.queueCount > 0 && (
            <span className="sf-topbar-badge" data-testid="topbar-queue-count" aria-hidden="true">
              {props.queueCount > 99 ? '99+' : props.queueCount}
            </span>
          )}
        </button>

        <button
          type="button"
          className={`sf-icon-btn ${props.lyricsOpen ? 'is-active' : ''}`}
          data-testid="btn-toggle-lyrics"
          aria-label={t('topbar.lyricsLabel')}
          aria-pressed={props.lyricsOpen}
          onClick={props.onToggleLyrics}
          {...tooltipProps('icon-control', t('topbar.lyricsTitle'))}
        >
          <LyricsIcon />
        </button>

        <span className="sf-topbar-sep" aria-hidden="true" />

        <button
          ref={scaleTriggerRef}
          id="sf-scale-trigger"
          type="button"
          className={`sf-scale-trigger ${scaleOpen ? 'is-open' : ''} ${isCustomScale ? 'is-custom' : ''}`}
          data-testid="btn-scale-popover"
          aria-label={t('topbar.scaleTriggerLabel', { uiPct: scalePct, fontPct })}
          aria-expanded={scaleOpen}
          aria-controls="sf-scale-popover"
          data-tooltip-suppress={scaleOpen ? 'true' : undefined}
          {...tooltipProps('icon-control', t('topbar.scaleTriggerTitle', { uiPct: scalePct, fontPct }))}
          {...({ popovertarget: 'sf-scale-popover' } as Record<string, string>)}
        >
          <span className="sf-scale-glyph" aria-hidden="true">
            Aa
          </span>
          <span className="sf-scale-pct" data-testid="scale-trigger-value">
            {scalePct}%
          </span>
          {fontPct !== 100 && <span className="sf-scale-font-dot" aria-hidden="true" />}
        </button>

        <div
          ref={scalePopoverRef}
          id="sf-scale-popover"
          className="sf-scale-popover"
          data-testid="scale-popover"
          {...({ popover: 'auto' } as Record<string, string>)}
        >
          <div
            className="sf-scale-popover-card"
            role="region"
            aria-labelledby="sf-scale-popover-heading"
          >
            <div className="sf-scale-popover-head">
              <span id="sf-scale-popover-heading" className="sf-scale-popover-title">
                {t('topbar.scalePopoverTitle')}
              </span>
              <button
                type="button"
                className="sf-scale-reset-btn"
                data-zoom-action="reset"
                disabled={!isCustomScale}
                onClick={() => props.onZoomReset()}
                {...tooltipProps('labeled-extra', t('topbar.zoomResetTitle'))}
              >
                {t('topbar.scaleReset')}
              </button>
            </div>

            <div className="sf-scale-control">
              <div className="sf-scale-control-row">
                <label htmlFor="sf-pop-ui-scale">{t('topbar.scaleUiLabel')}</label>
                <output htmlFor="sf-pop-ui-scale" data-testid="scale-ui-output">
                  {scalePct}%
                </output>
              </div>
              <div className="sf-scale-slider-row">
                <button
                  type="button"
                  className="sf-scale-step-btn"
                  data-zoom-action="minus"
                  aria-label={t('topbar.zoomOutLabel')}
                  {...tooltipProps('icon-control', t('topbar.zoomOutTitle'))}
                  disabled={props.uiScale <= UI_SCALE_MIN}
                  onClick={() => props.onZoomStep(-UI_SCALE_STEP)}
                >
                  −
                </button>
                <input
                  id="sf-pop-ui-scale"
                  data-testid="popover-ui-scale-slider"
                  className="sf-range"
                  type="range"
                  min={UI_SCALE_MIN}
                  max={UI_SCALE_MAX}
                  step={UI_SCALE_STEP}
                  value={props.uiScale}
                  aria-valuetext={t('nowplaying.volumePctText', { volume: scalePct })}
                  style={{ '--slider-progress': `${uiSliderProgress}%` }}
                  onInput={(e) =>
                    props.onUiScaleChange(Number((e.currentTarget as HTMLInputElement).value))
                  }
                />
                <button
                  type="button"
                  className="sf-scale-step-btn"
                  data-zoom-action="plus"
                  aria-label={t('topbar.zoomInLabel')}
                  {...tooltipProps('icon-control', t('topbar.zoomInTitle'))}
                  disabled={props.uiScale >= UI_SCALE_MAX}
                  onClick={() => props.onZoomStep(UI_SCALE_STEP)}
                >
                  +
                </button>
              </div>
            </div>

            <div className="sf-scale-control">
              <div className="sf-scale-control-row">
                <label htmlFor="sf-pop-font-scale">{t('topbar.scaleFontLabel')}</label>
                <output htmlFor="sf-pop-font-scale" data-testid="scale-font-output">
                  {fontPct}%
                </output>
              </div>
              <div className="sf-scale-slider-row">
                <button
                  type="button"
                  className="sf-scale-step-btn"
                  data-testid="btn-font-scale-minus"
                  aria-label={t('topbar.scaleFontOutLabel')}
                  {...tooltipProps('icon-control', t('topbar.scaleFontOutLabel'))}
                  disabled={props.fontScale <= FONT_SCALE_MIN}
                  onClick={() =>
                    props.onFontScaleChange(
                      stepScale(props.fontScale, -FONT_SCALE_STEP, FONT_SCALE_MIN, FONT_SCALE_MAX),
                    )
                  }
                >
                  −
                </button>
                <input
                  id="sf-pop-font-scale"
                  data-testid="popover-font-scale-slider"
                  className="sf-range"
                  type="range"
                  min={FONT_SCALE_MIN}
                  max={FONT_SCALE_MAX}
                  step={FONT_SCALE_STEP}
                  value={props.fontScale}
                  aria-valuetext={t('nowplaying.volumePctText', { volume: fontPct })}
                  style={{ '--slider-progress': `${fontSliderProgress}%` }}
                  onInput={(e) =>
                    props.onFontScaleChange(Number((e.currentTarget as HTMLInputElement).value))
                  }
                />
                <button
                  type="button"
                  className="sf-scale-step-btn"
                  data-testid="btn-font-scale-plus"
                  aria-label={t('topbar.scaleFontInLabel')}
                  {...tooltipProps('icon-control', t('topbar.scaleFontInLabel'))}
                  disabled={props.fontScale >= FONT_SCALE_MAX}
                  onClick={() =>
                    props.onFontScaleChange(
                      stepScale(props.fontScale, FONT_SCALE_STEP, FONT_SCALE_MIN, FONT_SCALE_MAX),
                    )
                  }
                >
                  +
                </button>
              </div>
            </div>

            <div className="sf-scale-density">
              <span className="sf-scale-density-label" id="sf-pop-density-label">
                {t('settings.densityLegend')}
              </span>
              <div
                className="sf-scale-density-group"
                role="radiogroup"
                aria-labelledby="sf-pop-density-label"
                onKeyDown={handleRadiogroupKeyDown}
              >
                {POPOVER_DENSITY_OPTIONS.map((opt) => {
                  const active = props.density === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
                      className={`sf-scale-density-btn ${active ? 'is-active' : ''}`}
                      {...tooltipProps('labeled-plain')}
                      onClick={() => props.onDensityChange(opt.value)}
                    >
                      {t(opt.labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="sf-scale-popover-foot">
              {t('topbar.scaleHint', { px: props.rootFontPx })}
            </div>
          </div>
        </div>

        <button
          type="button"
          className="sf-icon-btn"
          data-testid="btn-open-settings"
          aria-label={t('topbar.settingsLabel')}
          onClick={props.onOpenSettings}
          {...tooltipProps('icon-control', t('topbar.settingsTitle'))}
        >
          <SettingsIcon />
        </button>
      </div>

      {props.supportsWindowControls && (
        <div className="sf-win-controls" role="group" aria-label={t('topbar.winControlsLabel')}>
          <button
            type="button"
            tabIndex={-1}
            className="sf-win-btn"
            aria-label={t('topbar.winMinimize')}
            {...tooltipProps('icon-control', t('topbar.winMinimize'))}
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.onWindowMinimize}
          >
            ─
          </button>
          <button
            type="button"
            tabIndex={-1}
            className="sf-win-btn"
            aria-label={
              props.windowState.isMaximized ? t('topbar.winRestore') : t('topbar.winMaximize')
            }
            {...tooltipProps(
              'icon-control',
              props.windowState.isMaximized ? t('topbar.winRestore') : t('topbar.winMaximize'),
            )}
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.onWindowToggleMaximize}
          >
            {props.windowState.isMaximized ? '❐' : '□'}
          </button>
          <button
            type="button"
            tabIndex={-1}
            className="sf-win-btn sf-win-close"
            aria-label={t('topbar.winClose')}
            {...tooltipProps('icon-control', t('topbar.winClose'))}
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.onWindowClose}
          >
            ✕
          </button>
        </div>
      )}
    </header>
  );
}

export const TopBar = memo(TopBarInner);
