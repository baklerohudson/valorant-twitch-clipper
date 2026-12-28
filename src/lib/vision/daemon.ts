import { getEngineConfig } from "@/lib/providers/config";
import { HelixTwitchProvider } from "@/lib/providers/twitch";
import { getRepository } from "@/lib/server/context";
import type { IndexerDaemonEvent, IndexerDaemonStatus } from "@/lib/types";
import {
  repollIncompleteStreamsForAllAlive,
  runLiveIndexerSweep,
  SweepAlreadyRunningError,
  type PendingAliveStream,
} from "./indexer";

const MAX_EVENTS = 30;

interface DaemonRuntimeState {
  status: IndexerDaemonStatus;
  pending: PendingAliveStream[];
  timer: ReturnType<typeof setTimeout> | null;
  runToken: number;
  nextFullSweepAtMs: number;
}

const globalForDaemon = globalThis as unknown as {
  __vtcIndexerDaemon?: DaemonRuntimeState;
};

function createInitialState(): DaemonRuntimeState {
  return {
    status: {
      running: false,
      phase: "idle",
      language: "en",
      maxStreams: 0,
      intervalSec: 180,
      repollSec: 30,
      concurrency: 16,
      startedAtIso: null,
      lastSweepAtIso: null,
      nextActionAtIso: null,
      pendingPartialCount: 0,
      lastSweepFetched: 0,
      lastSweepFull5v5: 0,
      lastSweepSkippedPartial: 0,
      totalFull5v5Captured: 0,
      total304Saved: 0,
      lastError: null,
      recentEvents: [],
    },
    pending: [],
    timer: null,
    runToken: 0,
    nextFullSweepAtMs: 0,
  };
}

function getRuntime(): DaemonRuntimeState {
  if (!globalForDaemon.__vtcIndexerDaemon) {
    globalForDaemon.__vtcIndexerDaemon = createInitialState();
  }
  return globalForDaemon.__vtcIndexerDaemon;
}

function pushEvent(
  state: DaemonRuntimeState,
  kind: IndexerDaemonEvent["kind"],
  message: string
): void {
  state.status.recentEvents = [
    { at: new Date().toISOString(), kind, message },
    ...state.status.recentEvents,
  ].slice(0, MAX_EVENTS);
}

function clearDaemonTimer(state: DaemonRuntimeState): void {
  if (state.timer !== null) {
    clearTimeout(state.timer);
    state.timer = null;
  }
}

export function getIndexerDaemonStatus(): IndexerDaemonStatus {
  const s = getRuntime().status;
  return {
    ...s,
    recentEvents: [...s.recentEvents],
  };
}

function scheduleNextStep(state: DaemonRuntimeState, token: number): void {
  clearDaemonTimer(state);
  if (!state.status.running || state.runToken !== token) return;

  const now = Date.now();
  const msUntilSweep = Math.max(0, state.nextFullSweepAtMs - now);
  const repollMs = state.status.repollSec * 1000;

  if (state.pending.length > 0 && msUntilSweep >= repollMs + 10_000) {
    state.status.phase = "waiting";
    state.status.nextActionAtIso = new Date(now + repollMs).toISOString();
    state.timer = setTimeout(() => {
      void executeRepoll(state, token);
    }, repollMs);
  } else {
    const delay = Math.max(1_000, msUntilSweep);
    state.status.phase = "waiting";
    state.status.nextActionAtIso = new Date(now + delay).toISOString();
    state.timer = setTimeout(() => {
      void executeFullSweep(state, token);
    }, delay);
  }
}

async function executeRepoll(
  state: DaemonRuntimeState,
  token: number
): Promise<void> {
  if (!state.status.running || state.runToken !== token) return;

  if (state.pending.length === 0) {
    scheduleNextStep(state, token);
    return;
  }

  state.status.phase = "repolling";
  state.status.nextActionAtIso = null;

  try {
    const repo = getRepository();
    const res = await repollIncompleteStreamsForAllAlive({
      pending: state.pending,
      concurrency: state.status.concurrency,
      repo,
    });
    if (state.runToken !== token) return;

    state.pending = res.stillPending;
    state.status.pendingPartialCount = res.stillPending.length;
    state.status.totalFull5v5Captured += res.capturedSnapshots.length;
    state.status.total304Saved += res.unchanged304;
    state.status.lastError = null;

    pushEvent(
      state,
      "repoll",
      `Repolled ${res.checked} partial stream(s): ${res.capturedSnapshots.length} reached 5v5, ${res.unchanged304} unchanged (304), ${res.stillPending.length} still pending.`
    );
  } catch (err) {
    if (state.runToken !== token) return;
    const msg = err instanceof Error ? err.message : String(err);
    state.status.lastError = msg;
    pushEvent(state, "error", `Repoll failed: ${msg}`);
  }

  scheduleNextStep(state, token);
}

