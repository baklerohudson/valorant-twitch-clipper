import { describe, expect, it } from "vitest";
import { createDatabase } from "@/lib/db";
import { KlipsRepository } from "@/lib/db/repository";
import {
  buildRankedClips,
  buildTeamVisualClips,
} from "@/lib/engine/highlight-ranker";
import {
  extractHeuristicTwitchLogins,
  resolveMatchPlayers,
} from "@/lib/engine/identity-resolver";
import { parseRiotIdInput, runMatchScan } from "@/lib/engine/scanner";
import {
  buildTwitchEmbedUrl,
  formatTwitchEmbedTime,
  formatTwitchTimestamp,
  parseTwitchDurationToSec,
} from "@/lib/engine/time";
import {
  computeVodSeekTiming,
  findBestOverlappingVod,
  isRerunOrRebroadcastStream,
} from "@/lib/engine/vod-matcher";
import { DemoTwitchProvider } from "@/lib/providers/twitch";
import {
  DemoValorantProvider,
  getDemoAnchorEpochMs,
} from "@/lib/providers/valorant";
import type {
  MatchedStreamer,
  TwitchUser,
  TwitchVod,
  ValorantMatch,
  ValorantPlayer,
} from "@/lib/types";

describe("time helpers", () => {
  it("parses Twitch duration strings", () => {
    expect(parseTwitchDurationToSec("3h21m15s")).toBe(3 * 3600 + 21 * 60 + 15);
    expect(parseTwitchDurationToSec("45m12s")).toBe(45 * 60 + 12);
    expect(parseTwitchDurationToSec("58s")).toBe(58);
    expect(parseTwitchDurationToSec("2h")).toBe(7200);
    expect(parseTwitchDurationToSec("")).toBe(0);
    expect(parseTwitchDurationToSec("invalid")).toBe(0);
  });

  it("formats Twitch seek timestamps and clamps negatives", () => {
    expect(formatTwitchTimestamp(-12)).toBe("0s");
    expect(formatTwitchTimestamp(0)).toBe("0s");
    expect(formatTwitchTimestamp(42)).toBe("42s");
    expect(formatTwitchTimestamp(725)).toBe("12m05s");
    expect(formatTwitchTimestamp(5048)).toBe("1h24m08s");
  });

  it("formats Twitch embed times with explicit 0h prefix", () => {
    expect(formatTwitchEmbedTime(0)).toBe("0h00m00s");
    expect(formatTwitchEmbedTime(42)).toBe("0h00m42s");
    expect(formatTwitchEmbedTime(725)).toBe("0h12m05s");
    expect(formatTwitchEmbedTime(5048)).toBe("1h24m08s");
    expect(buildTwitchEmbedUrl("2973710082", 310, "localhost")).toBe(
      "https://player.twitch.tv/?video=2973710082&time=0h05m10s&parent=localhost&autoplay=false"
    );
  });
});

