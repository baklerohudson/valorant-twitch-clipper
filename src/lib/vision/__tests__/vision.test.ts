import { describe, expect, it } from "vitest";
import { createDatabase } from "@/lib/db";
import { KlipsRepository } from "@/lib/db/repository";
import { buildRankedClips } from "@/lib/engine/highlight-ranker";
import { runMatchScan } from "@/lib/engine/scanner";
import {
  autoLearnVisualMappings,
  matchValorantGameToSnapshots,
} from "@/lib/engine/visual-matcher";
import { computeVodSeekTiming } from "@/lib/engine/vod-matcher";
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
