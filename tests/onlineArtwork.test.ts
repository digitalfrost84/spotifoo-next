import { describe, expect, it } from 'vitest';
import {
  MIN_ACCEPTABLE_MATCH_SCORE,
  canonicalOnlineAlbumKey,
  normalizeArtistForComparison,
  resolveOnlineAlbumIdentity,
  scoreAlbumMatch,
  stripArtistParentheticals,
  stripDiscSuffix,
  stripEditionNoise,
  stripNonQualifierParentheticals,
} from '../src/domain/albumNormalize';
import {
  ArtworkCachePipeline,
  onlineAlbumAliasStorageKey,
  onlineAlbumStorageKey,
  type ArtworkFetchResult,
} from '../src/bridge/artworkCache';
import type { PersistentArtworkStore, StoredArtworkRecord } from '../src/bridge/artworkIdbStore';
import {
  OnlineArtworkProvider,
  buildSafeItunesArtworkUrl,
} from '../src/bridge/onlineArtworkProvider';

const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const HTML_ERROR_PAGE = new TextEncoder().encode('<html><body>503 Service Unavailable</body></html>');

class MemoryArtworkStore implements PersistentArtworkStore {
  readonly isPersistent = true;
  readonly map = new Map<string, StoredArtworkRecord>();

  async getBatch(keys: readonly string[]): Promise<Map<string, StoredArtworkRecord>> {
    const out = new Map<string, StoredArtworkRecord>();
    for (const k of keys) {
      const rec = this.map.get(k);
      if (rec) out.set(k, rec);
    }
    return out;
  }

  async put(record: StoredArtworkRecord): Promise<void> {
    this.map.set(record.key, record);
  }

  async deleteKeys(keys: readonly string[]): Promise<void> {
    for (const k of keys) this.map.delete(k);
  }

  async deleteByPathKeys(pathKeys: ReadonlySet<string>): Promise<void> {
    for (const [k, rec] of Array.from(this.map.entries())) {
      if (pathKeys.has(rec.pathKey)) this.map.delete(k);
    }
  }

  async deleteBySource(source: 'local' | 'online'): Promise<void> {
    for (const [k, rec] of Array.from(this.map.entries())) {
      if ((rec.source ?? 'local') === source) this.map.delete(k);
    }
  }

  async clear(): Promise<void> {
    this.map.clear();
  }

  async getStats() {
    let totalBytes = 0;
    for (const r of this.map.values()) totalBytes += r.byteSize;
    return {
      persistent: true,
      entryCount: this.map.size,
      totalBytes,
      maxEntries: 6_000,
      maxBytes: 96 * 1024 * 1024,
    };
  }

  close(): void {}
}