describe("VOD matching & seek timing", () => {
  const baseStart = Date.UTC(2026, 11, 20, 18, 0, 0);
  const makeVod = (id: string, startMin: number, durMin: number): TwitchVod => {
    const startEpochMs = baseStart + startMin * 60_000;
    const durationSec = durMin * 60;
    return {
      id,
      userId: "u1",
      userLogin: "streamer",
      userName: "Streamer",
      title: "Test VOD",
      url: `https://www.twitch.tv/videos/${id}`,
      createdAtIso: new Date(startEpochMs).toISOString(),
      startEpochMs,
      durationStr: `${durMin}m00s`,
      durationSec,
      endEpochMs: startEpochMs + durationSec * 1000,
      viewCount: 100,
    };
  };

  it("selects the VOD with greatest overlap and respects tolerance", () => {
    const vods = [makeVod("old", 0, 30), makeVod("best", 60, 120)];
    const matchStart = baseStart + 80 * 60_000;
    const matchEnd = matchStart + 35 * 60_000;
    const match = findBestOverlappingVod(vods, matchStart, matchEnd, 60);
    expect(match?.vod.id).toBe("best");
    expect(match?.overlapSec).toBe(35 * 60);

    // Non-overlapping VOD returns null
    const none = findBestOverlappingVod(
      vods,
      baseStart + 400 * 60_000,
      baseStart + 430 * 60_000,
      60
    );
    expect(none).toBeNull();

    // Within edge tolerance window
    const edge = findBestOverlappingVod(
      [makeVod("edge", 0, 30)],
      baseStart + 30 * 60_000 + 30_000,
      baseStart + 35 * 60_000,
      60
    );
    expect(edge?.vod.id).toBe("edge");
  });

  it("rejects 24/7 rerun and rebroadcast channels while keeping normal long streams", () => {
    expect(
      isRerunOrRebroadcastStream({
        login: "subrozavod",
        title: "OFFICIAL @Subroza 24/7 Rerun Channel",
        vodDurationSec: 32 * 3600,
      })
    ).toBe(true);
    expect(
      isRerunOrRebroadcastStream({
        login: "normalstreamer",
        title: "Ranked Grind to Immortal",
        vodDurationSec: 6 * 3600,
      })
    ).toBe(false);
    expect(
      isRerunOrRebroadcastStream({
        login: "marathon",
        title: "50h subathon",
        vodDurationSec: 50 * 3600,
      })
    ).toBe(true);
    expect(
      isRerunOrRebroadcastStream({
        login: "proplayer_vods",
        title: "VAL VOD",
        vodDurationSec: 5 * 3600,
      })
    ).toBe(true);

    const rerunVod: TwitchVod = {
      ...makeVod("rerun", 0, 32 * 60),
      userLogin: "subrozavod",
      title: "OFFICIAL @Subroza 24/7 Rerun Channel",
    };
    const normalVod: TwitchVod = {
      ...makeVod("live", 30, 6 * 60),
      userLogin: "realstreamer",
      title: "Immortal Ranked Grind",
    };
    const matchStart = baseStart + 90 * 60_000;
    const matchEnd = matchStart + 35 * 60_000;
    expect(findBestOverlappingVod([rerunVod], matchStart, matchEnd, 60)).toBeNull();
    expect(
      findBestOverlappingVod([rerunVod, normalVod], matchStart, matchEnd, 60)?.vod.id
    ).toBe("live");
  });

  it("computes seek offsets with lead-in, delay offset, clamping, and bounds", () => {
    const vodStart = baseStart;
    const matchStart = baseStart + 60 * 60_000; // 1h into VOD
    const timing = computeVodSeekTiming({
      matchStartMs: matchStart,
      killTimeInMatchMs: 14 * 60_000 + 58_000,
      vodId: "999",
      vodStartMs: vodStart,
      vodDurationSec: 4 * 3600,
      leadInSec: 7,
      streamDelayOffsetSec: 2,
    });
    expect(timing.rawOffsetSec).toBe(3600 + 14 * 60 + 58);
    expect(timing.seekSec).toBe(3600 + 14 * 60 + 53);
    expect(timing.timestampStr).toBe("1h14m53s");
    expect(timing.inBounds).toBe(true);
    expect(timing.directUrl).toBe("https://www.twitch.tv/videos/999?t=1h14m53s");

    // Clamps at 0 when kill happens near VOD start
    const clampedLow = computeVodSeekTiming({
      matchStartMs: vodStart,
      killTimeInMatchMs: 3_000,
      vodId: "999",
      vodStartMs: vodStart,
      vodDurationSec: 600,
      leadInSec: 10,
    });
    expect(clampedLow.seekSec).toBe(0);

    // Flags out-of-bounds cleanly
    const oob = computeVodSeekTiming({
      matchStartMs: vodStart + 2000 * 1000,
      killTimeInMatchMs: 0,
      vodId: "999",
      vodStartMs: vodStart,
      vodDurationSec: 600,
      leadInSec: 7,
    });
    expect(oob.inBounds).toBe(false);
    expect(oob.seekSec).toBe(600);
  });
});