async function executeFullSweep(
  state: DaemonRuntimeState,
  token: number
): Promise<void> {
  if (!state.status.running || state.runToken !== token) return;

  const config = getEngineConfig();
  if (!config.twitchConfigured) {
    state.status.running = false;
    state.status.phase = "idle";
    state.status.nextActionAtIso = null;
    state.status.lastError =
      "Missing TWITCH_CLIENT_ID or TWITCH_CLIENT_SECRET in .env.local.";
    pushEvent(state, "error", state.status.lastError);
    return;
  }

  state.status.phase = "sweeping";
  state.status.nextActionAtIso = null;

  try {
    const repo = getRepository();
    const twitchProvider = new HelixTwitchProvider(
      config.twitchClientId,
      config.twitchClientSecret,
      repo
    );

    const result = await runLiveIndexerSweep({
      language: state.status.language,
      maxStreams: state.status.maxStreams,
      concurrency: state.status.concurrency,
      requireAllAlive: true,
      useEtagCache: true,
      repo,
      twitchProvider,
    });

    if (state.runToken !== token) return;

    state.pending = result.incompleteStreams;
    state.status.lastSweepAtIso = result.sweep.finishedAt;
    state.status.lastSweepFetched = result.sweep.streamsFetched;
    state.status.lastSweepFull5v5 = result.sweep.inGameDetected;
    state.status.lastSweepSkippedPartial = result.partialInGameSkipped;
    state.status.pendingPartialCount = result.incompleteStreams.length;
    state.status.totalFull5v5Captured += result.sweep.inGameDetected;
    state.status.total304Saved += result.unchanged304;
    state.status.lastError = null;

    pushEvent(
      state,
      "sweep",
      `Swept ${result.sweep.streamsFetched} streams in ${(result.sweep.durationMs / 1000).toFixed(1)}s: ${result.sweep.inGameDetected} full 5v5 saved, ${result.partialInGameSkipped} partial queued, ${result.unchanged304} skipped via ETag (304).`
    );
  } catch (err) {
    if (state.runToken !== token) return;
    if (err instanceof SweepAlreadyRunningError) {
      pushEvent(
        state,
        "info",
        "Another sweep was already running; will retry next cycle."
      );
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      state.status.lastError = msg;
      pushEvent(state, "error", `Sweep failed: ${msg}`);
    }
  }

  state.nextFullSweepAtMs = Date.now() + state.status.intervalSec * 1000;
  scheduleNextStep(state, token);
}

export function startIndexerDaemon(opts?: {
  language?: string;
  maxStreams?: number;
  intervalSec?: number;
  repollSec?: number;
  concurrency?: number;
}): IndexerDaemonStatus {
  const config = getEngineConfig();
  if (!config.twitchConfigured) {
    throw new Error(
      "Live Twitch indexing requires TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env.local."
    );
  }

  const state = getRuntime();
  clearDaemonTimer(state);

  const language = (opts?.language ?? state.status.language ?? "en")
    .trim()
    .toLowerCase() || "en";
  const requestedMax = opts?.maxStreams ?? state.status.maxStreams ?? 0;
  const maxStreams =
    requestedMax <= 0
      ? 0
      : Math.max(1, Math.min(10_000, Math.floor(requestedMax)));
  const intervalSec = Math.max(
    30,
    Math.min(1800, Math.floor(opts?.intervalSec ?? state.status.intervalSec ?? 180))
  );
  const repollSec = Math.max(
    15,
    Math.min(300, Math.floor(opts?.repollSec ?? state.status.repollSec ?? 30))
  );
  const concurrency = Math.max(
    1,
    Math.min(24, Math.floor(opts?.concurrency ?? state.status.concurrency ?? 16))
  );

  const nextToken = state.runToken + 1;
  state.runToken = nextToken;
  state.pending = [];
  state.status.running = true;
  state.status.phase = "sweeping";
  state.status.language = language;
  state.status.maxStreams = maxStreams;
  state.status.intervalSec = intervalSec;
  state.status.repollSec = repollSec;
  state.status.concurrency = concurrency;
  state.status.startedAtIso = new Date().toISOString();
  state.status.nextActionAtIso = null;
  state.status.pendingPartialCount = 0;
  state.status.lastError = null;
  state.nextFullSweepAtMs = Date.now() + intervalSec * 1000;

  pushEvent(
    state,
    "info",
    `Background indexer started (${language === "all" ? "all languages" : language.toUpperCase()}, ${maxStreams === 0 ? "all live streams" : `up to ${maxStreams}`}, every ${intervalSec}s, repoll ${repollSec}s).`
  );

  void executeFullSweep(state, nextToken);
  return getIndexerDaemonStatus();
}

export function stopIndexerDaemon(): IndexerDaemonStatus {
  const state = getRuntime();
  const wasRunning = state.status.running;
  state.runToken += 1;
  clearDaemonTimer(state);
  state.status.running = false;
  state.status.phase = "idle";
  state.status.nextActionAtIso = null;
  if (wasRunning) {
    pushEvent(state, "info", "Background indexer stopped.");
  }
  return getIndexerDaemonStatus();
}
