import crypto from "node:crypto";
import type { KlipsRepository } from "@/lib/db/repository";
import { isRerunOrRebroadcastStream } from "@/lib/engine/vod-matcher";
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
const ETAG_TTL_MS = 30 * 60 * 1000;

const globalForIndexer = globalThis as unknown as {
  __klipsIsSweeping?: boolean;
  __klipsSweepEtags?: Map<string, { etag: string; seenAtMs: number }>;
};

function getSweepEtagCache(): Map<string, { etag: string; seenAtMs: number }> {
  if (!globalForIndexer.__klipsSweepEtags) {
    globalForIndexer.__klipsSweepEtags = new Map();
  }
  return globalForIndexer.__klipsSweepEtags;
}

export function clearSweepEtagCache(): void {
  globalForIndexer.__klipsSweepEtags?.clear();
}

export function isIndexerSweeping(): boolean {
  return Boolean(globalForIndexer.__klipsIsSweeping);
}

export class SweepAlreadyRunningError extends Error {
  constructor() {
    super("An indexing sweep is already in progress. Please wait for it to finish.");
    this.name = "SweepAlreadyRunningError";
  }
}

export interface PendingAliveStream {
  stream: LiveTwitchStream;
  etag: string | null;
  lastDetectedCount: number;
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
  requireAllAlive?: boolean;
  useEtagCache?: boolean;
  repo: KlipsRepository;
  twitchProvider: TwitchProvider;
}): Promise<{
  sweep: IndexerSweepSummary;
  sampleInGameSnapshots: StreamHudSnapshot[];
  partialInGameSkipped: number;
  unchanged304: number;
  incompleteStreams: PendingAliveStream[];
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
  const requestedMax = params.maxStreams ?? 0;
  const maxStreams =
    requestedMax <= 0 ? 0 : Math.max(1, Math.min(10_000, Math.floor(requestedMax)));
  const concurrency = Math.max(1, Math.min(24, params.concurrency ?? 16));
  const requireAllAlive = params.requireAllAlive ?? true;
  const useEtagCache = params.useEtagCache ?? true;
  const sweepId = crypto.randomUUID();

  const etagCache = getSweepEtagCache();
  if (useEtagCache) {
    const cutoff = startedAtMs - ETAG_TTL_MS;
    for (const [k, v] of etagCache) {
      if (v.seenAtMs < cutoff) etagCache.delete(k);
    }
  }

  let streamsFetched = 0;
  let thumbnailsAnalyzed = 0;
  let inGameDetected = 0;
  let partialInGameSkipped = 0;
  let unchanged304 = 0;
  let errorMsg: string | null = null;
  const inGameSnapshots: Omit<StreamHudSnapshot, "id">[] = [];
  const incompleteStreams: PendingAliveStream[] = [];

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
        if (
          isRerunOrRebroadcastStream({
            login: stream.userLogin,
            title: stream.title,
          })
        ) {
          continue;
        }
        const loginKey = stream.userLogin.toLowerCase();
        const thumbUrl = buildThumbnailUrl(stream.thumbnailUrl);
        try {
          const headers: Record<string, string> = {};
          const cachedEtag = useEtagCache ? etagCache.get(loginKey) : undefined;
          if (cachedEtag?.etag) {
            headers["If-None-Match"] = cachedEtag.etag;
          }
          const res = await fetch(thumbUrl, {
            headers,
            signal: AbortSignal.timeout(6_000),
            cache: "no-store",
          });
          if (res.status === 304) {
            unchanged304 += 1;
            if (cachedEtag) {
              etagCache.set(loginKey, { etag: cachedEtag.etag, seenAtMs: Date.now() });
            }
            continue;
          }
          if (!res.ok) continue;
          const etag = res.headers.get("etag");
          if (useEtagCache && etag) {
            etagCache.set(loginKey, { etag, seenAtMs: Date.now() });
          }
          const buffer = Buffer.from(await res.arrayBuffer());
          const parsed = await parseValorantHud(buffer, templates);
          thumbnailsAnalyzed += 1;

          if (parsed.inGame) {
            const leftAgents = parsed.leftAgents
              .filter((s) => s.present && s.agent)
              .map((s) => s.agent!);
            const rightAgents = parsed.rightAgents
              .filter((s) => s.present && s.agent)
              .map((s) => s.agent!);

            if (!requireAllAlive || parsed.allAlive) {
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
                leftAgents,
                rightAgents,
                leftScore: parsed.leftScore,
                rightScore: parsed.rightScore,
                thumbnailUrl: thumbUrl,
              });
            } else {
              partialInGameSkipped += 1;
              incompleteStreams.push({
                stream,
                etag,
                lastDetectedCount: leftAgents.length + rightAgents.length,
              });
            }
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
    partialInGameSkipped,
    unchanged304,
    incompleteStreams,
  };
}

