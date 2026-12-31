import crypto from "node:crypto";
import type { KlipsRepository } from "@/lib/db/repository";
import type { TwitchProvider, ValorantProvider } from "@/lib/providers/types";
import type {
  EffectiveMode,
  EngineMode,
  MatchedStreamer,
  MatchScanResult,
  MatchStatus,
  QueueFilter,
  Region,
  ScanResult,
  TwitchChannelSignals,
  TwitchVod,
  ValorantMatch,
  ValorantPlayer,
} from "@/lib/types";
import {
  checkVodThumbnailsAgainstMatch,
  verifyVodWithThumbnails,
} from "@/lib/vision/vod-verifier";
import { resolveMatchPlayers, type ResolvedPlayerEntry } from "./identity-resolver";
import { findBestOverlappingVod } from "./vod-matcher";
import { buildRankedClips, buildTeamVisualClips } from "./highlight-ranker";
import {
  autoLearnVisualMappings,
  matchValorantGameToSnapshots,
  type VisualMatchHit,
} from "./visual-matcher";

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export function parseRiotIdInput(input: string): { name: string; tag: string } {
  const trimmed = input.trim();
  const hashIdx = trimmed.lastIndexOf("#");
  if (hashIdx <= 0 || hashIdx === trimmed.length - 1) {
    throw new ValidationError(
      'Please enter a valid Riot ID in "Name#TAG" format (for example, DemoPlayer#NA1).'
    );
  }
  const name = trimmed.slice(0, hashIdx).trim();
  const tag = trimmed.slice(hashIdx + 1).trim();
  if (!name || !tag) {
    throw new ValidationError(
      'Both Riot name and tag are required (for example, DemoPlayer#NA1).'
    );
  }
  if (name.length > 32 || tag.length > 10) {
    throw new ValidationError("Riot ID name or tag is unexpectedly long.");
  }
  return { name, tag };
}

function classifyMatchStatus(streamers: MatchedStreamer[]): MatchStatus {
  const active = streamers.filter(
    (s) => s.status !== "opted_out" && s.verificationStatus === "verified"
  );
  if (active.length === 0) return "no_streamer";

  const withVod = active.filter((s) => s.status === "vod_matched");
  if (withVod.length === 0) return "streamer_no_vod";

  const hasEnemy = withVod.some((s) => s.relation === "enemy");
  const hasTeammate = withVod.some((s) => s.relation === "teammate");
  if (hasEnemy && hasTeammate) return "both_teams";
  if (hasEnemy) return "enemy_streamer";
  return "teammate_streamer";
}

function countInBoundsKills(
  match: ValorantMatch,
  searchedPuuid: string,
  player: ValorantPlayer,
  relation: "enemy" | "teammate",
  vod: TwitchVod
): number {
  let count = 0;
  for (const kill of match.kills) {
    const killEpochMs = match.startEpochMs + kill.timeInMatchMs;
    const rawOffsetSec = Math.floor((killEpochMs - vod.startEpochMs) / 1000);
    if (rawOffsetSec < 0 || rawOffsetSec > vod.durationSec + 10) continue;

    if (relation === "enemy") {
      if (
        (kill.killerPuuid === searchedPuuid &&
          kill.victimPuuid === player.puuid) ||
        (kill.killerPuuid === player.puuid &&
          kill.victimPuuid === searchedPuuid)
      ) {
        count += 1;
      }
    } else if (kill.killerPuuid === searchedPuuid) {
      count += 1;
    }
  }
  return count;
}

const VALORANT_TITLE_RE =
  /\b(valorant|val\b|radiant|immortal|ascendant|diamond|plat|ranked|comp|unrated|premier|scrim|vct)\b/i;

export interface RunMatchScanParams {
  riotId: string;
  region: Region;
  requestedMode?: EngineMode;
  queueFilter?: QueueFilter;
  leadInSec?: number;
  matchLimit?: number;
}

export interface RunMatchScanDeps {
  repo: KlipsRepository;
  valorantProvider: ValorantProvider;
  twitchProvider: TwitchProvider;
  effectiveMode: EffectiveMode;
  fallbackReason?: string;
}

