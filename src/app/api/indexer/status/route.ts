import { connection, NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/server/context";
import {
  getCachedAgentNames,
  getCachedTemplateCount,
} from "@/lib/vision/agent-templates";
import { getIndexerDaemonStatus } from "@/lib/vision/daemon";
import { isIndexerSweeping } from "@/lib/vision/indexer";
import { getYoloScoreModelStatus } from "@/lib/vision/yolo-score-ocr";
import type { IndexerStatusResponse } from "@/lib/types";

function parseListParam(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function GET(request: NextRequest) {
  await connection();
  const repo = getRepository();
  const stats = repo.getIndexerStats();

  const sp = request.nextUrl.searchParams;
  const search = (sp.get("q") ?? "").trim();
  const agents = parseListParam(sp.get("agents"));
  const teamA = parseListParam(sp.get("teamA"));
  const teamB = parseListParam(sp.get("teamB"));
  const mode = sp.get("mode") === "any" ? "any" : "all";
  const rawWindow = Number(sp.get("windowMin") ?? "0");
  const windowMin =
    Number.isFinite(rawWindow) && rawWindow > 0 ? Math.floor(rawWindow) : 0;
  const dedupe = sp.get("dedupe") !== "0";

  const rawPage = Number(sp.get("page") ?? "1");
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
  const rawPageSize = Number(sp.get("pageSize") ?? "25");
  const pageSize =
    Number.isFinite(rawPageSize) && rawPageSize > 0
      ? Math.max(10, Math.min(100, Math.floor(rawPageSize)))
      : 25;

  const result = repo.listFilteredHudSnapshots({
    search,
    agents,
    teamA,
    teamB,
    mode,
    windowMinutes: windowMin,
    dedupeByStreamer: dedupe,
    page,
    pageSize,
  });

  const body: IndexerStatusResponse = {
    totalSnapshots: stats.totalSnapshots,
    inGameSnapshots: stats.inGameSnapshots,
    uniqueStreamersIndexed: stats.uniqueStreamersIndexed,
    templateCount: getCachedTemplateCount(),
    isSweeping: isIndexerSweeping(),
    daemon: getIndexerDaemonStatus(),
    yoloScoreModel: getYoloScoreModelStatus(),
    availableAgents: getCachedAgentNames(),
    filteredMatchCount: result.totalMatches,
    snapshotsPage: result.page,
    snapshotsPageSize: result.pageSize,
    snapshotsTotalCount: result.totalMatches,
    snapshotsTotalPages: result.totalPages,
    recentSweeps: repo.listIndexerSweeps(15),
    recentSnapshots: result.snapshots,
  };

  return NextResponse.json(body);
}
