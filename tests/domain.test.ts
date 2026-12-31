import { describe, expect, it } from 'vitest';
import { MockBridge, parseStressTracksParam } from '../src/bridge/mockBridge';
import { FONT_LIST, FONT_PRESETS, normalizeFontPresetId } from '../src/domain/fonts';
import { formatBitrate, formatDurationSummary, formatTime } from '../src/domain/format';
import {
  buildDisplayRows,
  computeTrackGroupKey,
  extractGroupCoverPaths,
  extractGroupKeys,
  filterTracks,
  resolveViewDepth,
  resolveViewMode,
  transitionViewDepth,
  transitionViewMode,
} from '../src/domain/grouping';
import {
  INITIAL_ORDER_CONTROL_STATE,
  ORDER_TO_FB2K_INDEX,
  PLAYBACK_ORDER_META,
  PLAYBACK_ORDER_RING,
  fb2kIndexToOrder,
  getPlaybackOrderVisualSignature,
  matchFanoutOrderKey,
  reduceOrderControl,
  stepPlaybackOrder,
} from '../src/domain/playbackOrder';
import { resolveEscapeAction } from '../src/domain/playlistOps';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  WINDOW_MIN_HEIGHT_PX,
  WINDOW_MIN_WIDTH_PX,
  computeMetrics,
  computeMinWindowSize,
  stepScale,
} from '../src/domain/scale';
import { DEFAULT_SETTINGS, parseSettings } from '../src/domain/settings';
import { THEME_LIST, resolveEffectiveColorScheme, resolveThemePalette } from '../src/domain/themes';
import type { Track } from '../src/domain/types';
import { buildVirtualIndex, computeVirtualWindow } from '../src/domain/virtualList';

function makeTrack(i: number, overrides: Partial<Track> = {}): Track {
  return {
    id: `t:${i}`,
    playlistIndex: i,
    path: `/music/track-${i}.flac`,
    title: `Track ${i}`,
    artist: 'Artist A',
    albumArtist: 'Artist A',
    album: `Album ${Math.floor(i / 5)}`,
    trackNumber: (i % 5) + 1,
    discNumber: 1,
    date: '2024',
    genre: 'Electronic',
    duration: 210,
    bitrate: 920,
    codec: 'FLAC',
    rating: 4,
    playCount: 3,
    ...overrides,
  };
}

describe('scale metrics', () => {
  it('stays monotonic and prevents text clipping across full zoom grid', () => {
    const densities = ['compact', 'normal', 'comfortable'] as const;
    for (const density of densities) {
      let prevFont = 0;
      let prevRow = 0;
      for (let u = 75; u <= 400; u += 5) {
        const m = computeMetrics(u / 100, 1.0, density);
        expect(m.rootFontPx).toBeGreaterThanOrEqual(prevFont);
        expect(m.rootFontPx).toBeGreaterThanOrEqual(9);
        expect(m.chromeFontPx).toBeGreaterThanOrEqual(9);
        expect(m.chromeFontPx).toBeLessThanOrEqual(20);
        expect(m.trackRowPx).toBeGreaterThanOrEqual(prevRow);
        expect(m.trackRowPx).toBeGreaterThanOrEqual(24);
        expect(m.trackRowPx).toBeGreaterThanOrEqual(Math.ceil(m.rootFontPx * 1.65));
        expect(m.groupHeaderPx).toBeGreaterThanOrEqual(m.coverPx + 12);
        expect(m.minTargetPx).toBeGreaterThanOrEqual(24);
        expect(m.minTargetPx).toBeLessThanOrEqual(48);
        expect(m.topBarPx).toBeLessThanOrEqual(80);
        expect(m.bottomBarPx).toBeLessThanOrEqual(120);
        expect(m.sidebarPx).toBeLessThanOrEqual(380);
        prevFont = m.rootFontPx;
        prevRow = m.trackRowPx;
      }
    }
  });

  it('calibrates 100% normal baseline to DIN 1450 compact desktop proportions', () => {
    const compact = computeMetrics(1.0, 1.0, 'compact');
    const normal = computeMetrics(1.0, 1.0, 'normal');
    const comfortable = computeMetrics(1.0, 1.0, 'comfortable');

    expect(normal.rootFontPx).toBe(12);
    expect(compact.trackRowPx).toBe(24);
    expect(normal.trackRowPx).toBe(28);
    expect(comfortable.trackRowPx).toBe(33);
    expect(normal.groupHeaderPx).toBe(54);
    expect(normal.coverPx).toBe(42);
    expect(normal.topBarPx).toBe(40);
    expect(normal.bottomBarPx).toBe(70);
    expect(normal.sidebarPx).toBe(210);
    expect(normal.minTargetPx).toBe(26);
  });

  it('clamps extreme and NaN values safely', () => {
    expect(stepScale(UI_SCALE_MAX, 0.25, UI_SCALE_MIN, UI_SCALE_MAX)).toBe(UI_SCALE_MAX);
    expect(stepScale(UI_SCALE_MIN, -0.25, UI_SCALE_MIN, UI_SCALE_MAX)).toBe(UI_SCALE_MIN);
    const m = computeMetrics(Number.NaN, 99, 'normal');
    expect(m.uiScale).toBe(1.0);
    expect(m.fontScale).toBe(FONT_SCALE_MAX);
    const low = computeMetrics(-5, 0.1, 'compact');
    expect(low.uiScale).toBe(UI_SCALE_MIN);
    expect(low.fontScale).toBe(FONT_SCALE_MIN);
  });

  it('enforces a constant, scale-invariant minimum window size so scaling never resizes the OS window', () => {
    expect(computeMinWindowSize()).toEqual({
      widthPx: WINDOW_MIN_WIDTH_PX,
      heightPx: WINDOW_MIN_HEIGHT_PX,
    });
    expect(WINDOW_MIN_WIDTH_PX).toBeLessThanOrEqual(640);
    expect(WINDOW_MIN_HEIGHT_PX).toBeLessThanOrEqual(520);
  });
});

