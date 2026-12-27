import { connection, NextResponse } from "next/server";
import { getRepository } from "@/lib/server/context";
import { getCachedTemplateCount } from "@/lib/vision/agent-templates";
import { isIndexerSweeping } from "@/lib/vision/indexer";
import type { IndexerStatusResponse } from "@/lib/types";

export async function GET() {
  await connection();
  const repo = getRepository();
  const stats = repo.getIndexerStats();

  const body: IndexerStatusResponse = {
    totalSnapshots: stats.totalSnapshots,
    inGameSnapshots: stats.inGameSnapshots,
    uniqueStreamersIndexed: stats.uniqueStreamersIndexed,
    templateCount: getCachedTemplateCount(),
    isSweeping: isIndexerSweeping(),
    recentSweeps: repo.listIndexerSweeps(15),
    recentSnapshots: repo.listRecentHudSnapshots(40, true),
  };

  return NextResponse.json(body);
}
