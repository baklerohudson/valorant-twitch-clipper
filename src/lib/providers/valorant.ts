import type { KlipsRepository } from "@/lib/db/repository";
import type {
  QueueFilter,
  Region,
  ValorantAccount,
  ValorantKill,
  ValorantMatch,
  ValorantPlayer,
} from "@/lib/types";
import { UpstreamApiError } from "./config";
import type { ValorantProvider } from "./types";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MIN_MS = 60 * 1000;

/**
 * Computes a stable anchor timestamp rounded to the nearest hour so that
 * DemoValorantProvider and DemoTwitchProvider always align match windows
 * and VOD windows deterministically.
 */
export function getDemoAnchorEpochMs(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / HOUR_MS) * HOUR_MS;
}

export interface DemoVodBlueprint {
  userId: string;
  login: string;
  displayName: string;
  vods: Array<{
    id: string;
    title: string;
    startOffsetMsFromAnchor: number;
    durationSec: number;
    viewCount: number;
  }>;
}

export const DEMO_STREAMER_BLUEPRINTS: Record<string, DemoVodBlueprint> = {
  mooda: {
    userId: "demo-tw-mooda",
    login: "mooda",
    displayName: "mooda",
    vods: [
      {
        id: "2340119001",
        title: "RADIANT GRIND // NO TILT TODAY (maybe)",
        startOffsetMsFromAnchor: -4 * HOUR_MS,
        durationSec: 5 * 3600 + 18 * 60 + 42,
        viewCount: 18420,
      },
    ],
  },
  buckybrother: {
    userId: "demo-tw-buckybrother",
    login: "buckybrother",
    displayName: "buckybrother",
    vods: [
      {
        id: "2340119002",
        title: "Bucky only to Immortal? Ranked w/ chat",
        startOffsetMsFromAnchor: -3 * HOUR_MS - 30 * MIN_MS,
        durationSec: 4 * 3600 + 12 * 60 + 10,
        viewCount: 6210,
      },
    ],
  },
  joedabozo: {
    userId: "demo-tw-joedabozo",
    login: "joedabozo",
    displayName: "joedabozo",
    vods: [
      {
        id: "2340119003",
        title: "NA Ranked Queue — Dropping 30 every game",
        startOffsetMsFromAnchor: -9 * HOUR_MS,
        durationSec: 4 * 3600 + 45 * 60 + 5,
        viewCount: 11850,
      },
    ],
  },
  temet: {
    userId: "demo-tw-temet",
    login: "temet",
    displayName: "temet",
    vods: [
      {
        id: "2340119004",
        title: "NEON MOVEMENT DEMON // !sens !res",
        startOffsetMsFromAnchor: -10 * HOUR_MS,
        durationSec: 6 * 3600 + 5 * 60 + 22,
        viewCount: 24900,
      },
    ],
  },
  turnuptaco: {
    userId: "demo-tw-turnuptaco",
    login: "turnuptaco",
    displayName: "turnuptaco",
    vods: [
      {
        id: "2340119005",
        title: "Chill late night ranked — duo Q",
        startOffsetMsFromAnchor: -2 * DAY_MS - 2 * HOUR_MS,
        durationSec: 3 * 3600 + 52 * 60 + 18,
        viewCount: 4130,
      },
    ],
  },
  silentvodtv: {
    userId: "demo-tw-silentvod",
    login: "silentvodtv",
    displayName: "SilentVodTV",
    vods: [], // Intentionally unpublished VODs to demonstrate no_vod edge case
  },
  optedout_val: {
    userId: "demo-tw-optedout",
    login: "optedout_val",
    displayName: "optedout_val",
    vods: [
      {
        id: "2340119006",
        title: "Private stream (opted out)",
        startOffsetMsFromAnchor: -3 * DAY_MS - 4 * HOUR_MS,
        durationSec: 4 * 3600,
        viewCount: 910,
      },
    ],
  },
};

export interface DemoMatchWindow {
  matchId: string;
  startOffsetMsFromAnchor: number;
  durationMs: number;
}

export const DEMO_MATCH_WINDOWS: DemoMatchWindow[] = [
  {
    matchId: "demo-match-corrode-01",
    startOffsetMsFromAnchor: -2 * HOUR_MS - 15 * MIN_MS,
    durationMs: 36 * MIN_MS,
  },
  {
    matchId: "demo-match-lotus-02",
    startOffsetMsFromAnchor: -7 * HOUR_MS - 40 * MIN_MS,
    durationMs: 39 * MIN_MS,
  },
  {
    matchId: "demo-match-ascent-03",
    startOffsetMsFromAnchor: -1 * DAY_MS - 3 * HOUR_MS,
    durationMs: 34 * MIN_MS,
  },
  {
    matchId: "demo-match-haven-04",
    startOffsetMsFromAnchor: -2 * DAY_MS - 1 * HOUR_MS - 10 * MIN_MS,
    durationMs: 38 * MIN_MS,
  },
  {
    matchId: "demo-match-bind-05",
    startOffsetMsFromAnchor: -3 * DAY_MS - 2 * HOUR_MS - 20 * MIN_MS,
    durationMs: 35 * MIN_MS,
  },
  {
    matchId: "demo-match-split-06",
    startOffsetMsFromAnchor: -5 * DAY_MS - 4 * HOUR_MS,
    durationMs: 31 * MIN_MS,
  },
];