describe('grouping & search', () => {
  it('groups consecutive album runs and collapses cleanly', () => {
    const tracks = [
      makeTrack(0, { album: 'Alpha' }),
      makeTrack(1, { album: 'Alpha' }),
      makeTrack(2, { album: 'Beta' }),
    ];
    const expanded = buildDisplayRows(tracks, true, new Set());
    expect(expanded.map((r) => r.kind)).toEqual(['group', 'track', 'track', 'group', 'track']);

    const firstGroupKey = expanded[0]!.key;
    const collapsed = buildDisplayRows(tracks, true, new Set([firstGroupKey]));
    expect(collapsed.map((r) => r.kind)).toEqual(['group', 'group', 'track']);
  });

  it('classifies and transitions 3-stage view-depth (Liste | Alben | Offen) including mixed & off-filter states', () => {
    const tracks = [
      makeTrack(0, { album: 'Alpha' }),
      makeTrack(1, { album: 'Alpha' }),
      makeTrack(2, { album: 'Beta' }),
      makeTrack(3, { album: 'Gamma' }),
    ];
    const keys = extractGroupKeys(tracks);
    expect(keys).toHaveLength(3);

    // All expanded -> 'expanded', canCollapseAll=true, canExpandAll=false
    expect(resolveViewMode(true)).toBe('albums');
    expect(resolveViewMode(false)).toBe('flat');
    expect(resolveViewDepth(true, keys, new Set())).toEqual({
      state: 'expanded',
      totalGroups: 3,
      collapsedCount: 0,
      expandedCount: 3,
      canCollapseAll: true,
      canExpandAll: false,
    });
    // Flat -> 'flat' regardless of collapsed set, both bulk fold actions disabled
    expect(resolveViewDepth(false, keys, new Set(keys))).toEqual({
      state: 'flat',
      totalGroups: 3,
      collapsedCount: 0,
      expandedCount: 3,
      canCollapseAll: false,
      canExpandAll: false,
    });

    // Collapse all -> 'collapsed', canCollapseAll=false, canExpandAll=true
    const allClosed = transitionViewDepth('collapsed', keys, new Set());
    expect(allClosed.showGroupHeaders).toBe(true);
    expect(allClosed.collapsedChanged).toBe(true);
    expect(resolveViewDepth(true, keys, allClosed.collapsedGroups)).toEqual({
      state: 'collapsed',
      totalGroups: 3,
      collapsedCount: 3,
      expandedCount: 0,
      canCollapseAll: false,
      canExpandAll: true,
    });

    // Open 1 album out of 3 -> 'mixed' (both bulk actions enabled; clicking 'albums' preserves it)
    const mixed = new Set(allClosed.collapsedGroups);
    mixed.delete(keys[0]!);
    const mixedSummary = resolveViewDepth(true, keys, mixed);
    expect(mixedSummary).toEqual({
      state: 'mixed',
      totalGroups: 3,
      collapsedCount: 2,
      expandedCount: 1,
      canCollapseAll: true,
      canExpandAll: true,
    });
    const modeReclick = transitionViewMode('albums', mixed);
    expect(modeReclick.showGroupHeaders).toBe(true);
    expect(modeReclick.collapsedChanged).toBe(false);
    expect(modeReclick.collapsedGroups.size).toBe(2);
    const modeToFlat = transitionViewMode('flat', mixed);
    expect(modeToFlat.showGroupHeaders).toBe(false);
    expect(modeToFlat.collapsedGroups.size).toBe(2);

    // From 'mixed': 1 click on Expand all expands all; 1 click on Collapse all re-collapses all
    const toOpen = transitionViewDepth('expanded', keys, mixed);
    expect(toOpen.collapsedChanged).toBe(true);
    expect(resolveViewDepth(true, keys, toOpen.collapsedGroups).state).toBe('expanded');

    const toClosed = transitionViewDepth('collapsed', keys, mixed);
    expect(toClosed.collapsedChanged).toBe(true);
    expect(resolveViewDepth(true, keys, toClosed.collapsedGroups).state).toBe('collapsed');

    // Off-filter collapsed album must not pollute visible view-depth state
    const offFilterCollapsed = new Set([keys[0]!]);
    const visibleSubset = [keys[1]!, keys[2]!];
    expect(resolveViewDepth(true, visibleSubset, offFilterCollapsed).state).toBe('expanded');
    const collapseVisibleOnly = transitionViewDepth('collapsed', visibleSubset, offFilterCollapsed);
    expect(collapseVisibleOnly.collapsedGroups.has(keys[0]!)).toBe(true);
    expect(resolveViewDepth(true, visibleSubset, collapseVisibleOnly.collapsedGroups).state).toBe(
      'collapsed',
    );
    const expandVisibleOnly = transitionViewDepth(
      'expanded',
      visibleSubset,
      collapseVisibleOnly.collapsedGroups,
    );
    // Off-filter collapsed album stays untouched while visible albums expand cleanly
    expect(expandVisibleOnly.collapsedGroups.has(keys[0]!)).toBe(true);
    expect(resolveViewDepth(true, visibleSubset, expandVisibleOnly.collapsedGroups).state).toBe(
      'expanded',
    );
  });

  it('supports multi-token AND search across fields', () => {
    const tracks = [
      makeTrack(0, { artist: 'Massive Attack', album: 'Mezzanine', title: 'Angel', genre: 'Trip-Hop' }),
      makeTrack(1, { artist: 'Miles Davis', album: 'Kind of Blue', title: 'So What', genre: 'Jazz' }),
    ];
    expect(filterTracks(tracks, 'massive angel')).toHaveLength(1);
    expect(filterTracks(tracks, 'jazz blue')).toHaveLength(1);
    expect(filterTracks(tracks, 'massive jazz')).toHaveLength(0);
  });

  it('extracts group cover paths matching buildDisplayRows 1:1 across tagged, CUE, and untagged runs', () => {
    const tracks = [
      makeTrack(0, { path: 'Z:\\A\\01.flac', albumArtist: 'Opeth', album: 'Ghost Reveries' }),
      makeTrack(1, { path: 'Z:\\A\\02.flac', albumArtist: 'Opeth', album: 'Ghost Reveries' }),
      makeTrack(2, { path: 'Z:\\Cue\\live.flac|subsong:1', subsong: 1, albumArtist: '', album: 'Live Set' }),
      makeTrack(3, { path: 'Z:\\Cue\\live.flac|subsong:2', subsong: 2, albumArtist: '', album: 'Live Set' }),
      makeTrack(4, { path: 'Z:\\Untagged\\rip1.flac', artist: '', albumArtist: '', album: '', trackNumber: 0 }),
      makeTrack(5, { path: 'Z:\\Untagged\\rip2.flac', artist: '', albumArtist: '', album: '', trackNumber: 0 }),
    ];
    const expectedFromRows = buildDisplayRows(tracks, true, new Set())
      .filter((r) => r.kind === 'group')
      .map((r) => r.firstTrackPath);

    expect(extractGroupCoverPaths([])).toEqual([]);
    expect(extractGroupCoverPaths(tracks)).toEqual(expectedFromRows);
    expect(computeTrackGroupKey(tracks[0]!)).toBe(computeTrackGroupKey(tracks[1]!));
    expect(computeTrackGroupKey(tracks[2]!)).toBe(computeTrackGroupKey(tracks[3]!));
    expect(computeTrackGroupKey(tracks[4]!)).not.toBe(computeTrackGroupKey(tracks[5]!));
  });
});