describe('albumNormalize', () => {
  it('strips disc markers and remaster/anniversary/deluxe edition noise', () => {
    expect(stripDiscSuffix('The Wall (Disc 1)')).toBe('The Wall');
    expect(stripDiscSuffix('Mellon Collie [CD 2]')).toBe('Mellon Collie');
    expect(stripEditionNoise('The Dark Side of the Moon (2011 Remaster)')).toBe(
      'The Dark Side of the Moon',
    );
    expect(stripEditionNoise('OK Computer [OKNOTOK 1997 2017] (20th Anniversary Edition)')).toBe(
      'OK Computer [OKNOTOK 1997 2017]',
    );
    expect(stripEditionNoise('Abbey Road - Super Deluxe Edition')).toBe('Abbey Road');
    expect(stripEditionNoise('Rumours (Deluxe) [24-bit Hi-Res]')).toBe('Rumours');
    expect(stripEditionNoise('Thriller: 25th Anniversary Edition')).toBe('Thriller');
  });

  it('preserves meaningful qualifiers like Live, Unplugged, Acoustic, OST, EP', () => {
    expect(stripEditionNoise('MTV Unplugged in New York (Live)')).toBe(
      'MTV Unplugged in New York (Live)',
    );
    expect(stripEditionNoise('Interstellar (Original Motion Picture Soundtrack)')).toBe(
      'Interstellar (Original Motion Picture Soundtrack)',
    );
    expect(stripEditionNoise('Jar of Flies (EP)')).toBe('Jar of Flies (EP)');
    expect(stripEditionNoise('Pulse (Live) (2019 Remaster)')).toBe('Pulse (Live)');
  });

  it('normalizes artist names and scores matches strictly against artist mismatches', () => {
    expect(normalizeArtistForComparison('The Beatles')).toBe('beatles');
    expect(normalizeArtistForComparison('Simon & Garfunkel')).toBe('simon and garfunkel');
    expect(normalizeArtistForComparison('Daft Punk feat. Pharrell Williams')).toBe('daft punk');
    expect(normalizeArtistForComparison('Björk')).toBe('bjork');

    expect(
      scoreAlbumMatch(
        { artist: 'Pink Floyd', album: 'The Dark Side of the Moon (2011 Remaster)' },
        { artistName: 'Pink Floyd', collectionName: 'The Dark Side of the Moon' },
      ),
    ).toBeGreaterThanOrEqual(90);

    // Wrong artist must be hard-rejected even if album title matches identically
    expect(
      scoreAlbumMatch(
        { artist: 'Pink Floyd', album: 'Animals' },
        { artistName: 'Maroon 5', collectionName: 'Animals' },
      ),
    ).toBe(0);

    // Compilation soundtrack where catalog includes "(Original Motion Picture Soundtrack)"
    expect(
      scoreAlbumMatch(
        { artist: 'Various Artists', album: 'Top Gun (Special Expanded Edition)' },
        {
          artistName: 'Various Artists',
          collectionName: 'Top Gun (Original Motion Picture Soundtrack) [Special Expanded Edition]',
        },
      ),
    ).toBeGreaterThanOrEqual(85);

    // Unnumbered first-volume compilation matches retroactively labeled "Vol. 1" / "Volume I"
    // while strictly rejecting Vol. 2+ and multi-volume sets (real Stockfisch Records case).
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music Vol. 1' },
      ),
    ).toBeGreaterThanOrEqual(85);
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music, Volume I' },
      ),
    ).toBeGreaterThanOrEqual(85);
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music, Vol. 5' },
      ),
    ).toBe(0);
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music Vol. 2' },
      ),
    ).toBe(0);
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music Vol. 1 & 2' },
      ),
    ).toBe(0);
    // Exact unnumbered title still outscores an implicit Vol. 1 candidate
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music' },
      ),
    ).toBeGreaterThan(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music Vol. 1' },
      ),
    );
    // Equivalent volume notations (Volume / Vol. / Roman numerals) match; mismatched numbers reject
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music, Volume 2' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music Vol. 2' },
      ),
    ).toBeGreaterThanOrEqual(85);
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Die Stereo Hörtest CD Vol. III' },
        { artistName: 'Various Artists', collectionName: 'Die Stereo Hörtest CD, Volume 3' },
      ),
    ).toBeGreaterThanOrEqual(85);
    expect(
      scoreAlbumMatch(
        { artist: 'Pink Floyd', album: 'Anthology' },
        { artistName: 'Pink Floyd', collectionName: 'Anthology, Vol. 2' },
      ),
    ).toBe(0);
    expect(
      scoreAlbumMatch(
        { artist: 'Pink Floyd', album: 'Anthology Vol. 2' },
        { artistName: 'Pink Floyd', collectionName: 'Anthology Vol. 3' },
      ),
    ).toBe(0);
    expect(
      scoreAlbumMatch(
        { artist: 'Various', album: 'Closer to the Music Vol. 2' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music' },
      ),
    ).toBe(0);
    // Symmetric: Vol. 1 query matches unnumbered catalog entry, and V/A / V.A. stay queryable
    expect(
      scoreAlbumMatch(
        { artist: 'V.A.', album: 'Closer to the Music Vol. 1' },
        { artistName: 'Various Artists', collectionName: 'Closer to the Music' },
      ),
    ).toBeGreaterThanOrEqual(85);
    expect(canonicalOnlineAlbumKey({ artist: 'V.A.', album: 'Closer to the Music' })).toBe(
      'va:closer to the music',
    );
    expect(canonicalOnlineAlbumKey({ artist: 'V/A', album: 'Closer to the Music' })).toBe(
      'va:closer to the music',
    );
  });

  it('deduplicates discs and edition variants under one canonical album key', () => {
    const k1 = canonicalOnlineAlbumKey({ artist: 'Pink Floyd', album: 'The Wall (Disc 1)' });
    const k2 = canonicalOnlineAlbumKey({
      artist: 'Pink Floyd',
      album: 'The Wall (2011 Remaster) (Disc 2)',
    });
    expect(k1).toBe(k2);
    expect(k1).not.toBe('');

    // Unknown / untagged returns empty key (skipped)
    expect(canonicalOnlineAlbumKey({ artist: 'Unknown Artist', album: 'Track 01' })).toBe('');
    expect(canonicalOnlineAlbumKey({ artist: 'Pink Floyd', album: '' })).toBe('');

    // Valid MBID takes precedence
    expect(
      canonicalOnlineAlbumKey({
        artist: 'Pink Floyd',
        album: 'The Dark Side of the Moon',
        mbReleaseGroupId: 'f5093c06-23e3-404f-aeaa-40f72885ee3a',
      }),
    ).toBe('mb-rg:f5093c06-23e3-404f-aeaa-40f72885ee3a');
  });

  it('strips non-qualifier parentheticals and box-set prefixes while preserving meaningful qualifiers', () => {
    expect(stripEditionNoise('Animals (2018 Remix) (Deluxe Edition)')).toBe('Animals');
    expect(stripEditionNoise('Animals')).toBe('Animals');

    // Custom source/mastering tags in parentheses (e.g. "(Fidelia)", "[MFSL]") fall back to base title
    expect(stripNonQualifierParentheticals('Heritage (Fidelia)')).toBe('Heritage');
    expect(stripNonQualifierParentheticals('Watershed (Fidelia)')).toBe('Watershed');

    // Meaningful qualifiers (Live, Vol. 2) are NOT stripped in base fallback
    expect(stripNonQualifierParentheticals('MTV Unplugged in New York (Live)')).toBe(
      'MTV Unplugged in New York (Live)',
    );
    expect(stripNonQualifierParentheticals('Kill Bill (Vol. 2)')).toBe('Kill Bill (Vol. 2)');

    // Box-set / collection prefix (e.g. Gamma Ray "Ultimate Collection - Sigh No More (Disc 2)")
    expect(
      resolveOnlineAlbumIdentity({ artist: 'Gamma Ray', album: 'Ultimate Collection - Sigh No More (Disc 2)' })
        .baseAlbumTitle,
    ).toBe('Sigh No More');
    expect(
      resolveOnlineAlbumIdentity({ artist: 'Metallica', album: 'Complete Studio Albums: Master of Puppets' })
        .baseAlbumTitle,
    ).toBe('Master of Puppets');
    expect(
      resolveOnlineAlbumIdentity({ artist: 'Gamma Ray', album: 'Ultimate Collection' }).baseAlbumTitle,
    ).toBe('Ultimate Collection');
  });

  it('strips trailing collector/disambiguation parentheticals from artists while preserving band syntax', () => {
    expect(stripArtistParentheticals('Kristine (Fidelia)')).toBe('Kristine');
    expect(stripArtistParentheticals('Kristine (Fidelia2) [24-48]')).toBe('Kristine');
    expect(stripArtistParentheticals('Opeth [MFSL]')).toBe('Opeth');
    expect(stripArtistParentheticals('Nirvana (2)')).toBe('Nirvana');
    expect(stripArtistParentheticals('Suede (UK)')).toBe('Suede');
    expect(stripArtistParentheticals('Electric Light Orchestra (ELO)')).toBe(
      'Electric Light Orchestra',
    );
    expect(stripArtistParentheticals('Daft Punk (feat. Pharrell Williams)')).toBe('Daft Punk');
    expect(stripArtistParentheticals('Ryuichi Sakamoto (坂本龍一)')).toBe('Ryuichi Sakamoto');
    expect(stripArtistParentheticals('The (International) Noise Conspiracy (Fidelia)')).toBe(
      'The (International) Noise Conspiracy',
    );

    // Leading/middle parentheticals, unmatched brackets, and non-Latin/symbol prefixes stay intact
    expect(stripArtistParentheticals('(G)I-DLE')).toBe('(G)I-DLE');
    expect(stripArtistParentheticals('(hed) p.e.')).toBe('(hed) p.e.');
    expect(stripArtistParentheticals('(Sandy) Alex G')).toBe('(Sandy) Alex G');
    expect(stripArtistParentheticals('The (International) Noise Conspiracy')).toBe(
      'The (International) Noise Conspiracy',
    );
    expect(stripArtistParentheticals('Sunn O)))')).toBe('Sunn O)))');
    expect(stripArtistParentheticals('((Sounder))')).toBe('((Sounder))');
    expect(stripArtistParentheticals('!!! (Chk Chk Chk)')).toBe('!!! (Chk Chk Chk)');
    expect(stripArtistParentheticals('坂本龍一 (Ryuichi Sakamoto)')).toBe(
      '坂本龍一 (Ryuichi Sakamoto)',
    );
    expect(stripArtistParentheticals('X (US)')).toBe('X (US)');

    // Comparison, canonical keys, compilation & generic-artist guards stay consistent
    expect(normalizeArtistForComparison('Kristine (Fidelia)')).toBe('kristine');
    expect(normalizeArtistForComparison('Daft Punk (feat. Pharrell Williams)')).toBe('daft punk');
    expect(normalizeArtistForComparison('Gaslight Anthem, The (Fidelia)')).toBe('gaslight anthem');
    expect(canonicalOnlineAlbumKey({ artist: 'Kristine (Fidelia)', album: 'Kristine' })).toBe(
      canonicalOnlineAlbumKey({ artist: 'Kristine', album: 'Kristine' }),
    );
    expect(canonicalOnlineAlbumKey({ artist: 'Various Artists (Fidelia)', album: 'Closer to the Music' })).toBe(
      'va:closer to the music',
    );
    expect(canonicalOnlineAlbumKey({ artist: 'VA (Fidelia)', album: 'Closer to the Music' })).toBe(
      'va:closer to the music',
    );
    expect(canonicalOnlineAlbumKey({ artist: 'Unknown Artist (Fidelia)', album: 'Track 01' })).toBe('');
    expect(
      scoreAlbumMatch(
        { artist: 'Suede (UK)', album: 'Dog Man Star' },
        { artistName: 'The London Suede', collectionName: 'Dog Man Star (Remastered)' },
      ),
    ).toBeGreaterThanOrEqual(85);
  });

  it('handles pathological nested parentheses in linear time without backtracking', () => {
    const evil = `${'('.repeat(4000)}Remastered${')'.repeat(4000)}`;
    const t0 = performance.now();
    stripEditionNoise(`Album ${evil}`);
    expect(performance.now() - t0).toBeLessThan(100);
    // Within the tag length cap deep nesting is still resolved correctly
    const nested = `${'('.repeat(200)}Remastered${')'.repeat(200)}`;
    expect(stripEditionNoise(`Album ${nested}`)).toBe('Album');
  });

  it('bounds work on 25 KB adversarial ALBUM/ARTIST tags (no quadratic regex or bracket scans)', () => {
    const adversarial = [
      `Album${' ,'.repeat(12_800)}x`,
      `Album${'-'.repeat(25_600)}Disc`,
      `Album ${'('.repeat(25_600)}`,
      `Album ${')'.repeat(25_600)}`,
      `Album ${'(live)'.repeat(5_000)}`,
      `${'disc 1'.repeat(4_300)}x`,
    ];
    for (const album of adversarial) {
      expect(album.length).toBeGreaterThan(25_000);
      const t0 = performance.now();
      stripDiscSuffix(album);
      stripEditionNoise(album);
      stripNonQualifierParentheticals(album);
      stripArtistParentheticals(album);
      resolveOnlineAlbumIdentity({ artist: album, album });
      normalizeArtistForComparison(`A${' '.repeat(25_600)}x`);
      scoreAlbumMatch({ artist: 'Artist', album }, { artistName: 'Artist', collectionName: album });
      expect(performance.now() - t0).toBeLessThan(100);
    }
    // Separator runs before a disc marker are still stripped
    expect(stripDiscSuffix('Mellon Collie , - : Disc 2')).toBe('Mellon Collie');
    expect(stripDiscSuffix('Album-Disc 1')).toBe('Album');
  });

  it('partitions album variants into Class 1 (distinct work), Class 2 (pressing), and Class 3 (edition override)', () => {
    // Class 2 pressings & custom collector brackets fold directly onto baseKey
    const base = resolveOnlineAlbumIdentity({ artist: 'Metallica', album: 'Master of Puppets' });
    const orig = resolveOnlineAlbumIdentity({
      artist: 'Metallica',
      album: 'Master of Puppets (1986 Elektra First Press)',
    });
    const mfsl = resolveOnlineAlbumIdentity({
      artist: 'Metallica',
      album: 'Master of Puppets (DCC 24k Gold)',
    });
    const custom = resolveOnlineAlbumIdentity({
      artist: 'Metallica',
      album: 'Master of Puppets (Keller-Rip) [24-96]',
    });

    expect(base.variantClass).toBe('base');
    expect(orig.variantClass).toBe('inherited-pressing');
    expect(mfsl.variantClass).toBe('inherited-pressing');
    expect(custom.variantClass).toBe('inherited-pressing');
    expect(orig.effectiveKey).toBe(base.baseKey);
    expect(mfsl.effectiveKey).toBe(base.baseKey);
    expect(custom.effectiveKey).toBe(base.baseKey);

    // Class 3 special/deluxe/anniversary/remix editions keep parent baseKey + distinct effectiveKey
    const delx1 = resolveOnlineAlbumIdentity({
      artist: 'Fleetwood Mac',
      album: 'Rumours (Deluxe Edition)',
    });
    const delx2 = resolveOnlineAlbumIdentity({
      artist: 'Fleetwood Mac',
      album: 'Rumours (Deluxe) [24-bit Hi-Res]',
    });
    const superDelx = resolveOnlineAlbumIdentity({
      artist: 'Fleetwood Mac',
      album: 'Rumours (Super Deluxe Edition)',
    });
    const taylors = resolveOnlineAlbumIdentity({
      artist: 'Taylor Swift',
      album: "Fearless (Taylor's Version)",
    });

    expect(delx1.variantClass).toBe('edition-override');
    expect(delx1.baseKey).toBe('alb:fleetwood mac|||rumours');
    expect(delx1.effectiveKey).toBe('ed:fleetwood mac|||rumours|||deluxe');
    expect(delx2.effectiveKey).toBe(delx1.effectiveKey);
    expect(superDelx.effectiveKey).toBe('ed:fleetwood mac|||rumours|||super deluxe');
    expect(taylors.baseKey).toBe('alb:taylor swift|||fearless');
    expect(taylors.effectiveKey).toBe('ed:taylor swift|||fearless|||taylors');

    // Class 1 distinct works & color albums & leading title parens NEVER fold onto studio baseKey
    const live = resolveOnlineAlbumIdentity({
      artist: 'Fleetwood Mac',
      album: 'Rumours (Live)',
    });
    const blue = resolveOnlineAlbumIdentity({
      artist: 'Weezer',
      album: 'Weezer (Blue Album)',
    });
    const green = resolveOnlineAlbumIdentity({
      artist: 'Weezer',
      album: 'Weezer (Green Album)',
    });
    const oasis = resolveOnlineAlbumIdentity({
      artist: 'Oasis',
      album: "(What's the Story) Morning Glory? (2014 Remaster)",
    });

    expect(live.baseKey).not.toBe(delx1.baseKey);
    expect(live.effectiveKey).toBe(live.baseKey);
    expect(blue.baseKey).not.toBe(green.baseKey);
    expect(oasis.baseKey).toBe('alb:oasis|||whats the story morning glory');
  });
});

