import { describe, expect, it, vi } from "vitest";
import { createDatabase } from "@/lib/db";
import { KlipsRepository } from "@/lib/db/repository";
import { buildRankedClips } from "@/lib/engine/highlight-ranker";
import { runMatchScan } from "@/lib/engine/scanner";
import {
  autoLearnVisualMappings,
  matchValorantGameToSnapshots,
} from "@/lib/engine/visual-matcher";
import { computeVodSeekTiming } from "@/lib/engine/vod-matcher";
import { HelixTwitchProvider } from "@/lib/providers/twitch";
import {
  getIndexerDaemonStatus,
  stopIndexerDaemon,
} from "@/lib/vision/daemon";
import {
  ALLY_SCORE_BOX,
  HUD_HEIGHT,
  HUD_WIDTH,
  RIGHT_AGENT_SLOTS,
} from "@/lib/vision/hud-layout";
import { readScoreBox } from "@/lib/vision/hud-parser";
import { SCORE_DIGIT_TEMPLATES } from "@/lib/vision/score-templates";
import {
  buildYoloScoreTensor,
  decodeYoloScoreOutput,
} from "@/lib/vision/yolo-score-ocr";
import {
  clearSweepEtagCache,
  repollIncompleteStreamsForAllAlive,
  runLiveIndexerSweep,
} from "@/lib/vision/indexer";
import type {
  MatchedStreamer,
  StreamHudSnapshot,
  TwitchUser,
  TwitchVod,
  ValorantMatch,
  ValorantPlayer,
} from "@/lib/types";

function makePlayer(
  puuid: string,
  name: string,
  team: "Red" | "Blue",
  agent: string
): ValorantPlayer {
  return {
    puuid,
    name,
    tag: "NA1",
    team,
    agent,
    rank: "Ascendant 1",
    kills: 15,
    deaths: 12,
    assists: 4,
  };
}

function makeMatch(
  matchId: string,
  startMs: number,
  blueAgents: string[],
  redAgents: string[],
  extraBluePuuid?: string,
  extraRedPuuid?: string
): ValorantMatch {
  const blue = blueAgents.map((agent, i) =>
    makePlayer(
      i === 0 && extraBluePuuid ? extraBluePuuid : `${matchId}-b${i}`,
      i === 0 && extraBluePuuid ? "TargetStreamer" : `Blue${i}`,
      "Blue",
      agent
    )
  );
  const red = redAgents.map((agent, i) =>
    makePlayer(
      i === 0 && extraRedPuuid ? extraRedPuuid : `${matchId}-r${i}`,
      i === 0 && extraRedPuuid ? "TargetStreamer" : `Red${i}`,
      "Red",
      agent
    )
  );
  return {
    matchId,
    map: "Haven",
    mode: "Competitive",
    queueId: "competitive",
    startedAtIso: new Date(startMs).toISOString(),
    startEpochMs: startMs,
    durationMs: 35 * 60_000,
    endEpochMs: startMs + 35 * 60_000,
    redRounds: 9,
    blueRounds: 13,
    players: [...blue, ...red],
    kills: [],
  };
}

