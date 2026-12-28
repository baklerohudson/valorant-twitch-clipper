import { connection, NextRequest, NextResponse } from "next/server";
import { getEngineConfig } from "@/lib/providers/config";
import {
  getIndexerDaemonStatus,
  startIndexerDaemon,
  stopIndexerDaemon,
} from "@/lib/vision/daemon";

export async function GET() {
  await connection();
  return NextResponse.json(getIndexerDaemonStatus());
}

export async function POST(request: NextRequest) {
  let body: {
    action?: unknown;
    language?: unknown;
    maxStreams?: unknown;
    intervalSec?: unknown;
    repollSec?: unknown;
    concurrency?: unknown;
  } = {};

  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const action = body.action === "stop" ? "stop" : "start";

  if (action === "stop") {
    return NextResponse.json(stopIndexerDaemon());
  }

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

  try {
    const status = startIndexerDaemon({
      language: typeof body.language === "string" ? body.language : undefined,
      maxStreams:
        typeof body.maxStreams === "number" && Number.isFinite(body.maxStreams)
          ? body.maxStreams
          : undefined,
      intervalSec:
        typeof body.intervalSec === "number" && Number.isFinite(body.intervalSec)
          ? body.intervalSec
          : undefined,
      repollSec:
        typeof body.repollSec === "number" && Number.isFinite(body.repollSec)
          ? body.repollSec
          : undefined,
      concurrency:
        typeof body.concurrency === "number" && Number.isFinite(body.concurrency)
          ? body.concurrency
          : undefined,
    });
    return NextResponse.json(status);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to start background indexer.",
      },
      { status: 500 }
    );
  }
}