describe('OnlineArtworkProvider', () => {
  it('validates mzstatic URLs strictly and rewrites bucket dimensions', () => {
    expect(
      buildSafeItunesArtworkUrl(
        'https://is1-ssl.mzstatic.com/image/thumb/Music/abc/100x100bb.jpg',
        128,
      ),
    ).toBe('https://is1-ssl.mzstatic.com/image/thumb/Music/abc/128x128bb.jpg');
    expect(
      buildSafeItunesArtworkUrl(
        'https://is1-ssl.mzstatic.com/image/thumb/Music/abc/100x100bb.jpg',
        512,
      ),
    ).toBe('https://is1-ssl.mzstatic.com/image/thumb/Music/abc/512x512bb.jpg');
    // Reject non-HTTPS and non-mzstatic hosts
    expect(buildSafeItunesArtworkUrl('http://is1-ssl.mzstatic.com/100x100bb.jpg', 128)).toBeNull();
    expect(buildSafeItunesArtworkUrl('https://evil.example/100x100bb.jpg', 128)).toBeNull();
  });

  it('resolves direct Cover Art Archive cover when MBID is present', async () => {
    const calledUrls: string[] = [];
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        return new Response(VALID_JPEG, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }) as typeof fetch,
    });

    const res = await provider.resolve(
      {
        artist: 'Pink Floyd',
        album: 'The Dark Side of the Moon',
        mbReleaseGroupId: 'f5093c06-23e3-404f-aeaa-40f72885ee3a',
      },
      128,
    );
    expect(res.kind).toBe('ok');
    if (res.kind === 'ok') {
      expect(res.provider).toBe('caa');
      expect(res.mimeType).toBe('image/jpeg');
    }
    expect(calledUrls).toEqual([
      'https://coverartarchive.org/release-group/f5093c06-23e3-404f-aeaa-40f72885ee3a/front-250',
    ]);
  });

  it('cascades from exact title to cleaned title on iTunes and coalesces concurrent calls', async () => {
    const calledUrls: string[] = [];
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          if (url.includes('Anniversary')) {
            return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Pink Floyd',
                  collectionName: 'Animals',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(VALID_JPEG, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }) as typeof fetch,
    });

    const meta = { artist: 'Pink Floyd', album: 'Animals (40th Anniversary Deluxe Edition)' };
    const [r1, r2] = await Promise.all([provider.resolve(meta, 128), provider.resolve(meta, 128)]);
    expect(r1.kind).toBe('ok');
    expect(r2.kind).toBe('ok');
    // Coalesced single base-family search (untruncated <25 results) + 1 image fetch = 2 total
    expect(calledUrls.length).toBe(2);
    expect(calledUrls[1]).toBe('https://is1-ssl.mzstatic.com/image/thumb/a/128x128bb.jpg');
  });

  it('resolves custom parenthetical tags (e.g. Fidelia) directly against base family without wasted exact search', async () => {
    const calledUrls: string[] = [];
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          if (url.includes('Fidelia')) {
            return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              resultCount: 2,
              results: [
                {
                  artistName: 'Opeth',
                  collectionName: 'Heritage (Special Edition)',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/opeth-se/100x100bb.jpg',
                },
                {
                  artistName: 'Opeth',
                  collectionName: 'Heritage',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/opeth/100x100bb.jpg',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(VALID_JPEG, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }) as typeof fetch,
    });

    const res = await provider.resolve({ artist: 'Opeth', album: 'Heritage (Fidelia)' }, 512);
    expect(res.kind).toBe('ok');
    expect(calledUrls.length).toBe(2);
    expect(calledUrls[1]).toBe('https://is1-ssl.mzstatic.com/image/thumb/opeth/512x512bb.jpg');
  });

  it('strips trailing collector tags on ARTIST (e.g. Kristine (Fidelia)) for iTunes and Wikidata queries', async () => {
    // Trimmed real iTunes API response for "Kristine Kristine" vs 0 hits for "Kristine (Fidelia) Kristine"
    const calledUrls: string[] = [];
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          if (url.includes('Fidelia')) {
            return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              resultCount: 4,
              results: [
                {
                  artistName: 'KRISTINE',
                  collectionName: 'Kristine',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music211/v4/49/5b/86/495b86e7-e775-0eec-2329-f721e0144083/3614593647879_cover.jpg/100x100bb.jpg',
                },
                {
                  artistName: 'KRISTINE',
                  collectionName: 'Heatwave - Single',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/a5/95/ff/a595ffa3/859791615715_cover.jpg/100x100bb.jpg',
                },
                {
                  artistName: 'KRISTINE',
                  collectionName: 'Modern Love - EP',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music221/v4/82/0a/f7/820af710/3610151938090_cover.jpg/100x100bb.jpg',
                },
                {
                  artistName: 'Eventide & Adrian Alexander',
                  collectionName: 'Kristine - Single',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music211/v4/15/6e/ad/156ead6e/cover.jpg/100x100bb.jpg',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(VALID_JPEG, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }) as typeof fetch,
    });

    const res = await provider.resolve({ artist: 'Kristine (Fidelia)', album: 'Kristine' }, 512);
    expect(res.kind).toBe('ok');
    if (res.kind === 'ok') {
      expect(res.resolvedAlbumKey).toBe('alb:kristine|||kristine');
    }
    expect(calledUrls).toEqual([
      'https://itunes.apple.com/search?term=Kristine%20Kristine&entity=album&limit=25',
      'https://is1-ssl.mzstatic.com/image/thumb/Music211/v4/49/5b/86/495b86e7-e775-0eec-2329-f721e0144083/3614593647879_cover.jpg/512x512bb.jpg',
    ]);

    // Wikidata fallback also strips trailing artist parentheticals rather than quoting "(Fidelia)"
    const wdUrls: string[] = [];
    const rgId = '6a968491-b9a7-3cf1-88f6-f7d6d3daa95a';
    const wdProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        wdUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
        }
        if (url.includes('list=search')) {
          expect(url).not.toContain('Fidelia');
          expect(url).toContain(encodeURIComponent('"Rare Album" "Kristine" haswbstatement:P436'));
          return new Response(
            JSON.stringify({ query: { search: [{ title: 'Q999000' }] } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('action=wbgetentities')) {
          return new Response(
            JSON.stringify({
              entities: {
                Q999000: {
                  labels: { en: { value: 'Rare Album' } },
                  descriptions: { en: { value: '2015 studio album by Kristine' } },
                  claims: { P436: [{ rank: 'normal', mainsnak: { datavalue: { value: rgId } } }] },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const wdRes = await wdProvider.resolve({ artist: 'Kristine (Fidelia)', album: 'Rare Album' }, 512);
    expect(wdRes.kind).toBe('ok');
    expect(wdUrls.some((u) => u.includes('coverartarchive.org'))).toBe(true);
  });

  it('requests limit=25 so famous albums flooded by tribute singles (e.g. Metallica Master of Puppets) still match', async () => {
    const calledUrls: string[] = [];
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 10,
              results: [
                ...Array.from({ length: 8 }, (_, i) => ({
                  artistName: `Cover Band ${i}`,
                  collectionName: 'Master of Puppets - Single',
                  artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/cover${i}/100x100bb.jpg`,
                })),
                {
                  artistName: 'Metallica',
                  collectionName: 'Master of Puppets (Expanded Edition)',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/mop/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const res = await provider.resolve({ artist: 'Metallica', album: 'Master Of Puppets' }, 512);
    expect(res.kind).toBe('ok');
    expect(calledUrls[0]).toContain('limit=25');
    expect(calledUrls[1]).toBe('https://is1-ssl.mzstatic.com/image/thumb/mop/512x512bb.jpg');
  });

  it('matches retroactively numbered Vol. 1 compilations (Stockfisch Closer to the Music) while skipping Vol. 2-6 and expands VA searches', async () => {
    const calledUrls: string[] = [];
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 6,
              results: [
                {
                  artistName: 'Various Artists',
                  collectionName: 'Closer to the Music, Vol. 5',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/vol5/100x100bb.jpg',
                },
                {
                  artistName: 'Various Artists',
                  collectionName: 'Closer to the Music Vol. 1',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/vol1/100x100bb.jpg',
                },
                {
                  artistName: 'Various Artists',
                  collectionName: 'Closer to the Music Vol. 2',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/vol2/100x100bb.jpg',
                },
                {
                  artistName: 'Various Artists',
                  collectionName: 'Closer to the Music Vol. 3',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/vol3/100x100bb.jpg',
                },
                {
                  artistName: 'Various Artists',
                  collectionName: 'Closer to the Music Vol. 4',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/vol4/100x100bb.jpg',
                },
                {
                  artistName: 'Various Artists',
                  collectionName: 'Closer to the Music Vol. 6',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/vol6/100x100bb.jpg',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const res = await provider.resolve({ artist: 'Various', album: 'Closer to the Music' }, 512);
    expect(res.kind).toBe('ok');
    expect(calledUrls[0]).toContain('term=Various%20Closer%20to%20the%20Music');
    expect(calledUrls[1]).toBe('https://is1-ssl.mzstatic.com/image/thumb/vol1/512x512bb.jpg');

    // Abbreviated "VA" expands to "Various Artists" in the iTunes search term (never literal "VA")
    const vaCalledUrls: string[] = [];
    const vaProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        vaCalledUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Various Artists',
                  collectionName: 'Closer to the Music Vol. 1',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/vol1/100x100bb.jpg',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });
    const vaRes = await vaProvider.resolve({ artist: 'VA', album: 'Closer to the Music' }, 128);
    expect(vaRes.kind).toBe('ok');
    expect(vaCalledUrls[0]).toContain('term=Various%20Artists%20Closer%20to%20the%20Music');
  });

  it('rejects HTTP 200 HTML error pages and trips circuit breaker on repeated faults', async () => {
    let now = 1_000;
    let fetchCount = 0;
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      breakerThreshold: 2,
      breakerCooldownMs: 30_000,
      monoNow: () => now,
      fetchImpl: (async (input: RequestInfo | URL) => {
        fetchCount += 1;
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Radiohead',
                  collectionName: 'Kid A',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/b/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        // Hostile: HTTP 200 with HTML body instead of JPEG
        return new Response(HTML_ERROR_PAGE, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }) as typeof fetch,
    });

    const r1 = await provider.resolve({ artist: 'Radiohead', album: 'Kid A' }, 128);
    expect(r1.kind).toBe('transient-error');
    const r2 = await provider.resolve({ artist: 'Radiohead', album: 'Kid A' }, 128);
    expect(r2.kind).toBe('transient-error');

    // Circuit is now OPEN -> 3rd call fails fast with zero network fetches
    const fetchesBeforeOpen = fetchCount;
    const r3 = await provider.resolve({ artist: 'Radiohead', album: 'Kid A' }, 128);
    expect(r3.kind).toBe('circuit-open');
    expect(fetchCount).toBe(fetchesBeforeOpen);
    expect(provider.getStats().circuitState).toBe('open');

    // Advance past cooldown -> half-open probe allowed
    now += 31_000;
    expect(provider.getStats().circuitState).toBe('half-open');
  });

  it('caches confirmed not-found in bounded negative cache (zero repeat fetches)', async () => {
    let fetches = 0;
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        fetches += 1;
        const url = String(input);
        if (url.startsWith('https://www.wikidata.org/w/api.php')) {
          return new Response(JSON.stringify({ query: { search: [] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
      }) as typeof fetch,
    });

    const meta = { artist: 'Obscure Band', album: 'Private Bootleg' };
    expect((await provider.resolve(meta, 128)).kind).toBe('not-found');
    // 1 iTunes search + 1 Wikidata release-group fallback search = 2 fetches
    expect(fetches).toBe(2);
    expect((await provider.resolve(meta, 128)).kind).toBe('not-found');
    expect(fetches).toBe(2);
    expect(MIN_ACCEPTABLE_MATCH_SCORE).toBe(75);
  });

  it('falls back to Wikidata P436 -> Cover Art Archive when iTunes lacks a release (e.g. Metallica Creeping Death)', async () => {
    const calledUrls: string[] = [];
    const rgDeprecated = '11111111-1111-4111-8111-111111111111';
    const rgWithoutArt = '47eec25e-da1c-441b-858a-995455df58f9';
    const rgWithArt = '6a968491-b9a7-3cf1-88f6-f7d6d3daa95a';

    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          // Real iTunes results for "Metallica Creeping Death": wrong band + karaoke
          return new Response(
            JSON.stringify({
              resultCount: 2,
              results: [
                {
                  artistName: 'Creeping Death',
                  collectionName: 'Wretched Illusions',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/wrong/100x100bb.jpg',
                },
                {
                  artistName: 'Karaoke',
                  collectionName: 'Creeping Death : Originally Performed By Metallica',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/karaoke/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('list=search')) {
          return new Response(
            JSON.stringify({
              query: {
                search: [{ title: 'Q1139520' }, { title: 'Q190989' }],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('action=wbgetentities')) {
          return new Response(
            JSON.stringify({
              entities: {
                Q1139520: {
                  labels: { en: { value: 'Creeping Death' }, de: { value: 'Creeping Death' } },
                  descriptions: {
                    en: { value: '1984 single by Metallica' },
                    de: { value: 'Lied von Metallica' },
                  },
                  claims: {
                    P436: [
                      { rank: 'deprecated', mainsnak: { datavalue: { value: rgDeprecated } } },
                      { rank: 'normal', mainsnak: { datavalue: { value: rgWithoutArt } } },
                      { rank: 'preferred', mainsnak: { datavalue: { value: rgWithArt } } },
                    ],
                  },
                },
                Q190989: {
                  labels: { en: { value: 'Ride the Lightning' } },
                  descriptions: { en: { value: '1984 studio album by Metallica' } },
                  claims: {
                    P436: [{ rank: 'normal', mainsnak: { datavalue: { value: rgWithoutArt } } }],
                  },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes(rgWithArt)) {
          return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch,
    });

    // First request (512px drawer): iTunes miss -> Wikidata search + wbgetentities -> preferred P436 -> CAA front-500
    const res512 = await provider.resolve({ artist: 'Metallica', album: 'Creeping Death' }, 512);
    expect(res512.kind).toBe('ok');
    if (res512.kind === 'ok') {
      expect(res512.provider).toBe('caa');
    }
    expect(calledUrls).toContain(`https://coverartarchive.org/release-group/${rgWithArt}/front-500`);
    expect(calledUrls.some((u) => u.includes(rgDeprecated))).toBe(false);

    // Second request for 128px list thumb reuses cached RG ID directly (0 extra iTunes/Wikidata searches!)
    const callsBefore128 = calledUrls.length;
    const res128 = await provider.resolve({ artist: 'Metallica', album: 'Creeping Death' }, 128);
    expect(res128.kind).toBe('ok');
    expect(calledUrls.slice(callsBefore128)).toEqual([
      `https://coverartarchive.org/release-group/${rgWithArt}/front-250`,
    ]);
  });

  it('rejects wrong-artist/wrong-album Wikidata entities and handles disambiguated + German descriptions', async () => {
    const gammaRg = '80389723-a53c-3687-9f3b-3275bd6a65ed';
    const wrongRg = '22222222-2222-4222-8222-222222222222';
    const aerzteRg = 'c110a45c-1ae7-3586-a783-d7ccb6b67e1c';
    const fetchedCaa: string[] = [];

    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
        }
        if (url.includes('list=search')) {
          if (url.includes('Sigh')) {
            return new Response(
              JSON.stringify({ query: { search: [{ title: 'Q999' }, { title: 'Q2335443' }] } }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({ query: { search: [{ title: 'Q47935' }] } }),
            { status: 200 },
          );
        }
        if (url.includes('action=wbgetentities')) {
          if (url.includes('Q2335443')) {
            return new Response(
              JSON.stringify({
                entities: {
                  Q999: {
                    labels: { en: { value: 'Sigh No More (Mumford & Sons album)' } },
                    descriptions: { en: { value: '2009 studio album by Mumford & Sons' } },
                    claims: { P436: [{ rank: 'normal', mainsnak: { datavalue: { value: wrongRg } } }] },
                  },
                  Q2335443: {
                    labels: { en: { value: 'Sigh No More (Gamma Ray album)' } },
                    descriptions: { en: { value: '1991 studio album by Gamma Ray' } },
                    claims: { P436: [{ rank: 'normal', mainsnak: { datavalue: { value: gammaRg } } }] },
                  },
                },
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              entities: {
                Q47935: {
                  labels: { de: { value: 'Planet Punk' } },
                  descriptions: { de: { value: 'Album der deutschen Punkrock-Band Die Ärzte' } },
                  claims: { P436: [{ rank: 'normal', mainsnak: { datavalue: { value: aerzteRg } } }] },
                },
              },
            }),
            { status: 200 },
          );
        }
        if (url.startsWith('https://coverartarchive.org/')) {
          fetchedCaa.push(url);
          return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch,
    });

    const gr = await provider.resolve(
      { artist: 'Gamma Ray', album: 'Ultimate Collection - Sigh No More (Disc 2)' },
      512,
    );
    expect(gr.kind).toBe('ok');
    expect(fetchedCaa).toEqual([`https://coverartarchive.org/release-group/${gammaRg}/front-500`]);

    const da = await provider.resolve({ artist: 'Die Ärzte', album: 'Planet Punk' }, 128);
    expect(da.kind).toBe('ok');
    expect(fetchedCaa[1]).toBe(`https://coverartarchive.org/release-group/${aerzteRg}/front-250`);
  });

  it('isolates Wikidata 503 rate-limits without tripping the iTunes circuit breaker or negative-caching', async () => {
    let now = 1_000;
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      breakerThreshold: 2,
      monoNow: () => now,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          if (url.includes('Metallica')) {
            return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Opeth',
                  collectionName: 'Blackwater Park',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/bp/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.startsWith('https://www.wikidata.org/w/api.php')) {
          return new Response('Busy', { status: 503 });
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    // Wikidata 503 returns transient-error (NOT negative-cached) and keeps main circuit closed
    const wdBusy = await provider.resolve({ artist: 'Metallica', album: 'Creeping Death' }, 512);
    expect(wdBusy.kind).toBe('transient-error');
    expect(provider.getStats().circuitState).toBe('closed');
    expect(provider.getStats().negativeCacheSize).toBe(0);

    // Next iTunes album resolves immediately without being blocked by Wikidata cooldown
    const itunesOk = await provider.resolve({ artist: 'Opeth', album: 'Blackwater Park' }, 128);
    expect(itunesOk.kind).toBe('ok');
    now += 15_000;
    expect(provider.getStats().circuitState).toBe('closed');
  });
});

describe('ArtworkCachePipeline online fallback invariants', () => {
  it('never calls online provider when local cover exists, and falls back only when opt-in is enabled', async () => {
    const store = new MemoryArtworkStore();
    let onlineCalls = 0;
    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        onlineCalls += 1;
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Daft Punk',
                  collectionName: 'Discovery',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/c/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let urlSeq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: false,
      resolveOnlineMetadata: (p) =>
        p.includes('missing')
          ? { artist: 'Daft Punk', album: 'Discovery' }
          : { artist: 'Local Artist', album: 'Local Album' },
      fetchBinary: async (trackPath): Promise<ArtworkFetchResult> => {
        if (trackPath.includes('local')) {
          return { kind: 'ok', bytes: VALID_PNG, mimeType: 'image/png' };
        }
        return { kind: 'not-found' };
      },
      createObjectUrl: () => `blob:test-${++urlSeq}`,
      revokeObjectUrl: () => {},
    });

    // 1. Local cover wins without touching online
    const localUrl = await pipeline.getOrLoad('C:\\Music\\local\\01.flac', 128);
    expect(localUrl).toBe('blob:test-1');
    expect(onlineCalls).toBe(0);

    // 2. Opt-in disabled -> missing local stays null, zero online calls
    const missingDisabled = await pipeline.getOrLoad('C:\\Music\\missing\\01.flac', 128);
    expect(missingDisabled).toBeNull();
    expect(onlineCalls).toBe(0);

    // 3. Enable opt-in -> missing local resolves online and notifies subscriber
    let notified = 0;
    pipeline.subscribe('C:\\Music\\missing\\01.flac', 128, () => {
      notified += 1;
    });
    pipeline.setOnlineFallbackEnabled(true);
    await pipeline.syncViewport(['C:\\Music\\missing\\01.flac'], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 30));

    const discoveryKey = canonicalOnlineAlbumKey({ artist: 'Daft Punk', album: 'Discovery' });
    expect(onlineCalls).toBe(2); // search + image
    expect(notified).toBeGreaterThan(0);
    expect(pipeline.getCached('C:\\Music\\missing\\01.flac', 128)).toBe('blob:test-2');
    expect(store.map.get(onlineAlbumStorageKey(512, discoveryKey))?.source).toBe('online');
    expect(store.map.get(onlineAlbumStorageKey(128, discoveryKey))?.source).toBe('online');
    // Zero duplicate per-track online blob copies in L2
    expect(store.map.has('128:c:\\music\\missing\\01.flac')).toBe(false);

    // 4. Disable opt-in -> online cover purged from L1 + L2 while local cover remains intact!
    pipeline.setOnlineFallbackEnabled(false);
    await new Promise((r) => setTimeout(r, 10));
    expect(pipeline.getCached('C:\\Music\\missing\\01.flac', 128)).toBeUndefined();
    expect(store.map.has(onlineAlbumStorageKey(512, discoveryKey))).toBe(false);
    expect(store.map.has(onlineAlbumStorageKey(128, discoveryKey))).toBe(false);
    expect(pipeline.getCached('C:\\Music\\local\\01.flac', 128)).toBe('blob:test-1');
    expect(store.map.has('128:c:\\music\\local\\01.flac')).toBe(true);
  });

  it('drops in-flight online cover when local cover is added via invalidatePaths (writer fence)', async () => {
    const store = new MemoryArtworkStore();
    let releaseOnline!: () => void;
    const onlineGate = new Promise<void>((resolve) => {
      releaseOnline = resolve;
    });

    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        await onlineGate;
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Tool',
                  collectionName: 'Lateralus',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/d/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let localHasCover = false;
    let urlSeq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({ artist: 'Tool', album: 'Lateralus' }),
      fetchBinary: async (): Promise<ArtworkFetchResult> =>
        localHasCover
          ? { kind: 'ok', bytes: VALID_PNG, mimeType: 'image/png' }
          : { kind: 'not-found' },
      createObjectUrl: (b) => `blob:${b.type}-${++urlSeq}`,
      revokeObjectUrl: () => {},
    });

    const track = 'C:\\Music\\Tool\\Lateralus\\01.flac';
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 15));

    // Local cover is now placed on disk -> metadb:changed invalidates path while online is in flight
    localHasCover = true;
    pipeline.invalidatePaths([track]);
    await new Promise((r) => setTimeout(r, 15));

    // Local PNG cover should now be cached
    expect(pipeline.getCached(track, 128)).toBe('blob:image/png-1');

    // Now release the stale in-flight online fetch -> writer fence MUST drop it!
    releaseOnline();
    await new Promise((r) => setTimeout(r, 20));
    expect(pipeline.getCached(track, 128)).toBe('blob:image/png-1');
    expect(store.map.get(`128:${track.toLowerCase()}`)?.source).toBe('local');
  });

  it('falls through from Cover Art Archive transient error to iTunes Search (DragonForce real-world fixture)', async () => {
    const calledUrls: string[] = [];
    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.startsWith('https://coverartarchive.org/')) {
          return new Response('Service Unavailable', { status: 503 });
        }
        if (url.startsWith('https://itunes.apple.com/search')) {
          if (url.includes('Remaster')) {
            return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'DragonForce',
                  collectionName: 'Inhuman Rampage',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/73/85/fa/7385faf6-8acd-a5db-83b7-ebc91d37cf37/5400863135300_cover.jpg/100x100bb.jpg',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8' } },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const res = await provider.resolve(
      {
        artist: 'DragonForce',
        album: 'Inhuman Rampage (Remaster)',
        mbReleaseGroupId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      },
      128,
    );
    expect(res.kind).toBe('ok');
    if (res.kind === 'ok') {
      expect(res.provider).toBe('itunes');
    }
    expect(provider.getStats().circuitState).toBe('closed');
    expect(calledUrls.some((u) => u.startsWith('https://coverartarchive.org/'))).toBe(true);
    expect(calledUrls.some((u) => u.endsWith('/128x128bb.jpg'))).toBe(true);
  });

  it('does not poison l1Negative when an album misses locally in overscan before scrolling into view', async () => {
    const store = new MemoryArtworkStore();
    let hostFetches = 0;
    let onlineCalls = 0;
    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        onlineCalls += 1;
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'DragonForce',
                  collectionName: 'Inhuman Rampage',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/df/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let urlSeq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({ artist: 'DragonForce', album: 'Inhuman Rampage (Remaster)' }),
      fetchBinary: async (): Promise<ArtworkFetchResult> => {
        hostFetches += 1;
        return { kind: 'not-found' };
      },
      createObjectUrl: () => `blob:df-${++urlSeq}`,
      revokeObjectUrl: () => {},
    });

    const track = 'D:\\Music\\DragonForce\\Inhuman Rampage\\01.flac';
    // 1. Track first enters overscan (prefetch) -> local 404, online intentionally shed
    await pipeline.syncViewport([], [track], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(hostFetches).toBe(1);
    expect(onlineCalls).toBe(0);
    // Still eligible for online lookup (not poisoned as final null)
    expect(pipeline.getCached(track, 128)).toBeUndefined();

    // 2. Track scrolls into visible viewport -> immediately triggers online fallback without re-probing host
    let notified = 0;
    pipeline.subscribe(track, 128, () => {
      notified += 1;
    });
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 30));

    expect(hostFetches).toBe(1);
    expect(onlineCalls).toBeGreaterThanOrEqual(2);
    expect(notified).toBeGreaterThan(0);
    expect(pipeline.getCached(track, 128)).toBe('blob:df-1');
  });

  it('notifies subscribers when online metadata is unavailable (untagged Misc tracks show fallback icon)', async () => {
    const store = new MemoryArtworkStore();
    const onlineProvider = new OnlineArtworkProvider({ minIntervalMs: 0 });
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => null,
      fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
      createObjectUrl: () => 'blob:unused',
      revokeObjectUrl: () => {},
    });

    const track = 'D:\\Music\\Misc\\26 - This Corrosion-p2p_eq.flac';
    let notified = 0;
    pipeline.subscribe(track, 128, () => {
      notified += 1;
    });
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 20));

    expect(notified).toBe(1);
    expect(pipeline.getCached(track, 128)).toBeNull();
  });

  it('retries visible online cover automatically after transient 429', async () => {
    const store = new MemoryArtworkStore();
    let searchAttempts = 0;
    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      breakerThreshold: 3,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          searchAttempts += 1;
          if (searchAttempts === 1) {
            return new Response('Too Many Requests', { status: 429 });
          }
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'DragonForce',
                  collectionName: 'Inhuman Rampage',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/df2/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let urlSeq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      onlineRetryBaseMs: 30,
      resolveOnlineMetadata: () => ({ artist: 'DragonForce', album: 'Inhuman Rampage' }),
      fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
      createObjectUrl: () => `blob:retry-${++urlSeq}`,
      revokeObjectUrl: () => {},
    });

    const track = 'D:\\Music\\DragonForce\\Inhuman Rampage\\01.flac';
    let notified = 0;
    pipeline.subscribe(track, 128, () => {
      notified += 1;
    });
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 120));

    expect(searchAttempts).toBe(2);
    expect(notified).toBeGreaterThan(0);
    expect(pipeline.getCached(track, 128)).toBe('blob:retry-1');
    pipeline.dispose();
  });

  it('treats host HTTP 403 (e.g. playlist file outside Media Library) as deterministic local miss and resolves online', async () => {
    const store = new MemoryArtworkStore();
    const originalFetch = globalThis.fetch;
    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'DragonForce',
                  collectionName: 'Inhuman Rampage',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/df403/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    globalThis.fetch = (async () => new Response('', { status: 403 })) as typeof fetch;
    try {
      let urlSeq = 0;
      const pipeline = new ArtworkCachePipeline({
        store,
        onlineProvider,
        onlineFallbackEnabled: true,
        resolveOnlineMetadata: () => ({ artist: 'DragonForce', album: 'Inhuman Rampage (Remaster)' }),
        createObjectUrl: () => `blob:df403-${++urlSeq}`,
        revokeObjectUrl: () => {},
      });

      const track = 'C:\\Users\\frost\\Remasters\\DragonForce - Inhuman Rampage (2007) [FLAC]\\01.flac';
      let notified = 0;
      pipeline.subscribe(track, 128, () => {
        notified += 1;
      });
      await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
      await new Promise((r) => setTimeout(r, 40));

      expect(notified).toBeGreaterThan(0);
      expect(pipeline.getCached(track, 128)).toBe('blob:df403-1');
      pipeline.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('never re-probes local host on repeated viewport syncs while online lookup is still in flight', async () => {
    const store = new MemoryArtworkStore();
    let hostFetches = 0;
    let releaseOnline!: () => void;
    const onlineGate = new Promise<void>((resolve) => {
      releaseOnline = resolve;
    });

    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        await onlineGate;
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Marko Haavisto & Poutahaukat',
                  collectionName: 'Lamppu palaa',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/mh/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let urlSeq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({
        artist: 'Marko Haavisto & Poutahaukat',
        album: 'Lamppu palaa',
      }),
      fetchBinary: async (): Promise<ArtworkFetchResult> => {
        hostFetches += 1;
        return { kind: 'not-found' };
      },
      createObjectUrl: () => `blob:mh-${++urlSeq}`,
      revokeObjectUrl: () => {},
    });

    const track = 'Z:\\Tauschordner\\Marko Haavisto & Poutahaukat - Lamppu palaa (2002) [FLAC]\\01.flac';
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 15));
    // User nudges scroll twice while online lookup is still waiting on network/rate-limit
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 15));

    expect(hostFetches).toBe(1);

    releaseOnline();
    await new Promise((r) => setTimeout(r, 30));
    expect(pipeline.getCached(track, 128)).toBe('blob:mh-1');
    pipeline.dispose();
  });

  it('transitions to null fallback icon when online retries exhaust (no stuck blank loading box) and retries after leaving viewport', async () => {
    const store = new MemoryArtworkStore();
    let onlineHealthy = false;
    let urlSeq = 0;

    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      breakerThreshold: 10,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!onlineHealthy) {
          return new Response('Service Unavailable', { status: 503 });
        }
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Metallica',
                  collectionName: 'Creeping Death',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/cd/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      onlineRetryBaseMs: 15,
      resolveOnlineMetadata: () => ({ artist: 'Metallica', album: 'Creeping Death' }),
      fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
      createObjectUrl: () => `blob:cd-${++urlSeq}`,
      revokeObjectUrl: () => {},
    });

    const track = 'Z:\\Musik\\Metallica\\1983 - Creeping Death\\01.flac';
    let notified = 0;
    pipeline.subscribe(track, 128, () => {
      notified += 1;
    });

    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 150));

    // Exhausted retries must show fallback icon (`null`), never stick on `undefined` loading box
    expect(notified).toBeGreaterThan(0);
    expect(pipeline.getCached(track, 128)).toBeNull();
    // Transient errors must NOT poison L2 or online negative cache
    expect(store.map.size).toBe(0);
    expect(onlineProvider.getStats().negativeCacheSize).toBe(0);

    // Scrolling away and back once upstream recovers must resolve the cover cleanly
    onlineHealthy = true;
    await pipeline.syncViewport(['Z:\\Musik\\Other\\01.flac'], [], 128, { deferHostFetch: true });
    await pipeline.syncViewport([track], [], 128, { deferHostFetch: false });
    await new Promise((r) => setTimeout(r, 50));

    expect(pipeline.getCached(track, 128)).toBe('blob:cd-1');
    pipeline.dispose();
  });

  it('fetches 512px online master once, downscales 128px for Album Header, and shares across all album tracks & restarts', async () => {
    const store = new MemoryArtworkStore();
    const fetchedOnlineUrls: string[] = [];
    let downscaleCalls = 0;

    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchedOnlineUrls.push(url);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'The Indelicates',
                  collectionName: 'American Demo',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/ind/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const blobSizesByUrl = new Map<string, number>();
    let urlSeq = 0;
    const thumbBlobBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xdb]); // smaller 4-byte thumb marker

    const makePipeline = () =>
      new ArtworkCachePipeline({
        store,
        onlineProvider,
        onlineFallbackEnabled: true,
        resolveOnlineMetadata: () => ({ artist: 'The Indelicates', album: 'American Demo' }),
        fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
        downscaleBlob: async (_blob, targetMaxPx, sourceMime) => {
          downscaleCalls += 1;
          expect(targetMaxPx).toBe(128);
          return {
            blob: new Blob([thumbBlobBytes.buffer], { type: sourceMime }),
            mimeType: sourceMime,
          };
        },
        createObjectUrl: (b) => {
          const u = `blob:shared-${++urlSeq}`;
          blobSizesByUrl.set(u, b.size);
          return u;
        },
        revokeObjectUrl: () => {},
      });

    const pipeline = makePipeline();
    const headerTrack01 = 'Z:\\Musik\\The Indelicates - American Demo\\01 New Art Theme.flac';
    const playingTrack11 = 'Z:\\Musik\\The Indelicates - American Demo\\11 America.flac';
    const nextTrack12 = 'Z:\\Musik\\The Indelicates - American Demo\\12 Heroin.flac';
    const restartTrack13 = 'Z:\\Musik\\The Indelicates - American Demo\\13 We Hate the Kids.flac';

    let headerNotified = 0;
    let playingNotified = 0;
    pipeline.subscribe(headerTrack01, 128, () => {
      headerNotified += 1;
    });
    pipeline.subscribe(playingTrack11, 512, () => {
      playingNotified += 1;
    });

    // Playlist Album Header (Track 01, 128px) and Now Playing / Lyrics (Track 11, 512px) miss locally at once
    await Promise.all([
      pipeline.syncViewport([headerTrack01], [], 128, { deferHostFetch: false }),
      pipeline.getOrLoad(playingTrack11, 512, { priority: 'critical' }),
    ]);
    await new Promise((r) => setTimeout(r, 40));

    // Only ONE online search + ONE 512px image fetch ever ran (zero 128px network fetch!)
    expect(fetchedOnlineUrls).toEqual([
      'https://itunes.apple.com/search?term=The%20Indelicates%20American%20Demo&entity=album&limit=25',
      'https://is1-ssl.mzstatic.com/image/thumb/ind/512x512bb.jpg',
    ]);
    expect(downscaleCalls).toBe(1);
    expect(headerNotified).toBe(1);
    expect(playingNotified).toBe(1);

    const headerUrl = pipeline.getCached(headerTrack01, 128);
    const playingUrl = pipeline.getCached(playingTrack11, 512);
    expect(typeof headerUrl).toBe('string');
    expect(typeof playingUrl).toBe('string');
    expect(blobSizesByUrl.get(headerUrl!)).toBe(thumbBlobBytes.byteLength);
    expect(blobSizesByUrl.get(playingUrl!)).toBe(VALID_JPEG.byteLength);

    // Advancing to Track 12 of the same album resolves 512px synchronously from shared album cache (0 network!)
    const track12Url = await pipeline.getOrLoad(nextTrack12, 512, { priority: 'critical' });
    expect(typeof track12Url).toBe('string');
    expect(fetchedOnlineUrls).toHaveLength(2);
    pipeline.dispose();

    // After full restart (fresh RAM), playing Track 13 hydrates 512px from L2 shared album record with 0 network!
    const pipelineAfterRestart = makePipeline();
    const track13Url = await pipelineAfterRestart.getOrLoad(restartTrack13, 512, {
      priority: 'critical',
    });
    expect(typeof track13Url).toBe('string');
    expect(blobSizesByUrl.get(track13Url!)).toBe(VALID_JPEG.byteLength);
    expect(fetchedOnlineUrls).toHaveLength(2);
    pipelineAfterRestart.dispose();
  });

  it('never lets a shared online album cover shadow a track-specific local embedded cover', async () => {
    const store = new MemoryArtworkStore();
    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Various Artists',
                  collectionName: 'Top Gun',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/tg/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let seq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({ artist: 'Various Artists', album: 'Top Gun' }),
      fetchBinary: async (trackPath): Promise<ArtworkFetchResult> =>
        trackPath.includes('11_with_embedded')
          ? { kind: 'ok', bytes: VALID_PNG, mimeType: 'image/png' }
          : { kind: 'not-found' },
      createObjectUrl: (b) => `blob:${b.type}-${++seq}`,
      revokeObjectUrl: () => {},
    });

    // Track 01 lacks local art -> populates shared online album cache (image/jpeg)
    await pipeline.syncViewport(['Z:\\OST\\Top Gun\\01_no_cover.flac'], [], 128);
    await new Promise((r) => setTimeout(r, 30));
    expect(pipeline.getCached('Z:\\OST\\Top Gun\\01_no_cover.flac', 128)).toContain('image/jpeg');

    // Track 11 has its own local embedded PNG -> MUST serve local PNG, never online JPEG!
    const t11Url = await pipeline.getOrLoad('Z:\\OST\\Top Gun\\11_with_embedded.flac', 512);
    expect(t11Url).toContain('image/png');
    pipeline.dispose();
  });

  it('defers visible online spam during scroll dwell without aborting in-flight work, and fast-lanes critical Now Playing', async () => {
    const store = new MemoryArtworkStore();
    const startedOnline: string[] = [];
    let releaseBackgroundB!: () => void;
    const backgroundBGate = new Promise<void>((resolve) => {
      releaseBackgroundB = resolve;
    });

    let nowMono = 10_000;
    const sleepCalls: number[] = [];
    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 3_100,
      monoNow: () => nowMono,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        nowMono += ms;
      },
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          const decoded = decodeURIComponent(url);
          startedOnline.push(decoded);
          if (decoded.includes('SlowAlbumB')) {
            await backgroundBGate;
          }
          const m = /Album([A-Z]|SlowAlbumB)/.exec(decoded);
          const name = decoded.includes('SlowAlbumB') ? 'SlowAlbumB' : (m?.[0] ?? 'AlbumA');
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'TestBand',
                  collectionName: name,
                  artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/${name}/100x100bb.jpg`,
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let seq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: (p) => {
        const album = p.split('\\')[2] ?? 'AlbumA';
        return { artist: 'TestBand', album };
      },
      fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
      createObjectUrl: () => `blob:prio-${++seq}`,
      revokeObjectUrl: () => {},
    });

    // 1. User scrolls across 3 transient viewports (48ms local probes run, deferOnlineFetch=true) -> 0 online calls!
    await pipeline.syncViewport(['Z:\\M\\AlbumX\\01.flac'], [], 128, {
      deferHostFetch: false,
      deferOnlineFetch: true,
    });
    await pipeline.syncViewport(['Z:\\M\\AlbumY\\01.flac'], [], 128, {
      deferHostFetch: false,
      deferOnlineFetch: true,
    });
    await new Promise((r) => setTimeout(r, 25));
    expect(startedOnline).toEqual([]);

    // 2. User dwells on SlowAlbumB + QueuedAlbumC -> SlowAlbumB takes the 1 visible lane, QueuedAlbumC waits in queue
    await pipeline.syncViewport(
      ['Z:\\M\\SlowAlbumB\\01.flac', 'Z:\\M\\AlbumC\\01.flac'],
      [],
      128,
      { deferHostFetch: false, deferOnlineFetch: false },
    );
    await new Promise((r) => setTimeout(r, 25));
    expect(startedOnline.length).toBe(1);
    expect(startedOnline[0]).toContain('SlowAlbumB');

    // 3. User scrolls away to AlbumD (still scrolling -> deferOnlineFetch=true):
    //    - Queued unstarted AlbumC is shed immediately
    //    - Already in-flight SlowAlbumB is NOT aborted
    await pipeline.syncViewport(['Z:\\M\\AlbumD\\01.flac'], [], 128, {
      deferHostFetch: false,
      deferOnlineFetch: true,
    });

    // 4. While SlowAlbumB is still occupying the visible online lane AND even mid-scroll,
    //    user starts playing AlbumA (512px critical) -> dispatches IMMEDIATELY in reserved critical fast-lane!
    let critNotified = 0;
    pipeline.subscribe('Z:\\M\\AlbumA\\07.flac', 512, () => {
      critNotified += 1;
    });
    await pipeline.getOrLoad('Z:\\M\\AlbumA\\07.flac', 512, { priority: 'critical' });
    await new Promise((r) => setTimeout(r, 30));

    expect(critNotified).toBe(1);
    expect(pipeline.getCached('Z:\\M\\AlbumA\\07.flac', 512)).toMatch(/^blob:prio-/);
    expect(startedOnline.some((u) => u.includes('AlbumC'))).toBe(false);

    // 5. SlowAlbumB finishes cleanly into persistent L2 cache without wasted token/abort
    releaseBackgroundB();
    await new Promise((r) => setTimeout(r, 30));
    const slowKey = canonicalOnlineAlbumKey({ artist: 'TestBand', album: 'SlowAlbumB' });
    expect(store.map.has(`online:512:${slowKey}`)).toBe(true);
    expect(store.map.has(`online:128:${slowKey}`)).toBe(true);
    pipeline.dispose();
  });

  it('skips duplicate iTunes queries on Wikidata Stage-3 retry and honors Wikidata cooldown retryAfterMs', async () => {
    let nowMono = 5_000;
    let itunesCalls = 0;
    let wikidataCalls = 0;
    const rgId = 'b1da19b7-5486-3ebd-9f12-f41995c0b5dd';

    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      monoNow: () => nowMono,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          itunesCalls += 1;
          return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
        }
        if (url.includes('list=search')) {
          wikidataCalls += 1;
          if (wikidataCalls === 1) {
            return new Response('Busy', { status: 503 });
          }
          return new Response(
            JSON.stringify({ query: { search: [{ title: 'Q4743591' }] } }),
            { status: 200 },
          );
        }
        if (url.includes('action=wbgetentities')) {
          return new Response(
            JSON.stringify({
              entities: {
                Q4743591: {
                  labels: { en: { value: 'American Demo' } },
                  descriptions: { en: { value: 'album by The Indelicates' } },
                  claims: { P436: [{ rank: 'normal', mainsnak: { datavalue: { value: rgId } } }] },
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const first = await provider.resolve(
      { artist: 'The Indelicates', album: 'American Demo' },
      512,
    );
    expect(first.kind).toBe('transient-error');
    if (first.kind === 'transient-error') {
      expect(first.retryAfterMs).toBeGreaterThanOrEqual(10_000);
    }
    expect(itunesCalls).toBe(1);
    expect(wikidataCalls).toBe(1);

    // Advance past Wikidata cooldown -> retry skips iTunes completely (itunesCalls stays 1!) and resolves via Wikidata/CAA
    nowMono += 10_500;
    const second = await provider.resolve(
      { artist: 'The Indelicates', album: 'American Demo' },
      512,
    );
    expect(second.kind).toBe('ok');
    expect(itunesCalls).toBe(1);
    expect(wikidataCalls).toBe(2);
  });

  it('prevents upward pollution when Deluxe with distinct cover loads first, and recycles cached family across pressings without per-track L2 bloat', async () => {
    const store = new MemoryArtworkStore();
    const DELUXE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xdd, 0x01]);
    const BASE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xbb, 0x02]);
    let searchCalls = 0;
    const imageDownloads: string[] = [];

    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          searchCalls += 1;
          return new Response(
            JSON.stringify({
              resultCount: 3,
              results: [
                {
                  artistName: 'Fleetwood Mac',
                  collectionName: 'Rumours (Super Deluxe Edition)',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music/2aeb/603497925766.jpg/100x100bb.jpg',
                },
                {
                  artistName: 'Fleetwood Mac',
                  collectionName: 'Rumours',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music/4d13/081227970949.jpg/100x100bb.jpg',
                },
                {
                  artistName: 'Fleetwood Mac',
                  collectionName: 'Rumours (Live)',
                  artworkUrl100:
                    'https://is1-ssl.mzstatic.com/image/thumb/Music/e61b/603497833979.jpg/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        imageDownloads.push(url);
        if (url.includes('603497925766.jpg')) {
          return new Response(DELUXE_PNG, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response(BASE_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const folderAlbumByTag: Record<string, string> = {
      delx: 'Rumours (Super Deluxe Edition)',
      orig: 'Rumours (1977 US Vinyl)',
      mfsl: 'Rumours (MFSL)',
      shm: 'Rumours [Japan SHM-CD]',
    };
    let seq = 0;
    const pipeline = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: (p) => {
        const tag = p.split('\\')[2] ?? 'orig';
        return { artist: 'Fleetwood Mac', album: folderAlbumByTag[tag] ?? 'Rumours' };
      },
      fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
      createObjectUrl: (b) => `blob:${b.type}-${++seq}`,
      revokeObjectUrl: () => {},
    });

    // 1. Load Super Deluxe FIRST -> gets distinct PNG cover under ed: key, NEVER polluting baseKey!
    const delxTrack = 'Z:\\Musik\\delx\\01.flac';
    await pipeline.syncViewport([delxTrack], [], 128);
    await new Promise((r) => setTimeout(r, 30));
    expect(pipeline.getCached(delxTrack, 128)).toContain('image/png');
    expect(searchCalls).toBe(1);
    expect(
      store.map.has(onlineAlbumStorageKey(512, 'alb:fleetwood mac|||rumours')),
    ).toBe(false);
    expect(
      store.map.has(onlineAlbumStorageKey(512, 'ed:fleetwood mac|||rumours|||super deluxe')),
    ).toBe(true);

    // 2. Now load THREE different pressings ((1977 US Vinyl), (MFSL), [Japan SHM-CD]) + 5 tracks:
    //    - ZERO additional iTunes Search calls (family already cached!)
    //    - Only ONE base JPEG download shared across all 3 pressings & all tracks
    //    - Base pressings show base JPEG, NEVER the Super Deluxe PNG!
    const origTrack = 'Z:\\Musik\\orig\\01.flac';
    const mfslTrack = 'Z:\\Musik\\mfsl\\01.flac';
    const shmTrack01 = 'Z:\\Musik\\shm\\01.flac';
    const shmTrack05 = 'Z:\\Musik\\shm\\05.flac';

    await pipeline.syncViewport([origTrack, mfslTrack, shmTrack01], [], 128);
    await new Promise((r) => setTimeout(r, 30));
    const npUrl = await pipeline.getOrLoad(shmTrack05, 512, { priority: 'critical' });

    expect(searchCalls).toBe(1);
    expect(imageDownloads).toHaveLength(2); // 1 deluxe + 1 base
    expect(pipeline.getCached(origTrack, 128)).toContain('image/jpeg');
    expect(pipeline.getCached(mfslTrack, 128)).toContain('image/jpeg');
    expect(pipeline.getCached(shmTrack01, 128)).toContain('image/jpeg');
    expect(npUrl).toContain('image/jpeg');

    // L2 IndexedDB holds ONLY 4 records total (512+128 for base, 512+128 for super deluxe; 0 per-track copies!)
    expect(Array.from(store.map.keys()).sort()).toEqual([
      'online:128:alb:fleetwood mac|||rumours',
      'online:128:ed:fleetwood mac|||rumours|||super deluxe',
      'online:512:alb:fleetwood mac|||rumours',
      'online:512:ed:fleetwood mac|||rumours|||super deluxe',
    ]);
    pipeline.dispose();
  });

  it('deduplicates Class 3 Deluxe editions sharing the same master asset or image bytes via a 43-byte alias across restarts', async () => {
    const store = new MemoryArtworkStore();
    let searchCalls = 0;
    let imageDownloads = 0;
    let downscaleCalls = 0;

    const makeProvider = () =>
      new OnlineArtworkProvider({
        minIntervalMs: 0,
        fetchImpl: (async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.startsWith('https://itunes.apple.com/search')) {
            searchCalls += 1;
            return new Response(
              JSON.stringify({
                resultCount: 2,
                results: [
                  {
                    artistName: 'Taylor Swift',
                    collectionName: 'evermore',
                    artworkUrl100:
                      'https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/82/33/6e/82336ed3-3d1b-e920-b0a7-61775acd0f33/20UM1IM14847.rgb.jpg/100x100bb.jpg',
                  },
                  {
                    artistName: 'Taylor Swift',
                    collectionName: 'evermore (deluxe version)',
                    artworkUrl100:
                      'https://is1-ssl.mzstatic.com/image/thumb/Music124/v4/18/93/99/189399a7-95e1-324b-e40a-bd9e3ea22a95/20UM1IM14847.rgb.jpg/100x100bb.jpg',
                  },
                ],
              }),
              { status: 200 },
            );
          }
          imageDownloads += 1;
          return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }) as typeof fetch,
      });

    let seq = 0;
    const makePipeline = (onlineProvider: OnlineArtworkProvider) =>
      new ArtworkCachePipeline({
        store,
        onlineProvider,
        onlineFallbackEnabled: true,
        resolveOnlineMetadata: (p) => ({
          artist: 'Taylor Swift',
          album: p.includes('deluxe') ? 'evermore (deluxe version)' : 'evermore (2020 CD)',
        }),
        fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
        downscaleBlob: async (blob, _px, mime) => {
          downscaleCalls += 1;
          return { blob, mimeType: mime };
        },
        createObjectUrl: () => `blob:ev-${++seq}`,
        revokeObjectUrl: () => {},
      });

    const p1 = makePipeline(makeProvider());
    const baseTrack = 'Z:\\Musik\\evermore\\01.flac';
    const deluxeTrack = 'Z:\\Musik\\evermore_deluxe\\01.flac';

    // 1. Base pressing resolves (1 search + 1 image download + 1 downscale)
    await p1.syncViewport([baseTrack], [], 128);
    await new Promise((r) => setTimeout(r, 25));
    expect(searchCalls).toBe(1);
    expect(imageDownloads).toBe(1);
    expect(downscaleCalls).toBe(1);

    // 2. Deluxe version shares master asset `20UM1IM14847.rgb.jpg` under a different UUID path:
    //    -> 0 extra search calls, 0 extra image downloads, 0 extra downscales, 43-byte alias in L2!
    await p1.syncViewport([baseTrack, deluxeTrack], [], 128);
    await new Promise((r) => setTimeout(r, 25));
    expect(typeof p1.getCached(deluxeTrack, 128)).toBe('string');
    expect(searchCalls).toBe(1);
    expect(imageDownloads).toBe(1);
    expect(downscaleCalls).toBe(1);

    const aliasKey = onlineAlbumAliasStorageKey('ed:taylor swift|||evermore|||deluxe');
    expect(store.map.get(aliasKey)?.byteSize).toBe(43);
    expect(store.map.get(aliasKey)?.etag).toBe('alb:taylor swift|||evermore');
    expect(store.map.has('online:512:ed:taylor swift|||evermore|||deluxe')).toBe(false);
    p1.dispose();

    // 3. Simulated cold restart (fresh RAM + fresh provider): Deluxe hydrates directly via L2 alias (0 network!)
    const p2 = makePipeline(makeProvider());
    const afterRestartUrl = await p2.getOrLoad(deluxeTrack, 512, { priority: 'critical' });
    expect(typeof afterRestartUrl).toBe('string');
    expect(searchCalls).toBe(1);
    expect(imageDownloads).toBe(1);
    p2.dispose();
  });

  it('never lets a Class 1 Live work inherit the studio album cover and falls back cleanly to base for Class 3 when offline', async () => {
    const store = new MemoryArtworkStore();
    let offline = false;

    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        if (offline) {
          return new Response('Offline', { status: 503 });
        }
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          if (url.includes('Live')) {
            return new Response(JSON.stringify({ resultCount: 0, results: [] }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'Nirvana',
                  collectionName: 'Nevermind',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/nm/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.startsWith('https://www.wikidata.org/w/api.php')) {
          return new Response(JSON.stringify({ query: { search: [] } }), { status: 200 });
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    let seq = 0;
    const makePipeline = (prov: OnlineArtworkProvider) =>
      new ArtworkCachePipeline({
        store,
        onlineProvider: prov,
        onlineFallbackEnabled: true,
        resolveOnlineMetadata: (p) => {
          if (p.includes('live')) return { artist: 'Nirvana', album: 'Nevermind (Live Bootleg)' };
          if (p.includes('deluxe')) return { artist: 'Nirvana', album: 'Nevermind (30th Anniversary Deluxe)' };
          return { artist: 'Nirvana', album: 'Nevermind (1991 Original)' };
        },
        fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
        createObjectUrl: () => `blob:nm-${++seq}`,
        revokeObjectUrl: () => {},
      });

    const pipeline = makePipeline(onlineProvider);
    const studioTrack = 'Z:\\Musik\\nm_studio\\01.flac';
    const liveTrack = 'Z:\\Musik\\nm_live\\01.flac';
    const deluxeTrack = 'Z:\\Musik\\nm_deluxe\\01.flac';

    await pipeline.syncViewport([studioTrack, liveTrack], [], 128);
    await new Promise((r) => setTimeout(r, 35));

    // Studio resolves; Live bootleg is absent online and MUST stay null (never inherit studio cover!)
    expect(typeof pipeline.getCached(studioTrack, 128)).toBe('string');
    expect(pipeline.getCached(liveTrack, 128)).toBeNull();
    pipeline.dispose();

    // Now simulate cold restart while completely OFFLINE: viewing Class 3 Deluxe serves cached base cover
    // in L1 (static stability) WITHOUT locking a permanent L2 alias on transient network failure!
    offline = true;
    const offlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async () => new Response('Offline', { status: 503 })) as typeof fetch,
    });
    const offlinePipeline = makePipeline(offlineProvider);
    await offlinePipeline.syncViewport([deluxeTrack], [], 128);
    await new Promise((r) => setTimeout(r, 35));

    expect(typeof offlinePipeline.getCached(deluxeTrack, 128)).toBe('string');
    expect(
      store.map.has(
        onlineAlbumAliasStorageKey('ed:nirvana|||nevermind|||30th anniversary deluxe'),
      ),
    ).toBe(false);
    offlinePipeline.dispose();
  });

  it('eliminates 2-by-2 wave loading across split 1-track album rows, prioritizes uncovered distinct albums, and reconciles per-track embedded overrides without flicker', async () => {
    const store = new MemoryArtworkStore();
    const ALBUM_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x53, 0x57]);
    const TRACK_OVERRIDE_PNG = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x77, 0x88,
    ]);
    const PARANOID_WEBP = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);

    // 11 interleaved 1-track rows of "The Sword - Age of Winters" across 2 folders
    // (FolderB lacks folder.jpg; FolderA\07.flac carries custom per-track embedded PNG),
    // plus an uncovered distinct album ("Black Sabbath - Paranoid") and an untagged file
    // in a shared Downloads folder.
    const swordRows = [
      'Z:\\Musik\\Sword_A\\03 Freya.flac',
      'Z:\\Musik\\Sword_B\\03 Freya.flac',
      'Z:\\Musik\\Sword_A\\04 Winters Wolves.flac',
      'Z:\\Musik\\Sword_B\\04 Winters Wolves.flac',
      'Z:\\Musik\\Sword_A\\05 The Horned Goddess.flac',
      'Z:\\Musik\\Sword_A\\06 Iron Swan.flac',
      'Z:\\Musik\\Sword_B\\06 Iron Swan.flac',
      'Z:\\Musik\\Sword_A\\07 Lament for the Aurochs.flac',
      'Z:\\Musik\\Sword_B\\07 Lament for the Aurochs.flac',
      'Z:\\Musik\\Sword_A\\08 March of the Lor.flac',
      'Z:\\Musik\\Sword_B\\08 March of the Lor.flac',
    ];
    const customOverrideRow = 'Z:\\Musik\\Sword_A\\07 Lament for the Aurochs.flac';
    const paranoidRow = 'Z:\\Musik\\Black Sabbath\\Paranoid\\01 War Pigs.flac';
    const untaggedGrabBagA = 'Z:\\Downloads\\club_rip_1.flac';
    const untaggedGrabBagB = 'Z:\\Downloads\\club_rip_2.flac';

    const dispatchedOrder: string[] = [];
    const resolvers = new Map<string, () => void>();
    let seq = 0;

    const pipeline = new ArtworkCachePipeline({
      store,
      maxConcurrency: 2,
      resolveOnlineMetadata: (p) => {
        if (p.includes('Sword_')) return { artist: 'The Sword', album: 'Age of Winters' };
        if (p.includes('Paranoid')) return { artist: 'Black Sabbath', album: 'Paranoid' };
        if (p.includes('Downloads')) return { artist: 'Various', album: 'Singles' };
        return null;
      },
      fetchBinary: (trackPath) => {
        dispatchedOrder.push(trackPath);
        return new Promise<ArtworkFetchResult>((resolve) => {
          resolvers.set(trackPath, () => {
            if (trackPath === customOverrideRow) {
              resolve({ kind: 'ok', bytes: TRACK_OVERRIDE_PNG, mimeType: 'image/png' });
            } else if (trackPath.includes('Sword_A') || trackPath === untaggedGrabBagA) {
              resolve({ kind: 'ok', bytes: ALBUM_JPEG, mimeType: 'image/jpeg' });
            } else if (trackPath === paranoidRow) {
              resolve({ kind: 'ok', bytes: PARANOID_WEBP, mimeType: 'image/webp' });
            } else {
              // Sword_B and untaggedGrabBagB have no local cover on disk
              resolve({ kind: 'not-found' });
            }
          });
        });
      },
      createObjectUrl: (b) => `blob:${b.type}-${++seq}`,
      revokeObjectUrl: () => {},
    });

    const notifyCounts = new Map<string, number>();
    for (const p of [...swordRows, paranoidRow, untaggedGrabBagA, untaggedGrabBagB]) {
      notifyCounts.set(p, 0);
      pipeline.subscribe(p, 128, () => {
        notifyCounts.set(p, (notifyCounts.get(p) ?? 0) + 1);
      });
    }

    await pipeline.syncViewport(
      [...swordRows, paranoidRow, untaggedGrabBagA, untaggedGrabBagB],
      [],
      128,
      { deferHostFetch: false },
    );

    // Wave 1 (2 worker lanes): Slot 1 picks the first Age of Winters row, while Slot 2
    // MUST pick the next uncovered distinct album (Paranoid) instead of a 2nd Sword sibling!
    expect(dispatchedOrder).toEqual([swordRows[0], paranoidRow]);

    // Complete ONLY the single first Sword host request -> ALL 11 Sword rows light up at once!
    resolvers.get(swordRows[0]!)!();
    await new Promise((r) => setTimeout(r, 10));
    expect(swordRows.every((p) => typeof pipeline.getCached(p, 128) === 'string')).toBe(true);
    for (const p of swordRows) {
      expect(pipeline.getCached(p, 128)).toContain('image/jpeg');
      expect(notifyCounts.get(p)).toBe(1);
    }
    // Unrelated / generic "Singles" files in Z:\Downloads NEVER borrow Age of Winters!
    expect(pipeline.getCached(untaggedGrabBagA, 128)).toBeUndefined();
    expect(pipeline.getCached(untaggedGrabBagB, 128)).toBeUndefined();

    // Next available slot dispatches uncovered grab-bag rows ahead of already-previewed Sword siblings
    expect(dispatchedOrder[2]).toBe(untaggedGrabBagA);
    resolvers.get(paranoidRow)!();
    await new Promise((r) => setTimeout(r, 10));
    expect(pipeline.getCached(paranoidRow, 128)).toContain('image/webp');

    // Drain remaining background verification tasks
    for (let guard = 0; guard < 20; guard++) {
      let progressed = false;
      for (const [k, fn] of Array.from(resolvers.entries())) {
        resolvers.delete(k);
        fn();
        progressed = true;
      }
      if (!progressed) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 15));

    // 1. Custom embedded PNG on Track 07 overrode the optimistic JPEG preview cleanly!
    expect(pipeline.getCached(customOverrideRow, 128)).toContain('image/png');
    expect(notifyCounts.get(customOverrideRow)).toBe(2);

    // 2. All other 10 Sword rows (both Sword_A with identical JPEG and Sword_B with local 404
    //    borrowing Sword_A's local cover) had ZERO second notifications / ZERO URL flicker!
    for (const p of swordRows) {
      if (p === customOverrideRow) continue;
      expect(pipeline.getCached(p, 128)).toContain('image/jpeg');
      expect(notifyCounts.get(p)).toBe(1);
    }

    // 3. Truthful L2: Sword_B (404 on disk) borrowed Sword_A in L1 but NEVER wrote fake L2 records!
    for (const p of swordRows) {
      const l2Key = `128:${p.toLowerCase()}`;
      if (p.includes('Sword_B')) {
        expect(store.map.has(l2Key)).toBe(false);
      } else {
        expect(store.map.has(l2Key)).toBe(true);
      }
    }

    // 4. Generic "Singles" in Z:\Downloads: grabBagA got JPEG, grabBagB (404) stayed null (never borrowed grabBagA!)
    expect(pipeline.getCached(untaggedGrabBagA, 128)).toContain('image/jpeg');
    expect(pipeline.getCached(untaggedGrabBagB, 128)).toBeNull();
    pipeline.dispose();
  });

  it('hydrates all split rows of an online-covered album in ONE batched L2 read on cold restart even mid-scroll (0 host fetches)', async () => {
    const store = new MemoryArtworkStore();
    const onlineProvider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('https://itunes.apple.com/search')) {
          return new Response(
            JSON.stringify({
              resultCount: 1,
              results: [
                {
                  artistName: 'The Sword',
                  collectionName: 'Age of Winters',
                  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/sw/100x100bb.jpg',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const rows = Array.from(
      { length: 8 },
      (_, i) => `Z:\\Musik\\The Sword\\Age of Winters\\0${i + 1}.flac`,
    );

    let seq = 0;
    const p1 = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({ artist: 'The Sword', album: 'Age of Winters' }),
      fetchBinary: async (): Promise<ArtworkFetchResult> => ({ kind: 'not-found' }),
      createObjectUrl: () => `blob:sw1-${++seq}`,
      revokeObjectUrl: () => {},
    });

    await p1.syncViewport([rows[0]!], [], 128);
    await new Promise((r) => setTimeout(r, 30));
    expect(typeof p1.getCached(rows[0]!, 128)).toBe('string');
    p1.dispose();

    // Cold restart: RAM is empty, L2 holds ONLY online:512:... and online:128:... (0 per-track keys!).
    // Scrolling across all 8 split rows (`deferHostFetch: true`) hydrates ALL 8 rows in 1 batch!
    let restartHostCalls = 0;
    let batchReads = 0;
    const origGetBatch = store.getBatch.bind(store);
    store.getBatch = async (keys) => {
      batchReads += 1;
      return origGetBatch(keys);
    };

    const p2 = new ArtworkCachePipeline({
      store,
      onlineProvider,
      onlineFallbackEnabled: true,
      resolveOnlineMetadata: () => ({ artist: 'The Sword', album: 'Age of Winters' }),
      fetchBinary: async (): Promise<ArtworkFetchResult> => {
        restartHostCalls += 1;
        return { kind: 'not-found' };
      },
      createObjectUrl: () => `blob:sw2-${++seq}`,
      revokeObjectUrl: () => {},
    });

    await p2.syncViewport(rows, [], 128, { deferHostFetch: true });
    expect(batchReads).toBe(1);
    expect(restartHostCalls).toBe(0);
    for (const r of rows) {
      expect(p2.getCached(r, 128)).toMatch(/^blob:sw2-/);
    }
    p2.dispose();
  });

  it('enforces a single concurrent probe while circuit breaker is half-open (F17)', async () => {
    let mono = 10_000;
    let tripping = true;
    let probeFetches = 0;
    let releaseProbe!: () => void;

    const provider = new OnlineArtworkProvider({
      minIntervalMs: 0,
      breakerThreshold: 1,
      breakerCooldownMs: 1_000,
      monoNow: () => mono,
      fetchImpl: (async () => {
        if (tripping) {
          return new Response('Service Unavailable', { status: 503 });
        }
        probeFetches += 1;
        await new Promise<void>((r) => { releaseProbe = r; });
        return new Response(VALID_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    const tripRes = await provider.resolve(
      { artist: 'Trip', album: 'One', mbReleaseGroupId: '11111111-2222-4333-8444-555555555555' },
      512,
    );
    expect(tripRes.kind).toBe('transient-error');
    expect(provider.getStats().circuitState).toBe('open');
    tripping = false;

    // Advance past cooldown -> half-open; dispatch 2 distinct albums concurrently
    mono += 1_500;
    const p1 = provider.resolve(
      { artist: 'ProbeA', album: 'AlbA', mbReleaseGroupId: '22222222-2222-4333-8444-555555555555' },
      512,
    );
    const p2 = provider.resolve(
      { artist: 'ProbeB', album: 'AlbB', mbReleaseGroupId: '33333333-2222-4333-8444-555555555555' },
      512,
    );

    expect(await p2).toEqual({ kind: 'circuit-open' });
    expect(probeFetches).toBe(1);
    releaseProbe();
    expect((await p1).kind).toBe('ok');
    expect(provider.getStats().circuitState).toBe('closed');
    provider.dispose();
  });
});
