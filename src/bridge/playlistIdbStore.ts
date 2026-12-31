/**
 * Bounded persistent L2 snapshot store for active playlist tracks in IndexedDB.
 *
 * Strictly derived read cache: every snapshot is keyed by `playlistGuid` and
 * validated against a live `<1 ms` host SoR probe `(playlistGuid, contentVersion, total)`
 * before being served. Never persists unversioned or partial playlists.
 *
 * Stores tracks in a compact columnar + string-interned TypedArray layout (`compact-v1`),
 * eliminating per-track JS object headers, duplicated `id`/`path` strings, and repeated
 * album/artist/directory strings (~5× smaller on disk and markedly faster structured clone).
 *
 * Steady-state bounds: max 2 playlist snapshots, max 100,000 tracks per snapshot.
 */

import type { PlaylistSummary, Track } from '../domain/types';

const PLAYLIST_IDB_NAME = 'spotifoo-next-playlist-cache-v1';
const PLAYLIST_IDB_VERSION = 5;
const PLAYLIST_IDB_STORE = 'snapshots';
const MAX_PERSISTED_PLAYLISTS = 2;
const MAX_PERSISTED_TRACKS = 100_000;

export interface StoredPlaylistSnapshot {
  readonly playlistGuid: string;
  readonly playlistId?: number;
  readonly contentVersion: string;
  readonly total: number;
  readonly tracks: readonly Track[];
  readonly playlists?: readonly PlaylistSummary[];
  readonly savedAtMs: number;
}

export interface PersistentPlaylistStore {
  readonly isPersistent: boolean;
  /** Warms the IndexedDB connection early so subsequent reads pay zero open latency. */
  warmup(): void;
  /** Returns the most recently saved playlist snapshot (for instant optimistic cold boot). */
  getLatest(): Promise<StoredPlaylistSnapshot | null>;
  get(playlistGuid: string): Promise<StoredPlaylistSnapshot | null>;
  put(snapshot: StoredPlaylistSnapshot): Promise<void>;
  /** Removes a persisted snapshot when its playlist is deleted or cleared so it never resurrects on boot. */
  delete?(playlistGuid: string): Promise<void>;
  close(): void;
}

export interface SparseU32Column {
  readonly idx: Uint32Array;
  readonly val: Uint32Array;
}

export type OptionalU32Column = Uint32Array | SparseU32Column;

export interface PackedTrackTable {
  readonly n: number;
  readonly dirs: string[];
  readonly strings: string[];
  readonly dirIdx: Uint32Array;
  readonly fileNames: string | string[];
  readonly titles: string | string[];
  readonly artist: Uint32Array;
  readonly albumArtist: Uint32Array;
  readonly album: Uint32Array;
  readonly date: Uint32Array;
  readonly genre: Uint32Array;
  readonly codec: Uint32Array;
  readonly trackNumber: Int32Array;
  readonly discNumber: Int32Array;
  readonly duration: Float64Array;
  readonly bitrate: Uint32Array;
  readonly rating: Uint8Array;
  readonly playCount: Uint32Array;
  readonly playlistIndex?: Int32Array;
  readonly subsong?: OptionalU32Column;
  readonly sampleRate?: OptionalU32Column;
  readonly bitDepth?: OptionalU32Column;
  readonly customId?: OptionalU32Column;
  readonly directory?: OptionalU32Column;
  readonly artworkUrl?: OptionalU32Column;
  readonly mbReleaseGroupId?: OptionalU32Column;
  readonly mbAlbumId?: OptionalU32Column;
  readonly label?: OptionalU32Column;
  readonly catalogNumber?: OptionalU32Column;
  readonly media?: OptionalU32Column;
  readonly releaseCountry?: OptionalU32Column;
  readonly originalDate?: OptionalU32Column;
  readonly dynamicRange?: OptionalU32Column;
  readonly replaygainAlbumGain?: OptionalU32Column;
  readonly replaygainAlbumPeak?: OptionalU32Column;
  readonly comment?: OptionalU32Column;
  readonly rawDisc?: OptionalU32Column;
  readonly discSubtitle?: OptionalU32Column;
  readonly rawTrack?: OptionalU32Column;
}

