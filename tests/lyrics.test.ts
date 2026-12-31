import { describe, expect, it } from 'vitest';
import {
  findActiveLyricIndex,
  MAX_LYRICS_LINES,
  parseLyrics,
} from '../src/domain/lyrics';

describe('parseLyrics', () => {
  it('returns unsynced plain text when no LRC timestamps are present', () => {
    const raw = 'Revvin up the engine\nListen to her howlin roar\n';
    const parsed = parseLyrics(raw);
    expect(parsed.synced).toBe(false);
    expect(parsed.lines).toEqual([]);
    expect(parsed.plainText).toBe('Revvin up the engine\nListen to her howlin roar');
  });

  it('parses standard LRC timestamps with centiseconds, milliseconds, colon-centiseconds, and whole seconds', () => {
    const raw = [
      '[ar:Kenny Loggins]',
      '[ti:Danger Zone]',
      '[00:12] First line',
      '[00:18.50] Second line',
      '[01:02.125] Third line',
      '[01:10:25] Fourth line',
    ].join('\n');

    const parsed = parseLyrics(raw);
    expect(parsed.synced).toBe(true);
    expect(parsed.lines).toEqual([
      { timeSec: 12, text: 'First line' },
      { timeSec: 18.5, text: 'Second line' },
      { timeSec: 62.125, text: 'Third line' },
      { timeSec: 70.25, text: 'Fourth line' },
    ]);
  });

  it('expands multi-timestamp chorus lines and sorts chronologically', () => {
    const raw = [
      '[00:10.00] Verse one',
      '[00:20.00][01:05.50] Chorus line',
      '[00:40.00] Verse two',
    ].join('\n');

    const parsed = parseLyrics(raw);
    expect(parsed.synced).toBe(true);
    expect(parsed.lines).toEqual([
      { timeSec: 10, text: 'Verse one' },
      { timeSec: 20, text: 'Chorus line' },
      { timeSec: 40, text: 'Verse two' },
      { timeSec: 65.5, text: 'Chorus line' },
    ]);
  });

  it('applies [offset:±ms] and clamps shifted timestamps to >= 0', () => {
    const raw = [
      '[offset:500]',
      '[00:00.20] Intro',
      '[00:10.00] Main',
    ].join('\n');

    const parsed = parseLyrics(raw);
    expect(parsed.synced).toBe(true);
    expect(parsed.lines[0]!.timeSec).toBe(0);
    expect(parsed.lines[1]!.timeSec).toBeCloseTo(9.5, 5);
  });

  it('strips inline enhanced-LRC word timestamps while keeping line text clean', () => {
    const raw = '[00:32.00] <00:32.00>A <00:32.45>mother <00:33.10>sings a lullaby';
    const parsed = parseLyrics(raw);
    expect(parsed.synced).toBe(true);
    expect(parsed.lines).toEqual([{ timeSec: 32, text: 'A mother sings a lullaby' }]);
  });

  it('preserves empty timestamped instrumental breaks while staying synced', () => {
    const raw = ['[00:10.00] First', '[00:20.00]', '[00:30.00] After solo'].join('\n');
    const parsed = parseLyrics(raw);
    expect(parsed.synced).toBe(true);
    expect(parsed.lines).toEqual([
      { timeSec: 10, text: 'First' },
      { timeSec: 20, text: '' },
      { timeSec: 30, text: 'After solo' },
    ]);
  });

  it('degrades to unsynced when timestamps have no spoken lines', () => {
    const raw = '[00:10.00]\n[00:20.00]';
    const parsed = parseLyrics(raw);
    expect(parsed.synced).toBe(false);
    expect(parsed.lines).toEqual([]);
  });

  it('bounds pathological large inputs cleanly without hanging', () => {
    const many = Array.from({ length: MAX_LYRICS_LINES + 500 }, (_, i) => {
      const m = Math.floor(i / 60);
      const s = i % 60;
      return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.00] Line ${i}`;
    }).join('\n');

    const parsed = parseLyrics(many);
    expect(parsed.synced).toBe(true);
    expect(parsed.lines.length).toBeLessThanOrEqual(MAX_LYRICS_LINES);
  });
});

describe('findActiveLyricIndex', () => {
  const lines = [
    { timeSec: 10, text: 'Line 1' },
    { timeSec: 20, text: 'Line 2' },
    { timeSec: 20, text: 'Line 2b (same timestamp)' },
    { timeSec: 35.5, text: 'Line 3' },
  ];

  it('returns -1 for empty lines, non-finite position, or position before first line', () => {
    expect(findActiveLyricIndex([], 15)).toBe(-1);
    expect(findActiveLyricIndex(lines, Number.NaN)).toBe(-1);
    expect(findActiveLyricIndex(lines, 0)).toBe(-1);
    expect(findActiveLyricIndex(lines, 9.9)).toBe(-1);
  });

  it('matches active line monotonically across exact boundaries and duplicates', () => {
    expect(findActiveLyricIndex(lines, 9.999)).toBe(-1); // exact boundary, no artificial forward lead
    expect(findActiveLyricIndex(lines, 9.96, 0.05)).toBe(0); // explicit tolerance override still works
    expect(findActiveLyricIndex(lines, 10)).toBe(0);
    expect(findActiveLyricIndex(lines, 19.999)).toBe(0);
    expect(findActiveLyricIndex(lines, 20)).toBe(2); // last line at equal timestamp
    expect(findActiveLyricIndex(lines, 35.5)).toBe(3);
    expect(findActiveLyricIndex(lines, 999)).toBe(3);
  });
});
