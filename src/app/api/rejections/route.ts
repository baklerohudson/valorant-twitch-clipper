import { connection, NextRequest, NextResponse } from "next/server";
import { parseRiotIdInput, ValidationError } from "@/lib/engine/scanner";
import { getRepository } from "@/lib/server/context";

export async function GET() {
  await connection();
  const repo = getRepository();
  return NextResponse.json({ rejections: repo.listRejections() });
}

export async function POST(request: NextRequest) {
  let body: { riotId?: unknown; puuid?: unknown; twitchLogin?: unknown };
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
    const rejection = repo.addRejection({
      puuid,
      riotName: name,
      riotTag: tag,
      twitchLogin: twitchLoginRaw.toLowerCase(),
    });
    return NextResponse.json({ rejection }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: "Failed to save rejection." },
      { status: 500 }
    );
  }
}
