import { NextRequest, NextResponse } from "next/server";
import { runMatchScan, ValidationError } from "@/lib/engine/scanner";
import {
  ConfigurationError,
  getEngineConfig,
  resolveEffectiveMode,
  UpstreamApiError,
} from "@/lib/providers/config";
import { createProviders, getRepository } from "@/lib/server/context";
import type { EngineMode, QueueFilter, Region } from "@/lib/types";

const VALID_REGIONS = new Set<Region>(["na", "eu", "ap", "kr", "latam", "br"]);
const VALID_MODES = new Set<EngineMode>(["auto", "demo", "live"]);
const VALID_QUEUES = new Set<QueueFilter>(["competitive", "all"]);

export async function POST(request: NextRequest) {
  let body: {
    riotId?: unknown;
    region?: unknown;
    mode?: unknown;
    queueFilter?: unknown;
    matchLimit?: unknown;
    leadInSec?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const riotId = typeof body.riotId === "string" ? body.riotId : "";
  const rawRegion =
    typeof body.region === "string" ? body.region.toLowerCase() : "na";
  const region: Region = VALID_REGIONS.has(rawRegion as Region)
    ? (rawRegion as Region)
    : "na";

  const rawMode =
    typeof body.mode === "string" ? body.mode.toLowerCase() : "auto";
  const requestedMode: EngineMode = VALID_MODES.has(rawMode as EngineMode)
    ? (rawMode as EngineMode)
    : "auto";

  const rawQueue =
    typeof body.queueFilter === "string"
      ? body.queueFilter.toLowerCase()
      : "competitive";
  const queueFilter: QueueFilter = VALID_QUEUES.has(rawQueue as QueueFilter)
    ? (rawQueue as QueueFilter)
    : "competitive";

  const matchLimit =
    typeof body.matchLimit === "number" && Number.isFinite(body.matchLimit)
      ? Math.max(1, Math.min(50, Math.floor(body.matchLimit)))
      : 25;

  const config = getEngineConfig();
  const leadInSec =
    typeof body.leadInSec === "number" && Number.isFinite(body.leadInSec)
      ? body.leadInSec
      : config.defaultLeadInSec;

  try {
    const { effectiveMode, fallbackReason } = resolveEffectiveMode(
      requestedMode,
      config
    );
    const repo = getRepository();
    const { valorantProvider, twitchProvider } = createProviders(
      effectiveMode,
      repo
    );

    const result = await runMatchScan(
      {
        riotId,
        region,
        requestedMode,
        queueFilter,
        matchLimit,
        leadInSec,
      },
      {
        repo,
        valorantProvider,
        twitchProvider,
        effectiveMode,
        fallbackReason,
      }
    );

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ValidationError || err instanceof ConfigurationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof UpstreamApiError) {
      const status =
        err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502;
      return NextResponse.json(
        { error: err.message, provider: err.provider },
        { status }
      );
    }
    console.error("Scan error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Unexpected error while scanning matches.",
      },
      { status: 500 }
    );
  }
}
