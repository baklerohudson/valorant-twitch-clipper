import { NextRequest, NextResponse } from "next/server";
import { getEngineConfig, UpstreamApiError } from "@/lib/providers/config";
import { HelixTwitchProvider } from "@/lib/providers/twitch";
import { getRepository } from "@/lib/server/context";
import { inspectSingleStream } from "@/lib/vision/indexer";

export async function POST(request: NextRequest) {
  const config = getEngineConfig();
  if (!config.twitchConfigured) {
    return NextResponse.json(
      {
        error:
          "Inspecting live Twitch streams requires TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in .env.local.",
      },
      { status: 400 }
    );
  }

  let body: { twitchLogin?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const twitchLogin =
    typeof body.twitchLogin === "string"
      ? body.twitchLogin.trim().toLowerCase()
      : "";
  if (!/^[a-z0-9_]{3,25}$/.test(twitchLogin)) {
    return NextResponse.json(
      { error: "Please enter a valid Twitch channel login." },
      { status: 400 }
    );
  }

  try {
    const repo = getRepository();
    const twitchProvider = new HelixTwitchProvider(
      config.twitchClientId,
      config.twitchClientSecret,
      repo
    );
    const inspected = await inspectSingleStream(twitchLogin, twitchProvider);
    if (!inspected) {
      return NextResponse.json(
        { error: `@${twitchLogin} is not currently live on Twitch.` },
        { status: 404 }
      );
    }
    return NextResponse.json(inspected);
  } catch (err) {
    if (err instanceof UpstreamApiError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("Indexer inspect error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to inspect live Twitch stream.",
      },
      { status: 500 }
    );
  }
}
