import { describe, expect, it } from 'vitest';
import {
  findActiveLyricIndex,
  parseLyrics,
  resolveEffectiveLyricTimeSec,
} from '../src/domain/lyrics';
import {
  LYRICS_SYNC_STORAGE_KEY_V1,
  MAX_MANUAL_LYRICS_OFFSET_SEC,
  MAX_PERSISTED_LYRICS_SYNCS,
  applyLyricsSyncOffset,
  canRedoLyricsSync,
  canUndoLyricsSync,
  computeLyricSyncOffset,
  computeLyricsContentHash,
  createLyricsSyncHistory,
  formatSignedSyncOffset,
  loadPersistedLyricsSyncs,
  lookupPersistedLyricsSyncOffset,
  normalizeLyricsSyncTrackKey,
  peekUndoLyricsSyncOffset,
  persistLyricsSyncOffset,
  quantizeLyricOffset,
  redoLyricsSync,
  resetLyricsSyncOffset,
  undoLyricsSync,
} from '../src/domain/lyricsSync';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('Manual synced-lyrics offset math & active-line lookup', () => {
  const sampleLrc = [
    '[00:00.00] Intro line at zero',
    '[00:12.00] First verse',
    '[00:24.00] But I like to keep some things to myself',
    '[00:36.50] Chorus start',
  ].join('\n');
  const parsed = parseLyrics(sampleLrc);

  it('aligns live-version delay (+19.0 s) accurately without premature t=0 activation', () => {
    const offset = computeLyricSyncOffset(43.0, 24.0);
    expect(offset).toBe(19);
    expect(formatSignedSyncOffset(offset)).toBe('+19.0 s');

    // Before the +19 s delayed t=0 line starts, NO line may activate prematurely
    expect(findActiveLyricIndex(parsed.lines, 0, 0, offset)).toBe(-1);
    expect(findActiveLyricIndex(parsed.lines, 18.9, 0, offset)).toBe(-1);

    // At 19.0 s, line 0 activates cleanly
    expect(findActiveLyricIndex(parsed.lines, 19.0, 0, offset)).toBe(0);
    // At 43.0 s, line 2 ("But I like to keep some things to myself") activates cleanly
    expect(findActiveLyricIndex(parsed.lines, 43.0, 0, offset)).toBe(2);
    // Effective seek target matches shifted timestamp and clamps to track duration
    expect(resolveEffectiveLyricTimeSec(24.0, offset, 284)).toBe(43.0);
    expect(resolveEffectiveLyricTimeSec(280.0, offset, 284)).toBe(284);
  });

  it('supports negative offsets (earlier intro) and clamps seek targets safely to 0', () => {
    const offset = computeLyricSyncOffset(10.0, 24.0);
    expect(offset).toBe(-14);
    expect(formatSignedSyncOffset(offset)).toBe('\u221214.0 s');

    // At 0:00 with -14 s offset, raw time <= 14.0 s means line 1 (0:12) is active
    expect(findActiveLyricIndex(parsed.lines, 0.0, 0, offset)).toBe(1);
    // At 0:10, line 2 (0:24) is active
    expect(findActiveLyricIndex(parsed.lines, 10.0, 0, offset)).toBe(2);
    // Seeking an earlier line clamps cleanly to 0
    expect(resolveEffectiveLyricTimeSec(12.0, offset, 240)).toBe(0);
    expect(resolveEffectiveLyricTimeSec(24.0, offset, 240)).toBe(10.0);
  });

  it('quantizes to 0.1 s, clamps extreme offsets, and normalizes -0 to 0', () => {
    expect(quantizeLyricOffset(-0.04)).toBe(0);
    expect(Object.is(quantizeLyricOffset(-0.04), -0)).toBe(false);
    expect(quantizeLyricOffset(19.26)).toBe(19.3);
    expect(quantizeLyricOffset(-99999)).toBe(-MAX_MANUAL_LYRICS_OFFSET_SEC);
    expect(quantizeLyricOffset(99999)).toBe(MAX_MANUAL_LYRICS_OFFSET_SEC);
    expect(quantizeLyricOffset(Number.NaN)).toBe(0);
    expect(formatSignedSyncOffset(0)).toBe('0.0 s');
  });
});

