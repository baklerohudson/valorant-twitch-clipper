import type { TwitchVod } from "@/lib/types";
import { buildTwitchVodUrl, formatTwitchTimestamp } from "./time";

export function computeOverlapSeconds(
  startA: number,
  endA: number,
  startB: number,
  endB: number
): number {
  const overlapMs = Math.min(endA, endB) - Math.max(startA, startB);
  return Math.max(0, Math.floor(overlapMs / 1000));
}

export function findBestOverlappingVod(
  vods: TwitchVod[],
  matchStartMs: number,
  matchEndMs: number,
  toleranceSec = 60
): { vod: TwitchVod; overlapSec: number } | null {
  if (!vods.length || matchEndMs <= matchStartMs) return null;

  const toleranceMs = Math.max(0, toleranceSec) * 1000;
  const matchDurationSec = Math.floor((matchEndMs - matchStartMs) / 1000);
  const minPreferredOverlapSec = matchDurationSec > 120 ? 60 : 1;

  let best: { vod: TwitchVod; overlapSec: number } | null = null;
  let bestRawOverlap = 0;

  for (const vod of vods) {
    if (vod.durationSec <= 0) continue;

    // Expand VOD edges by clock-skew tolerance when checking overlap
    const paddedStart = vod.startEpochMs - toleranceMs;
    const paddedEnd = vod.endEpochMs + toleranceMs;

    const paddedOverlapSec = computeOverlapSeconds(
      paddedStart,
      paddedEnd,
      matchStartMs,
      matchEndMs
    );
    if (paddedOverlapSec <= 0) continue;

    const exactOverlapSec = computeOverlapSeconds(
      vod.startEpochMs,
      vod.endEpochMs,
      matchStartMs,
      matchEndMs
    );

    const scoreOverlap = exactOverlapSec > 0 ? exactOverlapSec : paddedOverlapSec;
    if (scoreOverlap > bestRawOverlap) {
      bestRawOverlap = scoreOverlap;
      best = { vod, overlapSec: exactOverlapSec };
    }
  }

  if (!best) return null;

  // Prefer matches that overlap meaningfully, while allowing tolerance-edge clips
  if (bestRawOverlap < minPreferredOverlapSec && best.overlapSec === 0) {
    return best;
  }

  return best;
}

export interface VodSeekTimingParams {
  matchStartMs: number;
  killTimeInMatchMs: number;
  vodId: string;
  vodStartMs: number;
  vodDurationSec: number;
  leadInSec: number;
  streamDelayOffsetSec?: number;
}

export interface VodSeekTimingResult {
  killEpochMs: number;
  rawOffsetSec: number;
  leadInSec: number;
  seekSec: number;
  timestampStr: string;
  directUrl: string;
  inBounds: boolean;
}

export function computeVodSeekTiming(
  params: VodSeekTimingParams
): VodSeekTimingResult {
  const {
    matchStartMs,
    killTimeInMatchMs,
    vodId,
    vodStartMs,
    vodDurationSec,
    leadInSec,
    streamDelayOffsetSec = 0,
  } = params;

  const killEpochMs = matchStartMs + killTimeInMatchMs;
  const rawOffsetSec = Math.floor((killEpochMs - vodStartMs) / 1000);
  const inBounds = rawOffsetSec >= 0 && rawOffsetSec <= vodDurationSec + 10;
  const seekSec = Math.max(
    0,
    Math.min(
      Math.max(0, vodDurationSec),
      rawOffsetSec - leadInSec + streamDelayOffsetSec
    )
  );
  const timestampStr = formatTwitchTimestamp(seekSec);
  const directUrl = buildTwitchVodUrl(vodId, seekSec);

  return {
    killEpochMs,
    rawOffsetSec,
    leadInSec,
    seekSec,
    timestampStr,
    directUrl,
    inBounds,
  };
}
