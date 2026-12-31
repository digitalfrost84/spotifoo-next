import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { IDLE_ARTWORK_WARM_PROGRESS } from '../bridge/artworkCache';
import type { ArtworkCacheStats, ArtworkWarmProgress, PlayerBridge } from '../bridge/types';
import {
  isColorModeControlEnabled,
  resolveAdaptiveFallbackThemeId,
  selectColorModePatch,
  selectThemePresetPatch,
  toggleAdaptiveAutoSchemePatch,
  toggleAdaptiveCoverPatch,
  type ResolvedAppearanceState,
} from '../domain/appearanceState';
import { FONT_LIST, preloadPairingPreviews } from '../domain/fonts';
import { getAvailableLocales, type MessageKey } from '../domain/i18n';
import { formatStartupPerfReport, startupPerf } from '../domain/startupPerf';
import {
  THEME_DEFINITIONS,
  THEME_LIST,
  resolveThemePalette,
  type ThemePalette,
} from '../domain/themes';
import { tooltipProps } from '../domain/tooltipPolicy';
import type { ColorMode, HostUiInfo, ResolvedColorScheme, Settings } from '../domain/types';
import { handleRadiogroupKeyDown } from './apgKeyboard';
import { APP_BUILD_INFO } from './buildInfo';
import { CloseIcon, MoonIcon, SunIcon } from './Icons';
import { useI18n } from './I18nContext';
import { SelectField } from './SelectField';
import type { AdaptiveCoverThemeState } from './useAdaptiveCoverTheme';

interface SettingsDialogProps {
  open: boolean;
  bridge: PlayerBridge;
  settings: Settings;
  systemColorScheme: ResolvedColorScheme;
  activePalette?: ThemePalette;
  adaptiveTheme?: AdaptiveCoverThemeState;
  appearanceState?: ResolvedAppearanceState;
  cursorFollowsPlayback: boolean;
  onSetCursorFollowsPlayback: (enabled: boolean) => void;
  playbackFollowsCursor: boolean;
  onSetPlaybackFollowsCursor: (enabled: boolean) => void;
  onUpdate: (patch: Partial<Settings>) => void;
  onOpenShortcuts?: () => void;
  onReset: () => void;
  onNotify: (message: string, ok: boolean) => void;
  onClose: () => void;
}

const COLOR_MODES: { value: ColorMode; labelKey: MessageKey }[] = [
  { value: 'system', labelKey: 'settings.colorSystem' },
  { value: 'light', labelKey: 'settings.colorLight' },
  { value: 'dark', labelKey: 'settings.colorDark' },
];

