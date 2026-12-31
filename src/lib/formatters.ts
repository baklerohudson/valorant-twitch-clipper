import type { IdentityMethod, MatchStatus } from "@/lib/types";

export function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "Unknown";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "Yesterday";
  return `${diffDays}d ago`;
}

export function formatClockMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatDurationSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

export function formatTwitchSeek(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) {
    return `${h}h${String(m).padStart(2, "0")}m${String(s).padStart(2, "0")}s`;
  }
  if (m > 0) {
    return `${m}m${String(s).padStart(2, "0")}s`;
  }
  return `${s}s`;
}

export function formatTwitchEmbedTime(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  return `${h}h${String(m).padStart(2, "0")}m${String(s).padStart(2, "0")}s`;
}

export function matchStatusMeta(status: MatchStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case "enemy_streamer":
      return {
        label: "Streamer on enemy team",
        className:
          "bg-[#8c5bf5]/18 text-[#ccb7ff] border-[#8c5bf5]/40",
      };
    case "both_teams":
      return {
        label: "Streamers on both teams",
        className:
          "bg-[#8c5bf5]/22 text-[#e0d4ff] border-[#8c5bf5]/55",
      };
    case "teammate_streamer":
      return {
        label: "Streamer on your team",
        className:
          "bg-[#0f6f66]/25 text-[#7ee8dc] border-[#1f9e92]/45",
      };
    case "streamer_no_vod":
      return {
        label: "Streamer found · No VOD",
        className:
          "bg-amber-500/15 text-amber-200 border-amber-500/35",
      };
    case "no_streamer":
    default:
      return {
        label: "No streamer found",
        className:
          "bg-[#17233a] text-[#8c98af] border-[#22304a]",
      };
  }
}

export function identityMethodLabel(method: IdentityMethod): string {
  switch (method) {
    case "puuid_registry":
      return "PUUID Registry";
    case "riot_id_registry":
      return "Riot ID Registry";
    case "visual_hud_match":
      return "Visual HUD Match";
    case "ttv_heuristic":
      return "TTV Heuristic";
    case "search_valorant_channel":
      return "Valorant Search";
    case "username_heuristic":
      return "Name Heuristic";
    case "opted_out":
      return "Opted Out";
    case "unmatched":
    default:
      return "Unmatched";
  }
}
