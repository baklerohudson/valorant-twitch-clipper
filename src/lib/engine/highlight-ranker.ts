import type {
  ClipRole,
  MatchedClip,
  MatchedStreamer,
  PlayBadge,
  ValorantKill,
  ValorantMatch,
} from "@/lib/types";
import { computeVodSeekTiming } from "./vod-matcher";

const BADGE_SCORE: Record<PlayBadge, number> = {
  Ace: 500,
  "4K": 400,
  "3K": 300,
  "2K": 200,
  Kill: 100,
};

const ROLE_WEIGHT: Record<ClipRole, number> = {
  killed_streamer: 150,
  enemy_team_highlight: 90,
  teammate_kill: 60,
  killed_by_streamer: 20,
};

export function getPlayBadge(killsInRound: number): PlayBadge {
  if (killsInRound >= 5) return "Ace";
  if (killsInRound === 4) return "4K";
  if (killsInRound === 3) return "3K";
  if (killsInRound === 2) return "2K";
  return "Kill";
}

function createClipRecord(params: {
  match: ValorantMatch;
  streamer: MatchedStreamer;
  kill: ValorantKill;
  badge: PlayBadge;
  role: ClipRole;
  leadInSec: number;
  anchorTimeInMatchMs?: number;
  teamConfirmedOnly?: boolean;
  killsInRound?: number;
  killIndexInRound?: number;
}): MatchedClip | null {
  const {
    match,
    streamer,
    kill,
    badge,
    role,
    leadInSec,
    anchorTimeInMatchMs,
    teamConfirmedOnly,
    killsInRound,
    killIndexInRound,
  } = params;
  const vod = streamer.vod!;
  const effectiveTimeInMatchMs = anchorTimeInMatchMs ?? kill.timeInMatchMs;
  const timing = computeVodSeekTiming({
    matchStartMs: match.startEpochMs,
    killTimeInMatchMs: effectiveTimeInMatchMs,
    vodId: vod.id,
    vodStartMs: vod.startEpochMs,
    vodDurationSec: vod.durationSec,
    leadInSec,
  });

  if (!timing.inBounds) {
    return null;
  }

  const score =
    BADGE_SCORE[badge] +
    ROLE_WEIGHT[role] +
    Math.round(streamer.confidence * 25);

  return {
    id: `${match.matchId}-r${kill.roundNumber}-${streamer.twitchUser.login}-${role}-${kill.timeInMatchMs}`,
    matchId: match.matchId,
    map: match.map,
    roundNumber: kill.roundNumber,
    badge,
    role,
    relation: streamer.relation,
    score,
    killTimeInMatchMs: effectiveTimeInMatchMs,
    killEpochMs: timing.killEpochMs,
    weapon: kill.weapon,
    killerName: kill.killerName,
    victimName: kill.victimName,
    ...(teamConfirmedOnly ? { teamConfirmedOnly: true } : {}),
    ...(killsInRound !== undefined ? { killsInRound } : {}),
    ...(killIndexInRound !== undefined ? { killIndexInRound } : {}),
    streamer: {
      twitchLogin: streamer.twitchUser.login,
      twitchDisplayName: streamer.twitchUser.displayName,
      riotName: streamer.player.name,
      riotTag: streamer.player.tag,
      agent: streamer.player.agent,
    },
    vod: {
      id: vod.id,
      title: vod.title,
      createdAtIso: vod.createdAtIso,
      startEpochMs: vod.startEpochMs,
      durationSec: vod.durationSec,
      durationStr: vod.durationStr,
      url: vod.url,
    },
    timing: {
      rawOffsetSec: timing.rawOffsetSec,
      leadInSec: timing.leadInSec,
      seekSec: timing.seekSec,
      timestampStr: timing.timestampStr,
      directUrl: timing.directUrl,
      inBounds: timing.inBounds,
    },
  };
}

function groupPlayerKillsByRound(
  match: ValorantMatch,
  searchedPuuid: string
): Map<number, ValorantKill[]> {
  const playerKillsByRound = new Map<number, ValorantKill[]>();
  for (const kill of match.kills) {
    if (kill.killerPuuid === searchedPuuid) {
      const list = playerKillsByRound.get(kill.roundNumber) ?? [];
      list.push(kill);
      playerKillsByRound.set(kill.roundNumber, list);
    }
  }
  for (const [, list] of playerKillsByRound) {
    list.sort((a, b) => a.timeInMatchMs - b.timeInMatchMs);
  }
  return playerKillsByRound;
}