interface StoredCompactPlaylistRecord {
  readonly format: 'compact-v1';
  readonly playlistGuid: string;
  readonly playlistId?: number;
  readonly contentVersion: string;
  readonly total: number;
  readonly packed: PackedTrackTable;
  readonly playlists?: readonly PlaylistSummary[];
  readonly savedAtMs: number;
}

function packOptionalU32(
  indices: number[],
  values: number[],
  total: number,
): OptionalU32Column | undefined {
  const count = indices.length;
  if (count === 0) return undefined;
  if (count * 2 >= total) {
    const dense = new Uint32Array(total);
    for (let i = 0; i < count; i++) {
      dense[indices[i]!] = values[i]!;
    }
    return dense;
  }
  return {
    idx: Uint32Array.from(indices),
    val: Uint32Array.from(values),
  };
}

function packStringColumn(arr: string[]): string | string[] {
  for (let i = 0; i < arr.length; i++) {
    if (arr[i]!.indexOf('\0') >= 0) return arr;
  }
  return arr.join('\0');
}

function unpackStringColumn(col: string | string[], n: number): string[] | null {
  if (Array.isArray(col)) {
    return col.length === n ? col : null;
  }
  if (typeof col !== 'string') return null;
  if (n === 0) return [];
  const parts = col.split('\0');
  return parts.length === n ? parts : null;
}

interface ColumnReader {
  read(pos: number): number;
}

function makeColumnReader(col: OptionalU32Column | undefined): ColumnReader | null {
  if (!col) return null;
  if (col instanceof Uint32Array) {
    return {
      read(pos: number): number {
        return col[pos]!;
      },
    };
  }
  const idx = col.idx;
  const val = col.val;
  let cursor = 0;
  const len = idx.length;
  return {
    read(pos: number): number {
      while (cursor < len && idx[cursor]! < pos) {
        cursor++;
      }
      if (cursor < len && idx[cursor] === pos) {
        return val[cursor++]!;
      }
      return 0;
    },
  };
}

function isValidOptionalU32Column(col: unknown, n: number): boolean {
  if (col === undefined) return true;
  if (col instanceof Uint32Array) return col.length === n;
  if (typeof col === 'object' && col !== null) {
    const c = col as Partial<SparseU32Column>;
    return (
      c.idx instanceof Uint32Array &&
      c.val instanceof Uint32Array &&
      c.idx.length === c.val.length &&
      c.idx.length <= n
    );
  }
  return false;
}

