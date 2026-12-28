"use client";

import { useMemo, useState } from "react";
import {
  AlertCircle,
  Loader2,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import { formatRelativeDate, matchStatusMeta } from "@/lib/formatters";
import type {
  EngineMode,
  IndexerDaemonStatus,
  QueueFilter,
  Region,
  ScanResult,
  ValorantPlayer,
} from "@/lib/types";
import { MatchDetailPanel } from "./MatchDetailPanel";

type MatchFilter = "all" | "with_streamer" | "enemy" | "teammate";

interface ScannerWorkbenchProps {
  scanResult: ScanResult | null;
  scanning: boolean;
  error: string | null;
  liveReady: boolean;
  twitchReady: boolean;
  daemon: IndexerDaemonStatus | null;
  daemonBusy: boolean;
  autoScanEnabled: boolean;
  initialPrefs?: {
    riotId?: string;
    region?: Region;
    queueFilter?: QueueFilter;
    matchLimit?: number;
  } | null;
  onToggleAutoScan: () => void;
  onToggleDaemon: (action: "start" | "stop") => void;
  onOpenIndexer: () => void;
  onScan: (params: {
    riotId: string;
    region: Region;
    mode: EngineMode;
    queueFilter?: QueueFilter;
    matchLimit?: number;
  }) => void;
  onQuickMapPlayer: (player: ValorantPlayer) => void;
}

const REGIONS: Array<{ value: Region; label: string }> = [
  { value: "na", label: "NA" },
  { value: "eu", label: "EU" },
  { value: "ap", label: "AP" },
  { value: "kr", label: "KR" },
  { value: "latam", label: "LATAM" },
  { value: "br", label: "BR" },
];

export function ScannerWorkbench({
  scanResult,
  scanning,
  error,
  liveReady,
  twitchReady,
  daemon,
  daemonBusy,
  autoScanEnabled,
  initialPrefs,
  onToggleAutoScan,
  onToggleDaemon,
  onOpenIndexer,
  onScan,
  onQuickMapPlayer,
}: ScannerWorkbenchProps) {
  const [riotId, setRiotId] = useState(initialPrefs?.riotId ?? "");
  const [region, setRegion] = useState<Region>(initialPrefs?.region ?? "na");
  const [mode, setMode] = useState<EngineMode>("auto");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>(
    initialPrefs?.queueFilter ?? "competitive"
  );
  const [matchLimit, setMatchLimit] = useState<number>(
    initialPrefs?.matchLimit ?? 25
  );
  const [showOptions, setShowOptions] = useState(false);
  const [filter, setFilter] = useState<MatchFilter>("all");
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);

  const running = Boolean(daemon?.running);

  const filteredMatches = useMemo(() => {
    const matches = scanResult?.matches ?? [];
    switch (filter) {
      case "with_streamer":
        return matches.filter((m) => m.status !== "no_streamer");
      case "enemy":
        return matches.filter(
          (m) => m.status === "enemy_streamer" || m.status === "both_teams"
        );
      case "teammate":
        return matches.filter(
          (m) => m.status === "teammate_streamer" || m.status === "both_teams"
        );
      case "all":
      default:
        return matches;
    }
  }, [scanResult, filter]);

  const activeMatch = useMemo(() => {
    if (!filteredMatches.length) return null;
    return (
      filteredMatches.find((m) => m.match.matchId === selectedMatchId) ??
      filteredMatches[0]
    );
  }, [filteredMatches, selectedMatchId]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onScan({ riotId, region, mode, queueFilter, matchLimit });
  };

  const applyPreset = (id: string, r: Region) => {
    setRiotId(id);
    setRegion(r);
    setMode("demo");
    onScan({ riotId: id, region: r, mode: "demo", queueFilter, matchLimit });
  };

  const indexerPhaseText = !running
    ? "Off"
    : daemon?.phase === "sweeping"
      ? "Sweeping all EN streams"
      : daemon?.phase === "repolling"
        ? `Repolling ${daemon.pendingPartialCount} partial`
        : "Watching";

  return (
    <div className="space-y-4">
      {/* Compact Command Bar */}
      <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-3.5">
        <form
          onSubmit={handleSubmit}
          className="grid gap-2.5 md:grid-cols-12 md:items-center"
        >
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#6b758a]" />
            <input
              type="text"
              value={riotId}
              onChange={(e) => setRiotId(e.target.value)}
              placeholder="Riot ID (e.g. Name#TAG)"
              aria-label="Riot ID"
              className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090b10] pr-3 pl-9 text-sm text-[#f1f3f8] placeholder-[#6b758a] transition focus:border-[#9146ff] focus:outline-none"
            />
          </div>

          <div className="md:col-span-2">
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value as Region)}
              aria-label="Region"
              className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090b10] px-3 text-sm font-medium text-[#f1f3f8] focus:border-[#9146ff] focus:outline-none"
            >
              {REGIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              value={queueFilter}
              onChange={(e) => setQueueFilter(e.target.value as QueueFilter)}
              aria-label="Queue filter"
              className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090b10] px-3 text-sm text-[#f1f3f8] focus:border-[#9146ff] focus:outline-none"
            >
              <option value="competitive">Competitive</option>
              <option value="all">All modes</option>
            </select>
          </div>

          <div className="flex gap-2 md:col-span-3">
            <button
              type="submit"
              disabled={scanning || !riotId.trim()}
              className="flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-[#9146ff] px-4 text-sm font-semibold text-white transition hover:bg-[#a15fff] active:scale-[0.98] disabled:opacity-50"
            >
              {scanning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Scanning
                </>
              ) : (
                "Scan matches"
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowOptions((v) => !v)}
              aria-label="Scan options"
              aria-expanded={showOptions}
              className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border transition ${
                showOptions
                  ? "border-[#9146ff]/60 bg-[#9146ff]/15 text-white"
                  : "border-white/[0.08] bg-[#090b10] text-[#8f98ab] hover:border-white/[0.18] hover:text-white"
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          </div>
        </form>

        {/* Session strip: unified background indexer + auto-scan controls */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 border-t border-white/[0.06] pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {twitchReady && (
              <button
                type="button"
                disabled={daemonBusy}
                onClick={() => onToggleDaemon(running ? "stop" : "start")}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition disabled:opacity-60 ${
                  running
                    ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20"
                    : "border-white/[0.08] bg-[#090b10] text-[#e2e8f0] hover:border-white/[0.2]"
                }`}
              >
                {daemonBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : running ? (
                  <Square className="h-3 w-3 fill-current" />
                ) : (
                  <Play className="h-3 w-3 fill-current text-[#9146ff]" />
                )}
                {running ? "Stop indexer" : "Start live indexer"}
              </button>
            )}

            <button
              type="button"
              onClick={onOpenIndexer}
              className="inline-flex items-center gap-1.5 text-[#8f98ab] transition hover:text-white"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  running ? "bg-emerald-400" : "bg-white/20"
                }`}
              />
              <span>{indexerPhaseText}</span>
              {running && (
                <span className="tnum text-[#cbd5e1]">
                  ({daemon?.totalFull5v5Captured ?? 0} 5v5 saved)
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onToggleAutoScan}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition ${
                autoScanEnabled
                  ? "border-[#9146ff]/50 bg-[#9146ff]/15 text-[#e4d4ff]"
                  : "border-white/[0.08] bg-[#090b10] text-[#8f98ab] hover:text-white"
              }`}
              title="Re-scan your Riot ID every 3 minutes to pick up newly finished matches"
            >
              <RefreshCw
                className={`h-3 w-3 ${autoScanEnabled ? "text-[#b688ff]" : ""}`}
              />
              Auto-scan {autoScanEnabled ? "on (3m)" : "off"}
            </button>

            {!liveReady && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyPreset("DemoPlayer#NA1", "na")}
                  className="rounded-md border border-white/[0.08] bg-[#090b10] px-2 py-1 text-[#cbd5e1] transition hover:border-white/[0.2] hover:text-white"
                >
                  DemoPlayer#NA1
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset("CloveMain#EUW", "eu")}
                  className="rounded-md border border-white/[0.08] bg-[#090b10] px-2 py-1 text-[#cbd5e1] transition hover:border-white/[0.2] hover:text-white"
                >
                  CloveMain#EUW
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Collapsible secondary scan options */}
        {showOptions && (
          <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-white/[0.06] pt-3 text-xs text-[#8f98ab]">
            <label className="flex items-center gap-2">
              <span>History depth</span>
              <select
                value={matchLimit}
                onChange={(e) => setMatchLimit(Number(e.target.value))}
                className="h-8 rounded-md border border-white/[0.08] bg-[#090b10] px-2.5 text-xs text-[#f1f3f8] focus:border-[#9146ff] focus:outline-none"
              >
                <option value={10}>Last 10 matches</option>
                <option value={25}>Last 25 matches</option>
                <option value={50}>Last 50 matches</option>
              </select>
            </label>

            <div className="flex items-center gap-2">
              <span>Source</span>
              <div className="inline-flex rounded-md border border-white/[0.08] bg-[#090b10] p-0.5">
                {(["auto", "demo", "live"] as EngineMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`rounded px-2.5 py-1 text-xs font-medium capitalize transition ${
                      mode === m
                        ? "bg-white/[0.12] text-white"
                        : "text-[#8f98ab] hover:text-white"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            {liveReady && (
              <button
                type="button"
                onClick={() => applyPreset("DemoPlayer#NA1", "na")}
                className="text-[#c8a6ff] underline-offset-2 hover:underline"
              >
                Load demo data
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#ff4655]/35 bg-[#ff4655]/10 px-3 py-2 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#ff4655]" />
            <span>{error}</span>
          </div>
        )}

        {scanResult?.fallbackReason && (
          <div className="mt-3 rounded-lg border border-[#9146ff]/30 bg-[#9146ff]/10 px-3 py-2 text-xs text-[#e0ceff]">
            {scanResult.fallbackReason}
          </div>
        )}
      </div>

      {/* Empty State */}
      {!scanResult && !scanning && (
        <div className="rounded-xl border border-white/[0.08] bg-[#131722] px-6 py-12 text-center">
          <p className="text-sm text-[#cbd5e1]">
            {liveReady
              ? "Enter your Riot ID above and scan matches to find Twitch streamers from your lobbies."
              : "Enter a Riot ID above or load DemoPlayer#NA1 to explore matching and VOD timestamps."}
          </p>
          <p className="mt-1.5 text-xs text-[#8f98ab]">
            Start the live indexer before playing so VTC records every full 5v5
            English Valorant stream in the background.
          </p>
        </div>
      )}

      {/* Results Area */}
      {scanResult && (
        <>
          {/* Compact single-row telemetry bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#131722] px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
              <span className="font-semibold text-white">
                {scanResult.account.name}
                <span className="text-[#6b758a]">
                  #{scanResult.account.tag}
                </span>
              </span>
              <span className="text-[#8f98ab]">
                <strong className="tnum text-[#f1f3f8]">
                  {scanResult.summary.matchesScanned}
                </strong>{" "}
                matches scanned
              </span>
              <span className="text-[#8f98ab]">
                <strong className="tnum text-emerald-300">
                  {scanResult.summary.totalStreamersFound}
                </strong>{" "}
                streamers found
              </span>
              <span className="text-[#8f98ab]">
                <strong className="tnum text-[#d5b8ff]">
                  {scanResult.summary.totalClipsFound}
                </strong>{" "}
                clips matched
              </span>
            </div>
            <div className="font-mono text-[11px] text-[#6b758a] tnum">
              {scanResult.durationMs}ms {scanResult.effectiveMode}
            </div>
          </div>

          {/* Two-Column Review Desk */}
          <div className="grid gap-4 lg:grid-cols-12">
            {/* Match Rail */}
            <aside className="space-y-2.5 lg:col-span-4 xl:col-span-3">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "with_streamer", label: "Streamers" },
                    { id: "enemy", label: "Enemy" },
                    { id: "teammate", label: "Ally" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      filter === f.id
                        ? "bg-white/[0.12] text-white"
                        : "text-[#8f98ab] hover:bg-white/[0.05] hover:text-white"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5">
                {filteredMatches.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#131722] p-4 text-center text-xs text-[#8f98ab]">
                    No matches fit this filter.
                  </div>
                ) : (
                  filteredMatches.map((m) => {
                    const selected =
                      activeMatch?.match.matchId === m.match.matchId;
                    const meta = matchStatusMeta(m.status);
                    return (
                      <button
                        key={m.match.matchId}
                        type="button"
                        onClick={() => setSelectedMatchId(m.match.matchId)}
                        className={`relative w-full overflow-hidden rounded-xl border py-3 pr-3.5 pl-4 text-left transition ${
                          selected
                            ? "border-[#9146ff]/60 bg-[#191f2d]"
                            : "border-white/[0.06] bg-[#131722] hover:border-white/[0.14] hover:bg-[#191f2d]/70"
                        }`}
                      >
                        <span
                          className={`absolute inset-y-0 left-0 w-1 ${
                            m.won ? "bg-emerald-500" : "bg-[#ff4655]"
                          }`}
                        />
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate font-display text-lg font-bold leading-tight tracking-wide text-white">
                              {m.match.map.toUpperCase()}
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-xs">
                              <span
                                className={`font-semibold tnum ${
                                  m.won ? "text-emerald-300" : "text-rose-300"
                                }`}
                              >
                                {m.scoreSummary}
                              </span>
                              <span className="text-[#cbd5e1]">
                                {m.searchedPlayerAgent}
                              </span>
                              <span className="tnum text-[#8f98ab]">
                                {m.searchedPlayerStats.kills}/
                                {m.searchedPlayerStats.deaths}/
                                {m.searchedPlayerStats.assists}
                              </span>
                            </div>
                          </div>
                          {m.clips.length > 0 && (
                            <span className="shrink-0 rounded-md bg-[#9146ff]/20 px-2 py-0.5 text-[11px] font-semibold text-[#e2ccff] tnum">
                              {m.clips.length}
                            </span>
                          )}
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                          <span
                            className={`rounded-md border px-1.5 py-0.5 font-medium ${meta.className}`}
                          >
                            {meta.label}
                          </span>
                          <span className="text-[#6b758a]">
                            {formatRelativeDate(m.match.startedAtIso)}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Detail & VOD Stage */}
            <section className="lg:col-span-8 xl:col-span-9">
              {activeMatch ? (
                <MatchDetailPanel
                  key={`${scanResult.scanId}-${activeMatch.match.matchId}`}
                  matchResult={activeMatch}
                  effectiveMode={scanResult.effectiveMode}
                  leadInSec={scanResult.leadInSec}
                  onQuickMapPlayer={onQuickMapPlayer}
                />
              ) : (
                <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#131722] p-10 text-center text-sm text-[#8f98ab]">
                  Select a match to review detected streamers and VOD clips.
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