export function buildTeamVisualClips(params: {
  match: ValorantMatch;
  searchedPuuid: string;
  streamer: MatchedStreamer;
  leadInSec: number;
}): MatchedClip[] {
  const { match, searchedPuuid, streamer, leadInSec } = params;
  if (
    streamer.status !== "vod_matched" ||
    !streamer.vod ||
    streamer.verificationStatus !== "verified" ||
    !match.kills.length
  ) {
    return [];
  }

  const playerKillsByRound = groupPlayerKillsByRound(match, searchedPuuid);
  const clips: MatchedClip[] = [];

  if (streamer.relation === "enemy") {
    const threePlusRounds = [...playerKillsByRound.values()].filter(
      (list) => list.length >= 3
    );
    const chosenRounds =
      threePlusRounds.length > 0
        ? threePlusRounds
        : [...playerKillsByRound.values()].filter((list) => list.length >= 2);

    for (const roundKills of chosenRounds) {
      const anchorKill = roundKills[0];
      const clip = createClipRecord({
        match,
        streamer,
        kill: anchorKill,
        badge: getPlayBadge(roundKills.length),
        role: "enemy_team_highlight",
        leadInSec,
        anchorTimeInMatchMs: anchorKill.timeInMatchMs,
        teamConfirmedOnly: true,
        killsInRound: roundKills.length,
        killIndexInRound: 1,
      });
      if (clip) clips.push(clip);
    }

    clips.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.roundNumber - b.roundNumber;
    });
    return clips.slice(0, 3);
  }

  for (const [, roundKills] of playerKillsByRound) {
    if (roundKills.length >= 3) {
      const anchorKill = roundKills[0];
      const clip = createClipRecord({
        match,
        streamer,
        kill: anchorKill,
        badge: getPlayBadge(roundKills.length),
        role: "teammate_kill",
        leadInSec,
        anchorTimeInMatchMs: anchorKill.timeInMatchMs,
        teamConfirmedOnly: true,
        killsInRound: roundKills.length,
        killIndexInRound: 1,
      });
      if (clip) clips.push(clip);
    }
  }

  clips.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.roundNumber - b.roundNumber;
  });
  return clips.slice(0, 2);
}

export function buildRankedClips(params: {
  match: ValorantMatch;
  searchedPuuid: string;
  matchedStreamers: MatchedStreamer[];
  leadInSec: number;
}): MatchedClip[] {
  const { match, searchedPuuid, matchedStreamers, leadInSec } = params;

  const eligibleStreamers = matchedStreamers.filter(
    (s) =>
      s.status === "vod_matched" &&
      Boolean(s.vod) &&
      s.verificationStatus === "verified"
  );
  if (!eligibleStreamers.length || !match.kills.length) {
    return [];
  }

  const playerKillsByRound = groupPlayerKillsByRound(match, searchedPuuid);
  const clips: MatchedClip[] = [];

  for (const streamer of eligibleStreamers) {
    if (streamer.relation === "enemy") {
      for (const kill of match.kills) {
        if (
          kill.killerPuuid === searchedPuuid &&
          kill.victimPuuid === streamer.player.puuid
        ) {
          const roundKills = playerKillsByRound.get(kill.roundNumber) ?? [kill];
          const killIdx = roundKills.findIndex(
            (k) =>
              k.timeInMatchMs === kill.timeInMatchMs &&
              k.victimPuuid === kill.victimPuuid
          );
          const anchorTimeInMatchMs =
            roundKills.length >= 3 &&
            kill.timeInMatchMs - roundKills[0].timeInMatchMs <= 15_000
              ? roundKills[0].timeInMatchMs
              : kill.timeInMatchMs;
          const clip = createClipRecord({
            match,
            streamer,
            kill,
            badge: getPlayBadge(roundKills.length),
            role: "killed_streamer",
            leadInSec,
            anchorTimeInMatchMs,
            killsInRound: roundKills.length,
            killIndexInRound: killIdx >= 0 ? killIdx + 1 : 1,
          });
          if (clip) clips.push(clip);
        } else if (
          kill.killerPuuid === streamer.player.puuid &&
          kill.victimPuuid === searchedPuuid
        ) {
          const clip = createClipRecord({
            match,
            streamer,
            kill,
            badge: "Kill",
            role: "killed_by_streamer",
            leadInSec,
          });
          if (clip) clips.push(clip);
        }
      }
    } else {
      // Teammate streamer: capture high-signal multi-kill rounds (3K+) anchored at earliest kill
      for (const [, roundKills] of playerKillsByRound) {
        if (roundKills.length >= 3) {
          const anchorKill = roundKills[0];
          const clip = createClipRecord({
            match,
            streamer,
            kill: anchorKill,
            badge: getPlayBadge(roundKills.length),
            role: "teammate_kill",
            leadInSec,
            anchorTimeInMatchMs: anchorKill.timeInMatchMs,
            killsInRound: roundKills.length,
            killIndexInRound: 1,
          });
          if (clip) clips.push(clip);
        }
      }
    }
  }

  clips.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.roundNumber - b.roundNumber;
  });

  return clips;
}