function makeKill(
  roundNumber: number,
  timeInMatchMs: number,
  timeInRoundMs: number,
  killer: ValorantPlayer,
  victim: ValorantPlayer,
  weapon: string,
  isHeadshot = true
): ValorantKill {
  return {
    roundNumber,
    timeInMatchMs,
    timeInRoundMs,
    killerPuuid: killer.puuid,
    killerName: killer.name,
    killerTag: killer.tag,
    killerTeam: killer.team,
    victimPuuid: victim.puuid,
    victimName: victim.name,
    victimTag: victim.tag,
    victimTeam: victim.team,
    weapon,
    isHeadshot,
  };
}

export class DemoValorantProvider implements ValorantProvider {
  constructor(private readonly anchorEpochMs: number = getDemoAnchorEpochMs()) {}

  async getAccount(
    name: string,
    tag: string,
    region: Region
  ): Promise<ValorantAccount> {
    const slug = `${name.trim().toLowerCase()}-${tag.trim().toLowerCase()}`.replace(
      /[^a-z0-9-]/g,
      ""
    );
    return {
      puuid: `demo-puuid-user-${slug}`,
      name: name.trim(),
      tag: tag.trim(),
      region,
      accountLevel: 184,
    };
  }

  async getRecentMatches(
    account: ValorantAccount,
    limit: number,
    options?: { queueFilter?: QueueFilter }
  ): Promise<ValorantMatch[]> {
    void options;
    const me = (
      agent: string,
      team: "Red" | "Blue",
      kills: number,
      deaths: number,
      assists: number
    ): ValorantPlayer => ({
      puuid: account.puuid,
      name: account.name,
      tag: account.tag,
      team,
      agent,
      rank: "Ascendant 2",
      kills,
      deaths,
      assists,
    });

    const matches: ValorantMatch[] = [];

    // Match 1: Corrode — Enemy has mooda (PUUID registry, different Riot name) + buckybrother (TTV heuristic)
    {
      const w = DEMO_MATCH_WINDOWS[0];
      const start = this.anchorEpochMs + w.startOffsetMsFromAnchor;
      const user = me("Jett", "Blue", 27, 14, 5);
      const t1: ValorantPlayer = { puuid: "demo-p-m1-t1", name: "SmokeAnchor", tag: "NA1", team: "Blue", agent: "Omen", rank: "Ascendant 1", kills: 16, deaths: 15, assists: 11 };
      const t2: ValorantPlayer = { puuid: "demo-p-m1-t2", name: "FlashCheck", tag: "NA1", team: "Blue", agent: "Skye", rank: "Ascendant 2", kills: 14, deaths: 16, assists: 9 };
      const t3: ValorantPlayer = { puuid: "demo-p-m1-t3", name: "TripWirePro", tag: "NA1", team: "Blue", agent: "Cypher", rank: "Diamond 3", kills: 12, deaths: 14, assists: 4 };
      const t4: ValorantPlayer = { puuid: "demo-p-m1-t4", name: "SovaLineups", tag: "NA1", team: "Blue", agent: "Sova", rank: "Ascendant 1", kills: 15, deaths: 13, assists: 7 };

      const mooda: ValorantPlayer = { puuid: "demo-puuid-mooda", name: "whaamkabaam", tag: "EUW", team: "Red", agent: "Reyna", rank: "Immortal 1", kills: 21, deaths: 17, assists: 3 };
      const bucky: ValorantPlayer = { puuid: "demo-p-m1-bucky", name: "TTV_BuckyBrother", tag: "NA1", team: "Red", agent: "Raze", rank: "Ascendant 3", kills: 18, deaths: 16, assists: 6 };
      const e3: ValorantPlayer = { puuid: "demo-p-m1-e3", name: "JettMain", tag: "NA1", team: "Red", agent: "Clove", rank: "Ascendant 1", kills: 13, deaths: 18, assists: 8 };
      const e4: ValorantPlayer = { puuid: "demo-p-m1-e4", name: "KayoPop", tag: "NA1", team: "Red", agent: "KAY/O", rank: "Ascendant 2", kills: 11, deaths: 17, assists: 10 };
      const e5: ValorantPlayer = { puuid: "demo-p-m1-e5", name: "ViperPit", tag: "NA1", team: "Red", agent: "Viper", rank: "Diamond 3", kills: 9, deaths: 16, assists: 5 };

      matches.push({
        matchId: w.matchId,
        map: "Corrode",
        mode: "Competitive",
        queueId: "competitive",
        startedAtIso: new Date(start).toISOString(),
        startEpochMs: start,
        durationMs: w.durationMs,
        endEpochMs: start + w.durationMs,
        redRounds: 9,
        blueRounds: 13,
        players: [user, t1, t2, t3, t4, mooda, bucky, e3, e4, e5],
        kills: [
          // Round 10 Ace (including killing mooda)
          makeKill(10, 14 * MIN_MS + 18_000, 18_000, user, e4, "Vandal", true),
          makeKill(10, 14 * MIN_MS + 24_000, 24_000, user, e3, "Vandal", true),
          makeKill(10, 14 * MIN_MS + 35_000, 35_000, user, bucky, "Vandal", false),
          makeKill(10, 14 * MIN_MS + 46_000, 46_000, user, e5, "Vandal", true),
          makeKill(10, 14 * MIN_MS + 58_000, 58_000, user, mooda, "Vandal", true),
          // Round 17 4K (including killing buckybrother)
          makeKill(17, 25 * MIN_MS + 12_000, 12_000, user, e5, "Operator", false),
          makeKill(17, 25 * MIN_MS + 22_000, 22_000, user, e4, "Operator", false),
          makeKill(17, 25 * MIN_MS + 33_000, 33_000, user, e3, "Sheriff", true),
          makeKill(17, 25 * MIN_MS + 44_000, 44_000, user, bucky, "Vandal", true),
          // Round 6 duel where mooda kills the player
          makeKill(6, 8 * MIN_MS + 31_000, 31_000, mooda, user, "Vandal", true),
          // Round 20 duel on JettMain (allows testing custom mapping!)
          makeKill(20, 31 * MIN_MS + 20_000, 20_000, user, e3, "Vandal", true),
        ],
      });
    }

    // Match 2: Lotus — Enemy has joedabozo + temet (both in registry)
    {
      const w = DEMO_MATCH_WINDOWS[1];
      const start = this.anchorEpochMs + w.startOffsetMsFromAnchor;
      const user = me("Clove", "Red", 22, 16, 9);
      const t1: ValorantPlayer = { puuid: "demo-p-m2-t1", name: "BreachStun", tag: "NA1", team: "Red", agent: "Breach", rank: "Ascendant 2", kills: 15, deaths: 15, assists: 14 };
      const t2: ValorantPlayer = { puuid: "demo-p-m2-t2", name: "FadeHaunt", tag: "NA1", team: "Red", agent: "Fade", rank: "Ascendant 1", kills: 14, deaths: 16, assists: 8 };
      const t3: ValorantPlayer = { puuid: "demo-p-m2-t3", name: "KjTurret", tag: "NA1", team: "Red", agent: "Killjoy", rank: "Ascendant 1", kills: 13, deaths: 14, assists: 5 };
      const t4: ValorantPlayer = { puuid: "demo-p-m2-t4", name: "RazeSatchel", tag: "NA1", team: "Red", agent: "Raze", rank: "Ascendant 3", kills: 19, deaths: 17, assists: 4 };

      const joe: ValorantPlayer = { puuid: "demo-puuid-joedabozo", name: "JoePeek", tag: "NA1", team: "Blue", agent: "Cypher", rank: "Immortal 1", kills: 18, deaths: 16, assists: 6 };
      const temet: ValorantPlayer = { puuid: "demo-puuid-temet", name: "NeonDiff", tag: "001", team: "Blue", agent: "Neon", rank: "Immortal 2", kills: 24, deaths: 17, assists: 5 };
      const e3: ValorantPlayer = { puuid: "demo-p-m2-e3", name: "AstraStar", tag: "NA1", team: "Blue", agent: "Astra", rank: "Ascendant 2", kills: 12, deaths: 16, assists: 11 };
      const e4: ValorantPlayer = { puuid: "demo-p-m2-e4", name: "GekkoWing", tag: "NA1", team: "Blue", agent: "Gekko", rank: "Ascendant 1", kills: 13, deaths: 17, assists: 8 };
      const e5: ValorantPlayer = { puuid: "demo-p-m2-e5", name: "SovaDart", tag: "NA1", team: "Blue", agent: "Sova", rank: "Ascendant 2", kills: 11, deaths: 17, assists: 7 };

      matches.push({
        matchId: w.matchId,
        map: "Lotus",
        mode: "Competitive",
        queueId: "competitive",
        startedAtIso: new Date(start).toISOString(),
        startEpochMs: start,
        durationMs: w.durationMs,
        endEpochMs: start + w.durationMs,
        redRounds: 13,
        blueRounds: 11,
        players: [user, t1, t2, t3, t4, joe, temet, e3, e4, e5],
        kills: [
          // Round 8 3K killing temet
          makeKill(8, 12 * MIN_MS + 14_000, 14_000, user, e4, "Phantom", true),
          makeKill(8, 12 * MIN_MS + 27_000, 27_000, user, e3, "Phantom", false),
          makeKill(8, 12 * MIN_MS + 41_000, 41_000, user, temet, "Phantom", true),
          // Round 21 clutch killing joedabozo
          makeKill(21, 33 * MIN_MS + 52_000, 52_000, user, joe, "Vandal", true),
          // Round 14 temet kills player
          makeKill(14, 21 * MIN_MS + 19_000, 19_000, temet, user, "Vandal", true),
        ],
      });
    }

    // Match 3: Ascent — No streamers found
    {
      const w = DEMO_MATCH_WINDOWS[2];
      const start = this.anchorEpochMs + w.startOffsetMsFromAnchor;
      const user = me("Omen", "Blue", 15, 16, 12);
      const players: ValorantPlayer[] = [
        user,
        { puuid: "demo-p-m3-t1", name: "QuietJett", tag: "NA1", team: "Blue", agent: "Jett", rank: "Ascendant 1", kills: 18, deaths: 17, assists: 2 },
        { puuid: "demo-p-m3-t2", name: "SafeKJ", tag: "NA1", team: "Blue", agent: "Killjoy", rank: "Diamond 3", kills: 12, deaths: 15, assists: 5 },
        { puuid: "demo-p-m3-t3", name: "ReconBoy", tag: "NA1", team: "Blue", agent: "Sova", rank: "Ascendant 1", kills: 13, deaths: 14, assists: 9 },
        { puuid: "demo-p-m3-t4", name: "KnifeEntry", tag: "NA1", team: "Blue", agent: "KAY/O", rank: "Ascendant 1", kills: 11, deaths: 16, assists: 8 },
        { puuid: "demo-p-m3-e1", name: "OmenDiff", tag: "EUW", team: "Red", agent: "Omen", rank: "Ascendant 2", kills: 19, deaths: 14, assists: 7 },
        { puuid: "demo-p-m3-e2", name: "MidLurk", tag: "NA1", team: "Red", agent: "Cypher", rank: "Ascendant 2", kills: 17, deaths: 13, assists: 4 },
        { puuid: "demo-p-m3-e3", name: "DashIn", tag: "NA1", team: "Red", agent: "Jett", rank: "Ascendant 1", kills: 16, deaths: 15, assists: 3 },
        { puuid: "demo-p-m3-e4", name: "DartMain", tag: "NA1", team: "Red", agent: "Sova", rank: "Diamond 3", kills: 14, deaths: 14, assists: 10 },
        { puuid: "demo-p-m3-e5", name: "FlashPop", tag: "NA1", team: "Red", agent: "KAY/O", rank: "Ascendant 1", kills: 12, deaths: 13, assists: 11 },
      ];
      matches.push({
        matchId: w.matchId,
        map: "Ascent",
        mode: "Competitive",
        queueId: "competitive",
        startedAtIso: new Date(start).toISOString(),
        startEpochMs: start,
        durationMs: w.durationMs,
        endEpochMs: start + w.durationMs,
        redRounds: 13,
        blueRounds: 10,
        players,
        kills: [
          makeKill(5, 7 * MIN_MS + 14_000, 14_000, user, players[5], "Phantom", true),
          makeKill(11, 16 * MIN_MS + 22_000, 22_000, user, players[6], "Vandal", true),
        ],
      });
    }

    // Match 4: Haven — Teammate turnuptaco streaming (teammate_streamer!)
    {
      const w = DEMO_MATCH_WINDOWS[3];
      const start = this.anchorEpochMs + w.startOffsetMsFromAnchor;
      const user = me("Reyna", "Blue", 26, 13, 4);
      const taco: ValorantPlayer = { puuid: "demo-puuid-turnuptaco", name: "taco_aim", tag: "NA1", team: "Blue", agent: "Sage", rank: "Ascendant 2", kills: 16, deaths: 14, assists: 10 };
      const e1: ValorantPlayer = { puuid: "demo-p-m4-e1", name: "HavenA", tag: "NA1", team: "Red", agent: "Jett", rank: "Ascendant 1", kills: 15, deaths: 17, assists: 2 };
      const e2: ValorantPlayer = { puuid: "demo-p-m4-e2", name: "GarageLurk", tag: "NA1", team: "Red", agent: "Cypher", rank: "Ascendant 2", kills: 14, deaths: 16, assists: 5 };
      const e3: ValorantPlayer = { puuid: "demo-p-m4-e3", name: "LongSmoke", tag: "NA1", team: "Red", agent: "Omen", rank: "Diamond 3", kills: 12, deaths: 17, assists: 8 };
      const e4: ValorantPlayer = { puuid: "demo-p-m4-e4", name: "SovaHold", tag: "NA1", team: "Red", agent: "Sova", rank: "Ascendant 1", kills: 11, deaths: 16, assists: 7 };
      const e5: ValorantPlayer = { puuid: "demo-p-m4-e5", name: "BreachUtil", tag: "NA1", team: "Red", agent: "Breach", rank: "Ascendant 1", kills: 10, deaths: 15, assists: 12 };

      matches.push({
        matchId: w.matchId,
        map: "Haven",
        mode: "Competitive",
        queueId: "competitive",
        startedAtIso: new Date(start).toISOString(),
        startEpochMs: start,
        durationMs: w.durationMs,
        endEpochMs: start + w.durationMs,
        redRounds: 8,
        blueRounds: 13,
        players: [
          user,
          taco,
          { puuid: "demo-p-m4-t2", name: "CMainAnchor", tag: "NA1", team: "Blue", agent: "Cypher", rank: "Ascendant 1", kills: 14, deaths: 12, assists: 4 },
          { puuid: "demo-p-m4-t3", name: "OmenTP", tag: "NA1", team: "Blue", agent: "Omen", rank: "Ascendant 2", kills: 13, deaths: 11, assists: 9 },
          { puuid: "demo-p-m4-t4", name: "SkyeBird", tag: "NA1", team: "Blue", agent: "Skye", rank: "Ascendant 1", kills: 12, deaths: 13, assists: 10 },
          e1,
          e2,
          e3,
          e4,
          e5,
        ],
        kills: [
          // Round 14 4K witnessed by teammate turnuptaco
          makeKill(14, 21 * MIN_MS + 10_000, 10_000, user, e1, "Vandal", true),
          makeKill(14, 21 * MIN_MS + 19_000, 19_000, user, e3, "Vandal", true),
          makeKill(14, 21 * MIN_MS + 29_000, 29_000, user, e4, "Vandal", false),
          makeKill(14, 21 * MIN_MS + 40_000, 40_000, user, e2, "Vandal", true),
          // Round 4 2K
          makeKill(4, 5 * MIN_MS + 25_000, 25_000, user, e2, "Spectre", false),
          makeKill(4, 5 * MIN_MS + 38_000, 38_000, user, e5, "Spectre", true),
        ],
      });
    }

    // Match 5: Bind — SilentVodTV (no_vod) + PrivacyMain (opted_out)
    {
      const w = DEMO_MATCH_WINDOWS[4];
      const start = this.anchorEpochMs + w.startOffsetMsFromAnchor;
      const user = me("Raze", "Red", 19, 15, 7);
      const silent: ValorantPlayer = { puuid: "demo-puuid-novavod", name: "SilentVod", tag: "NA1", team: "Blue", agent: "Brimstone", rank: "Ascendant 1", kills: 15, deaths: 16, assists: 8 };
      const optedOut: ValorantPlayer = { puuid: "demo-puuid-optedout", name: "PrivacyMain", tag: "NA1", team: "Blue", agent: "Viper", rank: "Ascendant 2", kills: 17, deaths: 14, assists: 6 };
      matches.push({
        matchId: w.matchId,
        map: "Bind",
        mode: "Competitive",
        queueId: "competitive",
        startedAtIso: new Date(start).toISOString(),
        startEpochMs: start,
        durationMs: w.durationMs,
        endEpochMs: start + w.durationMs,
        redRounds: 11,
        blueRounds: 13,
        players: [
          user,
          { puuid: "demo-p-m5-t1", name: "HookahEntry", tag: "NA1", team: "Red", agent: "Skye", rank: "Ascendant 1", kills: 16, deaths: 16, assists: 9 },
          { puuid: "demo-p-m5-t2", name: "ShowersHold", tag: "NA1", team: "Red", agent: "Cypher", rank: "Diamond 3", kills: 13, deaths: 15, assists: 4 },
          { puuid: "demo-p-m5-t3", name: "BrimLineup", tag: "NA1", team: "Red", agent: "Brimstone", rank: "Ascendant 1", kills: 12, deaths: 17, assists: 11 },
          { puuid: "demo-p-m5-t4", name: "ViperWall", tag: "NA1", team: "Red", agent: "Viper", rank: "Ascendant 2", kills: 14, deaths: 14, assists: 7 },
          silent,
          optedOut,
          { puuid: "demo-p-m5-e3", name: "BindSatchel", tag: "NA1", team: "Blue", agent: "Raze", rank: "Ascendant 2", kills: 19, deaths: 16, assists: 4 },
          { puuid: "demo-p-m5-e4", name: "Teleporter", tag: "NA1", team: "Blue", agent: "Skye", rank: "Ascendant 1", kills: 14, deaths: 15, assists: 10 },
          { puuid: "demo-p-m5-e5", name: "ElbowHold", tag: "NA1", team: "Blue", agent: "Cypher", rank: "Diamond 3", kills: 11, deaths: 14, assists: 5 },
        ],
        kills: [
          makeKill(9, 13 * MIN_MS + 18_000, 18_000, user, silent, "Vandal", true),
          makeKill(15, 22 * MIN_MS + 44_000, 44_000, user, optedOut, "Vandal", true),
        ],
      });
    }

    // Match 6: Split — No streamers found
    {
      const w = DEMO_MATCH_WINDOWS[5];
      const start = this.anchorEpochMs + w.startOffsetMsFromAnchor;
      const user = me("Cypher", "Blue", 20, 11, 6);
      const players: ValorantPlayer[] = [
        user,
        { puuid: "demo-p-m6-t1", name: "VentControl", tag: "NA1", team: "Blue", agent: "Omen", rank: "Ascendant 1", kills: 14, deaths: 10, assists: 8 },
        { puuid: "demo-p-m6-t2", name: "RampEntry", tag: "NA1", team: "Blue", agent: "Raze", rank: "Ascendant 2", kills: 18, deaths: 12, assists: 4 },
        { puuid: "demo-p-m6-t3", name: "HeavenSage", tag: "NA1", team: "Blue", agent: "Sage", rank: "Diamond 3", kills: 11, deaths: 9, assists: 12 },
        { puuid: "demo-p-m6-t4", name: "MailFlash", tag: "NA1", team: "Blue", agent: "Skye", rank: "Ascendant 1", kills: 13, deaths: 11, assists: 9 },
        { puuid: "demo-p-m6-e1", name: "BMainPush", tag: "NA1", team: "Red", agent: "Raze", rank: "Ascendant 1", kills: 14, deaths: 16, assists: 3 },
        { puuid: "demo-p-m6-e2", name: "RopeLurk", tag: "NA1", team: "Red", agent: "Cypher", rank: "Diamond 3", kills: 11, deaths: 15, assists: 5 },
        { puuid: "demo-p-m6-e3", name: "ScreensHold", tag: "NA1", team: "Red", agent: "Omen", rank: "Ascendant 1", kills: 10, deaths: 16, assists: 7 },
        { puuid: "demo-p-m6-e4", name: "AlleyFlash", tag: "NA1", team: "Red", agent: "Skye", rank: "Diamond 3", kills: 9, deaths: 15, assists: 8 },
        { puuid: "demo-p-m6-e5", name: "MidWall", tag: "NA1", team: "Red", agent: "Sage", rank: "Ascendant 1", kills: 8, deaths: 14, assists: 6 },
      ];
      matches.push({
        matchId: w.matchId,
        map: "Split",
        mode: "Competitive",
        queueId: "competitive",
        startedAtIso: new Date(start).toISOString(),
        startEpochMs: start,
        durationMs: w.durationMs,
        endEpochMs: start + w.durationMs,
        redRounds: 6,
        blueRounds: 13,
        players,
        kills: [
          makeKill(3, 4 * MIN_MS + 20_000, 20_000, user, players[5], "Phantom", true),
        ],
      });
    }

    return matches.slice(0, limit);
  }
}

