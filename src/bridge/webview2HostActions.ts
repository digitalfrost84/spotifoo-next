import fb from 'foo-webview-sdk';
import type { Track as SdkTrack } from 'foo-webview-sdk';
import { getActiveTranslator } from '../domain/i18n';
import { splitSortByClause, suggestPlaylistNameFromQuery } from '../domain/libraryQuery';
import { parseLyrics } from '../domain/lyrics';
import { parseClipboardPaths } from '../domain/playlistOps';
import type {
  ActionResult,
  DropResult,
  HostUiInfo,
  LibraryQueryResult,
  SpectrumFrame,
  Track,
  UiModuleInfo,
} from '../domain/types';
import type { OnlineLyricsProvider, OnlineLyricsQuery } from './onlineLyricsProvider';
import { invokeSdkRaw, mapSdkTrack } from './sdkTrackMapper';

export async function hostShowTrackProperties(
  playlistId: number,
  trackIndices: number[],
): Promise<ActionResult> {
  const tr = getActiveTranslator();
  const clean = Array.from(
    new Set(trackIndices.filter((i) => Number.isInteger(i) && i >= 0)),
  ).sort((a, b) => a - b);
  if (clean.length === 0) {
    return { ok: false, message: tr.t('bridge.noTracksSelected') };
  }
  try {
    await fb.playlist.setSelection(playlistId, clean, true);
    const res = await fb.discovery.executeContextMenuByPath({
      path: 'Properties',
      target: 'playlistSelection',
    });
    if (res.success) {
      return { ok: true, message: '' };
    }
    const fallback = await fb.menu.runContextCommand('Properties');
    if (fallback.success) {
      return { ok: true, message: '' };
    }
    return { ok: false, message: tr.t('bridge.propertiesFailed') };
  } catch {
    return { ok: false, message: tr.t('bridge.propertiesFailed') };
  }
}