describe('virtualList', () => {
  it('handles 50,000 tracks in O(log N) with bounded rendered slice', () => {
    const tracks = Array.from({ length: 50_000 }, (_, i) => makeTrack(i));
    const rows = buildDisplayRows(tracks, true, new Set());
    const metrics = computeMetrics(1.2, 1.1, 'normal');
    const index = buildVirtualIndex(rows, metrics);

    const win = computeVirtualWindow(index, index.totalHeight * 0.5, 900, 6);
    expect(win.startIndex).toBeGreaterThan(10_000);
    expect(win.endIndex).toBeGreaterThan(win.startIndex);
    expect(win.endIndex - win.startIndex).toBeLessThan(60);
  });
});

describe('settings persistence & schema validation', () => {
  it('normalizes invalid payloads back to safe defaults', () => {
    const parsed = parseSettings({
      theme: 'nonexistent',
      colorMode: 'neon',
      font: 'comic-sans',
      uiScale: 999,
      fontScale: -10,
      density: 'giant',
      showSpectrum: 'yes',
    });
    expect(parsed.theme).toBe(DEFAULT_SETTINGS.theme);
    expect(parsed.colorMode).toBe(DEFAULT_SETTINGS.colorMode);
    expect(parsed.font).toBe(DEFAULT_SETTINGS.font);
    expect(parsed.uiScale).toBe(UI_SCALE_MAX);
    expect(parsed.fontScale).toBe(FONT_SCALE_MIN);
    expect(parsed.density).toBe(DEFAULT_SETTINGS.density);
    expect(parsed.showSpectrum).toBe(DEFAULT_SETTINGS.showSpectrum);
  });

  it('defaults theme to miami, font to space-grotesk, and colorMode to system, preserves explicit pins, and resolves system mode dynamically', () => {
    expect(DEFAULT_SETTINGS.theme).toBe('miami');
    expect(DEFAULT_SETTINGS.font).toBe('space-grotesk');
    expect(DEFAULT_SETTINGS.colorMode).toBe('system');
    expect(parseSettings({}).theme).toBe('miami');
    expect(parseSettings({}).font).toBe('space-grotesk');
    expect(parseSettings({}).colorMode).toBe('system');
    expect(parseSettings({ colorMode: 'system' }).colorMode).toBe('system');
    expect(parseSettings({ colorMode: 'light' }).colorMode).toBe('light');
    expect(parseSettings({ colorMode: 'dark' }).colorMode).toBe('dark');

    expect(resolveEffectiveColorScheme('system', 'light')).toBe('light');
    expect(resolveEffectiveColorScheme('system', 'dark')).toBe('dark');
    expect(resolveEffectiveColorScheme('light', 'dark')).toBe('light');
    expect(resolveEffectiveColorScheme('dark', 'light')).toBe('dark');

    // Dual-mode themes follow the OS scheme under colorMode='system'
    const nordLight = resolveThemePalette('nord', 'system', 'light');
    const nordDark = resolveThemePalette('nord', 'system', 'dark');
    expect(nordLight.colorScheme).toBe('light');
    expect(nordDark.colorScheme).toBe('dark');
    expect(nordLight.bgDeep).toBe(resolveThemePalette('nord', 'light').bgDeep);
    expect(nordDark.bgDeep).toBe(resolveThemePalette('nord', 'dark').bgDeep);

    // Explicit overrides ignore OS scheme changes
    expect(resolveThemePalette('nord', 'light', 'dark').colorScheme).toBe('light');
    expect(resolveThemePalette('nord', 'dark', 'light').colorScheme).toBe('dark');

    // Single-scheme dark-only themes keep their fixed dark palette even in system light mode
    expect(resolveThemePalette('spotifoo-orange', 'system', 'light').colorScheme).toBe('dark');
    expect(resolveThemePalette('midnight', 'system', 'light').colorScheme).toBe('dark');
    // SpotiFoo Magenta supports both Neon Dark and Cream Magenta Light
    expect(resolveThemePalette('spotifoo-magenta', 'system', 'dark').colorScheme).toBe('dark');
    expect(resolveThemePalette('spotifoo-magenta', 'system', 'light').colorScheme).toBe('light');
  });
});

