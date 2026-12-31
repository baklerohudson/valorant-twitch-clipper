"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  ExternalLink,
  Link2,
  Play,
  Radio,
  ShieldBan,
  SlidersHorizontal,
  Sparkles,
  UserPlus,
  Users,
  VideoOff,
  XCircle,
} from "lucide-react";
import {
  formatClockMs,
  formatDurationSec,
  formatRelativeDate,
  formatTwitchEmbedTime,
  formatTwitchSeek,
  identityMethodLabel,
  matchStatusMeta,
} from "@/lib/formatters";
import type {
  EffectiveMode,
  MatchedClip,
  MatchScanResult,
  PlayerResolutionDiagnostic,
} from "@/lib/types";

interface MatchDetailPanelProps {
  matchResult: MatchScanResult;
  effectiveMode: EffectiveMode;
  leadInSec: number;
  onQuickMapPlayer: (player: PlayerResolutionDiagnostic["player"]) => void;
}

type ClipPovFilter = "all" | "enemy" | "teammate" | "duels";

const VOD_OFFSET_STORAGE_PREFIX = "vtc:vod-offset:";
const vodOffsetListeners = new Set<() => void>();

function subscribeVodOffsets(cb: () => void): () => void {
  vodOffsetListeners.add(cb);
  return () => {
    vodOffsetListeners.delete(cb);
  };
}

function clampDelayOffset(sec: number): number {
  if (!Number.isFinite(sec)) return 0;
  return Math.max(-120, Math.min(180, Math.round(sec)));
}

function getStoredVodOffset(vodId: string): number {
  if (typeof window === "undefined" || !vodId) return 0;
  try {
    const raw = window.localStorage.getItem(
      `${VOD_OFFSET_STORAGE_PREFIX}${vodId}`
    );
    return raw !== null ? clampDelayOffset(Number(raw)) : 0;
  } catch {
    return 0;
  }
}

function saveStoredVodOffset(vodId: string, sec: number): void {
  if (typeof window === "undefined" || !vodId) return;
  const clamped = clampDelayOffset(sec);
  try {
    window.localStorage.setItem(
      `${VOD_OFFSET_STORAGE_PREFIX}${vodId}`,
      String(clamped)
    );
  } catch {
    // Ignore storage quota or private-browsing errors
  }
  for (const cb of vodOffsetListeners) cb();
}

const emptySubscribe = () => () => {};

const QUICK_NUDGES = [-30, -10, -5, 0, 5, 10, 30, 60] as const;