export function SettingsDialog({
  open,
  bridge,
  settings,
  systemColorScheme,
  activePalette,
  adaptiveTheme,
  appearanceState,
  cursorFollowsPlayback,
  onSetCursorFollowsPlayback,
  playbackFollowsCursor,
  onSetPlaybackFollowsCursor,
  onUpdate,
  onOpenShortcuts,
  onReset,
  onNotify,
  onClose,
}: SettingsDialogProps) {
  const { t, formatNumber, formatDecimal, meta } = useI18n();
  const availableLocales = getAvailableLocales();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const formatCacheBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return t('settings.sizeKb', { n: 0 });
    if (bytes < 1024 * 1024) {
      return t('settings.sizeKb', { n: Math.max(1, Math.round(bytes / 1024)) });
    }
    return t('settings.sizeMb', { n: formatDecimal(bytes / (1024 * 1024), 1) });
  };
  const resetTriggerBtnRef = useRef<HTMLButtonElement>(null);
  const cancelResetBtnRef = useRef<HTMLButtonElement>(null);
  const buildCacheBtnRef = useRef<HTMLButtonElement>(null);
  const cancelWarmBtnRef = useRef<HTMLButtonElement>(null);
  const pendingWarmFocusRef = useRef<'cancel' | 'build' | null>(null);
  const [hostInfo, setHostInfo] = useState<HostUiInfo | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState('');
  const [selectedModuleGuid, setSelectedModuleGuid] = useState('');
  const [confirmModuleGuid, setConfirmModuleGuid] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [hostBusy, setHostBusy] = useState(false);
  const [cacheStats, setCacheStats] = useState<ArtworkCacheStats | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [warmProgress, setWarmProgress] = useState<ArtworkWarmProgress>(
    () => bridge.getArtworkWarmProgress?.() ?? IDLE_ARTWORK_WARM_PROGRESS,
  );
  const [showScanProgress, setShowScanProgress] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      preloadPairingPreviews(document);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Refresh host template / UI-module discovery whenever the dialog opens
  useEffect(() => {
    if (!open) {
      setConfirmModuleGuid(null);
      setConfirmReset(false);
      return;
    }
    let cancelled = false;
    void bridge.getHostUiInfo().then((info) => {
      if (cancelled) return;
      setHostInfo(info);
      setSelectedTemplate(info.activeTemplate || info.loadedTemplate || info.templates[0] || '');
      const currentMod = info.uiModules.find((m) => m.current) ?? info.uiModules[0];
      setSelectedModuleGuid(currentMod?.guid ?? '');
    });
    if (bridge.getArtworkCacheStats) {
      void bridge.getArtworkCacheStats().then((stats) => {
        if (!cancelled) setCacheStats(stats);
      });
    } else {
      setCacheStats(null);
    }
    if (bridge.getArtworkWarmProgress) {
      setWarmProgress(bridge.getArtworkWarmProgress());
    } else {
      setWarmProgress(IDLE_ARTWORK_WARM_PROGRESS);
    }
    return () => {
      cancelled = true;
    };
  }, [open, bridge]);

  // Keep background cache-warm progress and live cache totals synchronized
  const mountedRef = useRef(true);
  const clearCacheBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!bridge.subscribeArtworkWarmProgress) return;
    if (bridge.getArtworkWarmProgress) {
      setWarmProgress(bridge.getArtworkWarmProgress());
    }
    return bridge.subscribeArtworkWarmProgress((next) => {
      if (!mountedRef.current) return;
      if (!next.active && document.activeElement === cancelWarmBtnRef.current) {
        pendingWarmFocusRef.current = 'build';
      }
      setWarmProgress(next);
      setCacheStats((prev) =>
        prev && prev.persistent
          ? { ...prev, entryCount: next.entryCount, totalBytes: next.totalBytes }
          : prev,
      );
    });
  }, [bridge]);

  // Debounce indeterminate 'scanning' indicator by 120ms so already-warm (<100ms) checks never flash
  useEffect(() => {
    if (!warmProgress.active || warmProgress.phase !== 'scanning') {
      setShowScanProgress(false);
      return;
    }
    const timer = setTimeout(() => setShowScanProgress(true), 120);
    return () => clearTimeout(timer);
  }, [warmProgress.active, warmProgress.phase]);

  const isWarmingVisible =
    warmProgress.active && (warmProgress.phase === 'warming' || showScanProgress);

  useLayoutEffect(() => {
    if (isWarmingVisible && pendingWarmFocusRef.current === 'cancel') {
      pendingWarmFocusRef.current = null;
      cancelWarmBtnRef.current?.focus();
    } else if (!isWarmingVisible && pendingWarmFocusRef.current === 'build') {
      pendingWarmFocusRef.current = null;
      buildCacheBtnRef.current?.focus();
    }
  }, [isWarmingVisible]);

  useLayoutEffect(() => {
    if (confirmReset) {
      cancelResetBtnRef.current?.focus();
    }
  }, [confirmReset]);

  // Light-dismiss fallback when closedby is unsupported
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const handleBackdropClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      if (dialog.dataset.selectOpen === 'true') return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        dialog.close();
      }
    };

    dialog.addEventListener('click', handleBackdropClick);
    return () => dialog.removeEventListener('click', handleBackdropClick);
  }, []);

  const spotifooThemes = THEME_LIST.filter((t) => t.group === 'spotifoo');
  const openclawThemes = THEME_LIST.filter((t) => t.group === 'openclaw');
  const curatedThemes = THEME_LIST.filter((t) => t.group === 'curated');
  const activeDef = THEME_DEFINITIONS[settings.theme];
  const fallbackDef =
    THEME_DEFINITIONS[
      appearanceState?.fallbackThemeId ?? resolveAdaptiveFallbackThemeId(settings.theme)
    ];
  const colorModeControlledByCover =
    settings.adaptiveCoverTheme && settings.adaptiveCoverAutoScheme;
  const supportsColorMode = isColorModeControlEnabled(settings);
  const effectiveThemeLabel = settings.adaptiveCoverTheme
    ? t('settings.adaptiveThemeLabel')
    : activeDef.label;
  const resolvedSystemLabel = t(
    systemColorScheme === 'light' ? 'settings.colorLight' : 'settings.colorDark',
  );
  const activeModeDisplayLabel =
    settings.colorMode === 'system'
      ? `${t('settings.colorSystem')} (${resolvedSystemLabel})`
      : t(settings.colorMode === 'light' ? 'settings.colorLight' : 'settings.colorDark');
  const previewPalette =
    activePalette ?? resolveThemePalette(settings.theme, settings.colorMode, systemColorScheme);
  const hasSelectedSpotifoo =
    !settings.adaptiveCoverTheme && spotifooThemes.some((t) => t.id === settings.theme);
  const hasSelectedOpenClaw =
    !settings.adaptiveCoverTheme && openclawThemes.some((t) => t.id === settings.theme);
  const hasSelectedCurated =
    !settings.adaptiveCoverTheme && curatedThemes.some((t) => t.id === settings.theme);
  const hasSelectedFont = FONT_LIST.some((f) => f.id === settings.font);

  return (
    <dialog
      ref={dialogRef}
      className="sf-dialog"
      // Declarative light-dismiss (shielded to 'closerequest' while an inner SelectField is open)
      {...({
        closedby: dialogRef.current?.dataset.selectOpen === 'true' ? 'closerequest' : 'any',
      } as Record<string, string>)}
      aria-labelledby="sf-settings-heading"
      onClose={onClose}
    >
      <div className="sf-dialog-inner">
        <div className="sf-dialog-head">
          <h2 id="sf-settings-heading">{t('settings.heading')}</h2>
          <button
            type="button"
            className="sf-icon-btn"
            aria-label={t('settings.closeLabel')}
            {...tooltipProps('icon-control', t('settings.closeTitle'))}
            onClick={() => dialogRef.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="sf-dialog-body">
          <section className="sf-settings-section">
            <h3>{t('settings.sectionGeneral')}</h3>

            <div className="sf-field">
              <div className="sf-field-row">
                <label htmlFor="sf-language-select">{t('settings.languageLabel')}</label>
                <SelectField
                  id="sf-language-select"
                  testId="select-language"
                  className="sf-lang-select"
                  value={settings.language}
                  onChange={(nextLang) => onUpdate({ language: nextLang })}
                  options={[
                    {
                      value: 'auto',
                      label: t('settings.languageAuto', { resolved: meta.label }),
                    },
                    ...availableLocales.map((loc) => ({
                      value: loc.code,
                      label: `${loc.label} (${loc.englishName})`,
                    })),
                  ]}
                />
              </div>
            </div>
          </section>

          <section className="sf-settings-section">
            <div className="sf-section-head-row">
              <h3>{t('settings.sectionTheme')}</h3>
              <div
                className="sf-mode-toggle"
                role="radiogroup"
                aria-label={t('settings.colorModeLabel')}
                onKeyDown={handleRadiogroupKeyDown}
              >
                {COLOR_MODES.map((m) => {
                  const isSystem = m.value === 'system';
                  const buttonTitle = colorModeControlledByCover
                    ? t('settings.colorModeControlledByCoverTitle')
                    : !supportsColorMode
                      ? t('settings.colorModeOnlyDualTitle')
                      : isSystem
                        ? t('settings.colorModeSystemTitle', {
                            resolved: resolvedSystemLabel,
                            theme: effectiveThemeLabel,
                          })
                        : t('settings.colorModeVariantTitle', {
                            mode: t(m.labelKey),
                            theme: effectiveThemeLabel,
                          });
                  return (
                    <button
                      key={m.value}
                      type="button"
                      role="radio"
                      data-testid={`btn-color-mode-${m.value}`}
                      data-color-mode={m.value}
                      aria-checked={settings.colorMode === m.value}
                      aria-label={
                        isSystem
                          ? t('settings.colorSystemAria', { resolved: resolvedSystemLabel })
                          : undefined
                      }
                      tabIndex={settings.colorMode === m.value ? 0 : -1}
                      disabled={!supportsColorMode}
                      className={`sf-mode-btn ${settings.colorMode === m.value ? 'is-active' : ''}`}
                      onClick={() => onUpdate(selectColorModePatch(m.value))}
                      {...tooltipProps('labeled-extra', buttonTitle)}
                    >
                      {isSystem &&
                        (systemColorScheme === 'light' ? (
                          <SunIcon size="0.95em" className="sf-mode-sys-icon" />
                        ) : (
                          <MoonIcon size="0.95em" className="sf-mode-sys-icon" />
                        ))}
                      <span>{t(m.labelKey)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              className={`sf-adaptive-theme-card ${settings.adaptiveCoverTheme ? 'is-active' : ''}`}
              data-testid="adaptive-cover-theme-card"
            >
              <label
                htmlFor="sf-opt-adaptive-cover-theme"
                className="sf-adaptive-theme-main"
              >
                <input
                  id="sf-opt-adaptive-cover-theme"
                  type="checkbox"
                  data-testid="opt-adaptive-cover-theme"
                  checked={settings.adaptiveCoverTheme}
                  onChange={(e) =>
                    onUpdate(
                      toggleAdaptiveCoverPatch((e.currentTarget as HTMLInputElement).checked),
                    )
                  }
                />
                <span className="sf-theme-swatches" aria-hidden="true">
                  <span style={{ backgroundColor: previewPalette.bgDeep }} />
                  <span style={{ backgroundColor: previewPalette.bgSurface }} />
                  <span style={{ backgroundColor: previewPalette.accent }} />
                </span>
                <span className="sf-adaptive-theme-copy">
                  <span className="sf-adaptive-theme-title">{t('settings.adaptiveThemeLabel')}</span>
                  <span className="sf-adaptive-theme-desc" data-testid="adaptive-cover-theme-status">
                    {settings.adaptiveCoverTheme
                      ? adaptiveTheme?.status === 'cover' && adaptiveTheme.sourceLabel
                        ? settings.adaptiveCoverAutoScheme &&
                          appearanceState?.schemeSource === 'cover'
                          ? t('settings.adaptiveThemeActiveAutoScheme', {
                              mode: t(
                                appearanceState.effectiveColorScheme === 'light'
                                  ? 'settings.colorLight'
                                  : 'settings.colorDark',
                              ),
                              source: adaptiveTheme.sourceLabel,
                            })
                          : t('settings.adaptiveThemeActive', {
                              source: adaptiveTheme.sourceLabel,
                            })
                        : t('settings.adaptiveThemeFallback', {
                            theme: fallbackDef.label,
                          })
                      : t('settings.adaptiveThemeHint')}
                  </span>
                </span>
              </label>

              {settings.adaptiveCoverTheme && (
                <label
                  htmlFor="sf-opt-adaptive-auto-scheme"
                  className="sf-adaptive-auto-scheme-row"
                >
                  <input
                    id="sf-opt-adaptive-auto-scheme"
                    type="checkbox"
                    data-testid="opt-adaptive-auto-scheme"
                    checked={settings.adaptiveCoverAutoScheme}
                    onChange={(e) =>
                      onUpdate(
                        toggleAdaptiveAutoSchemePatch(
                          (e.currentTarget as HTMLInputElement).checked,
                        ),
                      )
                    }
                  />
                  <span className="sf-adaptive-theme-copy">
                    <span className="sf-adaptive-auto-scheme-title">
                      {t('settings.adaptiveAutoSchemeLabel')}
                    </span>
                    <span
                      className="sf-adaptive-theme-desc"
                      data-testid="adaptive-auto-scheme-hint"
                    >
                      {settings.adaptiveCoverAutoScheme
                        ? t('settings.adaptiveAutoSchemeHintOn', {
                            fallbackMode: activeModeDisplayLabel,
                          })
                        : t('settings.adaptiveAutoSchemeHintOff', {
                            mode: activeModeDisplayLabel,
                          })}
                    </span>
                  </span>
                </label>
              )}
            </div>

            <div className="sf-theme-subhead">{t('settings.themeGroupClassic')}</div>
            <div
              className="sf-theme-grid"
              role="radiogroup"
              aria-label={t('settings.themeGroupClassicAria')}
              onKeyDown={handleRadiogroupKeyDown}
            >
              {spotifooThemes.map((def, idx) => {
                const pal = resolveThemePalette(def.id, settings.colorMode, systemColorScheme);
                const selected = !settings.adaptiveCoverTheme && settings.theme === def.id;
                const isTabStop = selected || (!hasSelectedSpotifoo && idx === 0);
                return (
                  <button
                    key={def.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={isTabStop ? 0 : -1}
                    className={`sf-theme-card ${selected ? 'is-selected' : ''}`}
                    onClick={() => onUpdate(selectThemePresetPatch(def.id))}
                    {...tooltipProps('labeled-extra', t(`theme.${def.id}.desc` as MessageKey))}
                  >
                    <span className="sf-theme-swatches" aria-hidden="true">
                      <span style={{ backgroundColor: pal.bgDeep }} />
                      <span style={{ backgroundColor: pal.bgSurface }} />
                      <span style={{ backgroundColor: pal.accent }} />
                    </span>
                    <span className="sf-theme-label">{def.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="sf-theme-subhead">{t('settings.themeGroupOpenClaw')}</div>
            <div
              className="sf-theme-grid"
              role="radiogroup"
              aria-label={t('settings.themeGroupOpenClawAria')}
              onKeyDown={handleRadiogroupKeyDown}
            >
              {openclawThemes.map((def, idx) => {
                const pal = resolveThemePalette(def.id, settings.colorMode, systemColorScheme);
                const selected = !settings.adaptiveCoverTheme && settings.theme === def.id;
                const isTabStop = selected || (!hasSelectedOpenClaw && idx === 0);
                return (
                  <button
                    key={def.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={isTabStop ? 0 : -1}
                    className={`sf-theme-card ${selected ? 'is-selected' : ''}`}
                    onClick={() => onUpdate(selectThemePresetPatch(def.id))}
                    {...tooltipProps('labeled-extra', t(`theme.${def.id}.desc` as MessageKey))}
                  >
                    <span className="sf-theme-swatches" aria-hidden="true">
                      <span style={{ backgroundColor: pal.bgDeep }} />
                      <span style={{ backgroundColor: pal.bgSurface }} />
                      <span style={{ backgroundColor: pal.accent }} />
                    </span>
                    <span className="sf-theme-label">{def.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="sf-theme-subhead">{t('settings.themeGroupCurated')}</div>
            <div
              className="sf-theme-grid"
              role="radiogroup"
              aria-label={t('settings.themeGroupCuratedAria')}
              onKeyDown={handleRadiogroupKeyDown}
            >
              {curatedThemes.map((def, idx) => {
                const pal = resolveThemePalette(def.id, settings.colorMode, systemColorScheme);
                const selected = !settings.adaptiveCoverTheme && settings.theme === def.id;
                const isTabStop = selected || (!hasSelectedCurated && idx === 0);
                return (
                  <button
                    key={def.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={isTabStop ? 0 : -1}
                    className={`sf-theme-card ${selected ? 'is-selected' : ''}`}
                    onClick={() => onUpdate(selectThemePresetPatch(def.id))}
                    {...tooltipProps('labeled-extra', t(`theme.${def.id}.desc` as MessageKey))}
                  >
                    <span className="sf-theme-swatches" aria-hidden="true">
                      <span style={{ backgroundColor: pal.bgDeep }} />
                      <span style={{ backgroundColor: pal.bgSurface }} />
                      <span style={{ backgroundColor: pal.accent }} />
                    </span>
                    <span className="sf-theme-label">{def.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="sf-settings-section">
            <h3>{t('settings.sectionFonts')}</h3>
            <p className="sf-settings-hint">{t('settings.fontsHint')}</p>
            <div
              className="sf-font-grid"
              role="radiogroup"
              aria-label={t('settings.fontsAria')}
              onKeyDown={handleRadiogroupKeyDown}
            >
              {FONT_LIST.map((font, idx) => {
                const selected = settings.font === font.id;
                const isTabStop = selected || (!hasSelectedFont && idx === 0);
                return (
                  <button
                    key={font.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={isTabStop ? 0 : -1}
                    data-font-preset={font.id}
                    className={`sf-font-card ${selected ? 'is-selected' : ''}`}
                    {...tooltipProps('labeled-plain')}
                    onClick={() => onUpdate({ font: font.id })}
                  >
                    <span className="sf-font-card-head">
                      <span className="sf-font-name" style={{ fontFamily: font.uiStack }}>
                        {t(`font.${font.id}.name` as MessageKey)}
                      </span>
                      <span
                        className="sf-font-sample"
                        aria-hidden="true"
                        style={{ fontFamily: font.editorialStack }}
                      >
                        Aa Bb 01
                      </span>
                    </span>
                    <span className="sf-font-roles">{font.rolesLabel}</span>
                    <span className="sf-font-desc">
                      {t(`font.${font.id}.desc` as MessageKey)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="sf-settings-section">
            <h3>{t('settings.sectionDisplay')}</h3>
            <div className="sf-check-grid">
              <label htmlFor="sf-opt-groups" className="sf-check-label">
                <input
                  id="sf-opt-groups"
                  type="checkbox"
                  checked={settings.showGroupHeaders}
                  onChange={(e) =>
                    onUpdate({ showGroupHeaders: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optGroupHeaders')}</span>
              </label>

              <label htmlFor="sf-opt-release-info" className="sf-check-label">
                <input
                  id="sf-opt-release-info"
                  type="checkbox"
                  data-testid="opt-release-info"
                  disabled={!settings.showGroupHeaders}
                  checked={settings.showReleaseInfo}
                  onChange={(e) =>
                    onUpdate({ showReleaseInfo: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optReleaseInfo')}</span>
              </label>

              <label htmlFor="sf-opt-covers" className="sf-check-label">
                <input
                  id="sf-opt-covers"
                  type="checkbox"
                  checked={settings.showCoverArt}
                  onChange={(e) =>
                    onUpdate({ showCoverArt: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optCovers')}</span>
              </label>

              <label
                htmlFor="sf-opt-online-covers"
                className="sf-check-label"
                data-testid="opt-online-covers-label"
              >
                <input
                  id="sf-opt-online-covers"
                  type="checkbox"
                  data-testid="opt-online-covers"
                  disabled={!settings.showCoverArt}
                  checked={settings.fetchOnlineCoverArt}
                  onChange={(e) =>
                    onUpdate({ fetchOnlineCoverArt: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optOnlineCovers')}</span>
              </label>

              <label
                htmlFor="sf-opt-online-lyrics"
                className="sf-check-label"
                data-testid="opt-online-lyrics-label"
              >
                <input
                  id="sf-opt-online-lyrics"
                  type="checkbox"
                  data-testid="opt-online-lyrics"
                  checked={settings.fetchOnlineLyrics}
                  onChange={(e) =>
                    onUpdate({ fetchOnlineLyrics: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optOnlineLyrics')}</span>
              </label>

              <label htmlFor="sf-opt-grid" className="sf-check-label">
                <input
                  id="sf-opt-grid"
                  type="checkbox"
                  checked={settings.showGridLines}
                  onChange={(e) =>
                    onUpdate({ showGridLines: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optGrid')}</span>
              </label>

              <label htmlFor="sf-opt-spectrum" className="sf-check-label">
                <input
                  id="sf-opt-spectrum"
                  type="checkbox"
                  checked={settings.showSpectrum}
                  onChange={(e) =>
                    onUpdate({ showSpectrum: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optSpectrum')}</span>
              </label>

              <label htmlFor="sf-opt-rating" className="sf-check-label">
                <input
                  id="sf-opt-rating"
                  type="checkbox"
                  checked={settings.showRating}
                  onChange={(e) =>
                    onUpdate({ showRating: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optRating')}</span>
              </label>

              <label htmlFor="sf-opt-plays" className="sf-check-label">
                <input
                  id="sf-opt-plays"
                  type="checkbox"
                  checked={settings.showPlayCount}
                  onChange={(e) =>
                    onUpdate({ showPlayCount: (e.currentTarget as HTMLInputElement).checked })
                  }
                />
                <span>{t('settings.optPlayCount')}</span>
              </label>
            </div>

            {cacheStats &&
              bridge.clearArtworkCache &&
              (() => {
                const isDeterminateWarm =
                  isWarmingVisible && warmProgress.phase === 'warming' && warmProgress.total > 0;
                const isCacheEmpty =
                  cacheStats.entryCount === 0 &&
                  cacheStats.l1ListEntries === 0 &&
                  cacheStats.l1LargeEntries === 0;

                return (
                  <div className="sf-cache-row" data-testid="artwork-cache-row">
                    <div className="sf-cache-meta">
                      <strong id="sf-artwork-cache-heading">{t('settings.cacheTitle')}</strong>
                      <span data-testid="artwork-cache-summary">
                        {isWarmingVisible
                          ? isDeterminateWarm
                            ? t('settings.cacheBuildingProgress', {
                                done: formatNumber(warmProgress.processed),
                                total: formatNumber(warmProgress.total),
                                added: formatNumber(warmProgress.added),
                              })
                            : t('settings.cacheBuildingScan')
                          : cacheStats.persistent
                            ? cacheStats.entryCount > 0
                              ? t('settings.cachePersistentCount', {
                                  count: formatNumber(cacheStats.entryCount),
                                  size: formatCacheBytes(cacheStats.totalBytes),
                                })
                              : t('settings.cachePersistentEmpty')
                            : t('settings.cacheMemoryCount', {
                                count: formatNumber(
                                  cacheStats.l1ListEntries + cacheStats.l1LargeEntries,
                                ),
                              })}
                      </span>
                      {isWarmingVisible && (
                        <progress
                          className="sf-cache-progress"
                          data-testid="artwork-cache-progress"
                          aria-labelledby="sf-artwork-cache-heading"
                          {...(isDeterminateWarm
                            ? { value: warmProgress.processed, max: warmProgress.total }
                            : {})}
                        />
                      )}
                    </div>
                    <div className="sf-cache-actions">
                      {bridge.warmArtworkCache &&
                        cacheStats.persistent &&
                        (isWarmingVisible ? (
                          <button
                            key="cancel-artwork-warm"
                            ref={cancelWarmBtnRef}
                            type="button"
                            className="sf-btn-secondary"
                            data-testid="btn-cancel-artwork-cache"
                            {...tooltipProps('labeled-plain')}
                            onClick={() => {
                              if (document.activeElement === cancelWarmBtnRef.current) {
                                pendingWarmFocusRef.current = 'build';
                              }
                              bridge.cancelArtworkWarm?.();
                            }}
                          >
                            {t('confirm.cancel')}
                          </button>
                        ) : (
                          <button
                            key="build-artwork-cache"
                            ref={buildCacheBtnRef}
                            type="button"
                            className="sf-btn-secondary"
                            data-testid="btn-build-artwork-cache"
                            {...tooltipProps('labeled-plain')}
                            disabled={cacheBusy}
                            aria-disabled={cacheBusy || warmProgress.active ? 'true' : undefined}
                            onClick={() => {
                              if (!bridge.warmArtworkCache || cacheBusy || warmProgress.active) return;
                              if (document.activeElement === buildCacheBtnRef.current) {
                                pendingWarmFocusRef.current = 'cancel';
                              }
                              void bridge
                                .warmArtworkCache()
                                .then(async (res) => {
                                  if (!mountedRef.current) return;
                                  pendingWarmFocusRef.current =
                                    pendingWarmFocusRef.current === 'cancel'
                                      ? null
                                      : pendingWarmFocusRef.current;
                                  if (bridge.getArtworkCacheStats) {
                                    const next = await bridge.getArtworkCacheStats();
                                    if (mountedRef.current) setCacheStats(next);
                                  }
                                  if (mountedRef.current && res.message) onNotify(res.message, res.ok);
                                })
                                .catch(() => {
                                  if (mountedRef.current) pendingWarmFocusRef.current = null;
                                });
                            }}
                          >
                            {t('settings.cacheBuild')}
                          </button>
                        ))}
                      <button
                        ref={clearCacheBtnRef}
                        type="button"
                        className="sf-btn-secondary"
                        data-testid="btn-clear-artwork-cache"
                        {...tooltipProps('labeled-plain')}
                        disabled={cacheBusy || warmProgress.active || isCacheEmpty}
                        onClick={() => {
                          if (!bridge.clearArtworkCache || cacheBusy || warmProgress.active || isCacheEmpty) {
                            return;
                          }
                          const hadFocus = document.activeElement === clearCacheBtnRef.current;
                          if (hadFocus) {
                            buildCacheBtnRef.current?.focus({ preventScroll: true });
                          }
                          setCacheBusy(true);
                          void bridge
                            .clearArtworkCache()
                            .then(async (res) => {
                              if (!mountedRef.current) return;
                              if (bridge.getArtworkCacheStats) {
                                const next = await bridge.getArtworkCacheStats();
                                if (mountedRef.current) setCacheStats(next);
                              }
                              if (mountedRef.current && res.message) onNotify(res.message, res.ok);
                            })
                            .catch(() => {})
                            .finally(() => {
                              if (mountedRef.current) setCacheBusy(false);
                            });
                        }}
                      >
                        {t('settings.cacheClear')}
                      </button>
                    </div>
                  </div>
                );
              })()}

            {(() => {
              const snap = startupPerf.getSnapshot();
              const fmt = (ms: number | null) =>
                ms === null ? '—' : `${formatNumber(Math.round(ms))} ms`;
              return (
                <div className="sf-cache-row" data-testid="settings-startup-perf">
                  <div className="sf-cache-meta">
                    <strong>{t('settings.startupPerfTitle')}</strong>
                    <span>
                      {t('settings.startupPerfSummary', {
                        firstPaint: fmt(snap.firstTracksPaintMs),
                        allTracks: fmt(snap.allTracksPaintMs ?? snap.bridgeReadyMs),
                        count: formatNumber(snap.totalTracks ?? 0),
                      })}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="sf-btn-secondary"
                    data-testid="btn-copy-startup-perf"
                    {...tooltipProps('labeled-plain')}
                    onClick={() => {
                      const report = formatStartupPerfReport(startupPerf.getSnapshot());
                      const copyFailed = () => onNotify(t('settings.startupPerfCopyFailed'), false);
                      if (!navigator.clipboard) {
                        copyFailed();
                        return;
                      }
                      void navigator.clipboard
                        .writeText(report)
                        .then(() => onNotify(t('settings.startupPerfCopied'), true))
                        .catch(copyFailed);
                    }}
                  >
                    {t('settings.startupPerfCopy')}
                  </button>
                </div>
              );
            })()}
          </section>
          <section className="sf-settings-section">
            <h3>{t('settings.sectionPlayback')}</h3>
            <div className="sf-host-check-row">
              <label htmlFor="sf-opt-playback-follows-cursor" className="sf-check-label">
                <input
                  id="sf-opt-playback-follows-cursor"
                  data-testid="toggle-playback-follows-cursor"
                  type="checkbox"
                  checked={playbackFollowsCursor}
                  onChange={(e) =>
                    onSetPlaybackFollowsCursor((e.currentTarget as HTMLInputElement).checked)
                  }
                />
                <span>{t('settings.optPlaybackFollow')}</span>
              </label>
              <label htmlFor="sf-opt-cursor-follows-playback" className="sf-check-label">
                <input
                  id="sf-opt-cursor-follows-playback"
                  data-testid="toggle-cursor-follows-playback"
                  type="checkbox"
                  checked={cursorFollowsPlayback}
                  onChange={(e) =>
                    onSetCursorFollowsPlayback((e.currentTarget as HTMLInputElement).checked)
                  }
                />
                <span>{t('settings.optCursorFollow')}</span>
              </label>
            </div>
          </section>

          <section className="sf-settings-section">
            <h3>{t('settings.sectionHost')}</h3>

            <p className="sf-settings-hint">
              {t('settings.hostHintBefore')}
              <kbd>{t('settings.hostHintKbd')}</kbd>
              {t('settings.hostHintAfter')}
            </p>

            <div className="sf-host-actions">
              <button
                type="button"
                className="sf-btn-secondary"
                data-testid="btn-fb2k-prefs"
                {...tooltipProps('labeled-plain')}
                onClick={() => {
                  void bridge.showPreferences();
                }}
              >
                {t('settings.btnFb2kPrefs')}
              </button>
              <button
                type="button"
                className="sf-btn-secondary"
                data-testid="btn-fb2k-menu"
                onClick={() => {
                  dialogRef.current?.close();
                  void bridge.showMainMenu();
                }}
                {...tooltipProps('labeled-extra', t('settings.btnFb2kMenuTitle'))}
              >
                {t('settings.btnFb2kMenu')}
              </button>
              {hostInfo?.templatesDirectory && (
                <button
                  type="button"
                  className="sf-btn-secondary"
                  data-testid="btn-templates-folder"
                  onClick={() => {
                    void bridge.openTemplatesFolder(hostInfo.templatesDirectory).then((res) => {
                      if (res.message) onNotify(res.message, res.ok);
                    });
                  }}
                  {...tooltipProps('labeled-extra', hostInfo.templatesDirectory)}
                >
                  {t('settings.btnTemplatesFolder')}
                </button>
              )}
            </div>

            {hostInfo && hostInfo.templates.length > 0 && (
              <div className="sf-host-switch-row">
                <label htmlFor="sf-host-template">{t('settings.hostTemplateLabel')}</label>
                <div className="sf-host-switch-controls">
                  <SelectField
                    id="sf-host-template"
                    testId="select-host-template"
                    value={selectedTemplate}
                    disabled={hostBusy}
                    onChange={(nextTpl) => setSelectedTemplate(nextTpl)}
                    options={hostInfo.templates.map((tpl) => ({
                      value: tpl,
                      label:
                        tpl === hostInfo.activeTemplate
                          ? t('settings.hostActiveSuffix', { name: tpl })
                          : tpl,
                    }))}
                  />
                  <button
                    type="button"
                    className="sf-btn-secondary"
                    data-testid="btn-switch-template"
                    {...tooltipProps('labeled-plain')}
                    disabled={
                      hostBusy ||
                      !selectedTemplate ||
                      selectedTemplate === hostInfo.activeTemplate
                    }
                    onClick={() => {
                      setHostBusy(true);
                      void bridge.setWebViewTemplate(selectedTemplate).then((res) => {
                        setHostBusy(false);
                        if (res.message) onNotify(res.message, res.ok);
                      });
                    }}
                  >
                    {t('settings.btnSwitch')}
                  </button>
                </div>
              </div>
            )}

            {hostInfo && hostInfo.uiModules.length > 1 && (
              <div className="sf-host-switch-row">
                <label htmlFor="sf-host-module">{t('settings.hostModuleLabel')}</label>
                <div className="sf-host-switch-controls">
                  <SelectField
                    id="sf-host-module"
                    testId="select-host-module"
                    value={selectedModuleGuid}
                    disabled={hostBusy}
                    onChange={(nextGuid) => {
                      setSelectedModuleGuid(nextGuid);
                      setConfirmModuleGuid(null);
                    }}
                    options={hostInfo.uiModules.map((mod) => ({
                      value: mod.guid,
                      label: mod.current
                        ? t('settings.hostActiveSuffix', { name: mod.name })
                        : mod.name,
                    }))}
                  />
                  <button
                    type="button"
                    className="sf-btn-secondary"
                    data-testid="btn-switch-module"
                    {...tooltipProps('labeled-plain')}
                    disabled={
                      hostBusy ||
                      !selectedModuleGuid ||
                      hostInfo.uiModules.some((m) => m.guid === selectedModuleGuid && m.current)
                    }
                    onClick={() => setConfirmModuleGuid(selectedModuleGuid)}
                  >
                    {t('settings.btnSwitchEllipsis')}
                  </button>
                </div>

                {confirmModuleGuid && (
                  <div className="sf-host-confirm" role="alert">
                    <span>
                      {t('settings.hostRestartConfirm', {
                        name:
                          hostInfo.uiModules.find((m) => m.guid === confirmModuleGuid)?.name ??
                          confirmModuleGuid,
                      })}
                    </span>
                    <div className="sf-host-confirm-actions">
                      <button
                        type="button"
                        className="sf-btn-primary"
                        {...tooltipProps('labeled-plain')}
                        disabled={hostBusy}
                        onClick={() => {
                          setHostBusy(true);
                          void bridge.setUiModule(confirmModuleGuid).then((res) => {
                            setHostBusy(false);
                            setConfirmModuleGuid(null);
                            if (res.message) onNotify(res.message, res.ok);
                          });
                        }}
                      >
                        {t('settings.btnRestartNow')}
                      </button>
                      <button
                        type="button"
                        className="sf-btn-secondary"
                        {...tooltipProps('labeled-plain')}
                        disabled={hostBusy}
                        onClick={() => setConfirmModuleGuid(null)}
                      >
                        {t('confirm.cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {confirmReset && (
          <div
            className="sf-reset-confirm"
            role="alert"
            data-testid="settings-reset-confirm"
          >
            <span>{t('settings.resetConfirmMsg')}</span>
            <div className="sf-host-confirm-actions">
              <button
                ref={cancelResetBtnRef}
                type="button"
                className="sf-btn-secondary"
                data-testid="btn-settings-reset-cancel"
                {...tooltipProps('labeled-plain')}
                onClick={() => {
                  setConfirmReset(false);
                  requestAnimationFrame(() => resetTriggerBtnRef.current?.focus());
                }}
              >
                {t('confirm.cancel')}
              </button>
              <button
                type="button"
                className="sf-btn-danger"
                data-testid="btn-settings-reset-confirm"
                {...tooltipProps('labeled-plain')}
                onClick={() => {
                  setConfirmReset(false);
                  onReset();
                  onNotify(t('settings.toastReset'), true);
                  requestAnimationFrame(() => resetTriggerBtnRef.current?.focus());
                }}
              >
                {t('settings.btnResetConfirm')}
              </button>
            </div>
          </div>
        )}

        <div className="sf-dialog-foot">
          <div className="sf-dialog-foot-left">
            <button
              ref={resetTriggerBtnRef}
              type="button"
              className="sf-btn-secondary"
              data-testid="btn-settings-reset"
              aria-expanded={confirmReset}
              {...tooltipProps('labeled-plain')}
              onClick={() => setConfirmReset((prev) => !prev)}
            >
              {t('settings.btnReset')}
            </button>
            {onOpenShortcuts && (
              <button
                type="button"
                className="sf-btn-secondary"
                data-testid="btn-settings-shortcuts"
                {...tooltipProps('labeled-extra', t('topbar.shortcutsTitle'))}
                onClick={() => {
                  dialogRef.current?.close();
                  onOpenShortcuts();
                }}
              >
                {t('settings.btnShortcuts')}
              </button>
            )}
          </div>
          <span
            className="sf-settings-version"
            data-testid="settings-app-version"
            {...tooltipProps(
              'labeled-extra',
              APP_BUILD_INFO.builtAt
                ? t('settings.versionTitle', {
                    version: APP_BUILD_INFO.version,
                    commit: APP_BUILD_INFO.commit,
                    builtAt: APP_BUILD_INFO.builtAt,
                  })
                : t('settings.versionTitleNoTime', { label: APP_BUILD_INFO.label }),
            )}
          >
            {APP_BUILD_INFO.label}
          </span>
          <button
            type="button"
            className="sf-btn-primary"
            {...tooltipProps('labeled-plain')}
            onClick={() => dialogRef.current?.close()}
          >
            {t('settings.btnClose')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