function normalizeTeam(raw: unknown): "Red" | "Blue" {
  const s = String(raw ?? "").toLowerCase();
  return s === "red" ? "Red" : "Blue";
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeHenrikMatch(raw: any): ValorantMatch | null {
  const metadata = raw?.metadata ?? {};
  const matchId = String(metadata.match_id ?? metadata.matchid ?? "");
  if (!matchId) return null;

  const startedAtIso =
    typeof metadata.started_at === "string"
      ? metadata.started_at
      : typeof metadata.game_start === "number"
        ? new Date(metadata.game_start * 1000).toISOString()
        : new Date().toISOString();

  const startEpochMs = Date.parse(startedAtIso);
  const durationMs = Number(
    metadata.game_length_in_ms ??
      (typeof metadata.game_length === "number"
        ? metadata.game_length * 1000
        : 0)
  );
  const endEpochMs = startEpochMs + durationMs;

  const rawPlayers: unknown[] = Array.isArray(raw?.players)
    ? raw.players
    : Array.isArray(raw?.players?.all_players)
      ? raw.players.all_players
      : [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const players: ValorantPlayer[] = rawPlayers.map((p: any) => ({
    puuid: String(p.puuid ?? ""),
    name: String(p.name ?? ""),
    tag: String(p.tag ?? ""),
    team: normalizeTeam(p.team_id ?? p.team),
    agent: String(p.agent?.name ?? p.character ?? "Unknown"),
    rank: String(p.tier?.name ?? p.currenttier_patched ?? "Unranked"),
    kills: Number(p.stats?.kills ?? 0),
    deaths: Number(p.stats?.deaths ?? 0),
    assists: Number(p.stats?.assists ?? 0),
  }));

  let redRounds = 0;
  let blueRounds = 0;
  if (Array.isArray(raw?.teams)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const t of raw.teams as any[]) {
      const id = String(t.team_id ?? t.team ?? "").toLowerCase();
      const won = Number(t.rounds?.won ?? t.rounds_won ?? 0);
      if (id === "red") redRounds = won;
      if (id === "blue") blueRounds = won;
    }
  } else if (raw?.teams && typeof raw.teams === "object") {
    redRounds = Number(
      raw.teams.red?.rounds_won ?? raw.teams.red?.rounds?.won ?? 0
    );
    blueRounds = Number(
      raw.teams.blue?.rounds_won ?? raw.teams.blue?.rounds?.won ?? 0
    );
  }

  const kills: ValorantKill[] = [];
  const rawKills = Array.isArray(raw?.kills) ? raw.kills : null;
  if (rawKills) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const k of rawKills as any[]) {
      kills.push({
        roundNumber: Number(k.round ?? 0) + 1,
        timeInMatchMs: Number(k.time_in_match_in_ms ?? k.kill_time_in_match ?? 0),
        timeInRoundMs: Number(k.time_in_round_in_ms ?? k.kill_time_in_round ?? 0),
        killerPuuid: String(k.killer?.puuid ?? k.killer_puuid ?? ""),
        killerName: String(
          k.killer?.name ?? String(k.killer_display_name ?? "").split("#")[0]
        ),
        killerTag: String(
          k.killer?.tag ?? String(k.killer_display_name ?? "").split("#")[1] ?? ""
        ),
        killerTeam: normalizeTeam(k.killer?.team ?? k.killer_team),
        victimPuuid: String(k.victim?.puuid ?? k.victim_puuid ?? ""),
        victimName: String(
          k.victim?.name ?? String(k.victim_display_name ?? "").split("#")[0]
        ),
        victimTag: String(
          k.victim?.tag ?? String(k.victim_display_name ?? "").split("#")[1] ?? ""
        ),
        victimTeam: normalizeTeam(k.victim?.team ?? k.victim_team),
        weapon: String(k.weapon?.name ?? k.damage_weapon_name ?? "Unknown"),
      });
    }
  } else if (Array.isArray(raw?.rounds)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const r of raw.rounds as any[]) {
      const roundNumber = Number(r.round_num ?? r.id ?? 0) + 1;
      const roundKills = Array.isArray(r.kills) ? r.kills : [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const k of roundKills as any[]) {
        kills.push({
          roundNumber,
          timeInMatchMs: Number(k.kill_time_in_match ?? k.time_in_match_in_ms ?? 0),
          timeInRoundMs: Number(k.kill_time_in_round ?? k.time_in_round_in_ms ?? 0),
          killerPuuid: String(k.killer_puuid ?? k.killer?.puuid ?? ""),
          killerName: String(
            k.killer?.name ?? String(k.killer_display_name ?? "").split("#")[0]
          ),
          killerTag: String(
            k.killer?.tag ?? String(k.killer_display_name ?? "").split("#")[1] ?? ""
          ),
          killerTeam: normalizeTeam(k.killer_team ?? k.killer?.team),
          victimPuuid: String(k.victim_puuid ?? k.victim?.puuid ?? ""),
          victimName: String(
            k.victim?.name ?? String(k.victim_display_name ?? "").split("#")[0]
          ),
          victimTag: String(
            k.victim?.tag ?? String(k.victim_display_name ?? "").split("#")[1] ?? ""
          ),
          victimTeam: normalizeTeam(k.victim_team ?? k.victim?.team),
          weapon: String(k.damage_weapon_name ?? k.weapon?.name ?? "Unknown"),
        });
      }
    }
  }

  let roundWinners: Array<"Red" | "Blue"> | undefined;
  if (Array.isArray(raw?.rounds) && raw.rounds.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const indexed = (raw.rounds as any[]).map((r, idx) => ({
      order: Number(r?.id ?? r?.round_num ?? idx),
      winner: String(r?.winning_team ?? r?.winning_team_id ?? "").toLowerCase(),
    }));
    indexed.sort((a, b) => a.order - b.order);
    const winners: Array<"Red" | "Blue"> = [];
    for (const item of indexed) {
      if (item.winner === "red") winners.push("Red");
      else if (item.winner === "blue") winners.push("Blue");
      else break;
    }
    if (winners.length > 0) {
      roundWinners = winners;
    }
  }

  return {
    matchId,
    map: String(metadata.map?.name ?? metadata.map ?? "Unknown"),
    mode: String(metadata.queue?.name ?? metadata.mode ?? "Competitive"),
    queueId: String(metadata.queue?.id ?? metadata.mode_id ?? "competitive"),
    startedAtIso,
    startEpochMs: Number.isFinite(startEpochMs) ? startEpochMs : Date.now(),
    durationMs,
    endEpochMs: Number.isFinite(endEpochMs) ? endEpochMs : Date.now(),
    redRounds,
    blueRounds,
    roundWinners,
    players,
    kills,
  };
}