export function encodeTracksForIdb(tracks: readonly Track[]): PackedTrackTable {
  const n = tracks.length;
  const dirs: string[] = [''];
  const dirMap = new Map<string, number>([['', 0]]);
  const strings: string[] = [''];
  const strMap = new Map<string, number>([['', 0]]);

  const internDir = (d: string): number => {
    let id = dirMap.get(d);
    if (id === undefined) {
      id = dirs.length;
      dirs.push(d);
      dirMap.set(d, id);
    }
    return id;
  };

  const internStr = (s: string): number => {
    let id = strMap.get(s);
    if (id === undefined) {
      id = strings.length;
      strings.push(s);
      strMap.set(s, id);
    }
    return id;
  };

  const dirIdx = new Uint32Array(n);
  const fileNames = new Array<string>(n);
  const titles = new Array<string>(n);
  const artist = new Uint32Array(n);
  const albumArtist = new Uint32Array(n);
  const album = new Uint32Array(n);
  const date = new Uint32Array(n);
  const genre = new Uint32Array(n);
  const codec = new Uint32Array(n);
  const trackNumber = new Int32Array(n);
  const discNumber = new Int32Array(n);
  const duration = new Float64Array(n);
  const bitrate = new Uint32Array(n);
  const rating = new Uint8Array(n);
  const playCount = new Uint32Array(n);

  let nonSequentialIndex = false;
  const subsongIdx: number[] = [];
  const subsongVal: number[] = [];
  const sampleRateIdx: number[] = [];
  const sampleRateVal: number[] = [];
  const bitDepthIdx: number[] = [];
  const bitDepthVal: number[] = [];
  const customIdIdx: number[] = [];
  const customIdVal: number[] = [];
  const directoryIdx: number[] = [];
  const directoryVal: number[] = [];
  const artworkUrlIdx: number[] = [];
  const artworkUrlVal: number[] = [];
  const mbReleaseGroupIdIdx: number[] = [];
  const mbReleaseGroupIdVal: number[] = [];
  const mbAlbumIdIdx: number[] = [];
  const mbAlbumIdVal: number[] = [];
  const labelIdx: number[] = [];
  const labelVal: number[] = [];
  const catalogNumberIdx: number[] = [];
  const catalogNumberVal: number[] = [];
  const mediaIdx: number[] = [];
  const mediaVal: number[] = [];
  const releaseCountryIdx: number[] = [];
  const releaseCountryVal: number[] = [];
  const originalDateIdx: number[] = [];
  const originalDateVal: number[] = [];
  const dynamicRangeIdx: number[] = [];
  const dynamicRangeVal: number[] = [];
  const replaygainAlbumGainIdx: number[] = [];
  const replaygainAlbumGainVal: number[] = [];
  const replaygainAlbumPeakIdx: number[] = [];
  const replaygainAlbumPeakVal: number[] = [];
  const commentIdx: number[] = [];
  const commentVal: number[] = [];
  const rawDiscIdx: number[] = [];
  const rawDiscVal: number[] = [];
  const discSubtitleIdx: number[] = [];
  const discSubtitleVal: number[] = [];
  const rawTrackIdx: number[] = [];
  const rawTrackVal: number[] = [];

  for (let i = 0; i < n; i++) {
    const t = tracks[i]!;
    if (t.playlistIndex !== i) nonSequentialIndex = true;

    const p = t.path;
    const sep = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
    if (sep >= 0) {
      dirIdx[i] = internDir(p.slice(0, sep + 1));
      fileNames[i] = p.slice(sep + 1);
    } else {
      dirIdx[i] = 0;
      fileNames[i] = p;
    }

    titles[i] = t.title;
    artist[i] = internStr(t.artist);
    albumArtist[i] = internStr(t.albumArtist);
    album[i] = internStr(t.album);
    date[i] = internStr(t.date);
    genre[i] = internStr(t.genre);
    codec[i] = internStr(t.codec);
    trackNumber[i] = t.trackNumber;
    discNumber[i] = t.discNumber;
    duration[i] = t.duration;
    bitrate[i] = t.bitrate;
    rating[i] = t.rating;
    playCount[i] = t.playCount;

    const sub = typeof t.subsong === 'number' && t.subsong > 0 ? t.subsong : 0;
    if (sub > 0) {
      subsongIdx.push(i);
      subsongVal.push(sub);
    }
    const defaultId = sub > 0 ? `${p}|subsong:${sub}` : p;
    if (t.id !== defaultId) {
      customIdIdx.push(i);
      customIdVal.push(internStr(t.id));
    }

    if (typeof t.sampleRate === 'number' && t.sampleRate > 0) {
      sampleRateIdx.push(i);
      sampleRateVal.push(t.sampleRate);
    }
    if (typeof t.bitDepth === 'number' && t.bitDepth > 0) {
      bitDepthIdx.push(i);
      bitDepthVal.push(t.bitDepth);
    }
    if (t.directory) {
      directoryIdx.push(i);
      directoryVal.push(internStr(t.directory));
    }
    if (t.artworkUrl) {
      artworkUrlIdx.push(i);
      artworkUrlVal.push(internStr(t.artworkUrl));
    }
    if (t.mbReleaseGroupId) {
      mbReleaseGroupIdIdx.push(i);
      mbReleaseGroupIdVal.push(internStr(t.mbReleaseGroupId));
    }
    if (t.mbAlbumId) {
      mbAlbumIdIdx.push(i);
      mbAlbumIdVal.push(internStr(t.mbAlbumId));
    }
    if (t.label) {
      labelIdx.push(i);
      labelVal.push(internStr(t.label));
    }
    if (t.catalogNumber) {
      catalogNumberIdx.push(i);
      catalogNumberVal.push(internStr(t.catalogNumber));
    }
    if (t.media) {
      mediaIdx.push(i);
      mediaVal.push(internStr(t.media));
    }
    if (t.releaseCountry) {
      releaseCountryIdx.push(i);
      releaseCountryVal.push(internStr(t.releaseCountry));
    }
    if (t.originalDate) {
      originalDateIdx.push(i);
      originalDateVal.push(internStr(t.originalDate));
    }
    if (t.dynamicRange) {
      dynamicRangeIdx.push(i);
      dynamicRangeVal.push(internStr(t.dynamicRange));
    }
    if (t.replaygainAlbumGain) {
      replaygainAlbumGainIdx.push(i);
      replaygainAlbumGainVal.push(internStr(t.replaygainAlbumGain));
    }
    if (t.replaygainAlbumPeak) {
      replaygainAlbumPeakIdx.push(i);
      replaygainAlbumPeakVal.push(internStr(t.replaygainAlbumPeak));
    }
    if (t.comment) {
      commentIdx.push(i);
      commentVal.push(internStr(t.comment));
    }
    if (t.rawDisc) {
      rawDiscIdx.push(i);
      rawDiscVal.push(internStr(t.rawDisc));
    }
    if (t.discSubtitle) {
      discSubtitleIdx.push(i);
      discSubtitleVal.push(internStr(t.discSubtitle));
    }
    if (t.rawTrack) {
      rawTrackIdx.push(i);
      rawTrackVal.push(internStr(t.rawTrack));
    }
  }

  let playlistIndex: Int32Array | undefined;
  if (nonSequentialIndex) {
    playlistIndex = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      playlistIndex[i] = tracks[i]!.playlistIndex;
    }
  }

  const subsong = packOptionalU32(subsongIdx, subsongVal, n);
  const sampleRate = packOptionalU32(sampleRateIdx, sampleRateVal, n);
  const bitDepth = packOptionalU32(bitDepthIdx, bitDepthVal, n);
  const customId = packOptionalU32(customIdIdx, customIdVal, n);
  const directory = packOptionalU32(directoryIdx, directoryVal, n);
  const artworkUrl = packOptionalU32(artworkUrlIdx, artworkUrlVal, n);
  const mbReleaseGroupId = packOptionalU32(mbReleaseGroupIdIdx, mbReleaseGroupIdVal, n);
  const mbAlbumId = packOptionalU32(mbAlbumIdIdx, mbAlbumIdVal, n);
  const label = packOptionalU32(labelIdx, labelVal, n);
  const catalogNumber = packOptionalU32(catalogNumberIdx, catalogNumberVal, n);
  const media = packOptionalU32(mediaIdx, mediaVal, n);
  const releaseCountry = packOptionalU32(releaseCountryIdx, releaseCountryVal, n);
  const originalDate = packOptionalU32(originalDateIdx, originalDateVal, n);
  const dynamicRange = packOptionalU32(dynamicRangeIdx, dynamicRangeVal, n);
  const replaygainAlbumGain = packOptionalU32(
    replaygainAlbumGainIdx,
    replaygainAlbumGainVal,
    n,
  );
  const replaygainAlbumPeak = packOptionalU32(
    replaygainAlbumPeakIdx,
    replaygainAlbumPeakVal,
    n,
  );
  const comment = packOptionalU32(commentIdx, commentVal, n);
  const rawDisc = packOptionalU32(rawDiscIdx, rawDiscVal, n);
  const discSubtitle = packOptionalU32(discSubtitleIdx, discSubtitleVal, n);
  const rawTrack = packOptionalU32(rawTrackIdx, rawTrackVal, n);

  return {
    n,
    dirs,
    strings,
    dirIdx,
    fileNames: packStringColumn(fileNames),
    titles: packStringColumn(titles),
    artist,
    albumArtist,
    album,
    date,
    genre,
    codec,
    trackNumber,
    discNumber,
    duration,
    bitrate,
    rating,
    playCount,
    ...(playlistIndex ? { playlistIndex } : {}),
    ...(subsong ? { subsong } : {}),
    ...(sampleRate ? { sampleRate } : {}),
    ...(bitDepth ? { bitDepth } : {}),
    ...(customId ? { customId } : {}),
    ...(directory ? { directory } : {}),
    ...(artworkUrl ? { artworkUrl } : {}),
    ...(mbReleaseGroupId ? { mbReleaseGroupId } : {}),
    ...(mbAlbumId ? { mbAlbumId } : {}),
    ...(label ? { label } : {}),
    ...(catalogNumber ? { catalogNumber } : {}),
    ...(media ? { media } : {}),
    ...(releaseCountry ? { releaseCountry } : {}),
    ...(originalDate ? { originalDate } : {}),
    ...(dynamicRange ? { dynamicRange } : {}),
    ...(replaygainAlbumGain ? { replaygainAlbumGain } : {}),
    ...(replaygainAlbumPeak ? { replaygainAlbumPeak } : {}),
    ...(comment ? { comment } : {}),
    ...(rawDisc ? { rawDisc } : {}),
    ...(discSubtitle ? { discSubtitle } : {}),
    ...(rawTrack ? { rawTrack } : {}),
  };
}

