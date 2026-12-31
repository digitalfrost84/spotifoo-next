import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  resolveAdaptiveFallbackThemeId,
  resolveAppearanceState,
  type ResolvedAppearanceState,
} from '../domain/appearanceState';
import { applyFontToRoot } from '../domain/fonts';
import { createTranslator, resolveLocale, setActiveTranslator } from '../domain/i18n';
import { shouldActivateKeyboardModality } from '../domain/inputModality';
import { applyMetricsToRoot, computeMetrics } from '../domain/scale';
import { SETTINGS_STORAGE_KEY, parseSettings, saveSettings } from '../domain/settings';
import {
  THEME_DEFINITIONS,
  applyThemeToRoot,
  resolveThemePalette,
  type ThemePalette,
} from '../domain/themes';
import type { PlaybackStatus, ResolvedColorScheme, Settings, Track } from '../domain/types';
import { useAdaptiveCoverTheme } from './useAdaptiveCoverTheme';

function readSystemColorScheme(): ResolvedColorScheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'dark';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

interface UseAppAppearanceOptions {
  settings: Settings;
  setSettings: (next: Settings) => void;
  currentTrack: Track | null;
  playbackStatus: PlaybackStatus;
}

/**
 * Coordinates theme palette resolution, OS dark/light mode subscription,
 * cross-window settings sync, synchronous `:root` CSS token updates,
 * document title updates, and keyboard-vs-pointer focus modality tracking.
 */