describe("visual HUD match correlation", () => {
  const baseStart = Date.UTC(2026, 11, 27, 4, 0, 0);

  it("matches 5v5 agent composition in both Blue and Red orientations", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const match = makeMatch(
      "m-orient",
      baseStart,
      ["Jett", "Omen", "Sova", "Reyna", "Cypher"],
      ["Killjoy", "Neon", "Sage", "Viper", "Fade"]
    );

    const snapBlue: StreamHudSnapshot = {
      streamId: "s1",
      twitchUserId: "tw1",
      twitchLogin: "bluestreamer",
      twitchDisplayName: "BlueStreamer",
      streamTitle: "Live",
      language: "en",
      viewerCount: 50,
      capturedAtMs: baseStart + 10 * 60_000,
      inGame: true,
      hudConfidence: 0.85,
      leftAgents: ["Jett", "Omen", "Sova", "Reyna", "Cypher"],
      rightAgents: ["Killjoy", "Neon", "Sage", "Viper", "Fade"],
      leftScore: 5,
      rightScore: 3,
      thumbnailUrl: "https://example.com/1.jpg",
    };

    const snapRed: StreamHudSnapshot = {
      ...snapBlue,
      streamId: "s2",
      twitchUserId: "tw2",
      twitchLogin: "redstreamer",
      twitchDisplayName: "RedStreamer",
      leftAgents: ["Killjoy", "Neon", "Sage", "Viper", "Fade"],
      rightAgents: ["Jett", "Omen", "Sova", "Reyna", "Cypher"],
      leftScore: 4,
      rightScore: 6,
    };

    const hits = matchValorantGameToSnapshots({
      match,
      searchedPuuid: "m-orient-b0",
      searchedTeam: "Blue",
      snapshots: [snapBlue, snapRed],
      repo,
    });

    const blueHit = hits.find((h) => h.twitchUser.login === "bluestreamer");
    const redHit = hits.find((h) => h.twitchUser.login === "redstreamer");

    expect(blueHit?.matchedTeam).toBe("Blue");
    expect(blueHit?.relation).toBe("teammate");
    expect(redHit?.matchedTeam).toBe("Red");
    expect(redHit?.relation).toBe("enemy");
  });

  it("aggregates partial mid-round snapshots to confirm a match", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const match = makeMatch(
      "m-partial",
      baseStart,
      ["Chamber", "Omen", "Hush", "Reyna", "Sova"],
      ["Killjoy", "Neon", "Jett", "Fade", "Clove"]
    );

    const snaps: StreamHudSnapshot[] = [
      {
        streamId: "s1",
        twitchUserId: "tw1",
        twitchLogin: "zikzlol",
        twitchDisplayName: "zikzlol",
        streamTitle: "Ranked",
        language: "en",
        viewerCount: 400,
        capturedAtMs: baseStart + 5 * 60_000,
        inGame: true,
        hudConfidence: 0.8,
        leftAgents: ["Chamber", "Omen", "Hush"],
        rightAgents: ["Killjoy", "Neon", "Fade"],
        leftScore: 2,
        rightScore: 1,
        thumbnailUrl: "",
      },
      {
        streamId: "s1",
        twitchUserId: "tw1",
        twitchLogin: "zikzlol",
        twitchDisplayName: "zikzlol",
        streamTitle: "Ranked",
        language: "en",
        viewerCount: 400,
        capturedAtMs: baseStart + 12 * 60_000,
        inGame: true,
        hudConfidence: 0.82,
        leftAgents: ["Reyna", "Sova"],
        rightAgents: ["Jett", "Clove"],
        leftScore: 5,
        rightScore: 4,
        thumbnailUrl: "",
      },
    ];

    const hits = matchValorantGameToSnapshots({
      match,
      searchedPuuid: "m-partial-r0",
      searchedTeam: "Red",
      snapshots: snaps,
      repo,
    });

    expect(hits).toHaveLength(1);
    expect(hits[0].totalHits).toBe(10);
    expect(hits[0].matchedTeam).toBe("Blue");
    expect(hits[0].relation).toBe("enemy");
  });

  it("rejects near-miss 8/10 with contradictions and multi-game soup snapshots", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const match = makeMatch(
      "m-nearmiss",
      baseStart,
      ["Fade", "Clove", "Killjoy", "Hush", "Jett"],
      ["Fade", "Clove", "Chamber", "Reyna", "Jett"]
    );

    // Like @suubbie: 4v4 matching, but Reyna instead of Hush on Blue (contradiction!)
    const nearMissSnap: StreamHudSnapshot = {
      streamId: "s-sub",
      twitchUserId: "tw-sub",
      twitchLogin: "suubbie",
      twitchDisplayName: "suubbie",
      streamTitle: "",
      language: "en",
      viewerCount: 20,
      capturedAtMs: baseStart + 10 * 60_000,
      inGame: true,
      hudConfidence: 0.76,
      leftAgents: ["Clove", "Jett", "Killjoy", "Fade", "Reyna"],
      rightAgents: ["Fade", "Reyna", "Clove", "Jett"],
      leftScore: 8,
      rightScore: null,
      thumbnailUrl: "",
    };

    // Multi-game soup: Game A snapshot during mid-match contradicts match, Game B happens to have exact 10
    const soupWrong: StreamHudSnapshot = {
      streamId: "s-soup",
      twitchUserId: "tw-soup",
      twitchLogin: "souper",
      twitchDisplayName: "souper",
      streamTitle: "",
      language: "en",
      viewerCount: 15,
      capturedAtMs: baseStart + 15 * 60_000,
      inGame: true,
      hudConfidence: 0.8,
      leftAgents: ["Astra", "Harbor", "Breach", "Yoru"],
      rightAgents: ["Viper", "Sage", "Skye", "Omen"],
      leftScore: 5,
      rightScore: 4,
      thumbnailUrl: "",
    };
    const soupExact: StreamHudSnapshot = {
      ...soupWrong,
      capturedAtMs: baseStart + 32 * 60_000,
      leftAgents: ["Fade", "Clove", "Killjoy", "Hush", "Jett"],
      rightAgents: ["Fade", "Clove", "Chamber", "Reyna", "Jett"],
    };

    const hits = matchValorantGameToSnapshots({
      match,
      searchedPuuid: "m-nearmiss-b0",
      searchedTeam: "Blue",
      snapshots: [nearMissSnap, soupWrong, soupExact],
      repo,
    });
    expect(hits).toHaveLength(0);
  });

  it("rejects impossible scores and respects streamer opt-outs", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    repo.addOptOut("optedout_hud", "test opt out");
    const match = makeMatch(
      "m-reject",
      baseStart,
      ["Jett", "Omen", "Sova", "Reyna", "Cypher"],
      ["Killjoy", "Neon", "Sage", "Viper", "Fade"]
    );

    const badScoreSnap: StreamHudSnapshot = {
      streamId: "s1",
      twitchUserId: "tw1",
      twitchLogin: "wronggame",
      twitchDisplayName: "WrongGame",
      streamTitle: "",
      language: "en",
      viewerCount: 10,
      capturedAtMs: baseStart + 5 * 60_000,
      inGame: true,
      hudConfidence: 0.9,
      leftAgents: ["Jett", "Omen", "Sova", "Reyna"],
      rightAgents: ["Killjoy", "Neon", "Sage"],
      leftScore: 15, // Impossible for 13-9 match!
      rightScore: 14,
      thumbnailUrl: "",
    };

    const optedOutSnap: StreamHudSnapshot = {
      ...badScoreSnap,
      twitchLogin: "optedout_hud",
      leftScore: 4,
      rightScore: 3,
    };

    const hits = matchValorantGameToSnapshots({
      match,
      searchedPuuid: "m-reject-b0",
      searchedTeam: "Blue",
      snapshots: [badScoreSnap, optedOutSnap],
      repo,
    });

    expect(hits).toHaveLength(0);
  });

  it("auto-learns exact PUUID by intersecting candidate teams across 2 matches", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);

    const m1 = makeMatch(
      "m1",
      baseStart,
      ["Jett", "Omen", "Sova", "Reyna", "Cypher"],
      ["Killjoy", "Neon", "Sage", "Viper", "Fade"],
      "puuid-unique-streamer"
    );
    const m2 = makeMatch(
      "m2",
      baseStart + 60 * 60_000,
      ["Astra", "Skye", "Breach", "Yoru", "Harbor"],
      ["Phoenix", "Gekko", "Clove", "Deadlock", "Vyse"],
      undefined,
      "puuid-unique-streamer"
    );

    const h1 = matchValorantGameToSnapshots({
      match: m1,
      searchedPuuid: "m1-r0",
      searchedTeam: "Red",
      snapshots: [
        {
          streamId: "s1",
          twitchUserId: "tw-auto",
          twitchLogin: "auto_streamer",
          twitchDisplayName: "AutoStreamer",
          streamTitle: "",
          language: "en",
          viewerCount: 80,
          capturedAtMs: baseStart + 10 * 60_000,
          inGame: true,
          hudConfidence: 0.9,
          leftAgents: ["Jett", "Omen", "Sova", "Reyna", "Cypher"],
          rightAgents: ["Killjoy", "Neon", "Sage", "Viper", "Fade"],
          leftScore: 5,
          rightScore: 3,
          thumbnailUrl: "",
        },
      ],
      repo,
    });

    const h2 = matchValorantGameToSnapshots({
      match: m2,
      searchedPuuid: "m2-b0",
      searchedTeam: "Blue",
      snapshots: [
        {
          streamId: "s1",
          twitchUserId: "tw-auto",
          twitchLogin: "auto_streamer",
          twitchDisplayName: "AutoStreamer",
          streamTitle: "",
          language: "en",
          viewerCount: 80,
          capturedAtMs: baseStart + 70 * 60_000,
          inGame: true,
          hudConfidence: 0.9,
          leftAgents: ["Phoenix", "Gekko", "Clove", "Deadlock", "Vyse"],
          rightAgents: ["Astra", "Skye", "Breach", "Yoru", "Harbor"],
          leftScore: 6,
          rightScore: 4,
          thumbnailUrl: "",
        },
      ],
      repo,
    });

    const learned = autoLearnVisualMappings([...h1, ...h2], repo);
    expect(learned).toHaveLength(1);
    expect(learned[0].puuid).toBe("puuid-unique-streamer");

    const saved = repo.findMappingByPuuid("puuid-unique-streamer");
    expect(saved?.source).toBe("visual_match");
    expect(saved?.twitchLogin).toBe("auto_streamer");
  });
});