export function decodeTracksFromIdb(packed: PackedTrackTable): Track[] | null {
  if (!packed || typeof packed !== 'object') return null;
  const n = packed.n;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_PERSISTED_TRACKS) {
    return null;
  }
  if (
    !Array.isArray(packed.dirs) ||
    !Array.isArray(packed.strings) ||
    !(packed.dirIdx instanceof Uint32Array) ||
    packed.dirIdx.length !== n ||
    !(packed.artist instanceof Uint32Array) ||
    packed.artist.length !== n ||
    !(packed.albumArtist instanceof Uint32Array) ||
    packed.albumArtist.length !== n ||
    !(packed.album instanceof Uint32Array) ||
    packed.album.length !== n ||
    !(packed.date instanceof Uint32Array) ||
    packed.date.length !== n ||
    !(packed.genre instanceof Uint32Array) ||
    packed.genre.length !== n ||
    !(packed.codec instanceof Uint32Array) ||
    packed.codec.length !== n ||
    !(packed.trackNumber instanceof Int32Array) ||
    packed.trackNumber.length !== n ||
    !(packed.discNumber instanceof Int32Array) ||
    packed.discNumber.length !== n ||
    !(packed.duration instanceof Float64Array) ||
    packed.duration.length !== n ||
    !(packed.bitrate instanceof Uint32Array) ||
    packed.bitrate.length !== n ||
    !(packed.rating instanceof Uint8Array) ||
    packed.rating.length !== n ||
    !(packed.playCount instanceof Uint32Array) ||
    packed.playCount.length !== n
  ) {
    return null;
  }
  if (
    packed.playlistIndex !== undefined &&
    (!(packed.playlistIndex instanceof Int32Array) || packed.playlistIndex.length !== n)
  ) {
    return null;
  }
  if (
    !isValidOptionalU32Column(packed.subsong, n) ||
    !isValidOptionalU32Column(packed.sampleRate, n) ||
    !isValidOptionalU32Column(packed.bitDepth, n) ||
    !isValidOptionalU32Column(packed.customId, n) ||
    !isValidOptionalU32Column(packed.directory, n) ||
    !isValidOptionalU32Column(packed.artworkUrl, n) ||
    !isValidOptionalU32Column(packed.mbReleaseGroupId, n) ||
    !isValidOptionalU32Column(packed.mbAlbumId, n) ||
    !isValidOptionalU32Column(packed.label, n) ||
    !isValidOptionalU32Column(packed.catalogNumber, n) ||
    !isValidOptionalU32Column(packed.media, n) ||
    !isValidOptionalU32Column(packed.releaseCountry, n) ||
    !isValidOptionalU32Column(packed.originalDate, n) ||
    !isValidOptionalU32Column(packed.dynamicRange, n) ||
    !isValidOptionalU32Column(packed.replaygainAlbumGain, n) ||
    !isValidOptionalU32Column(packed.replaygainAlbumPeak, n) ||
    !isValidOptionalU32Column(packed.comment, n) ||
    !isValidOptionalU32Column(packed.rawDisc, n) ||
    !isValidOptionalU32Column(packed.discSubtitle, n) ||
    !isValidOptionalU32Column(packed.rawTrack, n)
  ) {
    return null;
  }

  const fileNames = unpackStringColumn(packed.fileNames, n);
  const titles = unpackStringColumn(packed.titles, n);
  if (!fileNames || !titles) return null;

  const {
    dirs,
    strings,
    dirIdx,
    artist,
    albumArtist,
    album,
    date,
    genre,
    codec,
    trackNumber,
    discNumber,
    duration,
    bitrate,
    rating,
    playCount,
    playlistIndex,
  } = packed;

  const subsongR = makeColumnReader(packed.subsong);
  const sampleRateR = makeColumnReader(packed.sampleRate);
  const bitDepthR = makeColumnReader(packed.bitDepth);
  const customIdR = makeColumnReader(packed.customId);
  const directoryR = makeColumnReader(packed.directory);
  const artworkUrlR = makeColumnReader(packed.artworkUrl);
  const mbReleaseGroupIdR = makeColumnReader(packed.mbReleaseGroupId);
  const mbAlbumIdR = makeColumnReader(packed.mbAlbumId);
  const labelR = makeColumnReader(packed.label);
  const catalogNumberR = makeColumnReader(packed.catalogNumber);
  const mediaR = makeColumnReader(packed.media);
  const releaseCountryR = makeColumnReader(packed.releaseCountry);
  const originalDateR = makeColumnReader(packed.originalDate);
  const dynamicRangeR = makeColumnReader(packed.dynamicRange);
  const replaygainAlbumGainR = makeColumnReader(packed.replaygainAlbumGain);
  const replaygainAlbumPeakR = makeColumnReader(packed.replaygainAlbumPeak);
  const commentR = makeColumnReader(packed.comment);
  const rawDiscR = makeColumnReader(packed.rawDisc);
  const discSubtitleR = makeColumnReader(packed.discSubtitle);
  const rawTrackR = makeColumnReader(packed.rawTrack);

  const out = new Array<Track>(n);
  for (let i = 0; i < n; i++) {
    const dId = dirIdx[i]!;
    const path = dId === 0 ? fileNames[i]! : dirs[dId]! + fileNames[i]!;
    const sub = subsongR ? subsongR.read(i) : 0;
    const cid = customIdR ? customIdR.read(i) : 0;
    const id = cid !== 0 ? strings[cid]! : sub > 0 ? `${path}|subsong:${sub}` : path;
    const sr = sampleRateR ? sampleRateR.read(i) : 0;
    const bd = bitDepthR ? bitDepthR.read(i) : 0;
    const dirStrId = directoryR ? directoryR.read(i) : 0;
    const artStrId = artworkUrlR ? artworkUrlR.read(i) : 0;
    const mbRgId = mbReleaseGroupIdR ? mbReleaseGroupIdR.read(i) : 0;
    const mbAlbId = mbAlbumIdR ? mbAlbumIdR.read(i) : 0;
    const lblId = labelR ? labelR.read(i) : 0;
    const catId = catalogNumberR ? catalogNumberR.read(i) : 0;
    const medId = mediaR ? mediaR.read(i) : 0;
    const ctryId = releaseCountryR ? releaseCountryR.read(i) : 0;
    const origId = originalDateR ? originalDateR.read(i) : 0;
    const drId = dynamicRangeR ? dynamicRangeR.read(i) : 0;
    const rgGainId = replaygainAlbumGainR ? replaygainAlbumGainR.read(i) : 0;
    const rgPeakId = replaygainAlbumPeakR ? replaygainAlbumPeakR.read(i) : 0;
    const cmtId = commentR ? commentR.read(i) : 0;
    const rDiscId = rawDiscR ? rawDiscR.read(i) : 0;
    const dSubId = discSubtitleR ? discSubtitleR.read(i) : 0;
    const rTrkId = rawTrackR ? rawTrackR.read(i) : 0;

    out[i] = {
      id,
      playlistIndex: playlistIndex ? playlistIndex[i]! : i,
      path,
      subsong: sub,
      directory: dirStrId !== 0 ? strings[dirStrId]! : undefined,
      title: titles[i]!,
      artist: strings[artist[i]!]!,
      albumArtist: strings[albumArtist[i]!]!,
      album: strings[album[i]!]!,
      trackNumber: trackNumber[i]!,
      discNumber: discNumber[i]!,
      date: strings[date[i]!]!,
      genre: strings[genre[i]!]!,
      duration: duration[i]!,
      bitrate: bitrate[i]!,
      codec: strings[codec[i]!]!,
      sampleRate: sr > 0 ? sr : undefined,
      bitDepth: bd > 0 ? bd : undefined,
      rating: rating[i]!,
      playCount: playCount[i]!,
      artworkUrl: artStrId !== 0 ? strings[artStrId]! : undefined,
      mbReleaseGroupId: mbRgId !== 0 ? strings[mbRgId]! : undefined,
      mbAlbumId: mbAlbId !== 0 ? strings[mbAlbId]! : undefined,
      label: lblId !== 0 ? strings[lblId]! : undefined,
      catalogNumber: catId !== 0 ? strings[catId]! : undefined,
      media: medId !== 0 ? strings[medId]! : undefined,
      releaseCountry: ctryId !== 0 ? strings[ctryId]! : undefined,
      originalDate: origId !== 0 ? strings[origId]! : undefined,
      dynamicRange: drId !== 0 ? strings[drId]! : undefined,
      replaygainAlbumGain: rgGainId !== 0 ? strings[rgGainId]! : undefined,
      replaygainAlbumPeak: rgPeakId !== 0 ? strings[rgPeakId]! : undefined,
      comment: cmtId !== 0 ? strings[cmtId]! : undefined,
      rawDisc: rDiscId !== 0 ? strings[rDiscId]! : undefined,
      discSubtitle: dSubId !== 0 ? strings[dSubId]! : undefined,
      rawTrack: rTrkId !== 0 ? strings[rTrkId]! : undefined,
    };
  }
  return out;
}