export function useAppAppearance({
  settings,
  setSettings,
  currentTrack,
  playbackStatus,
}: UseAppAppearanceOptions) {
  const [systemColorScheme, setSystemColorScheme] =
    useState<ResolvedColorScheme>(readSystemColorScheme);
  const didMountSettingsRef = useRef(false);
  const prevPaletteSignatureRef = useRef<string | null>(null);
  const prevEffectiveSchemeRef = useRef<ResolvedColorScheme | null>(null);
  const activeViewTransitionRef = useRef<{ vt: ViewTransition; cancel: () => void } | null>(null);
  const applyGenRef = useRef<number>(0);
  const activePointerIdsRef = useRef<Set<number>>(new Set());
  const bootAtMsRef = useRef<number>(typeof performance !== 'undefined' ? performance.now() : 0);
  const hadCoverHydrationRef = useRef<boolean>(false);

  const basePalette = useMemo(
    () => resolveThemePalette(settings.theme, settings.colorMode, systemColorScheme),
    [settings.theme, settings.colorMode, systemColorScheme],
  );
  const adaptiveFallbackThemeId = resolveAdaptiveFallbackThemeId(settings.theme);
  const adaptiveFallbackPalette = useMemo(
    () => resolveThemePalette(adaptiveFallbackThemeId, settings.colorMode, systemColorScheme),
    [adaptiveFallbackThemeId, settings.colorMode, systemColorScheme],
  );
  const baseSurfaceMode = THEME_DEFINITIONS[settings.theme]?.recipe.surfaceMode ?? 'standard';

  const adaptiveTheme = useAdaptiveCoverTheme({
    enabled: settings.adaptiveCoverTheme,
    currentTrack: playbackStatus === 'stopped' ? null : currentTrack,
    baseThemeId: settings.theme,
    surfaceMode: baseSurfaceMode,
  });

  const appearanceState = useMemo<ResolvedAppearanceState>(() => {
    const resolved = resolveAppearanceState(settings, {
      systemColorScheme,
      coverStatus: adaptiveTheme.status,
      coverLightness: adaptiveTheme.palette?.coverLightness ?? null,
      previousEffectiveScheme: prevEffectiveSchemeRef.current,
    });
    prevEffectiveSchemeRef.current = resolved.effectiveColorScheme;
    return resolved;
  }, [
    settings.theme,
    settings.colorMode,
    settings.adaptiveCoverTheme,
    settings.adaptiveCoverAutoScheme,
    systemColorScheme,
    adaptiveTheme.status,
    adaptiveTheme.palette?.coverLightness,
  ]);

  const palette = useMemo<ThemePalette>(() => {
    if (
      appearanceState.paletteSource === 'cover' &&
      adaptiveTheme.palette
    ) {
      const colors =
        appearanceState.effectiveColorScheme === 'light'
          ? adaptiveTheme.palette.light
          : adaptiveTheme.palette.dark;
      return {
        id: basePalette.id,
        colorScheme: appearanceState.effectiveColorScheme,
        styleVariant: basePalette.styleVariant,
        adaptiveStatus: 'cover',
        ...colors,
      };
    }
    if (appearanceState.paletteSource === 'fallback') {
      return {
        ...adaptiveFallbackPalette,
        styleVariant: basePalette.styleVariant,
        adaptiveStatus: 'fallback',
      };
    }
    return {
      ...basePalette,
      adaptiveStatus: 'off',
    };
  }, [
    appearanceState.paletteSource,
    appearanceState.effectiveColorScheme,
    adaptiveTheme.palette,
    adaptiveFallbackPalette,
    basePalette,
  ]);
  const metrics = useMemo(
    () => computeMetrics(settings.uiScale, settings.fontScale, settings.density),
    [settings.uiScale, settings.fontScale, settings.density],
  );
  const resolvedLocale = useMemo(() => resolveLocale(settings.language), [settings.language]);
  const translator = useMemo(() => {
    const tr = createTranslator(resolvedLocale);
    setActiveTranslator(tr);
    return tr;
  }, [resolvedLocale]);
  const translatorRef = useRef(translator);
  translatorRef.current = translator;

  // Live OS color-scheme listener + cross-window storage sync
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const cleanups: (() => void)[] = [];
    if (typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      const handleSchemeChange = (event?: MediaQueryListEvent) => {
        const isDark = event ? event.matches : mql.matches;
        setSystemColorScheme(isDark ? 'dark' : 'light');
      };
      setSystemColorScheme(mql.matches ? 'dark' : 'light');
      mql.addEventListener('change', handleSchemeChange);
      cleanups.push(() => mql.removeEventListener('change', handleSchemeChange));
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== SETTINGS_STORAGE_KEY || !event.newValue) return;
      try {
        setSettings(parseSettings(JSON.parse(event.newValue)));
      } catch {
        // Ignore malformed cross-tab payloads.
      }
    };
    window.addEventListener('storage', handleStorage);
    cleanups.push(() => window.removeEventListener('storage', handleStorage));

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [setSettings]);

  // Sync document locale & direction only when language changes.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.lang !== translator.locale) root.lang = translator.locale;
    if (root.dir !== translator.dir) root.dir = translator.dir;
  }, [translator.locale, translator.dir]);

  // Apply font pairing tokens only when font preset changes.
  useLayoutEffect(() => {
    applyFontToRoot(document, settings.font);
  }, [settings.font]);

  // Apply layout scale metrics only when zoom / fontScale / density changes.
  // Intentionally never resizes or moves the native OS window on scale changes.
  useLayoutEffect(() => {
    applyMetricsToRoot(document.documentElement, metrics);
  }, [metrics]);

  // Persist user settings synchronously before paint only when settings actually change
  // (never on cover-theme palette updates, yet guaranteed flushed before immediate reload/close).
  useLayoutEffect(() => {
    if (didMountSettingsRef.current) {
      saveSettings(window.localStorage, settings);
    } else {
      didMountSettingsRef.current = true;
    }
  }, [settings]);

  // Apply theme palette tokens to :root synchronously before paint (or via GPU compositor
  // View Transition for smooth adaptive cover crossfades).
  useLayoutEffect(() => {
    const root = document.documentElement;

    const paletteSig = `${palette.colorScheme}|${palette.bgDeep}|${palette.accent}|${palette.adaptiveStatus ?? 'off'}`;
    const prevSig = prevPaletteSignatureRef.current;
    const prevScheme = prevSig ? prevSig.split('|')[0] : null;
    const isColdStartCoverHydration =
      !hadCoverHydrationRef.current &&
      prevSig !== null &&
      prevSig.endsWith('|fallback') &&
      palette.adaptiveStatus === 'cover' &&
      typeof performance !== 'undefined' &&
      performance.now() - bootAtMsRef.current < 800;
    if (palette.adaptiveStatus === 'cover') {
      hadCoverHydrationRef.current = true;
    }
    const shouldAnimateAdaptive =
      !isColdStartCoverHydration &&
      prevSig !== null &&
      prevSig !== paletteSig &&
      (prevScheme === palette.colorScheme ||
        appearanceState.schemeSource === 'cover') &&
      (settings.adaptiveCoverTheme || prevSig.endsWith('|cover'));
    prevPaletteSignatureRef.current = paletteSig;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isPointerDragActive =
      activePointerIdsRef.current.size > 0 || root.classList.contains('sf-is-reordering');
    const canViewTransition =
      shouldAnimateAdaptive &&
      !prefersReducedMotion &&
      !isPointerDragActive &&
      typeof document.startViewTransition === 'function' &&
      document.visibilityState === 'visible';

    const myApplyGen = ++applyGenRef.current;

    if (activeViewTransitionRef.current) {
      activeViewTransitionRef.current.cancel();
    }

    if (canViewTransition) {
      let animationSkipped = false;
      const vt = document.startViewTransition(() => {
        // Chromium executes queued updateCallbacks even after skipTransition()!
        // Fence on monotonic applyGenRef so superseded transitions can never clobber
        // :root or re-attach data-adaptive-vt="true" after a sync override or skip.
        if (applyGenRef.current !== myApplyGen) {
          return;
        }
        if (!animationSkipped) {
          root.dataset.adaptiveVt = 'true';
        } else if ('adaptiveVt' in root.dataset) {
          delete root.dataset.adaptiveVt;
        }
        applyThemeToRoot(root, palette, settings.colorMode);
      });
      const entry = {
        vt,
        cancel: () => {
          animationSkipped = true;
          if (activeViewTransitionRef.current?.vt === vt) {
            activeViewTransitionRef.current = null;
          }
          if ('adaptiveVt' in root.dataset) {
            delete root.dataset.adaptiveVt;
          }
          try {
            vt.skipTransition();
          } catch {
            // Ignore already-finished transition.
          }
        },
      };
      activeViewTransitionRef.current = entry;
      const cleanup = () => {
        if (activeViewTransitionRef.current === entry) {
          activeViewTransitionRef.current = null;
        }
        if (activeViewTransitionRef.current === null && 'adaptiveVt' in root.dataset) {
          delete root.dataset.adaptiveVt;
        }
      };
      void vt.finished.then(cleanup, cleanup);
    } else {
      if ('adaptiveVt' in root.dataset) {
        delete root.dataset.adaptiveVt;
      }
      applyThemeToRoot(root, palette, settings.colorMode);
    }
  }, [
    palette,
    settings.colorMode,
    settings.adaptiveCoverTheme,
    appearanceState.schemeSource,
  ]);

  useEffect(() => {
    // Abort any running compositor crossfade immediately if the user scrolls or starts
    // dragging a scrollbar/slider so live motion never collides with the old snapshot.
    const skipOnLiveInteraction = () => {
      const current = activeViewTransitionRef.current;
      if (!current) return;
      current.cancel();
    };
    const onPointerDown = (e: PointerEvent) => {
      activePointerIdsRef.current.add(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      // Self-heal if native Win32 windowStartDrag() swallowed pointerup without pointercancel
      if (e.buttons === 0 && activePointerIdsRef.current.size > 0) {
        activePointerIdsRef.current.clear();
      }
    };
    const onPointerRelease = (e: PointerEvent) => {
      activePointerIdsRef.current.delete(e.pointerId);
    };
    const onResetPointers = () => {
      activePointerIdsRef.current.clear();
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        activePointerIdsRef.current.clear();
        skipOnLiveInteraction();
      }
    };
    window.addEventListener('wheel', skipOnLiveInteraction, { capture: true, passive: true });
    window.addEventListener('scroll', skipOnLiveInteraction, { capture: true, passive: true });
    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
    window.addEventListener('pointerup', onPointerRelease, { capture: true, passive: true });
    window.addEventListener('pointercancel', onPointerRelease, { capture: true, passive: true });
    window.addEventListener('blur', onResetPointers);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('wheel', skipOnLiveInteraction, { capture: true });
      window.removeEventListener('scroll', skipOnLiveInteraction, { capture: true });
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
      window.removeEventListener('pointermove', onPointerMove, { capture: true });
      window.removeEventListener('pointerup', onPointerRelease, { capture: true });
      window.removeEventListener('pointercancel', onPointerRelease, { capture: true });
      window.removeEventListener('blur', onResetPointers);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      skipOnLiveInteraction();
    };
  }, []);

  // Update document title with current track
  useEffect(() => {
    document.title = currentTrack
      ? translator.t('app.titlePlaying', {
          track: `${currentTrack.artist ? `${currentTrack.artist} — ` : ''}${currentTrack.title}`,
        })
      : translator.t('app.titleIdle');
  }, [currentTrack?.id, currentTrack?.artist, currentTrack?.title, translator]);

  // Track genuine keyboard navigation modality so WebView2 Alt+Tab reactivation,
  // cold-boot focus, pointer clicks, Escape dismissal, or Ctrl/Alt shortcuts
  // never paint spurious :focus-visible outlines on toolbar buttons.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.inputModality = 'pointer';

    const NON_TEXT_INPUT_TYPES = new Set([
      'button',
      'checkbox',
      'color',
      'file',
      'image',
      'radio',
      'range',
      'reset',
      'submit',
    ]);

    const isTextEntryTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      if (target.tagName === 'TEXTAREA') return true;
      if (target.tagName === 'INPUT') {
        const type = ((target as HTMLInputElement).type || 'text').toLowerCase();
        return !NON_TEXT_INPUT_TYPES.has(type);
      }
      return false;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        shouldActivateKeyboardModality({
          key: event.key,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          inTextEntry: isTextEntryTarget(event.target),
        })
      ) {
        root.dataset.inputModality = 'keyboard';
      }
    };
    const onPointer = () => {
      root.dataset.inputModality = 'pointer';
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('mousedown', onPointer, true);
    window.addEventListener('touchstart', onPointer, { capture: true, passive: true });
    window.addEventListener('blur', onPointer);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('mousedown', onPointer, true);
      window.removeEventListener('touchstart', onPointer, true);
      window.removeEventListener('blur', onPointer);
    };
  }, []);

  return {
    systemColorScheme,
    palette,
    adaptiveTheme,
    appearanceState,
    metrics,
    translator,
    translatorRef,
  };
}
