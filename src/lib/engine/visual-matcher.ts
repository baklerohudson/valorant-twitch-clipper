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

function isSnapScoreConsistent(
  snap: StreamHudSnapshot,
  leftMaxRounds: number,
  rightMaxRounds: number
): boolean {
  if (snap.leftScore !== null && snap.leftScore > leftMaxRounds) return false;
  if (snap.rightScore !== null && snap.rightScore > rightMaxRounds) return false;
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

  // Exact 10-agent (5v5) matching requires standard 5-player teams with distinct agents
  if (blueAgents.size !== 5 || redAgents.size !== 5) {
    return [];
  }

  const midStartMs = match.startEpochMs + 5 * 60_000;
  const midEndMs = match.endEpochMs - 5 * 60_000;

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
    let displayName = snaps[0].twitchDisplayName || login;
    let userId = snaps[0].twitchUserId;
    for (const s of snaps) {
      displayName = s.twitchDisplayName || displayName;
      userId = s.twitchUserId || userId;
    }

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
      leftUnion: string[];
      rightUnion: string[];
      compatibleCount: number;
      candidates: ValorantPlayer[];
    } | null = null;

    for (const o of orientations) {
      const compatible: StreamHudSnapshot[] = [];
      let midMatchContradicted = false;

      for (const snap of snaps) {
        const leftNorm = snap.leftAgents.map(normAgent);
        const rightNorm = snap.rightAgents.map(normAgent);

        const leftMiss = leftNorm.filter((a) => !o.leftTarget.has(a)).length;
        const rightMiss = rightNorm.filter((a) => !o.rightTarget.has(a)).length;
        const totalMiss = leftMiss + rightMiss;

        // Mid-match contradiction guard: streamer was playing a different lobby during the middle of this game
        if (
          midEndMs > midStartMs &&
          snap.capturedAtMs >= midStartMs &&
          snap.capturedAtMs <= midEndMs &&
          totalMiss >= 3
        ) {
          midMatchContradicted = true;
          break;
        }

        if (
          leftMiss === 0 &&
          rightMiss === 0 &&
          isSnapScoreConsistent(snap, o.leftMax, o.rightMax)
        ) {
          compatible.push(snap);
        }
      }

      if (midMatchContradicted || compatible.length === 0) continue;

      // Union agents ONLY from zero-contradiction compatible snapshots
      const leftUnion = new Set<string>();
      const rightUnion = new Set<string>();
      for (const snap of compatible) {
        for (const a of snap.leftAgents) leftUnion.add(normAgent(a));
        for (const a of snap.rightAgents) rightUnion.add(normAgent(a));
      }

      // Require exact 10/10 match (all 5 Blue + all 5 Red, 0 contradictions)
      if (
        leftUnion.size === o.leftTarget.size &&
        rightUnion.size === o.rightTarget.size
      ) {
        if (!best || compatible.length > best.compatibleCount) {
          best = {
            team: o.team,
            leftUnion: [...leftUnion],
            rightUnion: [...rightUnion],
            compatibleCount: compatible.length,
            candidates: o.candidates,
          };
        }
      }
    }

    if (!best) continue;

    const relation: "enemy" | "teammate" =
      best.team === searchedTeam ? "teammate" : "enemy";
    const confidence = best.compatibleCount >= 2 ? 0.98 : 0.95;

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
      allyHits: best.leftUnion.length,
      enemyHits: best.rightUnion.length,
      totalHits: best.leftUnion.length + best.rightUnion.length,
      snapshotCount: best.compatibleCount,
      candidatePlayers: best.candidates,
      matchedAgents: {
        left: best.leftUnion,
        right: best.rightUnion,
      },
      note: `Exact 10/10 visual HUD match (${best.leftUnion.length}v${best.rightUnion.length}, 0 contradictions across ${best.compatibleCount} snapshot${best.compatibleCount === 1 ? "" : "s"})`,
    });
  }

  return hits.sort(
    (a, b) => b.confidence - a.confidence || b.snapshotCount - a.snapshotCount
  );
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
    if (!list.some((x) => x.matchId === hit.matchId)) {
      list.push(hit);
    }
    byLogin.set(login, list);
  }

  const learned: AutoLearnedMapping[] = [];

  for (const [login, hits] of byLogin) {
    if (hits.length < 2) continue;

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