export async function hostOpenFilesDialog(
  playlistId: number,
  onMutated: () => Promise<void>,
): Promise<ActionResult> {
  const tr = getActiveTranslator();
  try {
    const res = await fb.dialog.openFile({
      title: tr.t('bridge.openFilesTitle'),
      multiple: true,
      filters: [
        {
          name: tr.t('bridge.openFilesFilterAudio'),
          extensions: [
            'flac',
            'mp3',
            'm4a',
            'opus',
            'ogg',
            'wav',
            'wv',
            'ape',
            'aac',
            'alac',
            'aiff',
            'cue',
            'm3u',
            'm3u8',
            'pls',
          ],
        },
        { name: tr.t('bridge.openFilesFilterAll'), extensions: ['*'] },
      ],
    });
    if (!res.success || res.canceled || res.filePaths.length === 0) {
      return { ok: true, count: 0, message: '' };
    }
    const addRes = await fb.playlist.add(playlistId, res.filePaths);
    if (!addRes.success) {
      return {
        ok: false,
        count: 0,
        message: tr.t('bridge.addFailed', { error: addRes.error || addRes.code }),
      };
    }
    await onMutated();
    const n = res.filePaths.length;
    return {
      ok: true,
      count: n,
      message: tr.plural(n, 'bridge.openFilesAddedOne', 'bridge.openFilesAddedOther'),
    };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      message: tr.t('bridge.addFailed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

export async function hostOpenFolderDialog(
  playlistId: number,
  onMutated: () => Promise<void>,
): Promise<ActionResult> {
  const tr = getActiveTranslator();
  try {
    const res = await fb.dialog.openFolder({
      title: tr.t('bridge.openFolderTitle'),
    });
    if (!res.success || res.canceled || !res.folderPath) {
      return { ok: true, count: 0, message: '' };
    }
    const addRes = await fb.playlist.add(playlistId, [res.folderPath]);
    if (!addRes.success) {
      return {
        ok: false,
        count: 0,
        message: tr.t('bridge.openFolderFailed', { error: addRes.error || addRes.code }),
      };
    }
    await onMutated();
    return { ok: true, count: 1, message: tr.t('bridge.openFolderAdded') };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      message: tr.t('bridge.openFolderFailed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

export async function hostShowPreferences(): Promise<void> {
  try {
    await fb.misc.showPreferences();
  } catch {
    // Ignore if host preferences dialog is unavailable
  }
}

export async function hostShowMainMenu(screenX?: number, screenY?: number): Promise<void> {
  try {
    if (
      typeof screenX === 'number' &&
      typeof screenY === 'number' &&
      Number.isFinite(screenX) &&
      Number.isFinite(screenY)
    ) {
      await fb.ui.showContextMenu(Math.round(screenX), Math.round(screenY));
    } else {
      await fb.ui.showContextMenu();
    }
  } catch {
    // Ignore if unavailable
  }
}

export async function hostShowNativeLibrarySearch(query?: string): Promise<void> {
  try {
    await fb.misc.showLibrarySearch(query?.trim() || undefined);
  } catch {
    // Ignore if unavailable
  }
}

export async function hostQueryLibrary(
  query: string,
  opts: { sort?: string; limit?: number } = {},
): Promise<LibraryQueryResult> {
  const tr = getActiveTranslator();
  const parsed = splitSortByClause(query);
  const effectiveFilter = parsed.filterQuery;
  if (!effectiveFilter) {
    return { ok: true, tracks: [], total: 0 };
  }
  const effectiveSort = (opts.sort?.trim() || parsed.inlineSort || '').trim();
  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit ?? 150)));
  try {
    const res = await fb.library.query(effectiveFilter, effectiveSort || undefined, limit);
    if (!res.success) {
      const msg =
        res.code === 'LIBRARY_DISABLED'
          ? tr.t('bridge.libraryDisabled')
          : res.error || res.code || tr.t('bridge.queryFailed');
      return { ok: false, tracks: [], total: 0, error: msg };
    }
    const rawTracks = 'tracks' in res && Array.isArray(res.tracks) ? res.tracks : [];
    const tracks = rawTracks.map((t, i) => mapSdkTrack(t as Partial<SdkTrack>, i));
    const total = 'total' in res && typeof res.total === 'number' ? res.total : tracks.length;
    return { ok: true, tracks, total };
  } catch (err) {
    return {
      ok: false,
      tracks: [],
      total: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function hostCreateAutoplaylist(
  name: string,
  query: string,
  sort: string | undefined,
  keepSorted: boolean,
  onCreated: () => Promise<void>,
): Promise<ActionResult> {
  const tr = getActiveTranslator();
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { ok: false, message: tr.t('bridge.queryEmpty') };
  }
  const label = (name.trim() || suggestPlaylistNameFromQuery(cleanQuery)).slice(0, 120);
  const cleanSort = sort?.trim() || '';
  try {
    const res = await fb.playlist.createAutoplaylist(
      label,
      cleanQuery,
      cleanSort || undefined,
      keepSorted,
    );
    if (!res.success) {
      return {
        ok: false,
        message: tr.t('bridge.autoplaylistFailed', {
          error: res.error || res.code || tr.t('bridge.unknownError'),
        }),
      };
    }
    const createdIdx =
      'index' in res && typeof res.index === 'number' && res.index >= 0 ? res.index : null;
    if (createdIdx !== null) {
      await fb.playlist.setActive(createdIdx);
    }
    await onCreated();
    return { ok: true, message: tr.t('bridge.autoplaylistCreated', { name: label }) };
  } catch (err) {
    return {
      ok: false,
      message: tr.t('bridge.autoplaylistFailed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

export async function hostCreatePlaylistFromLibraryQuery(
  name: string,
  query: string,
  sort: string | undefined,
  onCreated: () => Promise<void>,
): Promise<ActionResult> {
  const tr = getActiveTranslator();
  const parsed = splitSortByClause(query);
  if (!parsed.filterQuery) {
    return { ok: false, message: tr.t('bridge.queryEmpty') };
  }
  const label = (name.trim() || suggestPlaylistNameFromQuery(query)).slice(0, 120);
  const effectiveSort = (sort?.trim() || parsed.inlineSort || '').trim();
  try {
    // Fast zero-copy path on foo_ui_webview2 >= 2.3.0
    const listRes = await invokeSdkRaw<{
      success?: boolean;
      listId?: string;
      total?: number;
      error?: string;
      code?: string;
    }>('library.createList', {
      query: parsed.filterQuery,
      ...(effectiveSort ? { sort: effectiveSort } : {}),
    });

    const createRes = await fb.playlist.create(label);
    if (!createRes.success || !('index' in createRes) || typeof createRes.index !== 'number') {
      if (listRes?.success && listRes.listId) {
        void invokeSdkRaw('library.releaseList', { listId: listRes.listId });
      }
      return {
        ok: false,
        message: tr.t('bridge.playlistCreateFailed', { error: tr.t('bridge.unknownError') }),
      };
    }
    const targetIdx = createRes.index;

    let added = 0;
    if (listRes?.success && listRes.listId) {
      try {
        const addRes = await invokeSdkRaw<{ success?: boolean; added?: number }>(
          'library.addListToPlaylist',
          { listId: listRes.listId, playlist: targetIdx },
        );
        if (addRes?.success && typeof addRes.added === 'number') {
          added = addRes.added;
        }
      } finally {
        void invokeSdkRaw('library.releaseList', { listId: listRes.listId });
      }
    } else {
      const qRes = await fb.library.query(parsed.filterQuery, effectiveSort || undefined, 50_000);
      if (qRes.success && 'tracks' in qRes && Array.isArray(qRes.tracks)) {
        const handles = qRes.tracks
          .map((t) => t.handle || t.absolutePath || t.path)
          .filter((p): p is string => typeof p === 'string' && p.length > 0);
        if (handles.length > 0) {
          const addRes = await fb.library.addToPlaylist(handles, targetIdx);
          if (addRes.success && 'added' in addRes && typeof addRes.added === 'number') {
            added = addRes.added;
          }
        }
      }
    }

    await fb.playlist.setActive(targetIdx);
    await onCreated();
    return {
      ok: true,
      count: added,
      message: tr.t('bridge.staticPlaylistCreated', {
        name: label,
        count: tr.formatNumber(added),
      }),
    };
  } catch (err) {
    return {
      ok: false,
      message: tr.t('bridge.playlistCreateFailed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

export async function hostGetUiInfo(): Promise<HostUiInfo> {
  const info: HostUiInfo = {
    activeTemplate: '',
    loadedTemplate: '',
    templatesDirectory: '',
    templates: [],
    uiModules: [],
  };

  const [sourceRes, templatesRes, modulesRes] = await Promise.all([
    fb.webview.getSource().catch(() => null),
    invokeSdkRaw<{
      success?: boolean;
      templates?: unknown;
      activeTemplateName?: unknown;
    }>('webview.getTemplates'),
    invokeSdkRaw<{
      success?: boolean;
      modules?: unknown;
    }>('ui.getModules'),
  ]);

  if (sourceRes && sourceRes.success) {
    info.activeTemplate = sourceRes.activeTemplateName || '';
    info.loadedTemplate = sourceRes.templateName || '';
    info.templatesDirectory = sourceRes.templatesDirectory || '';
  }

  if (templatesRes && templatesRes.success) {
    if (Array.isArray(templatesRes.templates)) {
      info.templates = templatesRes.templates.filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      );
    }
    if (typeof templatesRes.activeTemplateName === 'string' && templatesRes.activeTemplateName) {
      info.activeTemplate = templatesRes.activeTemplateName;
    }
  }

  if (modulesRes && modulesRes.success && Array.isArray(modulesRes.modules)) {
    const parsed: UiModuleInfo[] = [];
    for (const raw of modulesRes.modules) {
      if (!raw || typeof raw !== 'object') continue;
      const m = raw as Record<string, unknown>;
      if (typeof m.guid === 'string' && typeof m.name === 'string' && m.guid && m.name) {
        parsed.push({
          guid: m.guid,
          name: m.name,
          current: m.current === true,
        });
      }
    }
    info.uiModules = parsed;
  }

  return info;
}

export async function hostSetWebViewTemplate(name: string): Promise<ActionResult> {
  const tr = getActiveTranslator();
  const clean = name.trim();
  if (!clean) {
    return { ok: false, message: tr.t('bridge.noTemplateSelected') };
  }
  const res = await invokeSdkRaw<{
    success?: boolean;
    error?: string;
    code?: string;
  }>('webview.setTemplate', { name: clean });

  if (!res) {
    return {
      ok: false,
      message: tr.t('bridge.templateRequiresV23'),
    };
  }
  if (!res.success) {
    return {
      ok: false,
      message: tr.t('bridge.templateSwitchFailed', {
        error: res.error || res.code || tr.t('bridge.unknownError'),
      }),
    };
  }
  return { ok: true, message: tr.t('bridge.templateSwitched', { name: clean }) };
}

export async function hostSetUiModule(guid: string): Promise<ActionResult> {
  const tr = getActiveTranslator();
  const clean = guid.trim();
  if (!clean) {
    return { ok: false, message: tr.t('bridge.noUiModuleSelected') };
  }
  const res = await invokeSdkRaw<{
    success?: boolean;
    restarting?: boolean;
    error?: string;
    code?: string;
  }>('ui.setModule', { guid: clean });

  if (!res) {
    return {
      ok: false,
      message: tr.t('bridge.uiModuleRequiresV23'),
    };
  }
  if (!res.success) {
    return {
      ok: false,
      message: tr.t('bridge.uiModuleSwitchFailed', {
        error: res.error || res.code || tr.t('bridge.unknownError'),
      }),
    };
  }
  if (res.restarting === false) {
    return { ok: true, message: tr.t('bridge.uiModuleAlreadyActive') };
  }
  return { ok: true, message: tr.t('bridge.uiModuleSwitched') };
}

export async function hostOpenTemplatesFolder(path?: string): Promise<ActionResult> {
  const tr = getActiveTranslator();
  let target = path?.trim() || '';
  if (!target) {
    try {
      const src = await fb.webview.getSource();
      if (src.success && src.templatesDirectory) {
        target = src.templatesDirectory;
      }
    } catch {
      // Fallback below
    }
  }
  if (!target) {
    return { ok: false, message: tr.t('bridge.templatesFolderUnknown') };
  }
  try {
    const res = await fb.shell.showInExplorer(target);
    if (!res.success) {
      return {
        ok: false,
        message: tr.t('bridge.openFolderFailed', { error: res.error || res.code }),
      };
    }
    return { ok: true, message: tr.t('bridge.templatesFolderOpened') };
  } catch {
    return { ok: false, message: tr.t('bridge.templatesFolderFailed') };
  }
}

export async function hostCopyTracksToClipboard(tracks: readonly Track[]): Promise<ActionResult> {
  const tr = getActiveTranslator();
  if (tracks.length === 0) return { ok: false, count: 0, message: '' };
  const uniquePaths = Array.from(
    new Set(tracks.map((t) => t.path.replace(/\|subsong:\d+$/i, '')).filter(Boolean)),
  );
  try {
    if (uniquePaths.length > 0) {
      const res = await fb.clipboard.writeFiles(uniquePaths);
      if (res.success) {
        const n = tracks.length;
        return {
          ok: true,
          count: n,
          message: tr.plural(n, 'bridge.copiedOne', 'bridge.copiedOther'),
        };
      }
    }
    const text = tracks.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title)).join('\r\n');
    const res = await fb.clipboard.write(text);
    if (res.success) {
      return {
        ok: true,
        count: tracks.length,
        message: tr.t('bridge.copiedText', { count: tr.formatNumber(tracks.length) }),
      };
    }
    return { ok: false, count: 0, message: tr.t('bridge.copyFailed') };
  } catch {
    return { ok: false, count: 0, message: tr.t('bridge.copyFailed') };
  }
}

export async function hostPasteFromClipboard(
  playlistId: number,
  onMutated: () => Promise<void>,
): Promise<ActionResult> {
  const tr = getActiveTranslator();
  try {
    const res = await fb.clipboard.read();
    if (!res.success) return { ok: false, count: 0, message: '' };
    const paths =
      res.hasFiles && Array.isArray(res.files) && res.files.length > 0
        ? res.files
        : res.hasText
          ? parseClipboardPaths(res.text)
          : [];
    if (paths.length === 0) {
      return { ok: false, count: 0, message: tr.t('bridge.pasteEmpty') };
    }
    const addRes = await fb.playlist.add(playlistId, paths);
    if (!addRes.success) {
      return {
        ok: false,
        count: 0,
        message: tr.t('bridge.pasteFailed', { error: addRes.error || addRes.code }),
      };
    }
    await onMutated();
    const n = paths.length;
    return {
      ok: true,
      count: n,
      message: tr.plural(n, 'bridge.pastedItemOne', 'bridge.pastedItemOther'),
    };
  } catch {
    return {
      ok: false,
      count: 0,
      message: tr.t('bridge.pasteFailed', { error: tr.t('bridge.unknownError') }),
    };
  }
}

export function hostHasDragFiles(dataTransfer: DataTransfer | null): boolean {
  try {
    if (fb.dnd.hasFiles()) return true;
  } catch {
    // Fall back to HTML5 types inspection
  }
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes('Files');
}

export async function hostHandleExternalDrop(
  playlistId: number,
  targetName: string,
  tryClaimSessionId: (id: string) => boolean,
  onMutated: () => Promise<void>,
): Promise<DropResult> {
  const tr = getActiveTranslator();
  try {
    const res = await fb.dnd.getPathsAsync();
    if (!res.success) {
      return {
        ok: false,
        addedCount: 0,
        targetPlaylistId: playlistId,
        message: tr.t('bridge.dropFailed', { error: res.error || res.code }),
      };
    }

    // Atomically check-and-claim sessionId before any further await to prevent TOCTOU double-adds.
    if (res.sessionId && !tryClaimSessionId(res.sessionId)) {
      return { ok: true, addedCount: 0, targetPlaylistId: playlistId, message: '' };
    }

    // Resolve Windows .lnk shortcuts to playable targets (foo_ui_webview2 dnd contract)
    const playablePaths = res.paths
      .map((p, i) => res.resolvedPaths[i] ?? p)
      .filter((p): p is string => typeof p === 'string' && p.length > 0);

    if (playablePaths.length === 0) {
      // Diagnose why no paths arrived (e.g. DUI/CUI panel hosting without path side-channel)
      let hint = tr.t('bridge.dropNoPlayable');
      try {
        const caps = await fb.dnd.getCapabilities();
        if (caps.success && !caps.paths) {
          hint =
            caps.hosting === 'standard'
              ? tr.t('bridge.dropStandaloneRequired')
              : tr.t('bridge.dropPathsUnavailable', {
                  reason: caps.pathsUnavailableReason ?? tr.t('bridge.unknownError'),
                });
        }
      } catch {
        // Keep default hint
      }
      return { ok: false, addedCount: 0, targetPlaylistId: playlistId, message: hint };
    }

    const addRes = await fb.playlist.add(playlistId, playablePaths);
    if (!addRes.success) {
      return {
        ok: false,
        addedCount: 0,
        targetPlaylistId: playlistId,
        message: tr.t('bridge.addFailed', { error: addRes.error || addRes.code }),
      };
    }

    await onMutated();

    return {
      ok: true,
      addedCount: playablePaths.length,
      targetPlaylistId: playlistId,
      message: tr.plural(
        playablePaths.length,
        'bridge.dropAddedItemOne',
        'bridge.dropAddedItemOther',
        { name: targetName },
      ),
    };
  } catch (err) {
    return {
      ok: false,
      addedCount: 0,
      targetPlaylistId: playlistId,
      message: tr.t('bridge.dropFailed', {
        error: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

/**
 * Normalizes a track path or handle for lyrics identity comparisons while preserving
 * any `|subsong:N` suffix (each subsong in a CUE / multi-track container has distinct lyrics).
 */
export function normalizeLyricsTrackKey(trackSpec: string): string {
  const trimmed = trackSpec.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\//g, '\\').toLowerCase();
}

export function resolveTrackLyricsHandle(
  track: Pick<Track, 'id' | 'path' | 'subsong'>,
): string {
  const id = typeof track.id === 'string' ? track.id.trim() : '';
  const path = typeof track.path === 'string' ? track.path.trim() : '';
  const sub =
    typeof track.subsong === 'number' && Number.isInteger(track.subsong) && track.subsong > 0
      ? track.subsong
      : 0;
  if (id) {
    if (sub > 0 && id === path && !/\|subsong:\d+$/i.test(id)) {
      return `${id}|subsong:${sub}`;
    }
    return id;
  }
  if (sub > 0 && path && !/\|subsong:\d+$/i.test(path)) {
    return `${path}|subsong:${sub}`;
  }
  return path;
}

export async function hostGetLyrics(
  trackPath: string | undefined,
  meta: OnlineLyricsQuery | undefined,
  currentTrack: Track | null,
  onlineLyricsProvider: OnlineLyricsProvider,
  isOnlineEnabled: () => boolean,
  isDisposed: () => boolean,
  signal?: AbortSignal,
): Promise<string | null> {
  const trimmedSpec = trackPath?.trim() || undefined;
  let localLyrics: string | null = null;
  try {
    const res = await fb.lyrics.get(trimmedSpec);
    if (res.success && 'lyrics' in res && typeof res.lyrics === 'string' && res.lyrics.trim()) {
      localLyrics = res.lyrics;
    }
  } catch {
    localLyrics = null;
  }

  // Local synced LRC always wins with zero network requests
  if (localLyrics && parseLyrics(localLyrics).synced) {
    return localLyrics;
  }

  const onlineAllowed = meta?.allowOnline !== false && isOnlineEnabled();
  if (!onlineAllowed || isDisposed()) {
    return localLyrics;
  }

  const matchesCurrentTrack =
    currentTrack !== null &&
    (!trimmedSpec ||
      normalizeLyricsTrackKey(resolveTrackLyricsHandle(currentTrack)) ===
        normalizeLyricsTrackKey(trimmedSpec) ||
      ((currentTrack.subsong ?? 0) <= 0 &&
        normalizeLyricsTrackKey(currentTrack.path) === normalizeLyricsTrackKey(trimmedSpec)));

  const query: OnlineLyricsQuery | null =
    meta ??
    (matchesCurrentTrack && currentTrack
      ? {
          artist: currentTrack.artist || currentTrack.albumArtist,
          title: currentTrack.title,
          album: currentTrack.album,
          durationSec: currentTrack.duration,
        }
      : null);

  if (!query || !query.artist || !query.title) {
    return localLyrics;
  }

  if (signal?.aborted) {
    return localLyrics;
  }

  const online = await onlineLyricsProvider.resolve(query, signal);
  if (signal?.aborted || isDisposed() || !isOnlineEnabled()) {
    return localLyrics;
  }
  if (online.kind === 'synced') {
    return online.lrc;
  }
  if (online.kind === 'plain' && !localLyrics) {
    return online.text;
  }
  return localLyrics;
}

export function hostSubscribeSpectrum(
  onFrame: (frame: SpectrumFrame) => void,
  bands = 32,
  fps = 30,
): () => void {
  const unsub = fb.audio.subscribeSpectrum(
    (payload) => {
      const src = payload.spectrum;
      if (!Array.isArray(src) || src.length === 0) return;
      const arr = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) {
        const v = src[i] ?? 0;
        arr[i] = Math.max(0, Math.min(1, v));
      }
      onFrame({ bands: arr });
    },
    { output: 'bands', bands, fps, scale: 'weighted' },
  );
  return () => {
    try {
      unsub();
    } catch {
      // Ignore
    }
  };
}
