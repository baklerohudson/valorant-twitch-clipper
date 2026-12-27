import { NextRequest, NextResponse } from "next/server";
import { getEngineConfig, UpstreamApiError } from "@/lib/providers/config";
import { HelixTwitchProvider } from "@/lib/providers/twitch";
import { getRepository } from "@/lib/server/context";
import {
  runLiveIndexerSweep,
  SweepAlreadyRunningError,
} from "@/lib/vision/indexer";

export async function POST(request: NextRequest) {
  const config = getEngineConfig();
  if (!config.twitchConfigured) {
    return NextResponse.json(
      {
        error:
          "Live Twitch indexing requires TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env.local.",
      },
      { status: 400 }
    );
  }

  let body: { language?: unknown; maxStreams?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const language =
    typeof body.language === "string" ? body.language.trim().toLowerCase() : "en";
  const maxStreams =
    typeof body.maxStreams === "number" && Number.isFinite(body.maxStreams)
      ? Math.max(1, Math.min(1000, Math.floor(body.maxStreams)))
      : 100;

  try {
    const repo = getRepository();
    const twitchProvider = new HelixTwitchProvider(
      config.twitchClientId,
      config.twitchClientSecret,
      repo
    );
    const result = await runLiveIndexerSweep({
      language,
      maxStreams,
      concurrency: 12,
      repo,
      twitchProvider,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof SweepAlreadyRunningError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof UpstreamApiError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("Indexer sweep error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Unexpected error during indexer sweep.",
      },
      { status: 500 }
    );
  }
}
