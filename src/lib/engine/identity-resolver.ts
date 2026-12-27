import type { KlipsRepository } from "@/lib/db/repository";
import type { TwitchProvider } from "@/lib/providers/types";
import type {
  IdentityMethod,
  PlayerResolutionDiagnostic,
  TwitchUser,
  ValorantPlayer,
} from "@/lib/types";

export interface HeuristicCandidate {
  login: string;
  confidence: number;
  reason: string;
  method: "ttv_heuristic" | "username_heuristic";
}

export interface ResolvedPlayerEntry {
  player: ValorantPlayer;
  relation: "enemy" | "teammate";
  method: IdentityMethod;
  confidence: number;
  twitchUser: TwitchUser;
  optedOut: boolean;
  note: string;
}

export function normalizeRiotId(name: string, tag: string): string {
  return `${name.trim().toLowerCase()}#${tag.trim().toLowerCase()}`;
}

function sanitizeTwitchLogin(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "")
    .replace(/^_+|_+$/g, "");
}

function isValidTwitchLogin(login: string): boolean {
  return /^[a-z0-9][a-z0-9_]{3,24}$/.test(login);
}

const STREAM_MARKER_PREFIX_RE = /^(?:ttv|twitch|live|tv)[_\-\s.]+(.+)$/i;
const STREAM_MARKER_SUFFIX_RE = /^(.+?)[_\-\s.]+(?:ttv|twitch|live|tv)$/i;
const STREAM_TAG_RE = /^(?:ttv|twitch|tv|live|\d*ttv|ttv\d*)$/i;
const COMPACT_PREFIX_RE = /^(?:ttv)([a-z0-9_]{4,24})$/i;
const COMPACT_SUFFIX_RE = /^([a-z0-9_]{4,24})(?:ttv)$/i;

export function extractHeuristicTwitchLogins(
  riotName: string,
  riotTag: string
): HeuristicCandidate[] {
  const candidates = new Map<string, HeuristicCandidate>();

  const addCandidate = (
    raw: string,
    confidence: number,
    method: "ttv_heuristic" | "username_heuristic",
    reason: string
  ) => {
    const login = sanitizeTwitchLogin(raw);
    if (!isValidTwitchLogin(login)) return;
    const existing = candidates.get(login);
    if (!existing || confidence > existing.confidence) {
      candidates.set(login, { login, confidence, method, reason });
    }
  };

  const trimmedName = riotName.trim();
  const trimmedTag = riotTag.trim();

  const prefixMatch = trimmedName.match(STREAM_MARKER_PREFIX_RE);
  if (prefixMatch?.[1]) {
    addCandidate(
      prefixMatch[1],
      0.78,
      "ttv_heuristic",
      "Stripped stream prefix marker (TTV/Twitch/TV/Live) from Riot name"
    );
  }

  const suffixMatch = trimmedName.match(STREAM_MARKER_SUFFIX_RE);
  if (suffixMatch?.[1]) {
    addCandidate(
      suffixMatch[1],
      0.78,
      "ttv_heuristic",
      "Stripped stream suffix marker (TTV/Twitch/TV/Live) from Riot name"
    );
  }

  const compactPrefix = trimmedName.match(COMPACT_PREFIX_RE);
  if (compactPrefix?.[1]) {
    addCandidate(
      compactPrefix[1],
      0.74,
      "ttv_heuristic",
      "Stripped compact TTV prefix from Riot name"
    );
  }

  const compactSuffix = trimmedName.match(COMPACT_SUFFIX_RE);
  if (compactSuffix?.[1]) {
    addCandidate(
      compactSuffix[1],
      0.74,
      "ttv_heuristic",
      "Stripped compact TTV suffix from Riot name"
    );
  }

  if (STREAM_TAG_RE.test(trimmedTag)) {
    addCandidate(
      trimmedName,
      0.78,
      "ttv_heuristic",
      `Riot tag #${trimmedTag} signals a Twitch channel`
    );
  }

  addCandidate(
    trimmedName,
    0.55,
    "username_heuristic",
    "Direct sanitized Riot name lookup on Twitch"
  );

  return [...candidates.values()].sort((a, b) => b.confidence - a.confidence);
}

