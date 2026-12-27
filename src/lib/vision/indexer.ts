import crypto from "node:crypto";
import type { KlipsRepository } from "@/lib/db/repository";
import type { HelixTwitchProvider } from "@/lib/providers/twitch";
import type { LiveTwitchStream, TwitchProvider } from "@/lib/providers/types";
import type {
  HudParseResult,
  IndexerSweepSummary,
  StreamHudSnapshot,
} from "@/lib/types";
import { ensureAgentTemplates } from "./agent-templates";
import { parseValorantHud } from "./hud-parser";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const globalForIndexer = globalThis as unknown as {
  __klipsIsSweeping?: boolean;
};

export function isIndexerSweeping(): boolean {
  return Boolean(globalForIndexer.__klipsIsSweeping);
}

export class SweepAlreadyRunningError extends Error {
  constructor() {
    super("An indexing sweep is already in progress. Please wait for it to finish.");
    this.name = "SweepAlreadyRunningError";
  }
}

export function buildThumbnailUrl(templateUrl: string): string {
  return templateUrl
    .replace("{width}", "1280")
    .replace("{height}", "720");
}

export async function runLiveIndexerSweep(params: {
  language?: string;
  maxStreams?: number;
  concurrency?: number;
  repo: KlipsRepository;
  twitchProvider: TwitchProvider;
}): Promise<{
  sweep: IndexerSweepSummary;
  sampleInGameSnapshots: StreamHudSnapshot[];
}> {
  if (globalForIndexer.__klipsIsSweeping) {
    throw new SweepAlreadyRunningError();
  }
  if (!params.twitchProvider.getLiveValorantStreams) {
    throw new Error("Current Twitch provider does not support live stream listing.");
  }

  globalForIndexer.__klipsIsSweeping = true;
  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  const language = (params.language ?? "en").trim().toLowerCase() || "en";
  const maxStreams = Math.max(1, Math.min(1000, params.maxStreams ?? 500));
  const concurrency = Math.max(1, Math.min(24, params.concurrency ?? 12));
  const sweepId = crypto.randomUUID();

  let streamsFetched = 0;
  let thumbnailsAnalyzed = 0;
  let inGameDetected = 0;
  let errorMsg: string | null = null;
  const inGameSnapshots: Omit<StreamHudSnapshot, "id">[] = [];

  try {
    const templates = await ensureAgentTemplates();
    const streams = await params.twitchProvider.getLiveValorantStreams({
      language,
      maxStreams,
    });
    streamsFetched = streams.length;

    let idx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (idx < streams.length) {
        const stream = streams[idx++];
        const thumbUrl = buildThumbnailUrl(stream.thumbnailUrl);
        try {
          const res = await fetch(thumbUrl, {
            signal: AbortSignal.timeout(6_000),
            cache: "no-store",
          });
          if (!res.ok) continue;
          const buffer = Buffer.from(await res.arrayBuffer());
          const parsed = await parseValorantHud(buffer, templates);
          thumbnailsAnalyzed += 1;

          if (parsed.inGame) {
            inGameDetected += 1;
            inGameSnapshots.push({
              streamId: stream.id,
              twitchUserId: stream.userId,
              twitchLogin: stream.userLogin,
              twitchDisplayName: stream.userName,
              streamTitle: stream.title,
              language: stream.language,
              viewerCount: stream.viewerCount,
              capturedAtMs: Date.now(),
              inGame: true,
              hudConfidence: parsed.hudConfidence,
              leftAgents: parsed.leftAgents
                .filter((s) => s.present && s.agent)
                .map((s) => s.agent!),
              rightAgents: parsed.rightAgents
                .filter((s) => s.present && s.agent)
                .map((s) => s.agent!),
              leftScore: parsed.leftScore,
              rightScore: parsed.rightScore,
              thumbnailUrl: thumbUrl,
            });
          }
        } catch {
          // Skip individual unreachable thumbnails without aborting the sweep
        }
      }
    });

    await Promise.all(workers);

    if (inGameSnapshots.length > 0) {
      params.repo.insertHudSnapshots(inGameSnapshots);
    }
    params.repo.pruneOldSnapshots(Date.now() - SEVEN_DAYS_MS);
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    globalForIndexer.__klipsIsSweeping = false;
    const finishedAtMs = Date.now();
    const sweep: IndexerSweepSummary = {
      id: sweepId,
      language,
      streamsFetched,
      thumbnailsAnalyzed,
      inGameDetected,
      durationMs: Math.max(1, finishedAtMs - startedAtMs),
      startedAt: startedAtIso,
      finishedAt: new Date(finishedAtMs).toISOString(),
      error: errorMsg,
    };
    params.repo.saveIndexerSweep(sweep);
  }

  const finishedAtMs = Date.now();
  const sweep: IndexerSweepSummary = {
    id: sweepId,
    language,
    streamsFetched,
    thumbnailsAnalyzed,
    inGameDetected,
    durationMs: Math.max(1, finishedAtMs - startedAtMs),
    startedAt: startedAtIso,
    finishedAt: new Date(finishedAtMs).toISOString(),
    error: null,
  };

  return {
    sweep,
    sampleInGameSnapshots: inGameSnapshots.slice(0, 25),
  };
}

