import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/db";
import { KlipsRepository } from "@/lib/db/repository";
import { HelixTwitchProvider } from "@/lib/providers/twitch";
import {
  repollIncompleteStreamsForAllAlive,
  runLiveIndexerSweep,
  type PendingAliveStream,
} from "@/lib/vision/indexer";

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    const val = rawVal.replace(/^['"]|['"]$/g, "");
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function parseArgs(argv: string[]) {
  const opts = {
    language: "en",
    maxStreams: 0, // 0 = all live streams
    intervalSec: 180,
    repollSec: 30,
    concurrency: 16,
    requireAllAlive: true,
    once: false,
  };
  for (const arg of argv) {
    if (arg === "--once") opts.once = true;
    else if (arg === "--allow-partial") opts.requireAllAlive = false;
    else if (arg.startsWith("--language="))
      opts.language = arg.split("=")[1] || "en";
    else if (arg.startsWith("--max=")) {
      const raw = (arg.split("=")[1] || "").trim().toLowerCase();
      if (raw === "all" || raw === "0") {
        opts.maxStreams = 0;
      } else {
        const parsed = Number(raw);
        opts.maxStreams =
          Number.isFinite(parsed) && parsed > 0
            ? Math.max(1, Math.min(10_000, Math.floor(parsed)))
            : 0;
      }
    } else if (arg.startsWith("--interval="))
      opts.intervalSec = Math.max(30, Number(arg.split("=")[1]) || 180);
    else if (arg.startsWith("--repoll="))
      opts.repollSec = Math.max(15, Number(arg.split("=")[1]) || 30);
    else if (arg.startsWith("--concurrency="))
      opts.concurrency = Math.max(1, Math.min(24, Number(arg.split("=")[1]) || 16));
  }
  return opts;
}

function formatSnapshotLine(s: {
  twitchLogin: string;
  viewerCount: number;
  hudConfidence: number;
  leftScore: number | null;
  rightScore: number | null;
  leftAgents: string[];
  rightAgents: string[];
}): string {
  const scoreStr =
    s.leftScore !== null || s.rightScore !== null
      ? `${s.leftScore ?? "?"}-${s.rightScore ?? "?"}`
      : "n/a";
  return `  • @${s.twitchLogin} (${s.viewerCount}v) conf=${Math.round(s.hudConfidence * 100)}% score=${scoreStr} L=[${s.leftAgents.join(",")}] R=[${s.rightAgents.join(",")}]`;
}

async function main() {
  loadEnvLocal();
  const opts = parseArgs(process.argv.slice(2));

  const clientId = (process.env.TWITCH_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.TWITCH_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) {
    console.error(
      "Missing TWITCH_CLIENT_ID or TWITCH_CLIENT_SECRET in .env.local."
    );
    process.exit(1);
  }

  const repo = new KlipsRepository(getDb());
  const twitchProvider = new HelixTwitchProvider(clientId, clientSecret, repo);

  let stop = false;
  process.on("SIGINT", () => {
    stop = true;
    console.log("\nStopping indexer gracefully...");
  });
  process.on("SIGTERM", () => {
    stop = true;
  });

  console.log(
    `[vtc-indexer] Starting (language=${opts.language}, max=${opts.maxStreams === 0 ? "all" : opts.maxStreams}, concurrency=${opts.concurrency}, interval=${opts.intervalSec}s, repoll=${opts.repollSec}s, allAliveOnly=${opts.requireAllAlive}, once=${opts.once})`
  );

  do {
    let pending: PendingAliveStream[] = [];
    try {
      const {
        sweep,
        sampleInGameSnapshots,
        partialInGameSkipped,
        unchanged304,
        incompleteStreams,
      } = await runLiveIndexerSweep({
        language: opts.language,
        maxStreams: opts.maxStreams,
        concurrency: opts.concurrency,
        requireAllAlive: opts.requireAllAlive,
        useEtagCache: true,
        repo,
        twitchProvider,
      });
      pending = incompleteStreams;

      console.log(
        `[sweep] fetched=${sweep.streamsFetched} analyzed=${sweep.thumbnailsAnalyzed} unchanged304=${unchanged304} full5v5=${sweep.inGameDetected} skippedPartial=${partialInGameSkipped} duration=${(sweep.durationMs / 1000).toFixed(1)}s`
      );
      for (const s of sampleInGameSnapshots.slice(0, 8)) {
        console.log(formatSnapshotLine(s));
      }

      if (opts.once && partialInGameSkipped > 0) {
        console.log(
          `[hint] Skipped ${partialInGameSkipped} partial mid-round stream(s). Run without --once to auto re-poll every ${opts.repollSec}s via ETag until all 10 agents are alive.`
        );
      }
    } catch (err) {
      console.error(
        `[sweep error] ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (opts.once || stop) break;

    let waited = 0;
    while (waited < opts.intervalSec && !stop) {
      const remaining = opts.intervalSec - waited;
      const stepWait = Math.min(
        pending.length > 0 ? opts.repollSec : remaining,
        remaining
      );
      for (let i = 0; i < stepWait && !stop; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        waited += 1;
      }

      if (!stop && pending.length > 0 && opts.intervalSec - waited >= 10) {
        try {
          const repoll = await repollIncompleteStreamsForAllAlive({
            pending,
            concurrency: opts.concurrency,
            repo,
          });
          pending = repoll.stillPending;
          console.log(
            `[repoll] checked=${repoll.checked} unchanged304=${repoll.unchanged304} refreshed=${repoll.refreshed} captured5v5=${repoll.capturedSnapshots.length} stillPending=${pending.length}`
          );
          for (const s of repoll.capturedSnapshots.slice(0, 6)) {
            console.log(formatSnapshotLine(s));
          }
        } catch (err) {
          console.error(
            `[repoll error] ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }
  } while (!stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