const GENERIC_NAMES = new Set([
  "danny", "alex", "mike", "chris", "kevin", "david", "john", "sam", "max",
  "ace", "king", "god", "bot", "test", "player", "valorant",
  "jett", "reyna", "sage", "sova", "omen", "clove", "viper", "raze", "neon",
  "fade", "skye", "cypher", "chamber", "deadlock", "hush", "waylay",
  "phoenix", "breach", "brimstone", "astra", "harbor", "gekko", "iso",
  "vyse", "tejo", "killjoy", "yoru", "kayo",
  "kobe", "mina", "kira", "nana", "sunny", "wiggles", "adderall",
  "cloudy", "haram", "zeref", "kurapika", "phyxiacy",
]);

function isSearchableRiotStem(cleanName: string): boolean {
  return cleanName.length >= 5 && !GENERIC_NAMES.has(cleanName);
}

export async function resolveMatchPlayers(
  players: ValorantPlayer[],
  searchedPuuid: string,
  repo: KlipsRepository,
  twitchProvider: TwitchProvider
): Promise<{
  resolved: ResolvedPlayerEntry[];
  diagnostics: PlayerResolutionDiagnostic[];
}> {
  const searchedPlayer = players.find((p) => p.puuid === searchedPuuid);
  const searchedTeam = searchedPlayer?.team ?? "Blue";

  const others = players.filter((p) => p.puuid !== searchedPuuid);

  interface PendingHeuristic {
    player: ValorantPlayer;
    relation: "enemy" | "teammate";
    candidates: HeuristicCandidate[];
  }

  const resolved: ResolvedPlayerEntry[] = [];
  const diagnostics: PlayerResolutionDiagnostic[] = [];
  const pendingHeuristics: PendingHeuristic[] = [];
  const allCandidateLogins = new Set<string>();

  for (const player of others) {
    const relation: "enemy" | "teammate" =
      player.team === searchedTeam ? "teammate" : "enemy";

    // Tier 1: PUUID registry match
    const puuidMap = repo.findMappingByPuuid(player.puuid);
    if (puuidMap) {
      const login = puuidMap.twitchLogin.toLowerCase();
      if (repo.isRejectedPair(player.puuid, player.name, player.tag, login)) {
        diagnostics.push({
          player,
          relation,
          method: "unmatched",
          confidence: 0,
          candidateLogins: [login],
          note: `Previously dismissed @${login} via 'Not Them'`,
        });
        continue;
      }
      const user: TwitchUser = {
        id: puuidMap.twitchUserId || `tw-${login}`,
        login,
        displayName: puuidMap.twitchDisplayName || puuidMap.twitchLogin,
      };
      const optedOut = repo.isOptedOut(login);
      const note = optedOut
        ? `Matched @${login} via PUUID registry, but streamer opted out`
        : `Resolved via PUUID registry (${puuidMap.source})`;

      resolved.push({
        player,
        relation,
        method: optedOut ? "opted_out" : "puuid_registry",
        confidence: 1.0,
        twitchUser: user,
        optedOut,
        note,
      });
      diagnostics.push({
        player,
        relation,
        method: optedOut ? "opted_out" : "puuid_registry",
        confidence: 1.0,
        candidateLogins: [login],
        matchedTwitchUser: user,
        note,
      });
      continue;
    }

    // Tier 2: Normalized Riot ID registry match
    const riotIdMap = repo.findMappingByRiotId(player.name, player.tag);
    if (riotIdMap) {
      const login = riotIdMap.twitchLogin.toLowerCase();
      if (repo.isRejectedPair(player.puuid, player.name, player.tag, login)) {
        diagnostics.push({
          player,
          relation,
          method: "unmatched",
          confidence: 0,
          candidateLogins: [login],
          note: `Previously dismissed @${login} via 'Not Them'`,
        });
        continue;
      }
      const user: TwitchUser = {
        id: riotIdMap.twitchUserId || `tw-${login}`,
        login,
        displayName: riotIdMap.twitchDisplayName || riotIdMap.twitchLogin,
      };
      const optedOut = repo.isOptedOut(login);
      const note = optedOut
        ? `Matched @${login} via Riot ID registry, but streamer opted out`
        : `Resolved via Riot ID registry (${riotIdMap.source})`;

      resolved.push({
        player,
        relation,
        method: optedOut ? "opted_out" : "riot_id_registry",
        confidence: 0.98,
        twitchUser: user,
        optedOut,
        note,
      });
      diagnostics.push({
        player,
        relation,
        method: optedOut ? "opted_out" : "riot_id_registry",
        confidence: 0.98,
        candidateLogins: [login],
        matchedTwitchUser: user,
        note,
      });
      continue;
    }

    // Tier 3: Queue heuristic candidate logins for batched Twitch lookup
    const candidates = extractHeuristicTwitchLogins(player.name, player.tag);
    pendingHeuristics.push({ player, relation, candidates });
    for (const c of candidates) {
      allCandidateLogins.add(c.login);
    }
  }

  // Also hydrate registry-matched users whose twitchUserId is missing if live lookup available
  const registryLoginsToHydrate = resolved
    .filter((r) => !r.optedOut && r.twitchUser.id.startsWith("tw-"))
    .map((r) => r.twitchUser.login);
  for (const login of registryLoginsToHydrate) {
    allCandidateLogins.add(login);
  }

  const twitchUserMap =
    allCandidateLogins.size > 0
      ? await twitchProvider.getUsersByLogins([...allCandidateLogins])
      : new Map<string, TwitchUser>();

  // Apply hydrated Twitch user IDs to registry entries when returned by Twitch
  for (const entry of resolved) {
    const found = twitchUserMap.get(entry.twitchUser.login.toLowerCase());
    if (found) {
      entry.twitchUser = found;
    }
  }

  // Resolve heuristic candidates + Twitch Valorant channel search (for handle variants like DaNAKM -> DaNAKMxd)
  const searchCandidates: Array<{
    pending: PendingHeuristic;
    stem: string;
    exactMatch: { candidate: HeuristicCandidate; user: TwitchUser } | null;
    skippedRejectedLogin: string | null;
  }> = [];

  for (const pending of pendingHeuristics) {
    let matched: { candidate: HeuristicCandidate; user: TwitchUser } | null =
      null;
    let skippedRejectedLogin: string | null = null;

    for (const candidate of pending.candidates) {
      const user = twitchUserMap.get(candidate.login.toLowerCase());
      if (user) {
        if (
          repo.isRejectedPair(
            pending.player.puuid,
            pending.player.name,
            pending.player.tag,
            user.login
          )
        ) {
          skippedRejectedLogin = user.login;
          continue;
        }
        matched = { candidate, user };
        break;
      }
    }

    const stem = sanitizeTwitchLogin(pending.player.name);
    const shouldSearchValorant =
      Boolean(twitchProvider.searchValorantChannels) &&
      (!matched || matched.candidate.method === "username_heuristic") &&
      isSearchableRiotStem(stem);

    if (shouldSearchValorant) {
      searchCandidates.push({
        pending,
        stem,
        exactMatch: matched,
        skippedRejectedLogin,
      });
      continue;
    }

    if (!matched) {
      diagnostics.push({
        player: pending.player,
        relation: pending.relation,
        method: "unmatched",
        confidence: 0,
        candidateLogins: pending.candidates.map((c) => c.login),
        note: skippedRejectedLogin
          ? `Previously dismissed @${skippedRejectedLogin} via 'Not Them'`
          : pending.candidates.length > 0
            ? `No registry entry; checked ${pending.candidates.length} Twitch candidate(s) with no hit`
            : "No registry entry and Riot name produced no valid Twitch login candidate",
      });
      continue;
    }

    const optedOut = repo.isOptedOut(matched.user.login);
    const method: IdentityMethod = optedOut
      ? "opted_out"
      : matched.candidate.method;
    const note = optedOut
      ? `Matched @${matched.user.login} via heuristic, but streamer opted out`
      : `${matched.candidate.reason} -> verified @${matched.user.login}`;

    resolved.push({
      player: pending.player,
      relation: pending.relation,
      method,
      confidence: matched.candidate.confidence,
      twitchUser: matched.user,
      optedOut,
      note,
    });
    diagnostics.push({
      player: pending.player,
      relation: pending.relation,
      method,
      confidence: matched.candidate.confidence,
      candidateLogins: pending.candidates.map((c) => c.login),
      matchedTwitchUser: matched.user,
      note,
    });
  }

  // Run Twitch Valorant channel search with bounded concurrency (6)
  if (searchCandidates.length > 0 && twitchProvider.searchValorantChannels) {
    const searchResults = new Array<TwitchUser[] | null>(
      searchCandidates.length
    ).fill(null);
    let sIdx = 0;
    const sWorkers = Array.from(
      { length: Math.min(6, searchCandidates.length) },
      async () => {
        while (sIdx < searchCandidates.length) {
          const i = sIdx++;
          try {
            searchResults[i] = await twitchProvider.searchValorantChannels!(
              searchCandidates[i].stem
            );
          } catch {
            searchResults[i] = [];
          }
        }
      }
    );
    await Promise.all(sWorkers);

    for (let i = 0; i < searchCandidates.length; i++) {
      const { pending, stem, exactMatch, skippedRejectedLogin } =
        searchCandidates[i];
      const hits = (searchResults[i] ?? []).filter(
        (u) =>
          !repo.isRejectedPair(
            pending.player.puuid,
            pending.player.name,
            pending.player.tag,
            u.login
          )
      );

      if (hits.length > 0) {
        const user = hits[0];
        const optedOut = repo.isOptedOut(user.login);
        const method: IdentityMethod = optedOut
          ? "opted_out"
          : "search_valorant_channel";
        const note = optedOut
          ? `Found @${user.login} via Valorant channel search, but streamer opted out`
          : `Valorant channel search for "${stem}" matched @${user.login}`;

        resolved.push({
          player: pending.player,
          relation: pending.relation,
          method,
          confidence: 0.74,
          twitchUser: user,
          optedOut,
          note,
        });
        diagnostics.push({
          player: pending.player,
          relation: pending.relation,
          method,
          confidence: 0.74,
          candidateLogins: [
            ...new Set([...pending.candidates.map((c) => c.login), user.login]),
          ],
          matchedTwitchUser: user,
          note,
        });
        continue;
      }

      if (exactMatch) {
        const optedOut = repo.isOptedOut(exactMatch.user.login);
        const method: IdentityMethod = optedOut
          ? "opted_out"
          : exactMatch.candidate.method;
        const note = optedOut
          ? `Matched @${exactMatch.user.login} via heuristic, but streamer opted out`
          : `${exactMatch.candidate.reason} -> verified @${exactMatch.user.login}`;

        resolved.push({
          player: pending.player,
          relation: pending.relation,
          method,
          confidence: exactMatch.candidate.confidence,
          twitchUser: exactMatch.user,
          optedOut,
          note,
        });
        diagnostics.push({
          player: pending.player,
          relation: pending.relation,
          method,
          confidence: exactMatch.candidate.confidence,
          candidateLogins: pending.candidates.map((c) => c.login),
          matchedTwitchUser: exactMatch.user,
          note,
        });
      } else {
        diagnostics.push({
          player: pending.player,
          relation: pending.relation,
          method: "unmatched",
          confidence: 0,
          candidateLogins: pending.candidates.map((c) => c.login),
          note: skippedRejectedLogin
            ? `Previously dismissed @${skippedRejectedLogin} via 'Not Them'`
            : `No registry entry, exact Twitch login, or Valorant channel search hit for "${stem}"`,
        });
      }
    }
  }

  return { resolved, diagnostics };
}