export async function runVodBackfillSweep(params: {
  language?: string;
  maxVods?: number;
  concurrency?: number;
  repo: KlipsRepository;
  twitchProvider: TwitchProvider;
}): Promise<{
  sweep: IndexerSweepSummary;
  sampleInGameSnapshots: StreamHudSnapshot[];
}> {
  if (globalForIndexer.__klipsIsSweeping) {
    throw new SweepAlreadyRunningError();
  }
  if (!params.twitchProvider.getRecentValorantArchiveVods) {
    throw new Error(
      "Current Twitch provider does not support archive VOD listing."
    );
  }

  globalForIndexer.__klipsIsSweeping = true;
  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  const language = (params.language ?? "en").trim().toLowerCase() || "en";
  const maxVods = Math.max(1, Math.min(500, params.maxVods ?? 150));
  const concurrency = Math.max(1, Math.min(24, params.concurrency ?? 12));
  const sweepId = crypto.randomUUID();

  let streamsFetched = 0;
  let thumbnailsAnalyzed = 0;
  let inGameDetected = 0;
  let errorMsg: string | null = null;
  const inGameSnapshots: Omit<StreamHudSnapshot, "id">[] = [];

  try {
    const templates = await ensureAgentTemplates();
    const vods = await params.twitchProvider.getRecentValorantArchiveVods({
      language,
      maxVods,
    });
    streamsFetched = vods.length;

    let idx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (idx < vods.length) {
        const vod = vods[idx++];
        if (!vod.thumbnailUrl || vod.thumbnailUrl.includes("404_processing")) {
          continue;
        }
        const thumbUrl = vod.thumbnailUrl
          .replace(/%?\{width\}/gi, "1280")
          .replace(/%?\{height\}/gi, "720");
        try {
          const res = await fetch(thumbUrl, {
            signal: AbortSignal.timeout(6_000),
            cache: "no-store",
          });
          if (!res.ok) continue;
          const buffer = Buffer.from(await res.arrayBuffer());
          const parsed = await parseValorantHud(buffer, templates);
          thumbnailsAnalyzed += 1;

          if (parsed.inGame) {
            inGameDetected += 1;
            const midpointMs =
              vod.startEpochMs + Math.floor(vod.durationSec * 500);
            inGameSnapshots.push({
              streamId: `vod-${vod.id}`,
              twitchUserId: vod.userId,
              twitchLogin: vod.userLogin,
              twitchDisplayName: vod.userName,
              streamTitle: vod.title,
              language,
              viewerCount: vod.viewCount,
              capturedAtMs: midpointMs,
              inGame: true,
              hudConfidence: parsed.hudConfidence,
              leftAgents: parsed.leftAgents
                .filter((s) => s.present && s.agent)
                .map((s) => s.agent!),
              rightAgents: parsed.rightAgents
                .filter((s) => s.present && s.agent)
                .map((s) => s.agent!),
              leftScore: parsed.leftScore,
              rightScore: parsed.rightScore,
              thumbnailUrl: thumbUrl,
            });
          }
        } catch {
          // Skip individual unreachable VOD thumbnail
        }
      }
    });

    await Promise.all(workers);

    if (inGameSnapshots.length > 0) {
      params.repo.insertHudSnapshots(inGameSnapshots);
    }
    params.repo.pruneOldSnapshots(Date.now() - SEVEN_DAYS_MS);
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    globalForIndexer.__klipsIsSweeping = false;
    const finishedAtMs = Date.now();
    const sweep: IndexerSweepSummary = {
      id: sweepId,
      language: `${language}:vod`,
      streamsFetched,
      thumbnailsAnalyzed,
      inGameDetected,
      durationMs: Math.max(1, finishedAtMs - startedAtMs),
      startedAt: startedAtIso,
      finishedAt: new Date(finishedAtMs).toISOString(),
      error: errorMsg,
    };
    params.repo.saveIndexerSweep(sweep);
  }

  const finishedAtMs = Date.now();
  const sweep: IndexerSweepSummary = {
    id: sweepId,
    language: `${language}:vod`,
    streamsFetched,
    thumbnailsAnalyzed,
    inGameDetected,
    durationMs: Math.max(1, finishedAtMs - startedAtMs),
    startedAt: startedAtIso,
    finishedAt: new Date(finishedAtMs).toISOString(),
    error: null,
  };

  return {
    sweep,
    sampleInGameSnapshots: inGameSnapshots.slice(0, 25),
  };
}

export async function inspectSingleStream(
  twitchLogin: string,
  twitchProvider: HelixTwitchProvider
): Promise<{
  stream: LiveTwitchStream;
  thumbnailDataUrl: string;
  parseResult: HudParseResult;
} | null> {
  const stream = await twitchProvider.getLiveStreamByLogin(twitchLogin);
  if (!stream) return null;

  const templates = await ensureAgentTemplates();
  const thumbUrl = buildThumbnailUrl(stream.thumbnailUrl);
  const res = await fetch(thumbUrl, {
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Failed to download thumbnail for @${stream.userLogin} (HTTP ${res.status}).`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  const parseResult = await parseValorantHud(buffer, templates);
  const thumbnailDataUrl = `data:image/jpeg;base64,${buffer.toString("base64")}`;

  return {
    stream,
    thumbnailDataUrl,
    parseResult,
  };
}