function decodeStoredRecord(raw: unknown): StoredPlaylistSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<StoredCompactPlaylistRecord & StoredPlaylistSnapshot>;
  if (
    typeof rec.playlistGuid !== 'string' ||
    typeof rec.contentVersion !== 'string' ||
    typeof rec.total !== 'number' ||
    rec.total <= 0
  ) {
    return null;
  }
  if (rec.format === 'compact-v1' && rec.packed) {
    const tracks = decodeTracksFromIdb(rec.packed);
    if (!tracks || tracks.length !== rec.total) return null;
    return {
      playlistGuid: rec.playlistGuid,
      playlistId: rec.playlistId,
      contentVersion: rec.contentVersion,
      total: rec.total,
      tracks,
      playlists: rec.playlists,
      savedAtMs: typeof rec.savedAtMs === 'number' ? rec.savedAtMs : 0,
    };
  }
  // Fallback for any legacy uncompressed record
  if (Array.isArray(rec.tracks) && rec.tracks.length === rec.total) {
    return rec as StoredPlaylistSnapshot;
  }
  return null;
}

class NoopPlaylistStore implements PersistentPlaylistStore {
  readonly isPersistent = false;
  warmup(): void {}
  async getLatest(): Promise<null> {
    return null;
  }
  async get(): Promise<null> {
    return null;
  }
  async put(): Promise<void> {}
  async delete(): Promise<void> {}
  close(): void {}
}

