import { connection, NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/server/context";

export async function GET(request: NextRequest) {
  await connection();
  const limitParam = request.nextUrl.searchParams.get("limit");
  const limit = limitParam ? Number(limitParam) : 25;
  const repo = getRepository();
  const runs = repo.listScanRuns(Number.isFinite(limit) ? limit : 25);
  return NextResponse.json({ scans: runs });
}
