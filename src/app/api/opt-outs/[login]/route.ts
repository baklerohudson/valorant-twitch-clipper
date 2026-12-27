import { NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/server/context";

export async function DELETE(
  _request: NextRequest,
  context: RouteContext<"/api/opt-outs/[login]">
) {
  const { login } = await context.params;
  const cleaned = decodeURIComponent(login).trim().toLowerCase();
  if (!cleaned) {
    return NextResponse.json({ error: "Invalid Twitch login." }, { status: 400 });
  }
  const repo = getRepository();
  const removed = repo.removeOptOut(cleaned);
  if (!removed) {
    return NextResponse.json(
      { error: "Opt-out entry not found." },
      { status: 404 }
    );
  }
  return NextResponse.json({ ok: true });
}
