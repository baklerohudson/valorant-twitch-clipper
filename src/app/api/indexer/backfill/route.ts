import { NextRequest, NextResponse } from "next/server";
import { getEngineConfig, UpstreamApiError } from "@/lib/providers/config";
import { HelixTwitchProvider } from "@/lib/providers/twitch";
import { getRepository } from "@/lib/server/context";
import {
  runVodBackfillSweep,
  SweepAlreadyRunningError,
} from "@/lib/vision/indexer";

export async function POST(request: NextRequest) {
  const config = getEngineConfig();
  if (!config.twitchConfigured) {
    return NextResponse.json(
      {
        error:
          "Backfilling Valorant VODs requires TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env.local.",
      },
      { status: 400 }
    );
  }

  let body: { language?: unknown; maxVods?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const language =
    typeof body.language === "string" ? body.language.trim().toLowerCase() : "en";
  const maxVods =
    typeof body.maxVods === "number" && Number.isFinite(body.maxVods)
      ? Math.max(1, Math.min(500, Math.floor(body.maxVods)))
      : 150;

  try {
    const repo = getRepository();
    const twitchProvider = new HelixTwitchProvider(
      config.twitchClientId,
      config.twitchClientSecret,
      repo
    );
    const result = await runVodBackfillSweep({
      language,
      maxVods,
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
    console.error("VOD backfill error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Unexpected error during VOD backfill.",
      },
      { status: 500 }
    );
  }
}
