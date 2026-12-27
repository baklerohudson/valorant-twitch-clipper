import { connection, NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/server/context";

export async function GET(
  _request: NextRequest,
  context: RouteContext<"/api/scans/[id]">
) {
  await connection();
  const { id } = await context.params;
  const repo = getRepository();
  const scan = repo.getScanRun(id);
  if (!scan) {
    return NextResponse.json({ error: "Scan run not found." }, { status: 404 });
  }
  return NextResponse.json(scan);
}
