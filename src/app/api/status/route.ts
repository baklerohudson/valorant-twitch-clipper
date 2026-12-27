import { connection, NextResponse } from "next/server";
import { getEngineConfig } from "@/lib/providers/config";
import { getRepository } from "@/lib/server/context";
import type { ProviderStatus } from "@/lib/types";

export async function GET() {
  await connection();
  const config = getEngineConfig();
  const repo = getRepository();
  const counts = repo.getCounts();

  const status: ProviderStatus = {
    henrikConfigured: config.henrikConfigured,
    twitchConfigured: config.twitchConfigured,
    liveReady: config.liveReady,
    effectiveDefaultMode: config.liveReady ? "live" : "demo",
    defaultLeadInSec: config.defaultLeadInSec,
    mappingCount: counts.mappingCount,
    optOutCount: counts.optOutCount,
    scanCount: counts.scanCount,
  };

  return NextResponse.json(status);
}