export async function repollIncompleteStreamsForAllAlive(params: {
  pending: PendingAliveStream[];
  concurrency?: number;
  repo: KlipsRepository;
}): Promise<{
  checked: number;
  unchanged304: number;
  refreshed: number;
  capturedSnapshots: StreamHudSnapshot[];
  stillPending: PendingAliveStream[];
}> {
  if (params.pending.length === 0) {
    return {
      checked: 0,
      unchanged304: 0,
      refreshed: 0,
      capturedSnapshots: [],
      stillPending: [],
    };
  }

  const templates = await ensureAgentTemplates();
  const concurrency = Math.max(1, Math.min(24, params.concurrency ?? 12));
  const capturedSnapshots: Omit<StreamHudSnapshot, "id">[] = [];
  const stillPending: PendingAliveStream[] = [];
  let checked = 0;
  let unchanged304 = 0;
  let refreshed = 0;

  let idx = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (idx < params.pending.length) {
      const item = params.pending[idx++];
      const thumbUrl = buildThumbnailUrl(item.stream.thumbnailUrl);
      checked += 1;
      try {
        const headers: Record<string, string> = {};
        if (item.etag) {
          headers["If-None-Match"] = item.etag;
        }
        const res = await fetch(thumbUrl, {
          headers,
          signal: AbortSignal.timeout(6_000),
          cache: "no-store",
        });

        if (res.status === 304) {
          unchanged304 += 1;
          stillPending.push(item);
          continue;
        }
        if (!res.ok) {
          // Stream offline or unreachable — drop from pending list
          continue;
        }

        refreshed += 1;
        const newEtag = res.headers.get("etag") ?? item.etag;
        if (newEtag) {
          getSweepEtagCache().set(item.stream.userLogin.toLowerCase(), {
            etag: newEtag,
            seenAtMs: Date.now(),
          });
        }
        const buffer = Buffer.from(await res.arrayBuffer());
        const parsed = await parseValorantHud(buffer, templates);

        if (parsed.allAlive) {
          const leftAgents = parsed.leftAgents
            .filter((s) => s.present && s.agent)
            .map((s) => s.agent!);
          const rightAgents = parsed.rightAgents
            .filter((s) => s.present && s.agent)
            .map((s) => s.agent!);
          capturedSnapshots.push({
            streamId: item.stream.id,
            twitchUserId: item.stream.userId,
            twitchLogin: item.stream.userLogin,
            twitchDisplayName: item.stream.userName,
            streamTitle: item.stream.title,
            language: item.stream.language,
            viewerCount: item.stream.viewerCount,
            capturedAtMs: Date.now(),
            inGame: true,
            hudConfidence: parsed.hudConfidence,
            leftAgents,
            rightAgents,
            leftScore: parsed.leftScore,
            rightScore: parsed.rightScore,
            thumbnailUrl: thumbUrl,
          });
        } else if (parsed.inGame) {
          const leftCount = parsed.leftAgents.filter((s) => s.present && s.agent).length;
          const rightCount = parsed.rightAgents.filter((s) => s.present && s.agent).length;
          stillPending.push({
            stream: item.stream,
            etag: newEtag,
            lastDetectedCount: leftCount + rightCount,
          });
        }
      } catch {
        // Skip transient errors without losing the pending item
        stillPending.push(item);
      }
    }
  });

  await Promise.all(workers);

  if (capturedSnapshots.length > 0) {
    params.repo.insertHudSnapshots(capturedSnapshots);
  }

  return {
    checked,
    unchanged304,
    refreshed,
    capturedSnapshots,
    stillPending,
  };
}

export async function runVodBackfillSweep(params: {
  language?: string;
  maxVods?: number;
  concurrency?: number;
  requireAllAlive?: boolean;
  repo: KlipsRepository;
  twitchProvider: TwitchProvider;
}): Promise<{
  sweep: IndexerSweepSummary;
  sampleInGameSnapshots: StreamHudSnapshot[];
  partialInGameSkipped: number;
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
  const requireAllAlive = params.requireAllAlive ?? true;
  const sweepId = crypto.randomUUID();

  let streamsFetched = 0;
  let thumbnailsAnalyzed = 0;
  let inGameDetected = 0;
  let partialInGameSkipped = 0;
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
        if (
          isRerunOrRebroadcastStream({
            login: vod.userLogin,
            title: vod.title,
            vodDurationSec: vod.durationSec,
          })
        ) {
          continue;
        }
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
            if (!requireAllAlive || parsed.allAlive) {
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
            } else {
              partialInGameSkipped += 1;
            }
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
    partialInGameSkipped,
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