describe('curated themes, curated font pairings & dark-mode optical weight calibration', () => {
  it('resolves palettes for all 27 canonical themes (3 SpotiFoo + 10 OpenClaw + 14 Classics), enforces WCAG contrast, and rejects unknown theme IDs', () => {
    const luminance = (hex: string): number => {
      const raw = hex.replace('#', '');
      const lin = [0, 2, 4]
        .map((i) => parseInt(raw.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
    };
    const contrast = (a: string, b: string): number => {
      const l1 = luminance(a);
      const l2 = luminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const openclaw = THEME_LIST.filter((t) => t.group === 'openclaw');
    const curated = THEME_LIST.filter((t) => t.group === 'curated');
    expect(openclaw.length).toBe(10);
    expect(curated.length).toBe(14);

    for (const def of [...openclaw, ...curated]) {
      const minText = def.id === 'beacon' ? 7.0 : 4.5;
      const modes = def.supportsColorMode ? (['dark', 'light'] as const) : ([def.defaultScheme] as const);
      for (const mode of modes) {
        const pal = resolveThemePalette(def.id, mode);
        expect(pal.colorScheme).toBe(mode);
        expect(contrast(pal.textStrong, pal.bgSurface)).toBeGreaterThanOrEqual(minText);
        expect(contrast(pal.textPrimary, pal.bgSurface)).toBeGreaterThanOrEqual(minText);
        expect(contrast(pal.textMuted, pal.bgSurface)).toBeGreaterThanOrEqual(minText);
        expect(contrast(pal.accentContrast, pal.accent)).toBeGreaterThanOrEqual(minText);
      }
      if (def.supportsColorMode) {
        expect(resolveThemePalette(def.id, 'dark').bgDeep).not.toBe(
          resolveThemePalette(def.id, 'light').bgDeep,
        );
      }
    }

    // Unknown or retired theme IDs fall back to the default theme without touching colorMode
    expect(parseSettings({ theme: 'braun' }).theme).toBe(DEFAULT_SETTINGS.theme);
    expect(parseSettings({ theme: 'spotifoo-light', colorMode: 'dark' })).toMatchObject({
      theme: DEFAULT_SETTINGS.theme,
      colorMode: 'dark',
    });
    expect(parseSettings({ theme: '__proto__' }).theme).toBe(DEFAULT_SETTINGS.theme);
    expect(parseSettings({ theme: 42 }).theme).toBe(DEFAULT_SETTINGS.theme);
    expect(parseSettings({ theme: 'rams' }).theme).toBe('rams');
    expect(resolveThemePalette('rams', 'dark').styleVariant).toBe('rams');

    expect(FONT_LIST.length).toBe(9);
    for (const preset of FONT_LIST) {
      expect(preset.rolesLabel.length).toBeGreaterThan(0);
      expect(preset.uiStack.length).toBeGreaterThan(0);
      expect(preset.editorialStack).toBe(preset.uiStack);
      expect(preset.monoStack.length).toBeGreaterThan(0);
      if (preset.id === 'system') {
        expect(preset.cssFiles).toEqual([]);
      } else {
        expect(preset.cssFiles.length).toBeGreaterThan(0);
      }
    }
  });

  it('accepts curated font pairings and falls back to the default for unknown IDs', () => {
    for (const id of Object.keys(FONT_PRESETS)) {
      expect(parseSettings({ font: id }).font).toBe(id);
    }
    expect(parseSettings({ font: 'inter' }).font).toBe(DEFAULT_SETTINGS.font);
    expect(parseSettings({ font: 'lora' }).font).toBe(DEFAULT_SETTINGS.font);
    expect(parseSettings({ font: 'constructor' }).font).toBe(DEFAULT_SETTINGS.font);
    expect(parseSettings({ font: null }).font).toBe(DEFAULT_SETTINGS.font);
    expect(normalizeFontPresetId('unknown-font')).toBeNull();
    expect(normalizeFontPresetId('inter')).toBeNull();
  });

  it('routes all CSS font weights through optical --fw-* tokens and calibrates both Dark and Light per pairing', async () => {
    const fsMod = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
      readFileSync: (file: URL, encoding: string) => string;
    };
    const stylesCss = fsMod.readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');
    expect(stylesCss.length).toBeGreaterThan(1000);

    // Zero hardcoded numeric font-weight rules (every weight must honor bipolar optical calibration)
    const hardcoded = [
      ...stylesCss.matchAll(/font-weight:\s*(?:400|500|600|650|700|800|900|bold)\s*;/g),
    ];
    expect(hardcoded.map((m) => m[0])).toEqual([]);

    // Default dark-mode fallback stays >= 350 so static/system fonts never snap down to 300 Light
    const darkBaseMatch = stylesCss.match(
      /:root\[data-color-mode='dark'\]:not\(\[data-theme='beacon'\]\)\s*\{([^}]*)\}/,
    );
    expect(darkBaseMatch).not.toBeNull();
    const darkBase = darkBaseMatch![1]!;
    const baseReg = Number(darkBase.match(/--fw-regular:\s*(\d+);/)?.[1]);
    const baseMed = Number(darkBase.match(/--fw-medium:\s*(\d+);/)?.[1]);
    const baseSemi = Number(darkBase.match(/--fw-semibold:\s*(\d+);/)?.[1]);
    const baseBold = Number(darkBase.match(/--fw-bold:\s*(\d+);/)?.[1]);
    expect(baseReg).toBeGreaterThanOrEqual(350);
    expect(baseReg).toBeLessThan(400);
    expect(baseReg < baseMed && baseMed < baseSemi && baseSemi < baseBold && baseBold <= 585).toBe(
      true,
    );
    expect(darkBase).toMatch(/--bold-tracking:\s*0\.012em;/);
    expect(darkBase).toMatch(/--bold-fg:\s*color-mix\(/);

    // Default light-mode fallback keeps crisp 400 regular and curbs blocky 700 bold + jet-black punch
    const lightBaseMatch = stylesCss.match(
      /:root\[data-color-mode='light'\]:not\(\[data-theme='beacon'\]\)\s*\{([^}]*)\}/,
    );
    expect(lightBaseMatch).not.toBeNull();
    const lightBase = lightBaseMatch![1]!;
    const lBaseReg = Number(lightBase.match(/--fw-regular:\s*(\d+);/)?.[1]);
    const lBaseMed = Number(lightBase.match(/--fw-medium:\s*(\d+);/)?.[1]);
    const lBaseSemi = Number(lightBase.match(/--fw-semibold:\s*(\d+);/)?.[1]);
    const lBaseBold = Number(lightBase.match(/--fw-bold:\s*(\d+);/)?.[1]);
    expect(lBaseReg).toBe(400);
    expect(lBaseReg < lBaseMed && lBaseMed < lBaseSemi && lBaseSemi < lBaseBold && lBaseBold <= 635).toBe(
      true,
    );
    expect(lightBase).toMatch(/--bold-tracking:\s*0\.004em;/);
    expect(lightBase).toMatch(/--bold-fg:\s*color-mix\(in oklab,\s*var\(--text-strong\)\s+\d+%,\s*var\(--bg-surface\)\);/);

    // Every non-system curated pairing has strictly monotonic optical weights in BOTH Dark and Light
    for (const id of Object.keys(FONT_PRESETS)) {
      if (id === 'system') continue;
      const darkRe = new RegExp(
        `:root\\[data-color-mode='dark'\\]\\[data-font='${id}'\\]:not\\(\\[data-theme='beacon'\\]\\)\\s*\\{([^}]*)\\}`,
      );
      const dm = stylesCss.match(darkRe);
      expect(dm, `Missing dark-mode calibration block for pairing "${id}"`).not.toBeNull();
      const dBlock = dm![1]!;
      const dReg = Number(dBlock.match(/--fw-regular:\s*(\d+);/)?.[1]);
      const dMed = Number(dBlock.match(/--fw-medium:\s*(\d+);/)?.[1]);
      const dSemi = Number(dBlock.match(/--fw-semibold:\s*(\d+);/)?.[1]);
      const dBold = Number(dBlock.match(/--fw-bold:\s*(\d+);/)?.[1]);
      expect(
        dReg >= 315 && dReg < dMed && dMed < dSemi && dSemi < dBold && dBold <= 585,
        `Pairing "${id}" dark weights invalid: ${dReg}/${dMed}/${dSemi}/${dBold}`,
      ).toBe(true);

      const lightRe = new RegExp(
        `:root\\[data-color-mode='light'\\]\\[data-font='${id}'\\]:not\\(\\[data-theme='beacon'\\]\\)\\s*\\{([^}]*)\\}`,
      );
      const lm = stylesCss.match(lightRe);
      expect(lm, `Missing light-mode calibration block for pairing "${id}"`).not.toBeNull();
      const lBlock = lm![1]!;
      const lReg = Number(lBlock.match(/--fw-regular:\s*(\d+);/)?.[1]);
      const lMed = Number(lBlock.match(/--fw-medium:\s*(\d+);/)?.[1]);
      const lSemi = Number(lBlock.match(/--fw-semibold:\s*(\d+);/)?.[1]);
      const lBold = Number(lBlock.match(/--fw-bold:\s*(\d+);/)?.[1]);
      expect(
        lReg === 400 && lReg < lMed && lMed < lSemi && lSemi < lBold && lBold <= 635,
        `Pairing "${id}" light weights invalid: ${lReg}/${lMed}/${lSemi}/${lBold}`,
      ).toBe(true);
      // Light weights stay above Dark weights per step (honors positive- vs negative-polarity optics)
      expect(lReg > dReg && lMed > dMed && lSemi > dSemi && lBold > dBold).toBe(true);
    }

    // Beacon AAA explicitly restores full 400..700 weights and unsoftened --bold-fg
    const beaconBlock = stylesCss.match(/:root\[data-theme='beacon'\]\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(beaconBlock).toMatch(/--fw-regular:\s*400;/);
    expect(beaconBlock).toMatch(/--fw-bold:\s*700;/);
    expect(beaconBlock).toMatch(/--bold-tracking:\s*0em;/);
    expect(beaconBlock).toMatch(/--bold-fg:\s*var\(--text-strong\);/);
  });

  it('normalizes perceived font sizes per @font-face via 2D size-adjust instead of global font-size-adjust', async () => {
    const fsMod = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
      readFileSync: (file: URL, encoding: string) => string;
    };
    const stylesCss = fsMod.readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');
    expect(stylesCss).not.toMatch(/^\s*font-size-adjust\s*:/m);

    const seen = new Set<string>();
    for (const preset of FONT_LIST) {
      for (const cssFile of preset.cssFiles) {
        if (seen.has(cssFile)) continue;
        seen.add(cssFile);
        const fontCss = fsMod.readFileSync(
          new URL(`../public/fonts/${cssFile}`, import.meta.url),
          'utf8',
        );
        const faces = [...fontCss.matchAll(/@font-face\s*\{([^}]*)\}/g)];
        expect(faces.length, `No @font-face blocks in ${cssFile}`).toBeGreaterThan(0);
        for (const face of faces) {
          const saMatch = face[1]!.match(/size-adjust:\s*([0-9.]+)%/);
          expect(saMatch, `Missing size-adjust in ${cssFile}`).not.toBeNull();
          const pct = Number(saMatch![1]);
          expect(pct, `Out-of-range size-adjust ${pct}% in ${cssFile}`).toBeGreaterThanOrEqual(90);
          expect(pct, `Out-of-range size-adjust ${pct}% in ${cssFile}`).toBeLessThanOrEqual(115);
        }
      }
    }
    expect(seen.size).toBe(16);
  });
});

