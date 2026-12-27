import type { KlipsRepository } from "@/lib/db/repository";
import type {
  TwitchVod,
  ValorantMatch,
  VodVerificationResult,
} from "@/lib/types";
import { ensureAgentTemplates } from "./agent-templates";
import { parseValorantHud } from "./hud-parser";

const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;

export function buildVodThumbnailUrls(thumbnailTemplate?: string): string[] {
  if (!thumbnailTemplate) return [];
  const trimmed = thumbnailTemplate.trim();
  if (!trimmed || trimmed.includes("404_processing")) return [];

  const base = trimmed
    .replace(/%?\{width\}/gi, "1280")
    .replace(/%?\{height\}/gi, "720");

  if (base.includes("thumb0-")) {
    return [0, 1, 2, 3].map((idx) => base.replace("thumb0-", `thumb${idx}-`));
  }
  return [base];
}

export async function verifyVodWithThumbnails(
  vod: TwitchVod,
  repo?: KlipsRepository
): Promise<VodVerificationResult> {
  const cached = repo?.getCachedVodVerification(vod.id, SEVEN_DAYS_MS);
  if (cached) return cached;

  const urls = buildVodThumbnailUrls(vod.thumbnailUrl);
  if (urls.length === 0) {
    return {
      vodId: vod.id,
      checkedFrames: 0,
      valorantHudFrames: 0,
      bestHudConfidence: 0,
      detectedLeftAgents: [],
      detectedRightAgents: [],
    };
  }

  let templates;
  try {
    templates = await ensureAgentTemplates();
  } catch {
    return {
      vodId: vod.id,
      checkedFrames: 0,
      valorantHudFrames: 0,
      bestHudConfidence: 0,
      detectedLeftAgents: [],
      detectedRightAgents: [],
    };
  }

  const leftSet = new Set<string>();
  const rightSet = new Set<string>();
  let checkedFrames = 0;
  let valorantHudFrames = 0;
  let bestHudConfidence = 0;

  await Promise.all(
    urls.map(async (url) => {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(4_000),
          cache: "no-store",
        });
        if (!res.ok) return;
        const buf = Buffer.from(await res.arrayBuffer());
        const parsed = await parseValorantHud(buf, templates);
        checkedFrames += 1;
        if (parsed.inGame) {
          valorantHudFrames += 1;
          if (parsed.hudConfidence > bestHudConfidence) {
            bestHudConfidence = parsed.hudConfidence;
          }
          for (const s of parsed.leftAgents) {
            if (s.present && s.agent) leftSet.add(s.agent);
          }
          for (const s of parsed.rightAgents) {
            if (s.present && s.agent) rightSet.add(s.agent);
          }
        }
      } catch {
        // Ignore individual unreachable VOD thumbnail
      }
    })
  );

  const result: VodVerificationResult = {
    vodId: vod.id,
    checkedFrames,
    valorantHudFrames,
    bestHudConfidence: Number(bestHudConfidence.toFixed(3)),
    detectedLeftAgents: [...leftSet],
    detectedRightAgents: [...rightSet],
  };

  if (checkedFrames > 0) {
    repo?.setCachedVodVerification(result);
  }
  return result;
}

function normAgent(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function checkVodThumbnailsAgainstMatch(
  verification: VodVerificationResult,
  match: ValorantMatch
): boolean {
  if (verification.valorantHudFrames < 1) return false;
  const left = new Set(verification.detectedLeftAgents.map(normAgent));
  const right = new Set(verification.detectedRightAgents.map(normAgent));
  if (left.size === 0 || right.size === 0) return false;

  const blue = new Set(
    match.players.filter((p) => p.team === "Blue").map((p) => normAgent(p.agent))
  );
  const red = new Set(
    match.players.filter((p) => p.team === "Red").map((p) => normAgent(p.agent))
  );
  if (blue.size !== 5 || red.size !== 5) return false;

  const isExactOrientation = (leftTarget: Set<string>, rightTarget: Set<string>) => {
    if (left.size !== leftTarget.size || right.size !== rightTarget.size) {
      return false;
    }
    for (const a of left) if (!leftTarget.has(a)) return false;
    for (const a of right) if (!rightTarget.has(a)) return false;
    return true;
  };

  return (
    isExactOrientation(blue, red) || isExactOrientation(red, blue)
  );
}