export async function runMatchScan(
  params: RunMatchScanParams,
  deps: RunMatchScanDeps
): Promise<ScanResult> {
  const startedAt = performance.now();
  const { name, tag } = parseRiotIdInput(params.riotId);
  const requestedMode: EngineMode = params.requestedMode ?? "auto";
  const queueFilter: QueueFilter = params.queueFilter ?? "competitive";
  const leadInSec =
    typeof params.leadInSec === "number" && Number.isFinite(params.leadInSec)
      ? Math.max(0, Math.min(30, Math.round(params.leadInSec)))
      : 7;
  const matchLimit = Math.max(1, Math.min(50, params.matchLimit ?? 25));

  const account = await deps.valorantProvider.getAccount(
    name,
    tag,
    params.region
  );
  const matches = await deps.valorantProvider.getRecentMatches(
    account,
    matchLimit,
    { queueFilter }
  );

  // Step 1: Resolve players across every match + correlate visual HUD snapshots
  const resolvedByMatch: Array<{
    resolved: ResolvedPlayerEntry[];
    diagnostics: Awaited<ReturnType<typeof resolveMatchPlayers>>["diagnostics"];
  }> = [];
  const visualHitsByMatch: VisualMatchHit[][] = [];
  const allVisualHits: VisualMatchHit[] = [];

  const uniqueTwitchUserIds = new Set<string>();
  const heuristicUserIdsWithPotentialVod = new Set<string>();

  for (const match of matches) {
    const outcome = await resolveMatchPlayers(
      match.players,
      account.puuid,
      deps.repo,
      deps.twitchProvider
    );
    resolvedByMatch.push(outcome);

    for (const entry of outcome.resolved) {
      if (!entry.optedOut) {
        uniqueTwitchUserIds.add(entry.twitchUser.id);
        if (
          entry.method === "ttv_heuristic" ||
          entry.method === "search_valorant_channel" ||
          entry.method === "username_heuristic"
        ) {
          heuristicUserIdsWithPotentialVod.add(entry.twitchUser.id);
        }
      }
    }

    const searchedPlayer = match.players.find((p) => p.puuid === account.puuid);
    const searchedTeam = searchedPlayer?.team ?? "Blue";
    const windowSnapshots = deps.repo.queryInGameSnapshotsInWindow(
      match.startEpochMs - 2 * 60_000,
      match.endEpochMs + 5 * 60_000
    );
    const hits = matchValorantGameToSnapshots({
      match,
      searchedPuuid: account.puuid,
      searchedTeam,
      snapshots: windowSnapshots,
      repo: deps.repo,
    });
    visualHitsByMatch.push(hits);
    for (const h of hits) {
      if (
        !deps.repo.isRejectedPair(
          null,
          h.twitchUser.displayName,
          "HUD",
          h.twitchUser.login
        )
      ) {
        allVisualHits.push(h);
        uniqueTwitchUserIds.add(h.twitchUser.id);
      }
    }
  }

  // Auto-learn exact PUUID mappings whenever a visual match narrows to 1 player across 2+ matches
  const autoLearned = autoLearnVisualMappings(allVisualHits, deps.repo);
  const learnedByLogin = new Map(
    autoLearned.map((l) => [l.twitchLogin.toLowerCase(), l])
  );

  // Step 2: Fetch archive VODs once per unique Twitch user ID
  const vodsByUserId = new Map<string, TwitchVod[]>();
  await Promise.all(
    [...uniqueTwitchUserIds].map(async (userId) => {
      try {
        const vods = await deps.twitchProvider.getArchiveVods(userId);
        vodsByUserId.set(userId, vods);
      } catch {
        vodsByUserId.set(userId, []);
      }
    })
  );

  // Fetch Twitch channel signals only for heuristic candidates that actually have archive VODs (in live mode)
  const channelSignalsByUserId = new Map<string, TwitchChannelSignals>();
  if (deps.effectiveMode === "live" && deps.twitchProvider.getChannelSignals) {
    const idsToCheck = [...heuristicUserIdsWithPotentialVod].filter(
      (id) => (vodsByUserId.get(id)?.length ?? 0) > 0
    );
    if (idsToCheck.length > 0) {
      const signals = await deps.twitchProvider.getChannelSignals(idsToCheck);
      for (const [k, v] of signals) channelSignalsByUserId.set(k, v);
    }
  }

  // Step 3: Match VOD windows, verify candidates, and rank highlight clips per match
  const matchResults: MatchScanResult[] = [];
  let matchesWithStreamers = 0;
  let matchesWithClips = 0;
  let totalStreamersFound = 0;
  let totalClipsFound = 0;

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const matchDurationSec = Math.max(1, Math.floor(match.durationMs / 1000));
    const { resolved, diagnostics } = resolvedByMatch[i];

    const searchedPlayer = match.players.find((p) => p.puuid === account.puuid);
    const searchedTeam = searchedPlayer?.team ?? "Blue";
    const myRounds =
      searchedTeam === "Red" ? match.redRounds : match.blueRounds;
    const enemyRounds =
      searchedTeam === "Red" ? match.blueRounds : match.redRounds;

    const streamers: MatchedStreamer[] = [];
    const unverifiedCandidates: MatchedStreamer[] = [];

    for (const entry of resolved) {
      if (entry.optedOut) {
        streamers.push({
          player: entry.player,
          relation: entry.relation,
          method: entry.method,
          confidence: entry.confidence,
          twitchUser: entry.twitchUser,
          status: "opted_out",
          overlapSec: 0,
          verificationStatus: "verified",
          verificationEvidence: "Streamer opted out",
          note: entry.note,
        });
        continue;
      }

      const vods = vodsByUserId.get(entry.twitchUser.id) ?? [];
      let status: MatchedStreamer["status"] = "no_vod";
      let matchedVod: TwitchVod | undefined;
      let overlapSec = 0;
      let overlapPct = 0;
      let isPartialVod = false;
      let inBoundsKills = 0;
      let note = `Channel @${entry.twitchUser.login} has no published archive VODs`;

      if (vods.length > 0) {
        const best = findBestOverlappingVod(
          vods,
          match.startEpochMs,
          match.endEpochMs,
          60
        );
        if (!best) {
          status = "vod_no_overlap";
          note = `Checked ${vods.length} VOD(s) on @${entry.twitchUser.login}; none overlapped this match window`;
        } else {
          matchedVod = best.vod;
          overlapSec = best.overlapSec;
          overlapPct = Number(
            Math.min(1, overlapSec / matchDurationSec).toFixed(2)
          );
          isPartialVod = overlapPct < 0.85;
          inBoundsKills = countInBoundsKills(
            match,
            account.puuid,
            entry.player,
            entry.relation,
            best.vod
          );

          if (overlapPct < 0.2 && inBoundsKills === 0) {
            status = "vod_no_overlap";
            note = `VOD only overlapped ${Math.round(overlapPct * 100)}% of match with 0 in-bounds kills`;
            matchedVod = undefined;
          } else {
            status = "vod_matched";
            note = `${entry.note} · Overlaps VOD by ${Math.round(overlapSec / 60)}m (${Math.round(overlapPct * 100)}%)`;
          }
        }
      }

      // Registry matches are always verified
      if (
        entry.method === "puuid_registry" ||
        entry.method === "riot_id_registry"
      ) {
        streamers.push({
          player: entry.player,
          relation: entry.relation,
          method: entry.method,
          confidence: entry.confidence,
          twitchUser: entry.twitchUser,
          status,
          vod: matchedVod,
          overlapSec,
          overlapPct: matchedVod ? overlapPct : undefined,
          isPartialVod: matchedVod ? isPartialVod : undefined,
          verificationStatus: "verified",
          verificationEvidence:
            entry.method === "puuid_registry"
              ? "Verified via PUUID registry"
              : "Verified via Riot ID registry",
          note,
        });
        continue;
      }

      // For heuristic candidates (ttv_heuristic / username_heuristic)
      let hasValorantSignal = deps.effectiveMode === "demo";
      let vodThumbMatchesThisGame = false;
      let evidenceDetail = "";

      if (deps.effectiveMode === "live" && status === "vod_matched" && matchedVod) {
        const ch = channelSignalsByUserId.get(entry.twitchUser.id);
        const vodVerify = await verifyVodWithThumbnails(matchedVod, deps.repo);
        vodThumbMatchesThisGame = checkVodThumbnailsAgainstMatch(
          vodVerify,
          match
        );
        const titleLooksValorant = VALORANT_TITLE_RE.test(matchedVod.title);
        const channelIsValorant = ch?.gameId === "516575";
        const hasValClips = (ch?.valorantClips ?? 0) >= 1;

        hasValorantSignal =
          vodVerify.valorantHudFrames >= 1 ||
          (channelIsValorant && (hasValClips || titleLooksValorant));

        if (vodThumbMatchesThisGame) {
          evidenceDetail = `VOD thumbnails matched 5v5 HUD (${vodVerify.valorantHudFrames} frame(s))`;
        } else if (vodVerify.valorantHudFrames >= 1) {
          evidenceDetail = `Valorant HUD seen in ${vodVerify.valorantHudFrames}/${vodVerify.checkedFrames} VOD thumb(s)`;
        } else if (hasValClips) {
          evidenceDetail = `${ch!.valorantClips}/${ch!.totalClips} recent clips are Valorant`;
        } else if (channelIsValorant && titleLooksValorant) {
          evidenceDetail = "Channel in Valorant category with Valorant VOD title";
        } else {
          evidenceDetail = `No strong Valorant signal (clips=${ch?.valorantClips ?? 0}, hudFrames=${vodVerify.valorantHudFrames})`;
        }
      }

      if (entry.method === "ttv_heuristic") {
        if (
          deps.effectiveMode === "demo" ||
          (status === "vod_matched" && hasValorantSignal)
        ) {
          streamers.push({
            player: entry.player,
            relation: entry.relation,
            method: entry.method,
            confidence: entry.confidence,
            twitchUser: entry.twitchUser,
            status,
            vod: matchedVod,
            overlapSec,
            overlapPct: matchedVod ? overlapPct : undefined,
            isPartialVod: matchedVod ? isPartialVod : undefined,
            verificationStatus: "verified",
            verificationEvidence:
              deps.effectiveMode === "demo"
                ? "Explicit TTV tag (demo)"
                : evidenceDetail || "Explicit TTV tag + Valorant signal",
            note,
          });
        } else if (status === "vod_matched") {
          unverifiedCandidates.push({
            player: entry.player,
            relation: entry.relation,
            method: entry.method,
            confidence: entry.confidence,
            twitchUser: entry.twitchUser,
            status,
            vod: matchedVod,
            overlapSec,
            overlapPct,
            isPartialVod,
            verificationStatus: "unverified",
            verificationEvidence:
              evidenceDetail || "TTV tag matched VOD, but unverified Valorant signal",
            note,
          });
        } else {
          // Keep explicit TTV no_vod in streamers list so user knows they tagged TTV
          streamers.push({
            player: entry.player,
            relation: entry.relation,
            method: entry.method,
            confidence: entry.confidence,
            twitchUser: entry.twitchUser,
            status,
            vod: matchedVod,
            overlapSec,
            verificationStatus: "verified",
            verificationEvidence: "Explicit TTV/Twitch tag in Riot ID",
            note,
          });
        }
        continue;
      }

      if (entry.method === "search_valorant_channel") {
        const cleanStem = entry.player.name
          .toLowerCase()
          .replace(/[^a-z0-9_]/g, "");
        const login = entry.twitchUser.login.toLowerCase();
        const isCloseHandleVariant =
          vodThumbMatchesThisGame ||
          login === cleanStem ||
          (login.startsWith(cleanStem) && login.length - cleanStem.length <= 4) ||
          (cleanStem.startsWith(login) && cleanStem.length - login.length <= 4);

        if (
          status === "vod_matched" &&
          matchedVod &&
          hasValorantSignal &&
          overlapPct >= 0.7 &&
          inBoundsKills >= 1 &&
          isCloseHandleVariant
        ) {
          streamers.push({
            player: entry.player,
            relation: entry.relation,
            method: entry.method,
            confidence: Math.max(entry.confidence, 0.8),
            twitchUser: entry.twitchUser,
            status,
            vod: matchedVod,
            overlapSec,
            overlapPct,
            isPartialVod,
            verificationStatus: "verified",
            verificationEvidence:
              deps.effectiveMode === "demo"
                ? `Valorant channel search (@${entry.twitchUser.displayName}) · ${Math.round(overlapPct * 100)}% overlap`
                : `Valorant channel search (@${entry.twitchUser.displayName}) · ${Math.round(overlapPct * 100)}% overlap · ${evidenceDetail}`,
            note,
          });
        } else if (
          status === "vod_matched" &&
          matchedVod &&
          hasValorantSignal &&
          inBoundsKills >= 1
        ) {
          unverifiedCandidates.push({
            player: entry.player,
            relation: entry.relation,
            method: entry.method,
            confidence: entry.confidence,
            twitchUser: entry.twitchUser,
            status,
            vod: matchedVod,
            overlapSec,
            overlapPct,
            isPartialVod,
            verificationStatus: "unverified",
            verificationEvidence: !isCloseHandleVariant
              ? `Loose handle match (@${entry.twitchUser.displayName} vs ${entry.player.name}) — confirm manually`
              : `Partial VOD (${Math.round(overlapPct * 100)}%) from Valorant channel search (${evidenceDetail || "unverified"})`,
            note,
          });
        } else {
          const diag = diagnostics.find(
            (d) => d.player.puuid === entry.player.puuid
          );
          if (diag) {
            diag.method = "unmatched";
            diag.confidence = 0;
            diag.note = `Valorant search found @${entry.twitchUser.login}, but ${status !== "vod_matched" ? "no overlapping VOD" : `insufficient proof (${evidenceDetail || `inBoundsKills=${inBoundsKills}`})`} — filtered`;
          }
        }
        continue;
      }

      // username_heuristic (bare Riot name, no TTV/Twitch marker):
      if (vodThumbMatchesThisGame && status === "vod_matched" && matchedVod) {
        streamers.push({
          player: entry.player,
          relation: entry.relation,
          method: entry.method,
          confidence: Math.max(entry.confidence, 0.88),
          twitchUser: entry.twitchUser,
          status,
          vod: matchedVod,
          overlapSec,
          overlapPct,
          isPartialVod,
          verificationStatus: "verified",
          verificationEvidence: evidenceDetail,
          note,
        });
      } else if (
        status === "vod_matched" &&
        matchedVod &&
        hasValorantSignal &&
        inBoundsKills >= 1
      ) {
        unverifiedCandidates.push({
          player: entry.player,
          relation: entry.relation,
          method: entry.method,
          confidence: entry.confidence,
          twitchUser: entry.twitchUser,
          status,
          vod: matchedVod,
          overlapSec,
          overlapPct,
          isPartialVod,
          verificationStatus: "unverified",
          verificationEvidence:
            deps.effectiveMode === "demo"
              ? "Bare Riot name matched VOD (not visually proven)"
              : `Bare Riot name matched @${entry.twitchUser.login} (${evidenceDetail}; 5v5 match not visually proven)`,
          note,
        });
        const diag = diagnostics.find((d) => d.player.puuid === entry.player.puuid);
        if (diag) {
          diag.note = `Unverified candidate @${entry.twitchUser.login} (moved to Possible Candidates — confirm or dismiss)`;
        }
      } else {
        const diag = diagnostics.find((d) => d.player.puuid === entry.player.puuid);
        if (diag) {
          diag.method = "unmatched";
          diag.confidence = 0;
          diag.note =
            status !== "vod_matched"
              ? `Bare username matched @${entry.twitchUser.login}, but ${status === "vod_no_overlap" ? "no valid VOD overlap/in-bounds kills" : "no archive VOD"} — filtered`
              : `Bare username matched @${entry.twitchUser.login}, but failed Valorant/in-bounds check (${evidenceDetail || `inBoundsKills=${inBoundsKills}`}) — filtered`;
        }
      }
    }

    // Merge visual HUD matches (deduped by twitchLogin; prefer exact registry match if already present)
    const existingLogins = new Set(
      streamers.map((s) => s.twitchUser.login.toLowerCase())
    );
    const matchVisualHits = visualHitsByMatch[i] ?? [];
    for (const vh of matchVisualHits) {
      const login = vh.twitchUser.login.toLowerCase();
      if (existingLogins.has(login)) continue;
      if (
        deps.repo.isRejectedPair(
          null,
          vh.twitchUser.displayName,
          "HUD",
          login
        )
      ) {
        continue;
      }
      existingLogins.add(login);

      const learned = learnedByLogin.get(login);
      const exactPlayer = learned
        ? match.players.find((p) => p.puuid === learned.puuid)
        : undefined;
      const representative =
        exactPlayer ??
        vh.candidatePlayers[0] ?? {
          puuid: `visual-${login}`,
          name: vh.twitchUser.displayName,
          tag: "HUD",
          team: vh.matchedTeam,
          agent: vh.matchedAgents.left[0] ?? "Unknown",
          rank: "Unknown",
          kills: 0,
          deaths: 0,
          assists: 0,
        };

      const vods = vodsByUserId.get(vh.twitchUser.id) ?? [];
      const bestVod =
        vods.length > 0
          ? findBestOverlappingVod(vods, match.startEpochMs, match.endEpochMs, 60)
          : null;
      const vOverlapPct = bestVod
        ? Number(Math.min(1, bestVod.overlapSec / matchDurationSec).toFixed(2))
        : undefined;

      streamers.push({
        player: representative,
        relation: vh.relation,
        method: exactPlayer ? "puuid_registry" : "visual_hud_match",
        confidence: exactPlayer ? 0.96 : vh.confidence,
        twitchUser: vh.twitchUser,
        status: bestVod
          ? "vod_matched"
          : vods.length === 0
            ? "no_vod"
            : "vod_no_overlap",
        vod: bestVod?.vod,
        overlapSec: bestVod?.overlapSec ?? 0,
        overlapPct: vOverlapPct,
        isPartialVod: vOverlapPct !== undefined ? vOverlapPct < 0.85 : undefined,
        verificationStatus: "verified",
        verificationEvidence: exactPlayer
          ? "Auto-learned PUUID across 2+ visual HUD matches"
          : vh.note,
        teamConfirmedOnly: !exactPlayer,
        candidatePlayers: !exactPlayer ? vh.candidatePlayers : undefined,
        note: exactPlayer
          ? `Auto-learned PUUID (${exactPlayer.name}#${exactPlayer.tag}) across multiple visual HUD matches`
          : bestVod
            ? `${vh.note} · Overlaps VOD by ${Math.round(bestVod.overlapSec / 60)}m`
            : `${vh.note} · No overlapping VOD found yet`,
      });
    }

    // Build clips strictly for verified streamers with in-bounds kills
    const exactClips = buildRankedClips({
      match,
      searchedPuuid: account.puuid,
      matchedStreamers: streamers.filter((s) => !s.teamConfirmedOnly),
      leadInSec,
    });

    const teamVisualStreamers = streamers.filter(
      (s) =>
        s.teamConfirmedOnly &&
        s.status === "vod_matched" &&
        s.vod &&
        s.verificationStatus === "verified"
    );
    const visualExtraClips = teamVisualStreamers.flatMap((vs) =>
      buildTeamVisualClips({
        match,
        searchedPuuid: account.puuid,
        streamer: vs,
        leadInSec,
      })
    );

    const clips = [...exactClips, ...visualExtraClips].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.roundNumber - b.roundNumber;
    });

    const status = classifyMatchStatus(streamers);
    const activeStreamers = streamers.filter(
      (s) => s.status !== "opted_out" && s.verificationStatus === "verified"
    );
    if (activeStreamers.length > 0) matchesWithStreamers += 1;
    if (clips.length > 0) matchesWithClips += 1;
    totalStreamersFound += activeStreamers.length;
    totalClipsFound += clips.length;

    matchResults.push({
      match,
      searchedPlayerTeam: searchedTeam,
      searchedPlayerAgent: searchedPlayer?.agent ?? "Unknown",
      searchedPlayerStats: {
        kills: searchedPlayer?.kills ?? 0,
        deaths: searchedPlayer?.deaths ?? 0,
        assists: searchedPlayer?.assists ?? 0,
      },
      won: myRounds > enemyRounds,
      scoreSummary: `${myRounds}–${enemyRounds}`,
      status,
      streamers,
      unverifiedCandidates,
      clips,
      diagnostics,
    });
  }

  const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
  const result: ScanResult = {
    scanId: crypto.randomUUID(),
    effectiveMode: deps.effectiveMode,
    requestedMode,
    fallbackReason: deps.fallbackReason,
    queueFilter,
    matchLimit,
    account,
    leadInSec,
    scannedAtIso: new Date().toISOString(),
    durationMs,
    summary: {
      matchesScanned: matchResults.length,
      matchesWithStreamers,
      matchesWithClips,
      totalStreamersFound,
      totalClipsFound,
    },
    matches: matchResults,
  };

  deps.repo.saveScanRun(result);
  return result;
}