describe('Lyrics sync Undo/Redo history', () => {
  it('supports multi-step undo/redo and makes Reset itself undoable', () => {
    let h = createLyricsSyncHistory(0);
    expect(canUndoLyricsSync(h)).toBe(false);
    expect(canRedoLyricsSync(h)).toBe(false);

    // Sync to +19.0 s
    const s1 = applyLyricsSyncOffset(h, 19.0);
    expect(s1.changed).toBe(true);
    h = s1.history;
    expect(h.current).toBe(19);
    expect(peekUndoLyricsSyncOffset(h)).toBe(0);

    // Idempotent no-op when syncing to same offset
    const noop = applyLyricsSyncOffset(h, 19.02);
    expect(noop.changed).toBe(false);
    expect(noop.history).toBe(h);

    // Re-sync to +21.5 s
    const s2 = applyLyricsSyncOffset(h, 21.5);
    h = s2.history;
    expect(h.current).toBe(21.5);
    expect(peekUndoLyricsSyncOffset(h)).toBe(19);

    // Reset -> 0, still undoable!
    const r = resetLyricsSyncOffset(h);
    expect(r.changed).toBe(true);
    h = r.history;
    expect(h.current).toBe(0);
    expect(canUndoLyricsSync(h)).toBe(true);
    expect(peekUndoLyricsSyncOffset(h)).toBe(21.5);

    // Undo reset -> +21.5 s
    const u1 = undoLyricsSync(h);
    expect(u1.changed).toBe(true);
    h = u1.history;
    expect(h.current).toBe(21.5);
    expect(canRedoLyricsSync(h)).toBe(true);

    // Undo again -> +19.0 s
    const u2 = undoLyricsSync(h);
    h = u2.history;
    expect(h.current).toBe(19);

    // Redo -> +21.5 s
    const rd = redoLyricsSync(h);
    expect(rd.changed).toBe(true);
    h = rd.history;
    expect(h.current).toBe(21.5);

    // New sync clears redo stack
    const s3 = applyLyricsSyncOffset(h, -3.5);
    h = s3.history;
    expect(h.current).toBe(-3.5);
    expect(canRedoLyricsSync(h)).toBe(false);
  });
});

describe('Lyrics sync per-track localStorage persistence & LRC hash invalidation', () => {
  it('persists per canonical track key, survives reload, prunes on reset, and expires on LRC hash change', () => {
    const storage = createMemoryStorage();
    const lrcV1 = '[00:24.00] But I like to keep some things to myself';
    const lrcV2 = '[00:43.00] But I like to keep some things to myself';
    const hash1 = computeLyricsContentHash(lrcV1);
    const hash2 = computeLyricsContentHash(lrcV2);
    expect(hash1).not.toBe(hash2);
    expect(hash1).toMatch(/^[0-9a-f]{16}$/);
    // Line ending normalization keeps hash stable across CRLF/LF
    expect(computeLyricsContentHash(`${lrcV1}\r\n`)).toBe(hash1);

    // Save with Windows path + subsong
    expect(
      persistLyricsSyncOffset(storage, 'D:\\Music\\Live\\Shake It Out.flac|subsong:1', hash1, 19.0),
    ).toBe(true);

    // Lookup matches across slash/case normalization
    expect(
      lookupPersistedLyricsSyncOffset(storage, 'd:/music/live/shake it out.flac|subsong:1', hash1),
    ).toBe(19);

    // Distinct subsong stays isolated
    expect(
      lookupPersistedLyricsSyncOffset(storage, 'd:/music/live/shake it out.flac|subsong:2', hash1),
    ).toBe(0);

    // Replacing LRC content invalidates stale offset automatically
    expect(
      lookupPersistedLyricsSyncOffset(storage, 'd:/music/live/shake it out.flac|subsong:1', hash2),
    ).toBe(0);

    // Resetting to 0 removes storage key cleanly when no entries remain
    expect(
      persistLyricsSyncOffset(storage, 'D:\\Music\\Live\\Shake It Out.flac|subsong:1', hash1, 0),
    ).toBe(true);
    expect(storage.getItem(LYRICS_SYNC_STORAGE_KEY_V1)).toBeNull();
  });

  it('enforces bounded LRU capacity and rejects corrupt or prototype-polluting storage payloads', () => {
    const storage = createMemoryStorage();
    const hash = computeLyricsContentHash('[00:10.00] Line');

    expect(normalizeLyricsSyncTrackKey('__proto__')).toBeNull();
    expect(normalizeLyricsSyncTrackKey('constructor')).toBeNull();
    expect(normalizeLyricsSyncTrackKey('   ')).toBeNull();

    // Corrupt JSON degrades safely to empty map
    storage.setItem(LYRICS_SYNC_STORAGE_KEY_V1, '{bad json');
    expect(loadPersistedLyricsSyncs(storage).size).toBe(0);

    // Write MAX + 15 entries and verify oldest 15 are evicted
    storage.removeItem(LYRICS_SYNC_STORAGE_KEY_V1);
    for (let i = 0; i < MAX_PERSISTED_LYRICS_SYNCS + 15; i++) {
      persistLyricsSyncOffset(storage, `track:${i}`, hash, 1.5);
    }
    const loaded = loadPersistedLyricsSyncs(storage);
    expect(loaded.size).toBe(MAX_PERSISTED_LYRICS_SYNCS);
    expect(loaded.has('track:0')).toBe(false);
    expect(loaded.has(`track:${MAX_PERSISTED_LYRICS_SYNCS + 14}`)).toBe(true);
  });
});