describe("identity resolution", () => {
  it("extracts heuristic Twitch logins from TTV markers and tags", () => {
    const c1 = extractHeuristicTwitchLogins("TTV_BuckyBrother", "NA1");
    expect(c1[0].login).toBe("buckybrother");
    expect(c1[0].confidence).toBe(0.78);

    const c2 = extractHeuristicTwitchLogins("KiraVal", "TTV");
    expect(c2[0].login).toBe("kiraval");
    expect(c2[0].confidence).toBe(0.78);

    const c3 = extractHeuristicTwitchLogins("PlainPlayer", "NA1");
    expect(c3[0].login).toBe("plainplayer");
    expect(c3[0].confidence).toBe(0.55);

    const c4 = extractHeuristicTwitchLogins("ab", "1");
    expect(c4).toHaveLength(0);
  });

  it("applies priority: PUUID > Riot ID > Heuristic and enforces opt-outs", async () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    repo.upsertMapping({
      puuid: "p-puuid",
      riotName: "RenamedAcc",
      riotTag: "EUW",
      twitchLogin: "puuid_streamer",
    });
    repo.upsertMapping({
      riotName: "TagMatched",
      riotTag: "NA1",
      twitchLogin: "riotid_streamer",
    });
    repo.addOptOut("blocked_tv", "opted out");

    const players: ValorantPlayer[] = [
      { puuid: "me", name: "Me", tag: "NA1", team: "Blue", agent: "Jett", rank: "Ascendant 1", kills: 10, deaths: 10, assists: 2 },
      { puuid: "p-puuid", name: "RenamedAcc", tag: "EUW", team: "Red", agent: "Reyna", rank: "Immortal 1", kills: 12, deaths: 8, assists: 2 },
      { puuid: "p-tag", name: "TagMatched", tag: "NA1", team: "Red", agent: "Omen", rank: "Diamond 3", kills: 8, deaths: 10, assists: 5 },
      { puuid: "p-ttv", name: "TTV_Blocked_TV", tag: "NA1", team: "Red", agent: "Sova", rank: "Diamond 2", kills: 7, deaths: 11, assists: 4 },
    ];

    const fakeTwitch = {
      async getUsersByLogins(logins: string[]) {
        const m = new Map<string, TwitchUser>();
        for (const l of logins) {
          if (l === "blocked_tv") {
            m.set(l, { id: "tw-blocked", login: "blocked_tv", displayName: "Blocked_TV" });
          }
        }
        return m;
      },
      async getArchiveVods() {
        return [];
      },
    };

    const outcome = await resolveMatchPlayers(players, "me", repo, fakeTwitch);
    const byPuuid = new Map(outcome.resolved.map((r) => [r.player.puuid, r]));

    expect(byPuuid.get("p-puuid")?.method).toBe("puuid_registry");
    expect(byPuuid.get("p-puuid")?.twitchUser.login).toBe("puuid_streamer");
    expect(byPuuid.get("p-tag")?.method).toBe("riot_id_registry");
    expect(byPuuid.get("p-tag")?.twitchUser.login).toBe("riotid_streamer");
    expect(byPuuid.get("p-ttv")?.optedOut).toBe(true);
    expect(byPuuid.get("p-ttv")?.method).toBe("opted_out");
  });
});

