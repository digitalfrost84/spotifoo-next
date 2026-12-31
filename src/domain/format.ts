export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const secStr = secs < 10 ? `0${secs}` : String(secs);
  if (hours > 0) {
    const minStr = mins < 10 ? `0${mins}` : String(mins);
    return `${hours}:${minStr}:${secStr}`;
  }
  return `${mins}:${secStr}`;
}

export function formatDurationSummary(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0 min';
  const totalMins = Math.round(totalSeconds / 60);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) return `${hours} h ${mins} min`;
  return `${Math.max(1, totalMins)} min`;
}

export function formatBitrate(codec: string, bitrate: number): string {
  const cleanCodec = codec.trim().toUpperCase();
  if (cleanCodec && bitrate > 0) return `${cleanCodec} · ${bitrate} kbps`;
  if (cleanCodec) return cleanCodec;
  if (bitrate > 0) return `${bitrate} kbps`;
  return '';
}

export function clampRating(rating: number): number {
  if (!Number.isFinite(rating)) return 0;
  return Math.max(0, Math.min(5, Math.round(rating)));
}
