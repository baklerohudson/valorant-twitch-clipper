import type { KlipsRepository } from "@/lib/db/repository";
import type {
  StreamHudSnapshot,
  TwitchUser,
  ValorantMatch,
  ValorantPlayer,
} from "@/lib/types";

export interface VisualMatchHit {
  matchId: string;
  twitchUser: TwitchUser;
  matchedTeam: "Red" | "Blue";
  relation: "enemy" | "teammate";
  confidence: number;
  allyHits: number;
  enemyHits: number;
  totalHits: number;
  snapshotCount: number;
  candidatePlayers: ValorantPlayer[];
  matchedAgents: {
    left: string[];
    right: string[];
  };
  note: string;
}

function normAgent(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function countOverlap(detected: Set<string>, teamSet: Set<string>): string[] {
  const hits: string[] = [];
  for (const agent of detected) {
    if (teamSet.has(agent)) hits.push(agent);
  }
  return hits;
}

function isScoreConsistent(
  snapshots: StreamHudSnapshot[],
  leftMaxRounds: number,
  rightMaxRounds: number
): boolean {
  for (const s of snapshots) {
    if (s.leftScore !== null && s.leftScore > leftMaxRounds) return false;
    if (s.rightScore !== null && s.rightScore > rightMaxRounds) return false;
  }
  return true;
}

export function matchValorantGameToSnapshots(params: {
  match: ValorantMatch;
  searchedPuuid: string;
  searchedTeam: "Red" | "Blue";
  snapshots: StreamHudSnapshot[];
  repo: KlipsRepository;
}): VisualMatchHit[] {
  const { match, searchedTeam, snapshots, repo } = params;
  if (!snapshots.length) return [];

  const bluePlayers = match.players.filter((p) => p.team === "Blue");
  const redPlayers = match.players.filter((p) => p.team === "Red");
  const blueAgents = new Set(bluePlayers.map((p) => normAgent(p.agent)));
  const redAgents = new Set(redPlayers.map((p) => normAgent(p.agent)));

  // Group in-game snapshots by streamer login
  const byLogin = new Map<string, StreamHudSnapshot[]>();
  for (const snap of snapshots) {
    if (!snap.inGame) continue;
    const login = snap.twitchLogin.toLowerCase();
    if (repo.isOptedOut(login)) continue;
    const list = byLogin.get(login) ?? [];
    list.push(snap);
    byLogin.set(login, list);
  }

  const hits: VisualMatchHit[] = [];

  for (const [login, snaps] of byLogin) {
    const leftUnion = new Set<string>();
    const rightUnion = new Set<string>();
    let displayName = snaps[0].twitchDisplayName || login;
    let userId = snaps[0].twitchUserId;

    for (const s of snaps) {
      displayName = s.twitchDisplayName || displayName;
      userId = s.twitchUserId || userId;
      for (const a of s.leftAgents) leftUnion.add(normAgent(a));
      for (const a of s.rightAgents) rightUnion.add(normAgent(a));
    }

    // Evaluate both orientations (Left=Blue/Right=Red vs Left=Red/Right=Blue)
    const orientations: Array<{
      team: "Blue" | "Red";
      leftTarget: Set<string>;
      rightTarget: Set<string>;
      leftMax: number;
      rightMax: number;
      candidates: ValorantPlayer[];
    }> = [
      {
        team: "Blue",
        leftTarget: blueAgents,
        rightTarget: redAgents,
        leftMax: match.blueRounds,
        rightMax: match.redRounds,
        candidates: bluePlayers,
      },
      {
        team: "Red",
        leftTarget: redAgents,
        rightTarget: blueAgents,
        leftMax: match.redRounds,
        rightMax: match.blueRounds,
        candidates: redPlayers,
      },
    ];

    let best: {
      team: "Blue" | "Red";
      allyHits: string[];
      enemyHits: string[];
      totalHits: number;
      candidates: ValorantPlayer[];
    } | null = null;

    for (const o of orientations) {
      if (!isScoreConsistent(snaps, o.leftMax, o.rightMax)) {
        continue;
      }
      const allyHits = countOverlap(leftUnion, o.leftTarget);
      const enemyHits = countOverlap(rightUnion, o.rightTarget);
      const totalHits = allyHits.length + enemyHits.length;

      const qualifiesStrong =
        totalHits >= 6 && allyHits.length >= 3 && enemyHits.length >= 3;
      const qualifiesMulti =
        totalHits >= 5 &&
        allyHits.length >= 2 &&
        enemyHits.length >= 2 &&
        snaps.length >= 2;

      if (!qualifiesStrong && !qualifiesMulti) continue;

      if (!best || totalHits > best.totalHits) {
        best = {
          team: o.team,
          allyHits,
          enemyHits,
          totalHits,
          candidates: o.candidates,
        };
      }
    }

    if (!best) continue;

    // Require clear margin over the opposite orientation isn't contradictory
    const relation: "enemy" | "teammate" =
      best.team === searchedTeam ? "teammate" : "enemy";
    const confidence = Number(
      Math.min(
        0.95,
        0.65 + (best.totalHits / 10) * 0.25 + Math.min(0.05, snaps.length * 0.02)
      ).toFixed(2)
    );

    const scoreNote = snaps.some(
      (s) => s.leftScore !== null || s.rightScore !== null
    )
      ? " + score verified"
      : "";

    hits.push({
      matchId: match.matchId,
      twitchUser: {
        id: userId,
        login,
        displayName,
      },
      matchedTeam: best.team,
      relation,
      confidence,
      allyHits: best.allyHits.length,
      enemyHits: best.enemyHits.length,
      totalHits: best.totalHits,
      snapshotCount: snaps.length,
      candidatePlayers: best.candidates,
      matchedAgents: {
        left: best.allyHits,
        right: best.enemyHits,
      },
      note: `Visual HUD match (${best.allyHits.length}v${best.enemyHits.length} agents across ${snaps.length} snapshot${snaps.length === 1 ? "" : "s"}${scoreNote})`,
    });
  }

  return hits.sort((a, b) => b.confidence - a.confidence || b.totalHits - a.totalHits);
}

export interface AutoLearnedMapping {
  twitchLogin: string;
  puuid: string;
  riotName: string;
  riotTag: string;
}

export function autoLearnVisualMappings(
  hitsAcrossMatches: VisualMatchHit[],
  repo: KlipsRepository
): AutoLearnedMapping[] {
  const byLogin = new Map<string, VisualMatchHit[]>();
  for (const hit of hitsAcrossMatches) {
    const login = hit.twitchUser.login.toLowerCase();
    const list = byLogin.get(login) ?? [];
    // Deduplicate per matchId
    if (!list.some((x) => x.matchId === hit.matchId)) {
      list.push(hit);
    }
    byLogin.set(login, list);
  }

  const learned: AutoLearnedMapping[] = [];

  for (const [login, hits] of byLogin) {
    if (hits.length < 2) continue;

    // Intersect candidate PUUIDs across every distinct visually matched game
    let commonPuuids = new Set(hits[0].candidatePlayers.map((p) => p.puuid));
    const playerByPuuid = new Map<string, ValorantPlayer>();
    for (const h of hits) {
      for (const p of h.candidatePlayers) {
        playerByPuuid.set(p.puuid, p);
      }
      const currentSet = new Set(h.candidatePlayers.map((p) => p.puuid));
      commonPuuids = new Set(
        [...commonPuuids].filter((puuid) => currentSet.has(puuid))
      );
    }

    if (commonPuuids.size !== 1) continue;

    const [solePuuid] = [...commonPuuids];
    const existing = repo.findMappingByPuuid(solePuuid);
    if (existing) continue;

    const player = playerByPuuid.get(solePuuid);
    if (!player) continue;

    repo.upsertMapping({
      puuid: player.puuid,
      riotName: player.name,
      riotTag: player.tag,
      twitchLogin: login,
      twitchUserId: hits[0].twitchUser.id,
      twitchDisplayName: hits[0].twitchUser.displayName,
      source: "visual_match",
      confidence: 0.96,
    });

    learned.push({
      twitchLogin: login,
      puuid: player.puuid,
      riotName: player.name,
      riotTag: player.tag,
    });
  }

  return learned;
}
