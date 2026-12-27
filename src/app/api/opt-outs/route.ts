import { connection, NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/server/context";

export async function GET() {
  await connection();
  const repo = getRepository();
  return NextResponse.json({ optOuts: repo.listOptOuts() });
}

export async function POST(request: NextRequest) {
  let body: { twitchLogin?: unknown; reason?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const twitchLogin =
    typeof body.twitchLogin === "string" ? body.twitchLogin.trim() : "";
  const reason =
    typeof body.reason === "string" ? body.reason.trim() : undefined;

  if (!/^[a-zA-Z0-9_]{3,25}$/.test(twitchLogin)) {
    return NextResponse.json(
      {
        error:
          "Twitch login must be 3–25 characters using only letters, numbers, or underscores.",
      },
      { status: 400 }
    );
  }

  const repo = getRepository();
  const optOut = repo.addOptOut(twitchLogin.toLowerCase(), reason);
  return NextResponse.json({ optOut }, { status: 201 });
}
