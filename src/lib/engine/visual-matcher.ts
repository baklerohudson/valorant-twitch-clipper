import type { KlipsRepository } from "@/lib/db/repository";
import type {
  StreamHudSnapshot,
  TwitchUser,
  ValorantMatch,
  ValorantPlayer,
} from "@/lib/types";
import { isRerunOrRebroadcastStream } from "./vod-matcher";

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

export interface RoundTimelineEntry {
  roundNumber: number;
  buyStartMs: number;
  endMs: number;
  redBefore?: number;
  blueBefore?: number;
  redAfter?: number;
  blueAfter?: number;
}

const MAX_THUMB_LAG_MS = 6 * 60_000;
const MAX_CLOCK_SKEW_MS = 45_000;

function normAgent(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function buildMatchRoundTimeline(
  match: ValorantMatch
): RoundTimelineEntry[] {
  const totalRounds = Math.max(
    1,
    (match.redRounds || 0) + (match.blueRounds || 0)
  );
  const hasRoundWinners =
    Array.isArray(match.roundWinners) &&
    match.roundWinners.length >= totalRounds;

  const roundBounds: Array<{ buyStartMs: number; endMs: number }> = [];

  if (match.kills.length > 0) {
    const byRound = new Map<
      number,
      { liveStartOffsetMs: number; lastKillOffsetMs: number }
    >();
    for (const k of match.kills) {
      const r = k.roundNumber;
      const liveStartOffset = Math.max(0, k.timeInMatchMs - k.timeInRoundMs);
      const existing = byRound.get(r);
      if (!existing) {
        byRound.set(r, {
          liveStartOffsetMs: liveStartOffset,
          lastKillOffsetMs: k.timeInMatchMs,
        });
      } else {
        existing.liveStartOffsetMs = Math.min(
          existing.liveStartOffsetMs,
          liveStartOffset
        );
        existing.lastKillOffsetMs = Math.max(
          existing.lastKillOffsetMs,
          k.timeInMatchMs
        );
      }
    }

    const buyStarts: number[] = new Array(totalRounds).fill(match.startEpochMs);
    let prevLastKillOffset = 0;

    for (let r = 1; r <= totalRounds; r++) {
      const info = byRound.get(r);
      if (r === 1) {
        buyStarts[0] = match.startEpochMs;
      } else if (info) {
        const candidateOffset = Math.min(
          info.liveStartOffsetMs - 25_000,
          prevLastKillOffset + 4_000
        );
        buyStarts[r - 1] = Math.max(
          buyStarts[r - 2] + 1_000,
          match.startEpochMs + Math.max(0, candidateOffset)
        );
      } else {
        // Interpolate missing (0-kill) round between previous last kill and next known round
        let nextKnownR = -1;
        for (let nr = r + 1; nr <= totalRounds; nr++) {
          if (byRound.has(nr)) {
            nextKnownR = nr;
            break;
          }
        }
        const prevMs = Math.max(
          buyStarts[r - 2],
          match.startEpochMs + prevLastKillOffset + 4_000
        );
        const endRefMs =
          nextKnownR !== -1
            ? match.startEpochMs +
              Math.max(0, byRound.get(nextKnownR)!.liveStartOffsetMs - 25_000)
            : match.endEpochMs;
        const steps = nextKnownR !== -1 ? nextKnownR - (r - 1) : totalRounds - (r - 1) + 1;
        const stepMs = Math.max(1_000, (endRefMs - prevMs) / Math.max(1, steps));
        buyStarts[r - 1] = Math.min(match.endEpochMs, prevMs + stepMs);
      }

      if (info) {
        prevLastKillOffset = Math.max(prevLastKillOffset, info.lastKillOffsetMs);
      }
    }

    for (let r = 1; r <= totalRounds; r++) {
      const buyStartMs = buyStarts[r - 1];
      const endMs =
        r < totalRounds
          ? Math.max(buyStartMs + 1_000, buyStarts[r])
          : Math.max(buyStartMs + 1_000, match.endEpochMs);
      roundBounds.push({ buyStartMs, endMs });
    }
  } else {
    const duration = Math.max(totalRounds * 1_000, match.endEpochMs - match.startEpochMs);
    const sliceMs = duration / totalRounds;
    for (let r = 1; r <= totalRounds; r++) {
      const buyStartMs = match.startEpochMs + (r - 1) * sliceMs;
      const endMs =
        r < totalRounds
          ? match.startEpochMs + r * sliceMs
          : match.startEpochMs + duration;
      roundBounds.push({ buyStartMs, endMs });
    }
  }

  let redScore = 0;
  let blueScore = 0;
  return roundBounds.map((bounds, idx) => {
    const entry: RoundTimelineEntry = {
      roundNumber: idx + 1,
      buyStartMs: bounds.buyStartMs,
      endMs: bounds.endMs,
    };
    if (hasRoundWinners) {
      entry.redBefore = redScore;
      entry.blueBefore = blueScore;
      if (match.roundWinners![idx] === "Red") redScore += 1;
      else blueScore += 1;
      entry.redAfter = redScore;
      entry.blueAfter = blueScore;
    }
    return entry;
  });
}

function isSnapScoreTimelineConsistent(
  snap: StreamHudSnapshot,
  team: "Blue" | "Red",
  leftMaxRounds: number,
  rightMaxRounds: number,
  match: ValorantMatch,
  timeline: RoundTimelineEntry[]
): { consistent: boolean; exactScoreMatch: boolean } {
  if (
    snap.leftScore !== null &&
    (snap.leftScore < 0 || snap.leftScore > leftMaxRounds)
  ) {
    return { consistent: false, exactScoreMatch: false };
  }
  if (
    snap.rightScore !== null &&
    (snap.rightScore < 0 || snap.rightScore > rightMaxRounds)
  ) {
    return { consistent: false, exactScoreMatch: false };
  }

  // Synthetic VOD backfill snapshots use VOD midpoint timestamps rather than live frame times
  if (snap.streamId.startsWith("vod-")) {
    return { consistent: true, exactScoreMatch: false };
  }

  const windowStart = snap.capturedAtMs - MAX_THUMB_LAG_MS;
  const windowEnd = snap.capturedAtMs + MAX_CLOCK_SKEW_MS;
  const overlapping = timeline.filter(
    (r) => r.endMs >= windowStart && r.buyStartMs <= windowEnd
  );

  if (overlapping.length === 0) {
    return { consistent: false, exactScoreMatch: false };
  }

  // Reject unverified scoreless frames captured after the match already finished
  if (
    snap.capturedAtMs > match.endEpochMs &&
    snap.leftScore === null &&
    snap.rightScore === null
  ) {
    return { consistent: false, exactScoreMatch: false };
  }

  const hasWinners = overlapping[0].redBefore !== undefined;
  const hasKills = match.kills.length > 0;
  const maxOverlappingRound = overlapping[overlapping.length - 1].roundNumber;

  const getExpected = (r: RoundTimelineEntry) => {
    if (team === "Blue") {
      return {
        leftBefore: r.blueBefore!,
        rightBefore: r.redBefore!,
        leftAfter: r.blueAfter!,
        rightAfter: r.redAfter!,
      };
    }
    return {
      leftBefore: r.redBefore!,
      rightBefore: r.blueBefore!,
      leftAfter: r.redAfter!,
      rightAfter: r.blueAfter!,
    };
  };

  if (snap.leftScore !== null && snap.rightScore !== null) {
    if (hasWinners) {
      const exact = overlapping.some((r) => {
        const exp = getExpected(r);
        return (
          (snap.leftScore === exp.leftBefore &&
            snap.rightScore === exp.rightBefore) ||
          (snap.leftScore === exp.leftAfter &&
            snap.rightScore === exp.rightAfter)
        );
      });
      return { consistent: exact, exactScoreMatch: exact };
    }

    const sum = snap.leftScore + snap.rightScore;
    if (hasKills) {
      const ok = overlapping.some(
        (r) => sum === r.roundNumber - 1 || sum === r.roundNumber
      );
      return { consistent: ok, exactScoreMatch: ok };
    }

    const ok = overlapping.some(
      (r) =>
        Math.abs(sum - (r.roundNumber - 1)) <= 3 ||
        Math.abs(sum - r.roundNumber) <= 3
    );
    return { consistent: ok, exactScoreMatch: false };
  }

  if (snap.leftScore !== null || snap.rightScore !== null) {
    if (hasWinners) {
      const ok = overlapping.some((r) => {
        const exp = getExpected(r);
        if (snap.leftScore !== null) {
          return (
            snap.leftScore === exp.leftBefore ||
            snap.leftScore === exp.leftAfter
          );
        }
        return (
          snap.rightScore === exp.rightBefore ||
          snap.rightScore === exp.rightAfter
        );
      });
      return { consistent: ok, exactScoreMatch: ok };
    }
    const knownScore = (snap.leftScore ?? snap.rightScore) as number;
    return {
      consistent: knownScore <= maxOverlappingRound,
      exactScoreMatch: false,
    };
  }

  return { consistent: true, exactScoreMatch: false };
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

  const timeline = buildMatchRoundTimeline(match);
  const midStartMs = match.startEpochMs + MAX_THUMB_LAG_MS;
  const midEndMs = match.endEpochMs - 2 * 60_000;

  // Group in-game snapshots by streamer login (filtering out 24/7 rerun channels)
  const byLogin = new Map<string, StreamHudSnapshot[]>();
  for (const snap of snapshots) {
    if (!snap.inGame) continue;
    const login = snap.twitchLogin.toLowerCase();
    if (repo.isOptedOut(login)) continue;
    if (
      isRerunOrRebroadcastStream({
        login,
        title: snap.streamTitle,
      })
    ) {
      continue;
    }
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
      exactScoreMatches: number;
      candidates: ValorantPlayer[];
    } | null = null;

    for (const o of orientations) {
      const compatible: StreamHudSnapshot[] = [];
      let exactScoreMatches = 0;
      let midMatchContradicted = false;

      for (const snap of snaps) {
        const leftNorm = snap.leftAgents.map(normAgent);
        const rightNorm = snap.rightAgents.map(normAgent);

        const leftMiss = leftNorm.filter((a) => !o.leftTarget.has(a)).length;
        const rightMiss = rightNorm.filter((a) => !o.rightTarget.has(a)).length;
        const totalMiss = leftMiss + rightMiss;

        // Mid-match contradiction guard: streamer was playing a different lobby during the middle of this game
        if (
          !snap.streamId.startsWith("vod-") &&
          midEndMs > midStartMs &&
          snap.capturedAtMs >= midStartMs &&
          snap.capturedAtMs <= midEndMs &&
          totalMiss >= 3
        ) {
          midMatchContradicted = true;
          break;
        }

        if (leftMiss === 0 && rightMiss === 0) {
          const scoreCheck = isSnapScoreTimelineConsistent(
            snap,
            o.team,
            o.leftMax,
            o.rightMax,
            match,
            timeline
          );
          if (scoreCheck.consistent) {
            compatible.push(snap);
            if (scoreCheck.exactScoreMatch) exactScoreMatches += 1;
          }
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
        if (
          !best ||
          compatible.length > best.compatibleCount ||
          (compatible.length === best.compatibleCount &&
            exactScoreMatches > best.exactScoreMatches)
        ) {
          best = {
            team: o.team,
            leftUnion: [...leftUnion],
            rightUnion: [...rightUnion],
            compatibleCount: compatible.length,
            exactScoreMatches,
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