export function MatchDetailPanel({
  matchResult,
  effectiveMode,
  leadInSec,
  onQuickMapPlayer,
}: MatchDetailPanelProps) {
  const [selectedClipId, setSelectedClipId] = useState<string | null>(
    matchResult.clips[0]?.id ?? null
  );
  const [povFilter, setPovFilter] = useState<ClipPovFilter>("all");
  const [dragDelayOffset, setDragDelayOffset] = useState<{
    vodId: string;
    value: number;
  } | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState<boolean>(
    matchResult.streamers.length === 0 && matchResult.clips.length === 0
  );
  const [showUnverified, setShowUnverified] = useState<boolean>(false);
  const [dismissedKeys, setDismissedKeys] = useState<string[]>([]);
  const [localLeadInSec, setLocalLeadInSec] = useState<number>(leadInSec);
  const [committedLeadInSec, setCommittedLeadInSec] =
    useState<number>(leadInSec);
  const [confirmedMsg, setConfirmedMsg] = useState<string | null>(null);

  const delayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leadInTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const visibleUnverified = useMemo(() => {
    const raw = matchResult.unverifiedCandidates ?? [];
    return raw.filter(
      (c) => !dismissedKeys.includes(`${c.player.puuid}:${c.twitchUser.login}`)
    );
  }, [matchResult.unverifiedCandidates, dismissedKeys]);

  const clipCounts = useMemo(() => {
    const all = matchResult.clips;
    return {
      all: all.length,
      enemy: all.filter(
        (c) =>
          c.role === "killed_streamer" || c.role === "enemy_team_highlight"
      ).length,
      teammate: all.filter((c) => c.role === "teammate_kill").length,
      duels: all.filter((c) => c.role === "killed_by_streamer").length,
    };
  }, [matchResult.clips]);

  const filteredClips = useMemo(() => {
    switch (povFilter) {
      case "enemy":
        return matchResult.clips.filter(
          (c) =>
            c.role === "killed_streamer" || c.role === "enemy_team_highlight"
        );
      case "teammate":
        return matchResult.clips.filter((c) => c.role === "teammate_kill");
      case "duels":
        return matchResult.clips.filter(
          (c) => c.role === "killed_by_streamer"
        );
      case "all":
      default:
        return matchResult.clips;
    }
  }, [matchResult.clips, povFilter]);

  const handleDismissCandidate = async (
    playerPuuid: string,
    riotName: string,
    riotTag: string,
    twitchLogin: string
  ) => {
    const res = await fetch("/api/rejections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        riotId: `${riotName}#${riotTag}`,
        puuid: playerPuuid,
        twitchLogin,
      }),
    });
    if (res.ok) {
      setDismissedKeys((prev) => [...prev, `${playerPuuid}:${twitchLogin}`]);
      setConfirmedMsg(
        `Dismissed ${riotName}#${riotTag} ↔ @${twitchLogin} permanently.`
      );
    }
  };

  const handleConfirmVisualPlayer = async (
    twitchLogin: string,
    twitchDisplayName: string,
    playerPuuid: string
  ) => {
    const candidate = matchResult.match.players.find(
      (p) => p.puuid === playerPuuid
    );
    if (!candidate) return;
    const res = await fetch("/api/mappings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        riotId: `${candidate.name}#${candidate.tag}`,
        puuid: candidate.puuid,
        twitchLogin,
        twitchDisplayName,
      }),
    });
    if (res.ok) {
      setDismissedKeys((prev) => [...prev, `${candidate.puuid}:${twitchLogin}`]);
      setConfirmedMsg(
        `Saved PUUID mapping: ${candidate.name}#${candidate.tag} ↔ @${twitchDisplayName}. Re-scan to pin exact clips!`
      );
    }
  };

  const activeClip: MatchedClip | null = useMemo(() => {
    if (!filteredClips.length) return null;
    return (
      filteredClips.find((c) => c.id === selectedClipId) ?? filteredClips[0]
    );
  }, [filteredClips, selectedClipId]);

  const activeVodId = activeClip?.vod.id ?? "";
  const storedDelayOffsetSec = useSyncExternalStore(
    subscribeVodOffsets,
    () => (activeVodId ? getStoredVodOffset(activeVodId) : 0),
    () => 0
  );
  const delayOffsetSec =
    dragDelayOffset && dragDelayOffset.vodId === activeVodId
      ? dragDelayOffset.value
      : storedDelayOffsetSec;

  const handleDelaySliderChange = (nextVal: number) => {
    if (!activeVodId) return;
    const clamped = clampDelayOffset(nextVal);
    setDragDelayOffset({ vodId: activeVodId, value: clamped });
    if (delayTimerRef.current) clearTimeout(delayTimerRef.current);
    delayTimerRef.current = setTimeout(() => {
      saveStoredVodOffset(activeVodId, clamped);
      setDragDelayOffset(null);
    }, 350);
  };

  const handleDelayNudge = (value: number) => {
    if (!activeVodId) return;
    const clamped = clampDelayOffset(value);
    if (delayTimerRef.current) {
      clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }
    setDragDelayOffset(null);
    saveStoredVodOffset(activeVodId, clamped);
  };

  const handleLeadInSliderChange = (nextVal: number) => {
    setLocalLeadInSec(nextVal);
    if (leadInTimerRef.current) clearTimeout(leadInTimerRef.current);
    leadInTimerRef.current = setTimeout(() => {
      setCommittedLeadInSec(nextVal);
    }, 350);
  };

  const getClipDisplayOffset = (vodId: string): number => {
    if (dragDelayOffset && dragDelayOffset.vodId === vodId) {
      return dragDelayOffset.value;
    }
    return isClient ? getStoredVodOffset(vodId) : 0;
  };

  const parentHost =
    typeof window !== "undefined" ? window.location.hostname : "localhost";

  const computedTiming = useMemo(() => {
    if (!activeClip) return null;
    const seekSec = Math.max(
      0,
      Math.min(
        activeClip.vod.durationSec,
        activeClip.timing.rawOffsetSec - localLeadInSec + delayOffsetSec
      )
    );
    const embedSeekSec = Math.max(
      0,
      Math.min(
        activeClip.vod.durationSec,
        activeClip.timing.rawOffsetSec -
          committedLeadInSec +
          storedDelayOffsetSec
      )
    );
    const timestampStr = formatTwitchSeek(seekSec);
    const embedTimeStr = formatTwitchEmbedTime(embedSeekSec);
    const directUrl = `https://www.twitch.tv/videos/${encodeURIComponent(
      activeClip.vod.id
    )}?t=${timestampStr}`;
    const embedUrl = `https://player.twitch.tv/?video=${encodeURIComponent(
      activeClip.vod.id
    )}&time=${embedTimeStr}&parent=${encodeURIComponent(
      parentHost
    )}&autoplay=false`;
    return {
      seekSec,
      timestampStr,
      directUrl,
      embedUrl,
    };
  }, [
    activeClip,
    localLeadInSec,
    delayOffsetSec,
    committedLeadInSec,
    storedDelayOffsetSec,
    parentHost,
  ]);

  const statusMeta = matchStatusMeta(matchResult.status);

  return (
    <div className="space-y-5">
      {/* Match Header */}
      <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-3xl font-bold tracking-wide text-white">
                {matchResult.match.map.toUpperCase()}
              </h2>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  matchResult.won
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                    : "border-rose-500/40 bg-rose-500/15 text-rose-200"
                }`}
              >
                {matchResult.won ? "Victory" : "Defeat"} ·{" "}
                <span className="tnum">{matchResult.scoreSummary}</span>
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusMeta.className}`}
              >
                {statusMeta.label}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#8f98ab]">
              <span>{matchResult.match.mode}</span>
              <span>
                Agent:{" "}
                <strong className="font-semibold text-[#f1f3f8]">
                  {matchResult.searchedPlayerAgent}
                </strong>
              </span>
              <span className="tnum">
                K/D/A:{" "}
                <strong className="font-semibold text-[#f1f3f8]">
                  {matchResult.searchedPlayerStats.kills}/
                  {matchResult.searchedPlayerStats.deaths}/
                  {matchResult.searchedPlayerStats.assists}
                </strong>
              </span>
              <span>{formatRelativeDate(matchResult.match.startedAtIso)}</span>
              <span className="tnum">
                Duration: {formatDurationSec(matchResult.match.durationMs / 1000)}
              </span>
            </div>
          </div>
          <div className="font-mono text-[11px] text-[#6b758a]">
            ID: {matchResult.match.matchId}
          </div>
        </div>

        {/* Detected Streamers Row */}
        <div className="mt-4 border-t border-white/[0.07] pt-4">
          <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-[#8f98ab]">
            <Radio className="h-3.5 w-3.5 text-[#9146ff]" />
            Detected streamers ({matchResult.streamers.length})
          </div>

          {matchResult.streamers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#090b10]/60 px-4 py-3 text-sm text-[#8f98ab]">
              No Twitch streamers matched this game yet. Expand{" "}
              <span className="text-[#f1f3f8]">Pipeline diagnostics</span> below
              to inspect all players or add a manual mapping.
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {matchResult.streamers.map((s) => (
                <div
                  key={`${s.player.puuid}-${s.twitchUser.login}`}
                  className="rounded-lg border border-white/[0.08] bg-[#090b10] p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <a
                          href={`https://www.twitch.tv/${encodeURIComponent(
                            s.twitchUser.login
                          )}`}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate text-sm font-bold text-white hover:text-[#ccb7ff]"
                        >
                          @{s.twitchUser.displayName}
                        </a>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            s.relation === "enemy"
                              ? "bg-rose-500/15 text-rose-200"
                              : "bg-teal-500/15 text-teal-200"
                          }`}
                        >
                          {s.relation}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-xs text-[#8f98ab]">
                        {s.player.name}#{s.player.tag} · {s.player.agent}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <span className="inline-flex items-center rounded-md border border-white/[0.14] bg-[#191f2d] px-2 py-0.5 text-[10px] font-semibold text-[#ccb7ff]">
                        {identityMethodLabel(s.method)} ·{" "}
                        <span className="ml-1 tnum">
                          {Math.round(s.confidence * 100)}%
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
                    {s.status === "vod_matched" && (
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <Play className="h-3 w-3 fill-current" />
                        VOD matched ({Math.round(s.overlapSec / 60)}m
                        {s.overlapPct !== undefined
                          ? ` · ${Math.round(s.overlapPct * 100)}%`
                          : ""}
                        )
                      </span>
                    )}
                    {s.status === "vod_matched" && s.isPartialVod && (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                        Partial VOD ({Math.round((s.overlapPct ?? 0) * 100)}%)
                      </span>
                    )}
                    {s.status === "no_vod" && (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <VideoOff className="h-3.5 w-3.5" />
                        No published VODs
                      </span>
                    )}
                    {s.status === "vod_no_overlap" && (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        VOD didn&apos;t overlap match window
                      </span>
                    )}
                    {s.status === "opted_out" && (
                      <span className="inline-flex items-center gap-1 text-rose-300">
                        <ShieldBan className="h-3.5 w-3.5" />
                        Opted out
                      </span>
                    )}
                  </div>

                  {s.verificationEvidence && (
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#8f98ab]">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                        <span className="truncate">{s.verificationEvidence}</span>
                      </div>
                      {(s.method === "search_valorant_channel" ||
                        s.method === "ttv_heuristic") && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleDismissCandidate(
                              s.player.puuid,
                              s.player.name,
                              s.player.tag,
                              s.twitchUser.login
                            )
                          }
                          className="shrink-0 rounded border border-rose-500/30 px-1.5 py-0.5 text-[10px] font-medium text-rose-200 transition hover:bg-rose-500/20"
                        >
                          Not Them
                        </button>
                      )}
                    </div>
                  )}

                  {s.teamConfirmedOnly &&
                    s.candidatePlayers &&
                    s.candidatePlayers.length > 0 && (
                      <div className="mt-2.5 border-t border-white/[0.08]/70 pt-2">
                        <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#8f98ab]">
                          Confirm Player → Save PUUID
                        </label>
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) {
                              void handleConfirmVisualPlayer(
                                s.twitchUser.login,
                                s.twitchUser.displayName,
                                e.target.value
                              );
                            }
                          }}
                          className="mt-1 h-8 w-full rounded-lg border border-white/[0.14] bg-[#131722] px-2 text-xs text-white focus:border-[#9146ff] focus:outline-none"
                        >
                          <option value="" disabled>
                            Pick which player is @{s.twitchUser.displayName}…
                          </option>
                          {s.candidatePlayers.map((cp) => (
                            <option key={cp.puuid} value={cp.puuid}>
                              {cp.name}#{cp.tag} ({cp.agent})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                </div>
              ))}
            </div>
          )}
          {confirmedMsg && (
            <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3 py-2 text-xs text-emerald-200">
              {confirmedMsg}
            </div>
          )}

          {/* Collapsible Unverified / Possible Candidates */}
          {visibleUnverified.length > 0 && (
            <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/5">
              <button
                type="button"
                onClick={() => setShowUnverified((v) => !v)}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-amber-200 transition hover:bg-amber-500/10"
              >
                <span className="inline-flex items-center gap-2">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Possible / Unverified Candidates ({visibleUnverified.length})
                </span>
                {showUnverified ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>

              {showUnverified && (
                <div className="space-y-2 border-t border-amber-500/20 p-3">
                  {visibleUnverified.map((c) => (
                    <div
                      key={`${c.player.puuid}-${c.twitchUser.login}`}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#090b10]/90 px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={`https://www.twitch.tv/${encodeURIComponent(
                              c.twitchUser.login
                            )}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-bold text-white hover:text-[#ccb7ff]"
                          >
                            @{c.twitchUser.displayName}
                          </a>
                          <span className="text-[#8f98ab]">
                            for {c.player.name}#{c.player.tag} ({c.player.agent})
                          </span>
                          <span className="rounded border border-white/[0.14] bg-[#191f2d] px-1.5 py-0.5 text-[10px] text-[#cbd5e1]">
                            {identityMethodLabel(c.method)}
                          </span>
                          {c.overlapPct !== undefined && (
                            <span className="text-[11px] text-amber-200 tnum">
                              {Math.round(c.overlapPct * 100)}% overlap
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#8f98ab]">
                          {c.verificationEvidence}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void handleConfirmVisualPlayer(
                              c.twitchUser.login,
                              c.twitchUser.displayName,
                              c.player.puuid
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleDismissCandidate(
                              c.player.puuid,
                              c.player.name,
                              c.player.tag,
                              c.twitchUser.login
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/12 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/25"
                        >
                          <XCircle className="h-3 w-3" />
                          Not Them
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Clips & VOD Timestamp Player */}
      {matchResult.clips.length > 0 && (
        <div className="grid gap-5 xl:grid-cols-12">
          {/* Ranked Clips List */}
          <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-4 xl:col-span-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8f98ab]">
                <Sparkles className="h-3.5 w-3.5 text-[#9146ff]" />
                Ranked Clips ({filteredClips.length})
              </div>
              <span className="text-[11px] text-[#6b758a]">
                Sorted by impact
              </span>
            </div>

            {/* POV Filter Pills */}
            <div className="mb-3 flex flex-wrap gap-1.5">
              {(
                [
                  { id: "all", label: `All (${clipCounts.all})` },
                  {
                    id: "enemy",
                    label: `Enemy Reactions (${clipCounts.enemy})`,
                  },
                  {
                    id: "teammate",
                    label: `Teammate POV (${clipCounts.teammate})`,
                  },
                  { id: "duels", label: `Duels (${clipCounts.duels})` },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setPovFilter(pill.id)}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                    povFilter === pill.id
                      ? "border-[#9146ff]/60 bg-[#9146ff]/20 text-white"
                      : "border-white/[0.08] bg-[#090b10] text-[#8f98ab] hover:text-white"
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            <div className="space-y-2">
              {filteredClips.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.08] bg-[#090b10]/60 p-4 text-center text-xs text-[#8f98ab]">
                  No clips in this POV filter.
                </div>
              ) : (
                filteredClips.map((clip) => {
                  const selected = activeClip?.id === clip.id;
                  const roleLabel =
                    clip.role === "killed_streamer"
                      ? "You killed streamer"
                      : clip.role === "enemy_team_highlight"
                        ? "Enemy team POV · confirm player"
                        : clip.role === "teammate_kill"
                          ? "Teammate POV"
                          : "Streamer killed you";
                  const cardOffset = getClipDisplayOffset(clip.vod.id);
                  const cardSeekSec = Math.max(
                    0,
                    Math.min(
                      clip.vod.durationSec,
                      clip.timing.rawOffsetSec - localLeadInSec + cardOffset
                    )
                  );
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => setSelectedClipId(clip.id)}
                      className={`w-full rounded-xl border p-3 text-left transition ${
                        selected
                          ? "border-[#9146ff]/70 bg-[#9146ff]/15 shadow-[0_0_0_1px_rgba(140,91,245,0.25)]"
                          : "border-white/[0.08] bg-[#090b10]/70 hover:border-white/[0.14] hover:bg-[#191f2d]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                              clip.badge === "Ace"
                                ? "bg-amber-400/20 text-amber-200 ring-1 ring-amber-400/40"
                                : clip.badge === "4K"
                                  ? "bg-[#9146ff]/25 text-[#e2d6ff] ring-1 ring-[#9146ff]/50"
                                  : "bg-[#20283a] text-[#cbd5e1]"
                            }`}
                          >
                            {clip.badge}
                          </span>
                          <span className="text-sm font-semibold text-white">
                            Round {clip.roundNumber}
                          </span>
                        </div>
                        <span className="font-mono text-xs text-[#ccb7ff] tnum">
                          {formatTwitchSeek(cardSeekSec)}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#8f98ab]">
                        <span className="inline-flex items-center gap-1">
                          <Crosshair className="h-3 w-3 text-[#9146ff]" />
                          {roleLabel} · @{clip.streamer.twitchDisplayName}
                        </span>
                        <span className="font-mono text-[11px] text-[#6b758a] tnum">
                          {formatClockMs(clip.killTimeInMatchMs)}
                        </span>
                      </div>

                      <div className="mt-1 truncate text-[11px] text-[#6b758a]">
                        {clip.killerName} → {clip.victimName} · {clip.weapon}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* VOD Timestamp Player & Math Tuner */}
          {activeClip && computedTiming && (
          <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#131722] p-4 xl:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold text-white">
                  @{activeClip.streamer.twitchDisplayName} · Round{" "}
                  {activeClip.roundNumber} ({activeClip.badge})
                </div>
                <div className="text-xs text-[#8f98ab]">
                  {activeClip.killerName} → {activeClip.victimName} ·{" "}
                  {activeClip.weapon} · Match{" "}
                  <span className="font-mono tnum">
                    +{formatClockMs(activeClip.killTimeInMatchMs)}
                  </span>
                </div>
                <div className="truncate text-[11px] text-[#6b758a]">
                  {activeClip.vod.title}
                </div>
              </div>
              <a
                href={computedTiming.directUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#9146ff] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#9146ff]"
              >
                Open at {computedTiming.timestampStr}
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>

            {effectiveMode === "live" ? (
              <div className="space-y-2.5">
                <div className="aspect-video overflow-hidden rounded-xl border border-white/[0.08] bg-black">
                  <iframe
                    key={computedTiming.embedUrl}
                    src={computedTiming.embedUrl}
                    className="h-full w-full"
                    allowFullScreen
                    title={`Twitch VOD for ${activeClip.streamer.twitchDisplayName}`}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-white/[0.08] bg-[#090b10] px-3 py-1.5 font-mono text-[11px] text-[#8f98ab] tnum">
                  <span>
                    Match +{formatClockMs(activeClip.killTimeInMatchMs)}
                  </span>
                  <span>Raw {activeClip.timing.rawOffsetSec}s</span>
                  <span>Lead-in -{localLeadInSec}s</span>
                  <span>
                    Delay {delayOffsetSec >= 0 ? "+" : ""}
                    {delayOffsetSec}s
                  </span>
                  <span className="text-[#ccb7ff]">
                    Seek {computedTiming.timestampStr}
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-white/[0.08] bg-gradient-to-br from-[#16102d] via-[#0e1528] to-[#090b10] p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[#9146ff]/40 bg-[#9146ff]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#d9cbff]">
                    <Clock className="h-3 w-3" />
                    Demo VOD Timestamp Preview
                  </span>
                  <span className="font-mono text-xs text-[#8f98ab] tnum">
                    VOD #{activeClip.vod.id} · {activeClip.vod.durationStr}
                  </span>
                </div>

                {/* Timestamp Math Breakdown */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  <MathCell
                    label="Match Start (UTC)"
                    value={new Date(matchResult.match.startEpochMs)
                      .toISOString()
                      .slice(11, 19)}
                  />
                  <MathCell
                    label="Kill Clock in Match"
                    value={`+${formatClockMs(activeClip.killTimeInMatchMs)}`}
                  />
                  <MathCell
                    label="VOD Start (UTC)"
                    value={new Date(activeClip.vod.startEpochMs)
                      .toISOString()
                      .slice(11, 19)}
                  />
                  <MathCell
                    label="Raw Offset"
                    value={`${activeClip.timing.rawOffsetSec}s`}
                  />
                  <MathCell
                    label="Lead-in / Delay"
                    value={`-${localLeadInSec}s / ${
                      delayOffsetSec >= 0 ? "+" : ""
                    }${delayOffsetSec}s`}
                  />
                  <MathCell
                    label="Final Seek"
                    value={computedTiming.timestampStr}
                    accent
                  />
                </div>

                {/* Timeline progress bar inside the VOD */}
                <div className="mt-4">
                  <div className="mb-1 flex justify-between text-[11px] text-[#8f98ab] tnum">
                    <span>0s</span>
                    <span>
                      Kill lands at {formatTwitchSeek(computedTiming.seekSec)} /{" "}
                      {activeClip.vod.durationStr}
                    </span>
                    <span>{activeClip.vod.durationStr}</span>
                  </div>
                  <div className="relative h-2.5 overflow-hidden rounded-full bg-[#20283a]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#5f30b3] to-[#9146ff]"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(
                            2,
                            (computedTiming.seekSec /
                              Math.max(1, activeClip.vod.durationSec)) *
                              100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Generated Twitch Embed URL */}
                <div className="mt-4 rounded-lg border border-white/[0.08] bg-[#090b10] p-2.5">
                  <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6b758a]">
                    <Link2 className="h-3 w-3" />
                    Generated Twitch Embed URL
                  </div>
                  <div className="break-all font-mono text-[11px] text-[#b8c3d8]">
                    {computedTiming.embedUrl}
                  </div>
                </div>
              </div>
            )}

            {/* Interactive Offset & Lead-In Sliders */}
            <div className="space-y-3 rounded-lg border border-white/[0.08] bg-[#090b10] p-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[#cbd5e1]">
                      <SlidersHorizontal className="h-3.5 w-3.5 text-[#9146ff]" />
                      Pre-kill lead-in
                    </span>
                    <span className="font-mono text-[#ccb7ff] tnum">
                      {localLeadInSec}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={20}
                    step={1}
                    value={localLeadInSec}
                    onChange={(e) =>
                      handleLeadInSliderChange(Number(e.target.value))
                    }
                    className="w-full accent-[#9146ff]"
                  />
                </label>

                <label className="block space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#cbd5e1]">
                      Stream delay offset (saved per VOD)
                    </span>
                    <span className="font-mono text-[#ccb7ff] tnum">
                      {delayOffsetSec >= 0 ? "+" : ""}
                      {delayOffsetSec}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-120}
                    max={180}
                    step={1}
                    value={delayOffsetSec}
                    onChange={(e) =>
                      handleDelaySliderChange(Number(e.target.value))
                    }
                    className="w-full accent-[#9146ff]"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11px] text-[#6b758a]">Nudge:</span>
                {QUICK_NUDGES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => handleDelayNudge(n)}
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] transition tnum ${
                      delayOffsetSec === n
                        ? "border-[#9146ff]/60 bg-[#9146ff]/20 text-white"
                        : "border-white/[0.08] bg-[#131722] text-[#8f98ab] hover:border-white/[0.2] hover:text-white"
                    }`}
                  >
                    {n > 0 ? `+${n}s` : `${n}s`}
                  </button>
                ))}
              </div>
            </div>
          </div>
          )}
        </div>
      )}

      {/* Pipeline Diagnostics Table */}
      <div className="rounded-xl border border-white/[0.08] bg-[#131722]">
        <button
          type="button"
          onClick={() => setShowDiagnostics((v) => !v)}
          className="flex w-full items-center justify-between px-5 py-3 text-left transition hover:bg-white/[0.03]"
        >
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Users className="h-4 w-4 text-[#9146ff]" />
            Pipeline diagnostics (all 9 other players)
          </div>
          {showDiagnostics ? (
            <ChevronUp className="h-4 w-4 text-[#8f98ab]" />
          ) : (
            <ChevronDown className="h-4 w-4 text-[#8f98ab]" />
          )}
        </button>

        {showDiagnostics && (
          <div className="overflow-x-auto border-t border-white/[0.08]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#090b10] text-[11px] font-medium text-[#8f98ab]">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Player</th>
                  <th className="px-3 py-2.5 font-semibold">Team</th>
                  <th className="px-3 py-2.5 font-semibold">Method</th>
                  <th className="px-3 py-2.5 font-semibold">Candidates</th>
                  <th className="px-4 py-2.5 font-semibold">Outcome / Note</th>
                  <th className="px-4 py-2.5 font-semibold text-right">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]/70">
                {matchResult.diagnostics.map((d) => (
                  <tr
                    key={d.player.puuid}
                    className="transition hover:bg-[#191f2d]/40"
                  >
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-white">
                        {d.player.name}
                        <span className="text-[#6b758a]">#{d.player.tag}</span>
                      </div>
                      <div className="text-[11px] text-[#8f98ab]">
                        {d.player.agent} · {d.player.rank}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          d.relation === "enemy"
                            ? "bg-rose-500/15 text-rose-200"
                            : "bg-teal-500/15 text-teal-200"
                        }`}
                      >
                        {d.relation}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                          d.method === "unmatched"
                            ? "border-white/[0.08] bg-[#090b10] text-[#6b758a]"
                            : d.method === "opted_out"
                              ? "border-rose-500/35 bg-rose-500/15 text-rose-200"
                              : "border-[#9146ff]/40 bg-[#9146ff]/15 text-[#d7c8ff]"
                        }`}
                      >
                        {identityMethodLabel(d.method)}
                        {d.confidence > 0
                          ? ` (${Math.round(d.confidence * 100)}%)`
                          : ""}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-[#8f98ab]">
                      {d.candidateLogins.length > 0
                        ? d.candidateLogins.join(", ")
                        : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-[#b8c3d8]">{d.note}</td>
                    <td className="px-4 py-2.5 text-right">
                      {d.method === "unmatched" ? (
                        <button
                          type="button"
                          onClick={() => onQuickMapPlayer(d.player)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#9146ff]/40 bg-[#9146ff]/10 px-2.5 py-1 text-[11px] font-semibold text-[#ccb7ff] transition hover:bg-[#9146ff]/25"
                        >
                          <UserPlus className="h-3 w-3" />
                          Map Twitch
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#6b758a]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function MathCell({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border px-3 py-2 ${
        accent
          ? "border-[#9146ff]/50 bg-[#9146ff]/15"
          : "border-white/[0.08] bg-[#090b10]"
      }`}
    >
      <div className="text-[10px] font-medium uppercase tracking-wider text-[#8f98ab]">
        {label}
      </div>
      <div
        className={`mt-0.5 font-mono text-sm font-semibold tnum ${
          accent ? "text-[#e5dbff]" : "text-white"
        }`}
      >
        {value}
      </div>
    </div>
  );
}
