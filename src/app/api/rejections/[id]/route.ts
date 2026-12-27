import { NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/server/context";

export async function DELETE(
  _request: NextRequest,
  context: RouteContext<"/api/rejections/[id]">
) {
  const { id } = await context.params;
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    return NextResponse.json({ error: "Invalid rejection ID." }, { status: 400 });
  }
  const repo = getRepository();
  const deleted = repo.deleteRejection(numericId);
  if (!deleted) {
    return NextResponse.json({ error: "Rejection not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