describe('MockBridge & formatters', () => {
  it('initializes demo playlists including 50,000-track stress list and updates rating', async () => {
    const bridge = new MockBridge();
    const res = await bridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    expect(res.playlists.length).toBeGreaterThanOrEqual(4);
    const stressTracks = await bridge.selectPlaylist(3);
    expect(stressTracks).toHaveLength(50_000);

    await bridge.playTrack(0, 0);
    await bridge.setTrackRating(res.tracks[0]!, 3);

    const dropRes = await bridge.handleExternalDrop(0, {
      types: ['Files'],
      files: [{ name: '01 - Test Drop.flac' }, { name: '02 - Second Track.opus' }],
    } as unknown as DataTransfer);
    expect(dropRes.ok).toBe(true);
    expect(dropRes.addedCount).toBe(2);

    bridge.dispose();

    expect(formatTime(3661)).toBe('1:01:01');
    expect(formatDurationSummary(5400)).toBe('1 h 30 min');
    expect(formatBitrate('flac', 940)).toBe('FLAC · 940 kbps');
  });

  it('supports bounded ?tracks=50000 stress mode without affecting default preview', async () => {
    expect(parseStressTracksParam('')).toBeNull();
    expect(parseStressTracksParam('?tracks=abc')).toBeNull();
    expect(parseStressTracksParam('?tracks=0')).toBeNull();
    expect(parseStressTracksParam('?tracks=-5')).toBeNull();
    expect(parseStressTracksParam('?tracks=50000')).toBe(50_000);
    expect(parseStressTracksParam('?tracks=9999999')).toBe(100_000);

    const stressBridge = new MockBridge({ stressTracks: 50_000 });
    const res = await stressBridge.init({
      onPlaybackChange: () => {},
      onPlaylistsChange: () => {},
      onActivePlaylistTracksChange: () => {},
    });
    expect(res.activePlaylistId).toBe(3);
    expect(res.tracks).toHaveLength(50_000);
    expect(res.tracks[0]!.playlistIndex).toBe(0);
    expect(res.tracks[49_999]!.playlistIndex).toBe(49_999);
    stressBridge.dispose();
  });
});

