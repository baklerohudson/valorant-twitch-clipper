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
}): MatchedClip | null {
  const { match, streamer, kill, badge, role, leadInSec } = params;
  const vod = streamer.vod!;
  const timing = computeVodSeekTiming({
    matchStartMs: match.startEpochMs,
    killTimeInMatchMs: kill.timeInMatchMs,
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
    killTimeInMatchMs: kill.timeInMatchMs,
    killEpochMs: timing.killEpochMs,
    weapon: kill.weapon,
    killerName: kill.killerName,
    victimName: kill.victimName,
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

  // Group searched player's kills per round for Ace/4K/3K/2K badges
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

  const clips: MatchedClip[] = [];

  for (const streamer of eligibleStreamers) {
    if (streamer.relation === "enemy") {
      for (const kill of match.kills) {
        if (
          kill.killerPuuid === searchedPuuid &&
          kill.victimPuuid === streamer.player.puuid
        ) {
          const roundKills = playerKillsByRound.get(kill.roundNumber) ?? [kill];
          const clip = createClipRecord({
            match,
            streamer,
            kill,
            badge: getPlayBadge(roundKills.length),
            role: "killed_streamer",
            leadInSec,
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
