import { connection, NextRequest, NextResponse } from "next/server";
import { parseRiotIdInput, ValidationError } from "@/lib/engine/scanner";
import { getRepository } from "@/lib/server/context";

export async function GET(request: NextRequest) {
  await connection();
  const q = request.nextUrl.searchParams.get("q") ?? undefined;
  const repo = getRepository();
  const mappings = repo.listMappings(q);
  return NextResponse.json({ mappings });
}

export async function POST(request: NextRequest) {
  let body: {
    riotId?: unknown;
    puuid?: unknown;
    twitchLogin?: unknown;
    twitchDisplayName?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const riotIdRaw = typeof body.riotId === "string" ? body.riotId : "";
  const twitchLoginRaw =
    typeof body.twitchLogin === "string" ? body.twitchLogin.trim() : "";
  const puuid =
    typeof body.puuid === "string" && body.puuid.trim()
      ? body.puuid.trim()
      : null;
  const twitchDisplayName =
    typeof body.twitchDisplayName === "string" && body.twitchDisplayName.trim()
      ? body.twitchDisplayName.trim()
      : twitchLoginRaw;

  if (!/^[a-zA-Z0-9_]{3,25}$/.test(twitchLoginRaw)) {
    return NextResponse.json(
      {
        error:
          "Twitch login must be 3–25 characters using only letters, numbers, or underscores.",
      },
      { status: 400 }
    );
  }

  try {
    const { name, tag } = parseRiotIdInput(riotIdRaw);
    const repo = getRepository();
    const mapping = repo.upsertMapping({
      riotName: name,
      riotTag: tag,
      puuid,
      twitchLogin: twitchLoginRaw.toLowerCase(),
      twitchDisplayName,
      source: "manual",
      confidence: puuid ? 1.0 : 0.98,
    });
    return NextResponse.json({ mapping }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: "Failed to save streamer mapping." },
      { status: 500 }
    );
  }
}