describe("bare username false-positive suppression", () => {
  it("drops zero-VOD username_heuristic hits while preserving vod_matched and ttv_heuristic", async () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const start = Date.UTC(2026, 11, 27, 2, 0, 0);

    const me = makePlayer("me", "Me", "Blue", "Jett");
    const randomWord = makePlayer("p-rand", "Aimer", "Red", "Omen");
    const realNameStreamer = makePlayer("p-live", "RealStream", "Red", "Reyna");
    const ttvNoVod = makePlayer("p-ttv", "TTV_NoVodGuy", "Red", "Sova");

    const match: ValorantMatch = {
      matchId: "m-fp",
      map: "Sunset",
      mode: "Competitive",
      queueId: "competitive",
      startedAtIso: new Date(start).toISOString(),
      startEpochMs: start,
      durationMs: 30 * 60_000,
      endEpochMs: start + 30 * 60_000,
      redRounds: 7,
      blueRounds: 13,
      players: [me, randomWord, realNameStreamer, ttvNoVod],
      kills: [],
    };

    const fakeValorant = {
      async getAccount() {
        return { puuid: "me", name: "Me", tag: "NA1", region: "na" as const, accountLevel: 100 };
      },
      async getRecentMatches() {
        return [match];
      },
    };

    const overlappingVod: TwitchVod = {
      id: "v-real",
      userId: "tw-real",
      userLogin: "realstream",
      userName: "RealStream",
      title: "VALORANT",
      url: "https://www.twitch.tv/videos/v-real",
      createdAtIso: new Date(start - 60_000).toISOString(),
      startEpochMs: start - 60_000,
      durationStr: "2h00m00s",
      durationSec: 7200,
      endEpochMs: start + 7140_000,
      viewCount: 50,
    };

    const fakeTwitch = {
      async getUsersByLogins(logins: string[]) {
        const m = new Map<string, TwitchUser>();
        for (const l of logins) {
          if (l === "aimer") m.set(l, { id: "tw-aimer", login: "aimer", displayName: "Aimer" });
          if (l === "realstream") m.set(l, { id: "tw-real", login: "realstream", displayName: "RealStream" });
          if (l === "novodguy") m.set(l, { id: "tw-ttv", login: "novodguy", displayName: "NoVodGuy" });
        }
        return m;
      },
      async getArchiveVods(userId: string) {
        if (userId === "tw-real") return [overlappingVod];
        return [];
      },
    };

    const result = await runMatchScan(
      { riotId: "Me#NA1", region: "na", requestedMode: "demo" },
      { repo, valorantProvider: fakeValorant, twitchProvider: fakeTwitch, effectiveMode: "demo" }
    );

    const logins = result.matches[0].streamers.map((s) => s.twitchUser.login);
    expect(logins).not.toContain("aimer"); // suppressed false positive!
    expect(logins).not.toContain("realstream"); // bare name never enters confirmed streamers without visual proof!
    expect(logins).toContain("novodguy"); // kept because explicit TTV marker!
  });

  it("drops out-of-bounds kills, requires 3K+ for teammates, downgrades <20% overlap, and respects rejections", async () => {
    const start = Date.UTC(2026, 11, 27, 1, 48, 0);
    // VOD starts 34 minutes after match start (like @danny bug)
    const vodStart = start + 34 * 60_000;
    const vod: TwitchVod = {
      id: "v-late",
      userId: "tw-late",
      userLogin: "danny",
      userName: "danny",
      title: "COMMUNITY GAME NIGHT",
      url: "https://www.twitch.tv/videos/v-late",
      createdAtIso: new Date(vodStart).toISOString(),
      startEpochMs: vodStart,
      durationStr: "18m0s",
      durationSec: 18 * 60,
      endEpochMs: vodStart + 18 * 60_000,
      viewCount: 100,
    };

    // Kill at +5m in match happened BEFORE vodStart -> strictly out of bounds
    const oobTiming = computeVodSeekTiming({
      matchStartMs: start,
      killTimeInMatchMs: 5 * 60_000,
      vodId: vod.id,
      vodStartMs: vod.startEpochMs,
      vodDurationSec: vod.durationSec,
      leadInSec: 7,
    });
    expect(oobTiming.inBounds).toBe(false);

    // Highlight ranker drops out-of-bounds kills AND requires 3K+ for teammates
    const me = makePlayer("me", "Me", "Blue", "Jett");
    const mate = makePlayer("mate", "Mate", "Blue", "Clove");
    const e1 = makePlayer("e1", "E1", "Red", "Omen");
    const e2 = makePlayer("e2", "E2", "Red", "Sova");
    const e3 = makePlayer("e3", "E3", "Red", "Reyna");

    const fullVod: TwitchVod = {
      ...vod,
      id: "v-full",
      startEpochMs: start - 60_000,
      durationSec: 7200,
      endEpochMs: start + 7140_000,
    };

    const match: ValorantMatch = {
      matchId: "m-bounds",
      map: "Abyss",
      mode: "Competitive",
      queueId: "competitive",
      startedAtIso: new Date(start).toISOString(),
      startEpochMs: start,
      durationMs: 40 * 60_000,
      endEpochMs: start + 40 * 60_000,
      redRounds: 12,
      blueRounds: 14,
      players: [me, mate, e1, e2, e3],
      kills: [
        // Round 2: 2K (should be skipped for teammate POV)
        { roundNumber: 2, timeInMatchMs: 2 * 60_000, timeInRoundMs: 1000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Blue", victimPuuid: "e1", victimName: "E1", victimTag: "NA1", victimTeam: "Red", weapon: "Vandal" },
        { roundNumber: 2, timeInMatchMs: 2 * 60_000 + 2000, timeInRoundMs: 3000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Blue", victimPuuid: "e2", victimName: "E2", victimTag: "NA1", victimTeam: "Red", weapon: "Vandal" },
        // Round 5: 3K (should be kept for teammate POV on fullVod, dropped on late vod)
        { roundNumber: 5, timeInMatchMs: 5 * 60_000, timeInRoundMs: 1000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Blue", victimPuuid: "e1", victimName: "E1", victimTag: "NA1", victimTeam: "Red", weapon: "Vandal" },
        { roundNumber: 5, timeInMatchMs: 5 * 60_000 + 2000, timeInRoundMs: 3000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Blue", victimPuuid: "e2", victimName: "E2", victimTag: "NA1", victimTeam: "Red", weapon: "Vandal" },
        { roundNumber: 5, timeInMatchMs: 5 * 60_000 + 4000, timeInRoundMs: 5000, killerPuuid: "me", killerName: "Me", killerTag: "NA1", killerTeam: "Blue", victimPuuid: "e3", victimName: "E3", victimTag: "NA1", victimTeam: "Red", weapon: "Vandal" },
      ],
    };

    const lateStreamer: MatchedStreamer = {
      player: mate, relation: "teammate", method: "puuid_registry", confidence: 1,
      twitchUser: { id: "tw-late", login: "danny", displayName: "danny" },
      status: "vod_matched", vod, overlapSec: 360,
      verificationStatus: "verified", verificationEvidence: "test", note: "",
    };
    expect(buildRankedClips({ match, searchedPuuid: "me", matchedStreamers: [lateStreamer], leadInSec: 7 })).toHaveLength(0);

    const fullStreamer: MatchedStreamer = { ...lateStreamer, vod: fullVod, overlapSec: 2400 };
    const fullClips = buildRankedClips({ match, searchedPuuid: "me", matchedStreamers: [fullStreamer], leadInSec: 7 });
    expect(fullClips).toHaveLength(1);
    expect(fullClips[0].badge).toBe("3K");

    // <20% overlap with 0 in-bounds kills downgrades to vod_no_overlap + rejection blocks pair
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const fakeVal = {
      async getAccount() { return { puuid: "me", name: "Me", tag: "NA1", region: "na" as const, accountLevel: 100 }; },
      async getRecentMatches() { return [match]; },
    };
    const fakeTw = {
      async getUsersByLogins() {
        return new Map<string, TwitchUser>([["danny", { id: "tw-late", login: "danny", displayName: "danny" }]]);
      },
      async getArchiveVods() { return [vod]; },
    };
    const scanBefore = await runMatchScan(
      { riotId: "Me#NA1", region: "na", requestedMode: "demo" },
      { repo, valorantProvider: fakeVal, twitchProvider: fakeTw, effectiveMode: "demo" }
    );
    expect(scanBefore.matches[0].streamers).toHaveLength(0);
    expect(scanBefore.matches[0].unverifiedCandidates).toHaveLength(0);
    expect(scanBefore.matches[0].clips).toHaveLength(0);

    // Rejecting a registry pair blocks it on subsequent scans
    repo.upsertMapping({ puuid: "mate", riotName: "Mate", riotTag: "NA1", twitchLogin: "danny" });
    repo.addRejection({ puuid: "mate", riotName: "Mate", riotTag: "NA1", twitchLogin: "danny" });
    const scanAfterReject = await runMatchScan(
      { riotId: "Me#NA1", region: "na", requestedMode: "demo" },
      { repo, valorantProvider: fakeVal, twitchProvider: fakeTw, effectiveMode: "demo" }
    );
    expect(scanAfterReject.matches[0].streamers).toHaveLength(0);
  });

  it("prefers Valorant channel search (DaNAKM -> @danakmxd) over dead exact account and caches searches/matches", async () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const start = Date.UTC(2026, 11, 22, 5, 45, 18);

    const me = makePlayer("me", "cloudy", "Red", "Cypher");
    const danakm = makePlayer("p-dana", "DaNAKM", "Blue", "Raze");

    const match: ValorantMatch = {
      matchId: "m-bind-dana",
      map: "Bind",
      mode: "Competitive",
      queueId: "competitive",
      startedAtIso: new Date(start).toISOString(),
      startEpochMs: start,
      durationMs: 35 * 60_000,
      endEpochMs: start + 35 * 60_000,
      redRounds: 13,
      blueRounds: 9,
      players: [me, danakm],
      kills: [
        {
          roundNumber: 13,
          timeInMatchMs: 20 * 60_000,
          timeInRoundMs: 12_000,
          killerPuuid: "me",
          killerName: "cloudy",
          killerTag: "meiko",
          killerTeam: "Red",
          victimPuuid: "p-dana",
          victimName: "DaNAKM",
          victimTag: "hehe",
          victimTeam: "Blue",
          weapon: "Vandal",
        },
      ],
    };

    // Match cache round-trip
    repo.setCachedValorantMatch("na", match);
    expect(repo.getCachedValorantMatch("m-bind-dana")?.map).toBe("Bind");

    // Twitch search cache round-trip
    repo.setCachedTwitchSearch("danakm", [
      { id: "194880334", login: "danakmxd", displayName: "DaNAKMxd" },
    ]);
    expect(repo.getCachedTwitchSearch("danakm", 60_000)?.[0].login).toBe("danakmxd");

    const fullVod: TwitchVod = {
      id: "2965619845",
      userId: "194880334",
      userLogin: "danakmxd",
      userName: "DaNAKMxd",
      title: "VALORANT night time shenanigans",
      url: "https://www.twitch.tv/videos/2965619845",
      createdAtIso: new Date(start - 9000).toISOString(),
      startEpochMs: start - 9000,
      durationStr: "2h31m32s",
      durationSec: 9092,
      endEpochMs: start - 9000 + 9092 * 1000,
      viewCount: 150,
    };

    const fakeVal = {
      async getAccount() {
        return { puuid: "me", name: "cloudy", tag: "meiko", region: "na" as const, accountLevel: 100 };
      },
      async getRecentMatches() {
        return [match];
      },
    };
    const fakeTw = {
      async getUsersByLogins() {
        // Dead exact account exists on Twitch!
        return new Map<string, TwitchUser>([
          ["danakm", { id: "dead-1", login: "danakm", displayName: "danakm" }],
        ]);
      },
      async searchValorantChannels(q: string) {
        if (q === "danakm") {
          return [{ id: "194880334", login: "danakmxd", displayName: "DaNAKMxd" }];
        }
        return [];
      },
      async getArchiveVods(userId: string) {
        return userId === "194880334" ? [fullVod] : [];
      },
    };

    const scan = await runMatchScan(
      { riotId: "cloudy#meiko", region: "na", requestedMode: "demo" },
      { repo, valorantProvider: fakeVal, twitchProvider: fakeTw, effectiveMode: "demo" }
    );
    expect(scan.matches[0].streamers).toHaveLength(1);
    expect(scan.matches[0].streamers[0].twitchUser.login).toBe("danakmxd");
    expect(scan.matches[0].streamers[0].method).toBe("search_valorant_channel");
    expect(scan.matches[0].streamers[0].verificationStatus).toBe("verified");
    expect(scan.matches[0].clips).toHaveLength(1);
    expect(scan.matches[0].clips[0].timing.timestampStr).toBe("20m02s");
  });
});

describe("HUD alignment and ETag re-polling", () => {
  it("keeps right-side agent slot x-coordinates aligned at -1px", () => {
    expect(RIGHT_AGENT_SLOTS.map((b) => b.x)).toEqual([
      780, 824, 868, 912, 956,
    ]);
  });

  it("sends If-None-Match and keeps 304 streams pending while dropping 404 streams", async () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const pending = [
      {
        stream: {
          id: "s-304",
          userId: "u-304",
          userLogin: "stilllive",
          userName: "StillLive",
          title: "Ranked",
          language: "en",
          viewerCount: 25,
          thumbnailUrl:
            "https://static-cdn.jtvnw.net/previews-ttv/live_user_stilllive-{width}x{height}.jpg",
          startedAtIso: new Date().toISOString(),
        },
        etag: '"abc-etag"',
        lastDetectedCount: 7,
      },
      {
        stream: {
          id: "s-404",
          userId: "u-404",
          userLogin: "wentoffline",
          userName: "WentOffline",
          title: "Ranked",
          language: "en",
          viewerCount: 10,
          thumbnailUrl:
            "https://static-cdn.jtvnw.net/previews-ttv/live_user_wentoffline-{width}x{height}.jpg",
          startedAtIso: new Date().toISOString(),
        },
        etag: '"def-etag"',
        lastDetectedCount: 6,
      },
    ];

    const seenHeaders = new Map<string, string | null>();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = String(input);
        const h = new Headers(init?.headers);
        seenHeaders.set(url, h.get("If-None-Match"));
        if (url.includes("stilllive")) {
          return new Response(null, { status: 304 });
        }
        return new Response(null, { status: 404 });
      });

    try {
      const result = await repollIncompleteStreamsForAllAlive({
        pending,
        concurrency: 2,
        repo,
      });

      expect(result.checked).toBe(2);
      expect(result.unchanged304).toBe(1);
      expect(result.refreshed).toBe(0);
      expect(result.capturedSnapshots).toHaveLength(0);
      expect(result.stillPending).toHaveLength(1);
      expect(result.stillPending[0].stream.userLogin).toBe("stilllive");
      expect(
        seenHeaders.get(
          "https://static-cdn.jtvnw.net/previews-ttv/live_user_stilllive-1280x720.jpg"
        )
      ).toBe('"abc-etag"');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("paginates getLiveValorantStreams past 1,000 when maxStreams is 0 (all)", async () => {
    const provider = new HelixTwitchProvider("cid", "csec");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes("id.twitch.tv/oauth2/token")) {
          return new Response(
            JSON.stringify({ access_token: "tok", expires_in: 3600 }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        const parsed = new URL(url);
        const after = parsed.searchParams.get("after");
        const page = after ? Number(after) : 0;
        const rows = Array.from({ length: 100 }, (_, i) => {
          const idx = page * 100 + i;
          return {
            id: `stream-${idx}`,
            user_id: `u-${idx}`,
            user_login: `player${idx}`,
            user_name: `Player${idx}`,
            title: "Ranked",
            language: "en",
            viewer_count: Math.max(0, 1200 - idx),
            started_at: new Date().toISOString(),
            thumbnail_url:
              "https://static-cdn.jtvnw.net/previews-ttv/live_user_test-{width}x{height}.jpg",
          };
        });
        return new Response(
          JSON.stringify({
            data: rows,
            pagination: page < 11 ? { cursor: String(page + 1) } : {},
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      const streams = await provider.getLiveValorantStreams({
        language: "en",
        maxStreams: 0,
      });
      expect(streams).toHaveLength(1200);
      expect(streams[0].id).toBe("stream-0");
      expect(streams[1199].id).toBe("stream-1199");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("reuses cross-sweep ETags via If-None-Match to skip unchanged thumbnails", async () => {
    clearSweepEtagCache();
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const sharp = (await import("sharp")).default;
    const blankJpeg = await sharp({
      create: { width: 1280, height: 720, channels: 3, background: { r: 20, g: 24, b: 30 } },
    })
      .jpeg()
      .toBuffer();

    const fakeTwitch = {
      async getUsersByLogins() {
        return new Map<string, TwitchUser>();
      },
      async getArchiveVods() {
        return [];
      },
      async getLiveValorantStreams() {
        return [
          {
            id: "s-etag",
            userId: "u-etag",
            userLogin: "etaguser",
            userName: "EtagUser",
            title: "Ranked",
            language: "en",
            viewerCount: 5,
            startedAtIso: new Date().toISOString(),
            thumbnailUrl:
              "https://static-cdn.jtvnw.net/previews-ttv/live_user_etaguser-{width}x{height}.jpg",
          },
        ];
      },
    };

    const seenInm: Array<string | null> = [];
    let call = 0;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_input, init) => {
        const h = new Headers(init?.headers);
        seenInm.push(h.get("If-None-Match"));
        call += 1;
        if (call === 1) {
          return new Response(new Uint8Array(blankJpeg), {
            status: 200,
            headers: { ETag: '"etag-v1"', "Content-Type": "image/jpeg" },
          });
        }
        return new Response(null, { status: 304 });
      });

    try {
      const first = await runLiveIndexerSweep({
        language: "en",
        maxStreams: 0,
        concurrency: 2,
        useEtagCache: true,
        repo,
        twitchProvider: fakeTwitch,
      });
      expect(first.sweep.thumbnailsAnalyzed).toBe(1);
      expect(first.unchanged304).toBe(0);

      const second = await runLiveIndexerSweep({
        language: "en",
        maxStreams: 0,
        concurrency: 2,
        useEtagCache: true,
        repo,
        twitchProvider: fakeTwitch,
      });
      expect(second.sweep.thumbnailsAnalyzed).toBe(0);
      expect(second.unchanged304).toBe(1);
      expect(seenInm).toEqual([null, '"etag-v1"']);
    } finally {
      fetchSpy.mockRestore();
      clearSweepEtagCache();
    }
  });

  it("exposes clean idle indexer daemon defaults and stop helper", () => {
    const stopped = stopIndexerDaemon();
    expect(stopped.running).toBe(false);
    expect(stopped.phase).toBe("idle");
    const status = getIndexerDaemonStatus();
    expect(status.maxStreams).toBe(0);
    expect(status.language).toBe("en");
  });

  it("filters indexed HUD snapshots by agents, split teams, window, and streamer dedupe", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const now = Date.now();

    repo.insertHudSnapshots([
      {
        streamId: "s1",
        twitchUserId: "u1",
        twitchLogin: "streamer_one",
        twitchDisplayName: "StreamerOne",
        streamTitle: "Ranked",
        language: "en",
        viewerCount: 40,
        capturedAtMs: now - 5 * 60_000,
        inGame: true,
        hudConfidence: 0.85,
        leftAgents: ["Sage", "Clove", "Jett", "Reyna", "Fade"],
        rightAgents: ["Chamber", "Fade", "Reyna", "Clove", "Neon"],
        leftScore: 5,
        rightScore: 4,
        thumbnailUrl: "",
      },
      {
        // Older duplicate snapshot for streamer_one (should be deduped out)
        streamId: "s1",
        twitchUserId: "u1",
        twitchLogin: "streamer_one",
        twitchDisplayName: "StreamerOne",
        streamTitle: "Ranked",
        language: "en",
        viewerCount: 38,
        capturedAtMs: now - 10 * 60_000,
        inGame: true,
        hudConfidence: 0.83,
        leftAgents: ["Sage", "Clove", "Jett", "Reyna", "Fade"],
        rightAgents: ["Chamber", "Fade", "Reyna", "Clove", "Neon"],
        leftScore: 3,
        rightScore: 2,
        thumbnailUrl: "",
      },
      {
        // Flipped orientation match for split teams
        streamId: "s2",
        twitchUserId: "u2",
        twitchLogin: "streamer_two",
        twitchDisplayName: "StreamerTwo",
        streamTitle: "Ranked",
        language: "en",
        viewerCount: 20,
        capturedAtMs: now - 120 * 60_000,
        inGame: true,
        hudConfidence: 0.82,
        leftAgents: ["Chamber", "Fade", "Reyna", "Clove", "Neon"],
        rightAgents: ["Sage", "Clove", "Jett", "Reyna", "Fade"],
        leftScore: 7,
        rightScore: 8,
        thumbnailUrl: "",
      },
      {
        streamId: "s3",
        twitchUserId: "u3",
        twitchLogin: "streamer_three",
        twitchDisplayName: "StreamerThree",
        streamTitle: "Ranked",
        language: "en",
        viewerCount: 15,
        capturedAtMs: now - 3 * 60_000,
        inGame: true,
        hudConfidence: 0.81,
        leftAgents: ["Omen", "Sova", "Breach", "Yoru", "Cypher"],
        rightAgents: ["Viper", "Skye", "Gekko", "Iso", "Killjoy"],
        leftScore: 1,
        rightScore: 1,
        thumbnailUrl: "",
      },
    ]);

    // Any side - mode: all
    const allMatch = repo.listFilteredHudSnapshots({
      agents: ["Sage", "Neon"],
      mode: "all",
    });
    expect(allMatch.totalMatches).toBe(2);
    expect(allMatch.snapshots.map((s) => s.twitchLogin)).toEqual([
      "streamer_one",
      "streamer_two",
    ]);
    // Keeps newest snapshot for deduped streamer_one
    expect(allMatch.snapshots[0].leftScore).toBe(5);

    // Any side - mode: any
    const anyMatch = repo.listFilteredHudSnapshots({
      agents: ["Sage", "Breach"],
      mode: "any",
    });
    expect(anyMatch.totalMatches).toBe(3);

    // Split teams matches BOTH orientations including mirror Clove
    const splitMatch = repo.listFilteredHudSnapshots({
      teamA: ["Sage", "Clove"],
      teamB: ["Chamber", "Clove", "Neon"],
    });
    expect(splitMatch.totalMatches).toBe(2);
    expect(splitMatch.snapshots.map((s) => s.twitchLogin)).toEqual([
      "streamer_one",
      "streamer_two",
    ]);

    // Time window excludes 120m-old streamer_two
    const recentOnly = repo.listFilteredHudSnapshots({
      teamA: ["Sage", "Clove"],
      teamB: ["Chamber", "Neon"],
      windowMinutes: 30,
    });
    expect(recentOnly.totalMatches).toBe(1);
    expect(recentOnly.snapshots[0].twitchLogin).toBe("streamer_one");

    // Dedupe disabled returns both snapshots for streamer_one
    const noDedupe = repo.listFilteredHudSnapshots({
      agents: ["Sage"],
      windowMinutes: 30,
      dedupeByStreamer: false,
    });
    expect(noDedupe.totalMatches).toBe(2);

    // Search strips leading '@' and matches login, display name, or stream title
    const byLogin = repo.listFilteredHudSnapshots({ search: "@streamer_two" });
    expect(byLogin.totalMatches).toBe(1);
    expect(byLogin.snapshots[0].twitchLogin).toBe("streamer_two");

    const byDisplay = repo.listFilteredHudSnapshots({ search: "StreamerThree" });
    expect(byDisplay.totalMatches).toBe(1);
    expect(byDisplay.snapshots[0].twitchLogin).toBe("streamer_three");

    const byTitleAndAgent = repo.listFilteredHudSnapshots({
      search: "ranked",
      agents: ["Breach"],
    });
    expect(byTitleAndAgent.totalMatches).toBe(1);
    expect(byTitleAndAgent.snapshots[0].twitchLogin).toBe("streamer_three");
  });

  it("paginates all matching snapshots across pages 1..X with clamping", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const now = Date.now();

    repo.insertHudSnapshots(
      Array.from({ length: 35 }, (_, i) => ({
        streamId: `ps-${i}`,
        twitchUserId: `pu-${i}`,
        twitchLogin: `pstreamer_${i}`,
        twitchDisplayName: `PStreamer${i}`,
        streamTitle: "Ranked",
        language: "en",
        viewerCount: 100 - i,
        capturedAtMs: now - i * 1000,
        inGame: true,
        hudConfidence: 0.85,
        leftAgents: ["Sage", "Clove", "Jett", "Reyna", "Fade"],
        rightAgents: ["Chamber", "Omen", "Sova", "Breach", "Neon"],
        leftScore: 5,
        rightScore: 4,
        thumbnailUrl: "",
      }))
    );

    const p1 = repo.listFilteredHudSnapshots({ page: 1, pageSize: 15 });
    const p2 = repo.listFilteredHudSnapshots({ page: 2, pageSize: 15 });
    const p3 = repo.listFilteredHudSnapshots({ page: 3, pageSize: 15 });
    const pOverflow = repo.listFilteredHudSnapshots({ page: 99, pageSize: 15 });

    expect(p1.totalMatches).toBe(35);
    expect(p1.totalPages).toBe(3);
    expect(p1.page).toBe(1);
    expect(p1.snapshots).toHaveLength(15);
    expect(p1.snapshots[0].twitchLogin).toBe("pstreamer_0");

    expect(p2.page).toBe(2);
    expect(p2.snapshots).toHaveLength(15);
    expect(p2.snapshots[0].twitchLogin).toBe("pstreamer_15");

    expect(p3.page).toBe(3);
    expect(p3.snapshots).toHaveLength(5);
    expect(p3.snapshots[4].twitchLogin).toBe("pstreamer_34");

    expect(pOverflow.page).toBe(3);
    expect(pOverflow.snapshots).toHaveLength(5);
  });

  it("reads synthetic Valorant-proportioned score digits accurately and rejects blown-out white skies", () => {
    const glyphs: Record<string, string[]> = {
      "0": [
        "00111100",
        "01111110",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "01111110",
        "00111100",
      ],
      "1": [
        "0011",
        "1111",
        "1111",
        "0011",
        "0011",
        "0011",
        "0011",
        "0011",
        "0011",
        "0011",
        "0011",
        "0011",
        "0011",
        "0011",
      ],
      "3": [
        "00111100",
        "01111110",
        "11000011",
        "00000011",
        "00000011",
        "00011110",
        "00111110",
        "00000111",
        "00000011",
        "00000011",
        "00000011",
        "11000011",
        "01111110",
        "00111100",
      ],
      "4": [
        "00001100",
        "00001100",
        "00011000",
        "00011000",
        "00110000",
        "00110110",
        "01100110",
        "01100110",
        "11000110",
        "11111111",
        "11111111",
        "00000110",
        "00000110",
        "00000110",
      ],
      "6": [
        "00001100",
        "00011000",
        "00110000",
        "00110000",
        "01100000",
        "01111100",
        "11111110",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "01111110",
        "00111100",
      ],
      "7": [
        "11111111",
        "11111111",
        "11000011",
        "11000110",
        "00000110",
        "00001100",
        "00001100",
        "00011000",
        "00011000",
        "00110000",
        "00110000",
        "01100000",
        "01100000",
        "01100000",
      ],
      "8": [
        "00111100",
        "01111110",
        "11000011",
        "11000011",
        "11000011",
        "01111110",
        "01111110",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "11000011",
        "01111110",
        "00111100",
      ],
    };

    const renderScore = (text: string, bg: [number, number, number]) => {
      const frame = new Uint8Array(HUD_WIDTH * HUD_HEIGHT * 3);
      for (let i = 0; i < HUD_WIDTH * HUD_HEIGHT; i++) {
        frame[i * 3] = bg[0];
        frame[i * 3 + 1] = bg[1];
        frame[i * 3 + 2] = bg[2];
      }
      const chars = text.split("");
      const totalW =
        chars.reduce((s, ch) => s + glyphs[ch][0].length, 0) +
        (chars.length - 1) * 2;
      let cursorX = ALLY_SCORE_BOX.x + Math.floor((ALLY_SCORE_BOX.w - totalW) / 2);
      const startY = ALLY_SCORE_BOX.y + 3;
      for (const ch of chars) {
        const g = glyphs[ch];
        for (let y = 0; y < g.length; y++) {
          for (let x = 0; x < g[y].length; x++) {
            if (g[y][x] === "1") {
              const p = ((startY + y) * HUD_WIDTH + (cursorX + x)) * 3;
              frame[p] = 248;
              frame[p + 1] = 248;
              frame[p + 2] = 248;
            }
          }
        }
        cursorX += g[0].length + 2;
      }
      return frame;
    };

    for (const num of [0, 1, 3, 4, 6, 7, 8, 10, 11, 13]) {
      const frame = renderScore(String(num), [110, 128, 134]);
      expect(readScoreBox(frame, HUD_WIDTH, ALLY_SCORE_BOX)).toBe(num);
    }

    // Blown-out bright white sky must return null instead of hallucinating a score
    const whiteSky = renderScore("8", [235, 235, 235]);
    expect(readScoreBox(whiteSky, HUD_WIDTH, ALLY_SCORE_BOX)).toBeNull();
  });

  it("provides unit-norm real-capture score templates for all digits 0..9", () => {
    expect(SCORE_DIGIT_TEMPLATES.map((t) => t.digit)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    for (const t of SCORE_DIGIT_TEMPLATES) {
      let norm8 = 0;
      for (let i = 0; i < t.vec8.length; i++) norm8 += t.vec8[i] * t.vec8[i];
      let normNative = 0;
      for (let i = 0; i < t.vecNative.length; i++) {
        normNative += t.vecNative[i] * t.vecNative[i];
      }
      expect(norm8).toBeCloseTo(1, 3);
      expect(normNative).toBeCloseTo(1, 3);
    }
  });

  it("rescues single and double digits via sliding-window fallback when noise bridges into the glyph", () => {
    const paint = (
      frame: Uint8Array,
      x: number,
      y: number,
      w: number,
      h: number,
      rgb: [number, number, number]
    ) => {
      for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
          const p = ((y + dy) * HUD_WIDTH + (x + dx)) * 3;
          frame[p] = rgb[0];
          frame[p + 1] = rgb[1];
          frame[p + 2] = rgb[2];
        }
      }
    };

    const drawTemplate = (
      frame: Uint8Array,
      digit: number,
      x0: number,
      y0: number,
      bg: [number, number, number]
    ) => {
      const tmpl = SCORE_DIGIT_TEMPLATES.find((t) => t.digit === digit)!;
      // Recover smooth 0..1 intensity from stored unit vector
      const vals = Array.from(tmpl.vecNative);
      const minV = Math.min(...vals);
      const maxV = Math.max(...vals);
      const span = Math.max(1e-6, maxV - minV);
      for (let y = 0; y < 14; y++) {
        for (let x = 0; x < tmpl.nativeWidth; x++) {
          const alpha = (tmpl.vecNative[y * tmpl.nativeWidth + x] - minV) / span;
          const p = ((y0 + y) * HUD_WIDTH + (x0 + x)) * 3;
          frame[p] = Math.round(bg[0] + (248 - bg[0]) * alpha);
          frame[p + 1] = Math.round(bg[1] + (248 - bg[1]) * alpha);
          frame[p + 2] = Math.round(bg[2] + (248 - bg[2]) * alpha);
        }
      }
    };

    const makeFrame = (bg: [number, number, number]) => {
      const frame = new Uint8Array(HUD_WIDTH * HUD_HEIGHT * 3);
      for (let i = 0; i < HUD_WIDTH * HUD_HEIGHT; i++) {
        frame[i * 3] = bg[0];
        frame[i * 3 + 1] = bg[1];
        frame[i * 3 + 2] = bg[2];
      }
      return frame;
    };

    const bg: [number, number, number] = [95, 118, 124];

    // Single digit '6' with a full-height left-edge streak bridged into the glyph
    const f6 = makeFrame(bg);
    drawTemplate(f6, 6, ALLY_SCORE_BOX.x + 13, ALLY_SCORE_BOX.y + 3, bg);
    paint(f6, ALLY_SCORE_BOX.x, ALLY_SCORE_BOX.y, 2, ALLY_SCORE_BOX.h, [248, 248, 248]);
    paint(f6, ALLY_SCORE_BOX.x + 2, ALLY_SCORE_BOX.y + 10, 12, 1, [248, 248, 248]);
    expect(readScoreBox(f6, HUD_WIDTH, ALLY_SCORE_BOX)).toBe(6);

    // Double digit '12' with a full-height left-edge streak bridged into '1'
    // (must NOT drop the merged '1' and misread as '2')
    const f12 = makeFrame(bg);
    drawTemplate(f12, 1, ALLY_SCORE_BOX.x + 9, ALLY_SCORE_BOX.y + 3, bg);
    drawTemplate(f12, 2, ALLY_SCORE_BOX.x + 16, ALLY_SCORE_BOX.y + 3, bg);
    paint(f12, ALLY_SCORE_BOX.x, ALLY_SCORE_BOX.y, 2, ALLY_SCORE_BOX.h, [248, 248, 248]);
    paint(f12, ALLY_SCORE_BOX.x + 2, ALLY_SCORE_BOX.y + 10, 10, 1, [248, 248, 248]);
    expect(readScoreBox(f12, HUD_WIDTH, ALLY_SCORE_BOX)).toBe(12);
  });

  it("letterboxes score crops into NCHW 128x128 tensors with 114/255 padding", () => {
    const frame = new Uint8Array(HUD_WIDTH * HUD_HEIGHT * 3);
    const box = { x: 524, y: 18, w: 48, h: 30 };
    for (let y = box.y; y < box.y + box.h; y++) {
      for (let x = box.x; x < box.x + box.w; x++) {
        const p = (y * HUD_WIDTH + x) * 3;
        frame[p] = 255; // R
        frame[p + 1] = 128; // G
        frame[p + 2] = 0; // B
      }
    }

    const tensor = buildYoloScoreTensor(frame, HUD_WIDTH, HUD_HEIGHT, box);
    const plane = 128 * 128;
    expect(tensor.length).toBe(3 * plane);

    // Top & bottom 24px bands must be letterbox grey (114/255)
    expect(tensor[0]).toBeCloseTo(114 / 255, 3);
    expect(tensor[23 * 128 + 64]).toBeCloseTo(114 / 255, 3);
    expect(tensor[104 * 128 + 64]).toBeCloseTo(114 / 255, 3);

    // Center row (y=64, x=64) must map to RGB (1.0, 128/255, 0.0)
    expect(tensor[64 * 128 + 64]).toBeCloseTo(1, 3);
    expect(tensor[plane + 64 * 128 + 64]).toBeCloseTo(128 / 255, 3);
    expect(tensor[2 * plane + 64 * 128 + 64]).toBeCloseTo(0, 3);
  });

  it("decodes YOLOv8n [1,14,N] and [1,K,6] score outputs with class-agnostic NMS and rejects ambiguous hits", () => {
    // Build [1, 14, 4]: digit 1 + overlapping lower-conf digit 7 (NMS must suppress 7),
    // digit 3 to the right -> 13, and one low-conf box ignored.
    const n = 4;
    const out14 = new Float32Array(14 * n);
    const setAnchor = (
      i: number,
      cx: number,
      cy: number,
      w: number,
      h: number,
      cls: number,
      conf: number
    ) => {
      out14[i] = cx;
      out14[n + i] = cy;
      out14[2 * n + i] = w;
      out14[3 * n + i] = h;
      out14[(4 + cls) * n + i] = conf;
    };
    setAnchor(0, 50, 64, 14, 38, 1, 0.92);
    setAnchor(1, 51, 64, 14, 38, 7, 0.61); // overlaps anchor 0 -> suppressed by NMS
    setAnchor(2, 74, 64, 22, 38, 3, 0.88);
    setAnchor(3, 18, 64, 20, 38, 9, 0.2); // below confThreshold

    const d13 = decodeYoloScoreOutput(out14, [1, 14, n]);
    expect(d13.score).toBe(13);
    expect(d13.detections).toHaveLength(2);

    // Single digit [1, 14, 1] -> 7
    const outSingle = new Float32Array(14);
    outSingle[0] = 64;
    outSingle[1] = 64;
    outSingle[2] = 22;
    outSingle[3] = 38;
    outSingle[4 + 7] = 0.89;
    expect(decodeYoloScoreOutput(outSingle, [1, 14, 1]).score).toBe(7);

    // NMS-exported [1, 2, 6] -> 24
    const out6 = new Float32Array([
      42, 45, 62, 83, 0.91, 2,
      68, 45, 90, 83, 0.86, 4,
    ]);
    expect(decodeYoloScoreOutput(out6, [1, 2, 6]).score).toBe(24);

    // Out-of-band letterbox detection or 3 digits -> null
    const outThree = new Float32Array([
      25, 45, 40, 83, 0.9, 1,
      55, 45, 70, 83, 0.9, 2,
      85, 45, 100, 83, 0.9, 3,
    ]);
    expect(decodeYoloScoreOutput(outThree, [1, 3, 6]).score).toBeNull();

    const outPad = new Float32Array([50, 2, 70, 22, 0.95, 5]);
    expect(decodeYoloScoreOutput(outPad, [1, 1, 6]).score).toBeNull();
  });

  it("rejects mirror-comp false positives and 24/7 rerun channels using round-score timeline validation", () => {
    const db = createDatabase(":memory:", { seed: false });
    const repo = new KlipsRepository(db);
    const startMs = Date.UTC(2026, 11, 31, 1, 5, 38);
    const durationMs = 35 * 60_000;
    const mirrorAgents = ["Sova", "Reyna", "Jett", "Chamber", "Clove"];

    // Build exact 13-11 roundWinners (Blue wins 13, Red wins 11)
    const roundWinners: Array<"Red" | "Blue"> = [
      "Red", "Red", "Blue", "Red", "Blue", "Blue", // 3-3 after R6
      "Red", "Blue", "Red", "Blue", "Blue", "Red", // 6-6 after R12
      "Blue", "Red", "Blue", "Red", "Blue", "Blue", // 10-8 after R18
      "Red", "Blue", "Red", "Red", "Blue", "Blue", // 13-11 after R24
    ];
    const match: ValorantMatch = {
      ...makeMatch("m-haven-mirror", startMs, mirrorAgents, mirrorAgents),
      durationMs,
      endEpochMs: startMs + durationMs,
      redRounds: 11,
      blueRounds: 13,
      roundWinners,
      kills: roundWinners.map((_, idx) => ({
        roundNumber: idx + 1,
        timeInMatchMs: idx * 86_000 + 60_000,
        timeInRoundMs: 10_000,
        killerPuuid: "m-haven-mirror-b0",
        killerName: "Blue0",
        killerTag: "NA1",
        killerTeam: "Blue",
        victimPuuid: "m-haven-mirror-r0",
        victimName: "Red0",
        victimTag: "NA1",
        victimTeam: "Red",
        weapon: "Vandal",
      })),
    };

    const mkSnap = (
      login: string,
      title: string,
      offsetMin: number,
      leftScore: number | null,
      rightScore: number | null
    ): StreamHudSnapshot => ({
      streamId: `s-${login}`,
      twitchUserId: `tw-${login}`,
      twitchLogin: login,
      twitchDisplayName: login,
      streamTitle: title,
      language: "en",
      viewerCount: 10,
      capturedAtMs: startMs + offsetMin * 60_000,
      inGame: true,
      hudConfidence: 0.79,
      leftAgents: mirrorAgents,
      rightAgents: mirrorAgents,
      leftScore,
      rightScore,
      thumbnailUrl: "",
    });

    const snapshots: StreamHudSnapshot[] = [
      // 1) Lagging 14 min behind (deviousgarcia pattern: 0-2 at +18m when match is ~6-6)
      mkSnap("deviousgarcia", "Ranked", 18, 0, 2),
      // 2) Ahead of timeline (5-5 at +10.8m when match is ~3-3)
      mkSnap("aheadstreamer", "Ranked", 10.8, 5, 5),
      // 3) 24/7 rerun channel even with plausible score
      mkSnap("subrozavod", "OFFICIAL @Subroza 24/7 Rerun Channel", 25, 9, 10),
      // 4) Post-match snapshot at 0-1 (+39.2m on a 35m match)
      mkSnap("that5_tuff", "val", 39.2, 0, 1),
      // 5) Real matching streamer (Blue POV at +10m showing 3-3 right around R6 -> R7 transition, 1-2m thumb lag ok)
      mkSnap("realplayer", "Ranked", 10, 3, 3),
    ];

    const hits = matchValorantGameToSnapshots({
      match,
      searchedPuuid: "m-haven-mirror-r0",
      searchedTeam: "Red",
      snapshots,
      repo,
    });

    expect(hits).toHaveLength(1);
    expect(hits[0].twitchUser.login).toBe("realplayer");
    expect(hits[0].matchedTeam).toBe("Blue");
  });
});