export class HenrikValorantProvider implements ValorantProvider {
  private readonly baseUrl = "https://api.henrikdev.xyz";

  constructor(
    private readonly apiKey: string,
    private readonly repo?: KlipsRepository
  ) {}

  private async requestJson(path: string) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      headers: {
        Authorization: this.apiKey,
        Accept: "application/json",
      },
      cache: "no-store",
    });

    if (res.status === 401 || res.status === 403) {
      throw new UpstreamApiError(
        "HenrikDev API rejected the request (check HENRIK_API_KEY).",
        res.status,
        "henrik"
      );
    }
    if (res.status === 404) {
      throw new UpstreamApiError(
        "Valorant account or matches not found on HenrikDev API.",
        404,
        "henrik"
      );
    }
    if (res.status === 429) {
      throw new UpstreamApiError(
        "HenrikDev API rate limit exceeded. Please wait and retry.",
        429,
        "henrik"
      );
    }
    if (!res.ok) {
      throw new UpstreamApiError(
        `HenrikDev API returned HTTP ${res.status}.`,
        502,
        "henrik"
      );
    }

    return res.json();
  }

  async getAccount(
    name: string,
    tag: string,
    fallbackRegion: Region
  ): Promise<ValorantAccount> {
    const json = (await this.requestJson(
      `/valorant/v2/account/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`
    )) as {
      data?: {
        puuid?: string;
        name?: string;
        tag?: string;
        region?: string;
        account_level?: number;
        card?: { small?: string };
      };
    };

    const data = json?.data;
    if (!data?.puuid) {
      throw new UpstreamApiError(
        "HenrikDev API returned an incomplete account response.",
        502,
        "henrik"
      );
    }

    const region = (data.region?.toLowerCase() as Region) || fallbackRegion;
    return {
      puuid: data.puuid,
      name: data.name ?? name,
      tag: data.tag ?? tag,
      region,
      accountLevel: data.account_level ?? 0,
      cardSmallUrl: data.card?.small,
    };
  }

  async getRecentMatches(
    account: ValorantAccount,
    limit: number,
    options?: { queueFilter?: QueueFilter }
  ): Promise<ValorantMatch[]> {
    const targetLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const queueFilter: QueueFilter = options?.queueFilter ?? "competitive";
    const modeParam = queueFilter === "competitive" ? "&mode=competitive" : "";

    // Fetch newest up to 10 full matches in one request
    const recentSize = Math.min(10, targetLimit);
    const json = (await this.requestJson(
      `/valorant/v4/matches/${encodeURIComponent(account.region)}/pc/${encodeURIComponent(account.name)}/${encodeURIComponent(account.tag)}?size=${recentSize}${modeParam}`
    )) as { data?: unknown[] };

    const rawMatches = Array.isArray(json?.data) ? json.data : [];
    const byId = new Map<string, ValorantMatch>();
    for (const raw of rawMatches) {
      const m = normalizeHenrikMatch(raw);
      if (!m) continue;
      if (
        queueFilter === "all" &&
        /deathmatch/i.test(m.mode)
      ) {
        continue;
      }
      byId.set(m.matchId, m);
      this.repo?.setCachedValorantMatch(account.region, m);
    }

    if (targetLimit <= 10) {
      return [...byId.values()]
        .sort((a, b) => b.startEpochMs - a.startEpochMs)
        .slice(0, targetLimit);
    }

    // Fetch stored match IDs for deeper history (14-60 days)
    const storedIds: string[] = [];
    try {
      const storedJson = (await this.requestJson(
        `/valorant/v1/stored-matches/${encodeURIComponent(account.region)}/${encodeURIComponent(account.name)}/${encodeURIComponent(account.tag)}?size=${Math.min(60, targetLimit)}${modeParam}`
      )) as {
        data?: Array<{
          meta?: { id?: string; mode?: string };
        }>;
      };
      for (const row of storedJson.data ?? []) {
        const id = row.meta?.id;
        if (!id || byId.has(id)) continue;
        if (queueFilter === "all" && /deathmatch/i.test(row.meta?.mode ?? "")) {
          continue;
        }
        storedIds.push(id);
      }
    } catch {
      // Fallback gracefully to the recent v4 matches already loaded
      return [...byId.values()].sort((a, b) => b.startEpochMs - a.startEpochMs);
    }

    // Hydrate stored matches: check SQLite cache first, fetch uncached with concurrency 3
    const uncachedIds: string[] = [];
    for (const id of storedIds) {
      if (byId.size + uncachedIds.length >= targetLimit) break;
      const cached = this.repo?.getCachedValorantMatch(id);
      if (cached) {
        byId.set(id, cached);
      } else {
        uncachedIds.push(id);
      }
    }

    let rateLimited = false;
    let idx = 0;
    const concurrency = 3;
    const workers = Array.from({ length: concurrency }, async () => {
      while (!rateLimited && idx < uncachedIds.length) {
        const id = uncachedIds[idx++];
        try {
          const detailJson = (await this.requestJson(
            `/valorant/v4/match/${encodeURIComponent(account.region)}/${encodeURIComponent(id)}`
          )) as { data?: unknown };
          if (detailJson?.data) {
            const m = normalizeHenrikMatch(detailJson.data);
            if (m) {
              byId.set(m.matchId, m);
              this.repo?.setCachedValorantMatch(account.region, m);
            }
          }
        } catch (err) {
          if (err instanceof UpstreamApiError && err.statusCode === 429) {
            rateLimited = true;
            break;
          }
          // Skip individual unavailable historical matches
        }
      }
    });
    await Promise.all(workers);

    return [...byId.values()]
      .sort((a, b) => b.startEpochMs - a.startEpochMs)
      .slice(0, targetLimit);
  }
}