class IndexedDbPlaylistStore implements PersistentPlaylistStore {
  readonly isPersistent = true;
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private closed = false;

  warmup(): void {
    if (!this.closed) {
      void this.openDb();
    }
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (this.closed) return Promise.resolve(null);
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(PLAYLIST_IDB_NAME, PLAYLIST_IDB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = req.result;
          if (!db.objectStoreNames.contains(PLAYLIST_IDB_STORE)) {
            const store = db.createObjectStore(PLAYLIST_IDB_STORE, { keyPath: 'playlistGuid' });
            store.createIndex('savedAtMs', 'savedAtMs', { unique: false });
          } else if (ev.oldVersion < PLAYLIST_IDB_VERSION) {
            // Invalidate pre-v5 snapshots on schema upgrade (adds ReplayGain album columns).
            req.transaction?.objectStore(PLAYLIST_IDB_STORE).clear();
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          if (this.closed) {
            try {
              db.close();
            } catch {
              // Ignore close errors
            }
            this.dbPromise = null;
            resolve(null);
            return;
          }
          db.onversionchange = () => {
            try {
              db.close();
            } catch {
              // Ignore close errors
            }
            this.dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          this.dbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          // Clear cached promise so a transient upgrade lock does not permanently disable L2.
          this.dbPromise = null;
          resolve(null);
        };
      } catch {
        this.dbPromise = null;
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  async getLatest(): Promise<StoredPlaylistSnapshot | null> {
    if (this.closed) return null;
    const db = await this.openDb();
    if (!db) return null;

    return new Promise<StoredPlaylistSnapshot | null>((resolve) => {
      try {
        const tx = db.transaction(PLAYLIST_IDB_STORE, 'readonly');
        const idx = tx.objectStore(PLAYLIST_IDB_STORE).index('savedAtMs');
        const req = idx.openCursor(null, 'prev');
        req.onsuccess = () => {
          const cursor = req.result;
          resolve(decodeStoredRecord(cursor?.value));
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async get(playlistGuid: string): Promise<StoredPlaylistSnapshot | null> {
    if (!playlistGuid || this.closed) return null;
    const db = await this.openDb();
    if (!db) return null;

    return new Promise<StoredPlaylistSnapshot | null>((resolve) => {
      try {
        const tx = db.transaction(PLAYLIST_IDB_STORE, 'readonly');
        const store = tx.objectStore(PLAYLIST_IDB_STORE);
        const req = store.get(playlistGuid);
        req.onsuccess = () => {
          resolve(decodeStoredRecord(req.result));
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async put(snapshot: StoredPlaylistSnapshot): Promise<void> {
    if (
      this.closed ||
      !snapshot.playlistGuid ||
      !snapshot.contentVersion ||
      snapshot.total <= 0 ||
      snapshot.tracks.length !== snapshot.total ||
      snapshot.tracks.length > MAX_PERSISTED_TRACKS
    ) {
      return;
    }
    const db = await this.openDb();
    if (!db) return;

    const record: StoredCompactPlaylistRecord = {
      format: 'compact-v1',
      playlistGuid: snapshot.playlistGuid,
      ...(snapshot.playlistId !== undefined ? { playlistId: snapshot.playlistId } : {}),
      contentVersion: snapshot.contentVersion,
      total: snapshot.total,
      packed: encodeTracksForIdb(snapshot.tracks),
      ...(snapshot.playlists ? { playlists: snapshot.playlists } : {}),
      savedAtMs: snapshot.savedAtMs,
    };

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(PLAYLIST_IDB_STORE, 'readwrite');
        const store = tx.objectStore(PLAYLIST_IDB_STORE);
        store.put(record);

        // Enforce steady-state bound (keep at most MAX_PERSISTED_PLAYLISTS newest snapshots)
        const idx = store.index('savedAtMs');
        const keysReq = idx.getAllKeys();
        keysReq.onsuccess = () => {
          const keys = keysReq.result;
          const excess = keys.length - MAX_PERSISTED_PLAYLISTS;
          for (let i = 0; i < excess; i++) {
            store.delete(keys[i]!);
          }
        };

        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async delete(playlistGuid: string): Promise<void> {
    if (!playlistGuid || this.closed) return;
    const db = await this.openDb();
    if (!db || this.closed) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(PLAYLIST_IDB_STORE, 'readwrite');
        tx.objectStore(PLAYLIST_IDB_STORE).delete(playlistGuid);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  close(): void {
    this.closed = true;
    const pending = this.dbPromise;
    this.dbPromise = null;
    if (pending) {
      void pending.then((db) => {
        try {
          db?.close();
        } catch {
          // Ignore close errors
        }
      });
    }
  }
}

export function createIndexedDbPlaylistStore(): PersistentPlaylistStore {
  if (typeof indexedDB === 'undefined') {
    return new NoopPlaylistStore();
  }
  return new IndexedDbPlaylistStore();
}
