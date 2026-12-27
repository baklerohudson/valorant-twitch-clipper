import { describe, expect, it } from "vitest";
import { createDatabase } from "@/lib/db";
import { KlipsRepository } from "@/lib/db/repository";
import { buildRankedClips } from "@/lib/engine/highlight-ranker";
import {
  extractHeuristicTwitchLogins,
  resolveMatchPlayers,
} from "@/lib/engine/identity-resolver";
import { parseRiotIdInput, runMatchScan } from "@/lib/engine/scanner";
import {
  formatTwitchTimestamp,
  parseTwitchDurationToSec,
} from "@/lib/engine/time";
import {
  computeVodSeekTiming,
  findBestOverlappingVod,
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
