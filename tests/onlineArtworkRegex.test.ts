import { describe, expect, it } from 'vitest';
import {
  extractDescriptionArtists,
  stripWikiDisambiguation,
} from '../src/bridge/onlineArtworkProvider';

const ADVERSARIAL_BUDGET_MS = 50;

function timeMs(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

describe('Wikidata label/description parsing', () => {
  it('keeps disambiguation and description extraction behavior', () => {
    expect(stripWikiDisambiguation('Nevermind (Nirvana album)')).toEqual({
      cleanTitle: 'Nevermind',
      disambigArtist: 'Nirvana',
    });
    expect(stripWikiDisambiguation('Heroes (1977 album)')).toEqual({ cleanTitle: 'Heroes', disambigArtist: '' });
    expect(stripWikiDisambiguation('Plain Title')).toEqual({ cleanTitle: 'Plain Title', disambigArtist: '' });
    expect(extractDescriptionArtists('', 'Album der deutschen Rockband Die Ärzte')).toContain('Die Ärzte');
    expect(extractDescriptionArtists('', 'Album der Musikgruppe Kraftwerk')).toContain('Kraftwerk');
    expect(extractDescriptionArtists('1991 studio album by Nirvana', '')).toContain('Nirvana');
  });

  it('matches a disambiguation suffix at the end of an over-long label', () => {
    const longTitle = `${'x'.repeat(30_000)} (Some Artist album)`;
    const res = stripWikiDisambiguation(longTitle);
    expect(res.disambigArtist).toBe('Some Artist');
    expect(res.cleanTitle).toBe('x'.repeat(30_000));
  });

  it('finishes quickly on 25 KB adversarial inputs (no quadratic backtracking)', () => {
    const blanks = `${' '.repeat(25_000)}x`;
    const letters = 'a'.repeat(25_000);
    const openParens = `(${'a '.repeat(12_500)}`;
    for (const input of [blanks, letters, openParens]) {
      expect(timeMs(() => stripWikiDisambiguation(input))).toBeLessThan(ADVERSARIAL_BUDGET_MS);
      expect(timeMs(() => extractDescriptionArtists(input, input))).toBeLessThan(ADVERSARIAL_BUDGET_MS);
    }
  });
});
