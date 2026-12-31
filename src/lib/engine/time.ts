export function parseTwitchDurationToSec(duration: string): number {
  if (!duration || typeof duration !== "string") return 0;
  const trimmed = duration.trim().toLowerCase();
  if (!trimmed) return 0;

  const match = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!match) return 0;

  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds)
  ) {
    return 0;
  }

  return hours * 3600 + minutes * 60 + seconds;
}

export function formatTwitchTimestamp(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;

  if (hours > 0) {
    return `${hours}h${String(minutes).padStart(2, "0")}m${String(seconds).padStart(2, "0")}s`;
  }
  if (minutes > 0) {
    return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  }
  return `${seconds}s`;
}

export function formatMatchClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function buildTwitchVodUrl(vodId: string, seekSec: number): string {
  return `https://www.twitch.tv/videos/${encodeURIComponent(vodId)}?t=${formatTwitchTimestamp(seekSec)}`;
}

export function formatTwitchEmbedTime(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  return `${hours}h${String(minutes).padStart(2, "0")}m${String(seconds).padStart(2, "0")}s`;
}

export function buildTwitchEmbedUrl(
  vodId: string,
  seekSec: number,
  parentHost: string
): string {
  const time = formatTwitchEmbedTime(seekSec);
  const host = parentHost.trim() || "localhost";
  return `https://player.twitch.tv/?video=${encodeURIComponent(vodId)}&time=${time}&parent=${encodeURIComponent(host)}&autoplay=false`;
}
