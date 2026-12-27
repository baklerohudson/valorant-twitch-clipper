import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/db";
import { KlipsRepository } from "@/lib/db/repository";
import { HelixTwitchProvider } from "@/lib/providers/twitch";
import { runLiveIndexerSweep } from "@/lib/vision/indexer";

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
    maxStreams: 500,
    intervalSec: 180,
    concurrency: 12,
    once: false,
  };
  for (const arg of argv) {
    if (arg === "--once") opts.once = true;
    else if (arg.startsWith("--language="))
      opts.language = arg.split("=")[1] || "en";
    else if (arg.startsWith("--max="))
      opts.maxStreams = Math.max(1, Math.min(1000, Number(arg.split("=")[1]) || 500));
    else if (arg.startsWith("--interval="))
      opts.intervalSec = Math.max(30, Number(arg.split("=")[1]) || 180);
    else if (arg.startsWith("--concurrency="))
      opts.concurrency = Math.max(1, Math.min(24, Number(arg.split("=")[1]) || 12));
  }
  return opts;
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
    `[klips-indexer] Starting (language=${opts.language}, max=${opts.maxStreams}, concurrency=${opts.concurrency}, interval=${opts.intervalSec}s, once=${opts.once})`
  );

  do {
    try {
      const { sweep, sampleInGameSnapshots } = await runLiveIndexerSweep({
        language: opts.language,
        maxStreams: opts.maxStreams,
        concurrency: opts.concurrency,
        repo,
        twitchProvider,
      });

      console.log(
        `[sweep] fetched=${sweep.streamsFetched} analyzed=${sweep.thumbnailsAnalyzed} inGame=${sweep.inGameDetected} duration=${(sweep.durationMs / 1000).toFixed(1)}s`
      );
      for (const s of sampleInGameSnapshots.slice(0, 8)) {
        const scoreStr =
          s.leftScore !== null || s.rightScore !== null
            ? `${s.leftScore ?? "?"}-${s.rightScore ?? "?"}`
            : "n/a";
        console.log(
          `  • @${s.twitchLogin} (${s.viewerCount}v) conf=${Math.round(s.hudConfidence * 100)}% score=${scoreStr} L=[${s.leftAgents.join(",")}] R=[${s.rightAgents.join(",")}]`
        );
      }
    } catch (err) {
      console.error(
        `[sweep error] ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (opts.once || stop) break;

    for (let waited = 0; waited < opts.intervalSec && !stop; waited++) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  } while (!stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