describe('Playback Order Symmetric-Hub Ring & order-control state machine', () => {
  it('covers all 7 foobar2000 orders with unique visual signatures and symmetric hub adjacency', () => {
    expect(PLAYBACK_ORDER_RING).toHaveLength(7);
    expect(stepPlaybackOrder('default', 1)).toBe('repeat-playlist');
    expect(stepPlaybackOrder('default', -1)).toBe('shuffle-tracks');
    expect(stepPlaybackOrder('repeat-playlist', 1)).toBe('repeat-track');
    expect(stepPlaybackOrder('shuffle-tracks', -1)).toBe('shuffle-albums');
    expect(stepPlaybackOrder('shuffle-albums', -1)).toBe('shuffle-folders');

    const sigs = new Set<string>();
    for (const order of PLAYBACK_ORDER_RING) {
      expect(stepPlaybackOrder(stepPlaybackOrder(order, 1), -1)).toBe(order);
      expect(stepPlaybackOrder(stepPlaybackOrder(order, -1), 1)).toBe(order);
      expect(fb2kIndexToOrder(ORDER_TO_FB2K_INDEX[order])).toBe(order);
      sigs.add(getPlaybackOrderVisualSignature(order));
    }
    expect(sigs.size).toBe(7);
  });

  it('maps every fanout quick-select key unambiguously across all 7 modes and preserves icon badges', () => {
    const seenKeys = new Map<string, string>();
    for (const order of PLAYBACK_ORDER_RING) {
      const meta = PLAYBACK_ORDER_META[order];
      expect(meta.fanoutKey.length).toBe(1);
      expect(meta.fanoutKeys).toContain(meta.fanoutKey.toLowerCase());
      if (meta.badge !== null) {
        expect(meta.fanoutKey).toBe(meta.badge);
      }
      expect(matchFanoutOrderKey(meta.fanoutKey)).toBe(order);
      expect(matchFanoutOrderKey(meta.fanoutKey.toLowerCase())).toBe(order);
      for (const k of meta.fanoutKeys) {
        expect(seenKeys.has(k), `Duplicate fanout key '${k}'`).toBe(false);
        seenKeys.set(k, order);
        expect(matchFanoutOrderKey(k)).toBe(order);
        expect(matchFanoutOrderKey(k.toUpperCase())).toBe(order);
      }
    }
    // Concrete user-expected keys & aliases
    expect(matchFanoutOrderKey('p')).toBe('repeat-playlist');
    expect(matchFanoutOrderKey('1')).toBe('repeat-track');
    expect(matchFanoutOrderKey('t')).toBe('shuffle-tracks');
    expect(matchFanoutOrderKey('a')).toBe('shuffle-albums');
    expect(matchFanoutOrderKey('A')).toBe('shuffle-albums');
    expect(matchFanoutOrderKey('f')).toBe('shuffle-folders');
    expect(matchFanoutOrderKey('F')).toBe('shuffle-folders');
    expect(matchFanoutOrderKey('?')).toBe('random');
    expect(matchFanoutOrderKey('r')).toBe('random');
    expect(matchFanoutOrderKey('d')).toBe('default');
    expect(matchFanoutOrderKey('0')).toBe('default');
    // Non-matching & multi-char keys return null
    expect(matchFanoutOrderKey('')).toBeNull();
    expect(matchFanoutOrderKey('Escape')).toBeNull();
    expect(matchFanoutOrderKey('F4')).toBeNull();
    expect(matchFanoutOrderKey('x')).toBeNull();
  });

  it('prevents double-fire, premature fanout close, orphan timers, and stuck held states', () => {
    let t = reduceOrderControl(INITIAL_ORDER_CONTROL_STATE, { type: 'pointer-down-left-trigger' });
    expect(t.state.uiState).toBe('arming');
    expect(t.state.timerArmed).toBe(true);
    t = reduceOrderControl(t.state, { type: 'pointer-up', target: 'trigger' });
    expect(t.effect).toEqual({ type: 'cycle', delta: 1 });
    expect(t.state.hudVisible).toBe(true);
    expect(t.state.suppressNextClick).toBe(true);
    t = reduceOrderControl(t.state, { type: 'synthetic-click-trigger' });
    expect(t.effect).toEqual({ type: 'none' });
    expect(t.state.suppressNextClick).toBe(false);

    t = reduceOrderControl(INITIAL_ORDER_CONTROL_STATE, { type: 'pointer-down-left-trigger' });
    t = reduceOrderControl(t.state, { type: 'long-press-fire' });
    expect(t.state.uiState).toBe('fanout-held');
    expect(t.state.hudVisible).toBe(false);
    t = reduceOrderControl(t.state, { type: 'pointer-up', target: 'trigger' });
    expect(t.state.uiState).toBe('fanout-open');
    expect(t.effect).toEqual({ type: 'none' });
    t = reduceOrderControl(t.state, { type: 'synthetic-click-trigger' });
    expect(t.state.uiState).toBe('fanout-open');
    expect(t.effect).toEqual({ type: 'none' });

    t = reduceOrderControl(t.state, { type: 'click-option', order: 'shuffle-folders' });
    expect(t.state.uiState).toBe('idle');
    expect(t.effect).toEqual({ type: 'set-order', order: 'shuffle-folders' });

    t = reduceOrderControl(INITIAL_ORDER_CONTROL_STATE, { type: 'pointer-down-left-trigger' });
    t = reduceOrderControl(t.state, { type: 'long-press-fire' });
    t = reduceOrderControl(t.state, { type: 'pointer-move', target: 'option', option: 'random' });
    expect(t.state.hoveredOption).toBe('random');
    t = reduceOrderControl(t.state, { type: 'pointer-up', target: 'option', option: 'random' });
    expect(t.state.uiState).toBe('idle');
    expect(t.effect).toEqual({ type: 'set-order', order: 'random' });

    t = reduceOrderControl(INITIAL_ORDER_CONTROL_STATE, { type: 'right-click-trigger' });
    expect(t.effect).toEqual({ type: 'cycle', delta: -1 });
    expect(t.state.hudVisible).toBe(true);

    t = reduceOrderControl(INITIAL_ORDER_CONTROL_STATE, { type: 'pointer-down-left-trigger' });
    t = reduceOrderControl(t.state, { type: 'right-click-trigger' });
    expect(t.state.uiState).toBe('idle');
    expect(t.state.timerArmed).toBe(false);
    expect(t.effect).toEqual({ type: 'none' });

    t = reduceOrderControl(INITIAL_ORDER_CONTROL_STATE, { type: 'pointer-down-left-trigger' });
    t = reduceOrderControl(t.state, { type: 'long-press-fire' });
    t = reduceOrderControl(t.state, { type: 'pointer-cancel-or-blur' });
    expect(t.state.uiState).toBe('idle');
    expect(t.state.pointerDown).toBe(false);
    expect(t.state.timerArmed).toBe(false);

    expect(
      resolveEscapeAction({
        dragActive: false,
        settingsOpen: false,
        shortcutsOpen: false,
        orderFanoutOpen: true,
        sidebarMenuOpen: false,
        searchInputFocused: true,
        hasSearchQuery: true,
        lyricsOpen: true,
        hasSelection: true,
      }),
    ).toBe('close-order-fanout');
  });
});