describe("highlight ranking", () => {
  it("ranks Ace enemy reaction above teammate multi-kill and killed-by duels", () => {
    const start = Date.UTC(2026, 11, 20, 18, 0, 0);
    const me: ValorantPlayer = { puuid: "me", name: "Me", tag: "NA1", team: "Blue", agent: "Jett", rank: "Ascendant 2", kills: 20, deaths: 10, assists: 2 };
    const enemy: ValorantPlayer = { puuid: "e1", name: "Enemy", tag: "NA1", team: "Red", agent: "Reyna", rank: "Immortal 1", kills: 15, deaths: 15, assists: 3 };
    const ally: ValorantPlayer = { puuid: "a1", name: "Ally", tag: "NA1", team: "Blue", agent: "Sage", rank: "Ascendant 1", kills: 12, deaths: 12, assists: 8 };
    const makeOther = (i: number): ValorantPlayer => ({
      puuid: `o${i}`, name: `Other${i}`, tag: "NA1", team: "Red", agent: "Omen", rank: "Diamond 3", kills: 5, deaths: 10, assists: 2,
    });

    const match: ValorantMatch = {
      matchId: "m1",
      map: "Corrode",
      mode: "Competitive",
      queueId: "competitive",
      startedAtIso: new Date(start).toISOString(),
      startEpochMs: start,
      durationMs: 30 * 60_000,
      endEpochMs: start + 30 * 60_000,
      redRounds: 8,
      blueRounds: 13,
      players: [me, enemy, ally, makeOther(1), makeOther(2), makeOther(3), makeOther(4)],
      kills: [
        // Round 5 Ace killing enemy
        ...[1, 2, 3, 4].map((i) => ({
          roundNumber: 5, timeInMatchMs: 5 * 60_000 + i * 1000, timeInRoundMs: i * 1000,
          killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Blue" as const,
          victimPuuid: `o${i}`, victimName: `Other${i}`, victimTag: "NA1", victimTeam: "Red" as const, weapon: "Vandal",
        })),
        {
          roundNumber: 5, timeInMatchMs: 5 * 60_000 + 8000, timeInRoundMs: 8000,
          killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Blue",
          victimPuuid: "e1", victimName: "Enemy", victimTag: "NA1", victimTeam: "Red", weapon: "Vandal",
        },
        // Round 9 enemy kills me
        {
          roundNumber: 9, timeInMatchMs: 9 * 60_000 + 5000, timeInRoundMs: 5000,
          killerPuuid: "e1", killerName: "Enemy", killerTag: "NA1", killerTeam: "Red",
          victimPuuid: "me", victimName: "Me", victimTag: "NA1", victimTeam: "Blue", weapon: "Vandal",
        },
      ],
    };

    const vod: TwitchVod = {
      id: "v1", userId: "u1", userLogin: "s", userName: "S", title: "Live",
      url: "https://www.twitch.tv/videos/v1", createdAtIso: new Date(start - 60_000).toISOString(),
      startEpochMs: start - 60_000, durationStr: "2h", durationSec: 7200,
      endEpochMs: start + 7140_000, viewCount: 100,
    };

    const matchedStreamers: MatchedStreamer[] = [
      { player: enemy, relation: "enemy", method: "puuid_registry", confidence: 1, twitchUser: { id: "u1", login: "enemy_tv", displayName: "Enemy_TV" }, status: "vod_matched", vod, overlapSec: 1800, verificationStatus: "verified", verificationEvidence: "registry", note: "" },
      { player: ally, relation: "teammate", method: "puuid_registry", confidence: 1, twitchUser: { id: "u2", login: "ally_tv", displayName: "Ally_TV" }, status: "vod_matched", vod: { ...vod, id: "v2" }, overlapSec: 1800, verificationStatus: "verified", verificationEvidence: "registry", note: "" },
    ];

    const clips = buildRankedClips({
      match,
      searchedPuuid: "me",
      matchedStreamers,
      leadInSec: 7,
    });

    expect(clips.length).toBe(3);
    expect(clips[0].role).toBe("killed_streamer");
    expect(clips[0].badge).toBe("Ace");
    expect(clips[1].role).toBe("teammate_kill");
    expect(clips[2].role).toBe("killed_by_streamer");
  });

  it("anchors rapid 3K+/4K killed_streamer clips at kill #1 when within 15s, otherwise at streamer death", () => {
    const start = Date.UTC(2026, 11, 20, 18, 0, 0);
    const me: ValorantPlayer = { puuid: "me", name: "Me", tag: "NA1", team: "Red", agent: "Reyna", rank: "Ascendant 2", kills: 20, deaths: 10, assists: 2 };
    const enemy: ValorantPlayer = { puuid: "e1", name: "Sm1thLive", tag: "WGN", team: "Blue", agent: "Phoenix", rank: "Ascendant 1", kills: 15, deaths: 15, assists: 3 };
    const other: ValorantPlayer = { puuid: "o1", name: "Other", tag: "NA1", team: "Blue", agent: "Sova", rank: "Diamond 3", kills: 5, deaths: 10, assists: 2 };
    const vod: TwitchVod = {
      id: "v1", userId: "u1", userLogin: "sm1thlive", userName: "Sm1thLive", title: "Live",
      url: "https://www.twitch.tv/videos/v1", createdAtIso: new Date(start).toISOString(),
      startEpochMs: start, durationStr: "2h", durationSec: 7200,
      endEpochMs: start + 7200_000, viewCount: 100,
    };
    const match: ValorantMatch = {
      matchId: "m-anchor",
      map: "Sunset",
      mode: "Competitive",
      queueId: "competitive",
      startedAtIso: new Date(start).toISOString(),
      startEpochMs: start,
      durationMs: 30 * 60_000,
      endEpochMs: start + 30 * 60_000,
      redRounds: 13,
      blueRounds: 10,
      players: [me, enemy, other],
      kills: [
        // Round 6: rapid 4K (streamer is kill #2, 5s after kill #1 -> anchor at 453s)
        { roundNumber: 6, timeInMatchMs: 453_000, timeInRoundMs: 10_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "o1", victimName: "Other", victimTag: "NA1", victimTeam: "Blue", weapon: "Phantom" },
        { roundNumber: 6, timeInMatchMs: 458_000, timeInRoundMs: 15_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "e1", victimName: "Sm1thLive", victimTag: "WGN", victimTeam: "Blue", weapon: "Shorty" },
        { roundNumber: 6, timeInMatchMs: 473_000, timeInRoundMs: 30_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "o1", victimName: "Other", victimTag: "NA1", victimTeam: "Blue", weapon: "Phantom" },
        { roundNumber: 6, timeInMatchMs: 474_000, timeInRoundMs: 31_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "o1", victimName: "Other", victimTag: "NA1", victimTeam: "Blue", weapon: "Phantom" },
        // Round 9: slow 3K (streamer is kill #3, 25s after kill #1 -> stay on streamer death at 725s)
        { roundNumber: 9, timeInMatchMs: 700_000, timeInRoundMs: 5_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "o1", victimName: "Other", victimTag: "NA1", victimTeam: "Blue", weapon: "Vandal" },
        { roundNumber: 9, timeInMatchMs: 710_000, timeInRoundMs: 15_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "o1", victimName: "Other", victimTag: "NA1", victimTeam: "Blue", weapon: "Vandal" },
        { roundNumber: 9, timeInMatchMs: 725_000, timeInRoundMs: 30_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "e1", victimName: "Sm1thLive", victimTag: "WGN", victimTeam: "Blue", weapon: "Vandal" },
      ],
    };
    const matchedStreamers: MatchedStreamer[] = [
      { player: enemy, relation: "enemy", method: "ttv_heuristic", confidence: 0.78, twitchUser: { id: "u1", login: "sm1thlive", displayName: "Sm1thLive" }, status: "vod_matched", vod, overlapSec: 1800, verificationStatus: "verified", verificationEvidence: "ttv", note: "" },
    ];
    const clips = buildRankedClips({ match, searchedPuuid: "me", matchedStreamers, leadInSec: 7 });
    const r6 = clips.find((c) => c.roundNumber === 6)!;
    const r9 = clips.find((c) => c.roundNumber === 9)!;
    expect(r6.killTimeInMatchMs).toBe(453_000);
    expect(r6.timing.seekSec).toBe(446);
    expect(r6.killsInRound).toBe(4);
    expect(r6.killIndexInRound).toBe(2);
    expect(r9.killTimeInMatchMs).toBe(725_000);
    expect(r9.timing.seekSec).toBe(718);
  });

  it("emits at most one enemy_team_highlight clip per multi-kill round for teamConfirmedOnly visual matches", () => {
    const start = Date.UTC(2026, 11, 20, 18, 0, 0);
    const me: ValorantPlayer = { puuid: "me", name: "Me", tag: "NA1", team: "Red", agent: "Reyna", rank: "Ascendant 2", kills: 20, deaths: 10, assists: 2 };
    const e1: ValorantPlayer = { puuid: "e1", name: "Enemy1", tag: "NA1", team: "Blue", agent: "Sova", rank: "Ascendant 1", kills: 10, deaths: 10, assists: 2 };
    const e2: ValorantPlayer = { puuid: "e2", name: "Enemy2", tag: "NA1", team: "Blue", agent: "Jett", rank: "Ascendant 1", kills: 10, deaths: 10, assists: 2 };
    const e3: ValorantPlayer = { puuid: "e3", name: "Enemy3", tag: "NA1", team: "Blue", agent: "Clove", rank: "Ascendant 1", kills: 10, deaths: 10, assists: 2 };
    const vod: TwitchVod = {
      id: "v-vis", userId: "u-vis", userLogin: "vis_streamer", userName: "VisStreamer", title: "Ranked",
      url: "https://www.twitch.tv/videos/v-vis", createdAtIso: new Date(start).toISOString(),
      startEpochMs: start, durationStr: "2h", durationSec: 7200,
      endEpochMs: start + 7200_000, viewCount: 100,
    };
    const match: ValorantMatch = {
      matchId: "m-vis",
      map: "Haven",
      mode: "Competitive",
      queueId: "competitive",
      startedAtIso: new Date(start).toISOString(),
      startEpochMs: start,
      durationMs: 30 * 60_000,
      endEpochMs: start + 30 * 60_000,
      redRounds: 11,
      blueRounds: 13,
      players: [me, e1, e2, e3],
      kills: [
        { roundNumber: 8, timeInMatchMs: 623_000, timeInRoundMs: 10_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "e1", victimName: "Enemy1", victimTag: "NA1", victimTeam: "Blue", weapon: "Vandal" },
        { roundNumber: 8, timeInMatchMs: 631_000, timeInRoundMs: 18_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "e2", victimName: "Enemy2", victimTag: "NA1", victimTeam: "Blue", weapon: "Vandal" },
        { roundNumber: 8, timeInMatchMs: 644_000, timeInRoundMs: 31_000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Red", victimPuuid: "e3", victimName: "Enemy3", victimTag: "NA1", victimTeam: "Blue", weapon: "Vandal" },
      ],
    };
    const streamer: MatchedStreamer = {
      player: e1,
      relation: "enemy",
      method: "visual_hud_match",
      confidence: 0.95,
      twitchUser: { id: "u-vis", login: "vis_streamer", displayName: "VisStreamer" },
      status: "vod_matched",
      vod,
      overlapSec: 1800,
      verificationStatus: "verified",
      verificationEvidence: "10/10 visual match",
      teamConfirmedOnly: true,
      candidatePlayers: [e1, e2, e3],
      note: "",
    };

    const clips = buildTeamVisualClips({ match, searchedPuuid: "me", streamer, leadInSec: 7 });
    expect(clips).toHaveLength(1);
    expect(clips[0].role).toBe("enemy_team_highlight");
    expect(clips[0].teamConfirmedOnly).toBe(true);
    expect(clips[0].badge).toBe("3K");
    expect(clips[0].killTimeInMatchMs).toBe(623_000);
  });
});

describe("end-to-end scan pipeline", () => {
  it("validates Riot ID format", () => {
    expect(parseRiotIdInput("DemoPlayer#NA1")).toEqual({
      name: "DemoPlayer",
      tag: "NA1",
    });
    expect(() => parseRiotIdInput("MissingTag")).toThrow();
  });

  it("runs demo scan, persists to SQLite, and resolves custom added mappings", async () => {
    const db = createDatabase(":memory:", { seed: true });
    const repo = new KlipsRepository(db);
    const anchor = getDemoAnchorEpochMs(Date.UTC(2026, 11, 27, 12, 0, 0));
    const valorantProvider = new DemoValorantProvider(anchor);
    const twitchProvider = new DemoTwitchProvider(repo, anchor);

    const scan1 = await runMatchScan(
      { riotId: "DemoPlayer#NA1", region: "na", requestedMode: "demo" },
      { repo, valorantProvider, twitchProvider, effectiveMode: "demo" }
    );

    expect(scan1.summary.matchesScanned).toBe(6);
    expect(scan1.summary.totalClipsFound).toBeGreaterThan(0);

    // Corrode has mooda (PUUID) + buckybrother (TTV heuristic)
    const corrode = scan1.matches.find((m) => m.match.map === "Corrode");
    expect(corrode?.status).toBe("enemy_streamer");
    expect(
      corrode?.streamers.some(
        (s) => s.twitchUser.login === "mooda" && s.method === "puuid_registry"
      )
    ).toBe(true);
    expect(
      corrode?.streamers.some(
        (s) =>
          s.twitchUser.login === "buckybrother" &&
          s.method === "ttv_heuristic"
      )
    ).toBe(true);
    expect(corrode?.clips[0].badge).toBe("Ace");

    // Haven has teammate turnuptaco
    const haven = scan1.matches.find((m) => m.match.map === "Haven");
    expect(haven?.status).toBe("teammate_streamer");

    // Bind has silentvodtv (no_vod) and optedout_val (opted_out)
    const bind = scan1.matches.find((m) => m.match.map === "Bind");
    expect(bind?.status).toBe("streamer_no_vod");
    expect(
      bind?.streamers.some(
        (s) => s.twitchUser.login === "silentvodtv" && s.status === "no_vod"
      )
    ).toBe(true);
    expect(
      bind?.streamers.some(
        (s) => s.twitchUser.login === "optedout_val" && s.status === "opted_out"
      )
    ).toBe(true);

    // Persisted in SQLite
    const saved = repo.getScanRun(scan1.scanId);
    expect(saved?.scanId).toBe(scan1.scanId);

    // Custom mapping turns previously unmatched JettMain#NA1 into a resolved streamer with clips
    repo.upsertMapping({
      riotName: "JettMain",
      riotTag: "NA1",
      twitchLogin: "custom_jett_tv",
    });

    const scan2 = await runMatchScan(
      { riotId: "DemoPlayer#NA1", region: "na", requestedMode: "demo" },
      { repo, valorantProvider, twitchProvider, effectiveMode: "demo" }
    );
    const corrode2 = scan2.matches.find((m) => m.match.map === "Corrode");
    expect(
      corrode2?.streamers.some(
        (s) =>
          s.twitchUser.login === "custom_jett_tv" &&
          s.method === "riot_id_registry" &&
          s.status === "vod_matched"
      )
    ).toBe(true);
    expect(corrode2!.clips.length).toBeGreaterThan(corrode!.clips.length);
  });
});
