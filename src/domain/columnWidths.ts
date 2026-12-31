import type { Track } from './types';

export type ResizableColumn = 'artist' | 'plays' | 'codec' | 'duration';

export type ColumnWidthsEm = Partial<Record<ResizableColumn, number>>;

export interface ColumnBounds {
  readonly minEm: number;
  readonly maxEm: number;
  readonly defaultEm: number;
  /** Extra horizontal padding in em added around measured text during auto-fit. */
  readonly paddingEm: number;
}

export const RESIZABLE_COLUMNS: readonly ResizableColumn[] = [
  'artist',
  'plays',
  'codec',
  'duration',
];

export const COLUMN_WIDTH_BOUNDS: Readonly<Record<ResizableColumn, ColumnBounds>> = {
  artist: { minEm: 6.0, maxEm: 36.0, defaultEm: 14.0, paddingEm: 1.4 },
  plays: { minEm: 3.4, maxEm: 9.0, defaultEm: 4.85, paddingEm: 1.8 },
  codec: { minEm: 5.5, maxEm: 18.0, defaultEm: 8.4, paddingEm: 1.2 },
  duration: { minEm: 3.2, maxEm: 8.0, defaultEm: 4.1, paddingEm: 1.2 },
};

export function clampColumnEm(col: ResizableColumn, valueEm: number): number {
  const { minEm, maxEm } = COLUMN_WIDTH_BOUNDS[col];
  if (!Number.isFinite(valueEm)) return COLUMN_WIDTH_BOUNDS[col].defaultEm;
  const clamped = Math.max(minEm, Math.min(maxEm, valueEm));
  return Math.round(clamped * 100) / 100;
}

export function normalizeColumnWidthsEm(raw: unknown): ColumnWidthsEm {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const out: ColumnWidthsEm = {};
  for (const col of RESIZABLE_COLUMNS) {
    const val = src[col];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      out[col] = clampColumnEm(col, val);
    }
  }
  return out;
}

export function hasCustomColumnWidths(widths: ColumnWidthsEm): boolean {
  for (const col of RESIZABLE_COLUMNS) {
    if (typeof widths[col] === 'number') return true;
  }
  return false;
}

/**
 * Samples up to `maxSamples` tracks evenly across `tracks` (O(1) bounded even on 50k playlists)
 * so auto-fit measurement never blocks the UI thread.
 */
export function sampleTracksForAutoFit(
  tracks: readonly Track[],
  maxSamples = 250,
): readonly Track[] {
  if (tracks.length <= maxSamples) return tracks;
  const out: Track[] = [];
  const step = tracks.length / maxSamples;
  for (let i = 0; i < maxSamples; i++) {
    out.push(tracks[Math.floor(i * step)]!);
  }
  return out;
}

export function computeAutoFitEm(
  col: ResizableColumn,
  measuredMaxPx: number,
  rootFontPx: number,
): number {
  const safeRoot = rootFontPx > 0 && Number.isFinite(rootFontPx) ? rootFontPx : 12;
  const { paddingEm } = COLUMN_WIDTH_BOUNDS[col];
  return clampColumnEm(col, measuredMaxPx / safeRoot + paddingEm);
}
