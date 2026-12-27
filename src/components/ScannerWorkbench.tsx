"use client";

import { useMemo, useState } from "react";
import {
  AlertCircle,
  Film,
  Loader2,
  Radio,
  Search,
  Sparkles,
  Timer,
  Trophy,
} from "lucide-react";
import { formatRelativeDate, matchStatusMeta } from "@/lib/formatters";
import type {
  EngineMode,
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
  onScan,
  onQuickMapPlayer,
}: ScannerWorkbenchProps) {
  const [riotId, setRiotId] = useState("");
  const [region, setRegion] = useState<Region>("na");
  const [mode, setMode] = useState<EngineMode>("auto");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("competitive");
  const [matchLimit, setMatchLimit] = useState<number>(25);
  const [filter, setFilter] = useState<MatchFilter>("all");
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);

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

  return (
    <div className="space-y-6">
      {/* Search Header Card */}
      <div className="rounded-2xl border border-[#22304a] bg-gradient-to-br from-[#161e36] via-[#121c30] to-[#11192c] p-5 shadow-[0_18px_40px_rgba(0,0,0,0.28)]">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-wide text-white sm:text-3xl">
              Valorant × Twitch Matching Engine
            </h1>
            <p className="mt-0.5 text-sm text-[#8c98af]">
              Enter any Riot ID to scan recent matches, resolve streamers via
              registry + heuristics, overlap Twitch VODs, and compute exact kill
              timestamps.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-[#6d7c98]">Quick try:</span>
            <button
              type="button"
              onClick={() => applyPreset("DemoPlayer#NA1", "na")}
              className="rounded-full border border-[#2f4264] bg-[#0b1322] px-2.5 py-1 font-medium text-[#d4c4ff] transition hover:border-[#8c5bf5]/60 hover:bg-[#17233a]"
            >
              DemoPlayer#NA1
            </button>
            <button
              type="button"
              onClick={() => applyPreset("CloveMain#EUW", "eu")}
              className="rounded-full border border-[#2f4264] bg-[#0b1322] px-2.5 py-1 font-medium text-[#d4c4ff] transition hover:border-[#8c5bf5]/60 hover:bg-[#17233a]"
            >
              CloveMain#EUW
            </button>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="grid gap-3 md:grid-cols-12 md:items-center"
        >
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#6d7c98]" />
            <input
              type="text"
              value={riotId}
              onChange={(e) => setRiotId(e.target.value)}
              placeholder="Name#TAG (e.g. TenZ#0505 or DemoPlayer#NA1)"
              aria-label="Riot ID"
              className="h-11 w-full rounded-xl border border-[#22304a] bg-[#0b1322] pr-3 pl-10 text-sm text-white placeholder-[#6d7c98] transition focus:border-[#8c5bf5] focus:outline-none"
            />
          </div>

          <div className="md:col-span-2">
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value as Region)}
              aria-label="Region"
              className="h-11 w-full rounded-xl border border-[#22304a] bg-[#0b1322] px-3 text-sm font-medium text-white focus:border-[#8c5bf5] focus:outline-none"
            >
              {REGIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  Region: {r.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex h-11 rounded-xl border border-[#22304a] bg-[#0b1322] p-1 md:col-span-3">
            {(["auto", "demo", "live"] as EngineMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`flex-1 rounded-lg text-xs font-semibold capitalize transition ${
                  mode === m
                    ? "bg-[#8c5bf5] text-white"
                    : "text-[#8c98af] hover:text-white"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={scanning}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-[#986bf8] to-[#7645d6] px-4 text-sm font-semibold text-white shadow-[0_6px_22px_rgba(118,69,214,0.38)] transition hover:from-[#a47bfa] hover:to-[#8453e6] active:scale-[0.98] disabled:opacity-60"
            >
              {scanning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Scanning…
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  Scan Matches
                </>
              )}
            </button>
          </div>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-[#8c98af]">
          <div className="flex items-center gap-2">
            <span>Queue:</span>
            <select
              value={queueFilter}
              onChange={(e) => setQueueFilter(e.target.value as QueueFilter)}
              aria-label="Queue filter"
              className="h-8 rounded-lg border border-[#22304a] bg-[#0b1322] px-2.5 text-xs font-medium text-white focus:border-[#8c5bf5] focus:outline-none"
            >
              <option value="competitive">Competitive</option>
              <option value="all">All Modes</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <span>History Depth:</span>
            <select
              value={matchLimit}
              onChange={(e) => setMatchLimit(Number(e.target.value))}
              aria-label="Match history depth"
              className="h-8 rounded-lg border border-[#22304a] bg-[#0b1322] px-2.5 text-xs font-medium text-white focus:border-[#8c5bf5] focus:outline-none"
            >
              <option value={10}>Last 10 matches (fastest)</option>
              <option value={25}>Last 25 matches (cached)</option>
              <option value={50}>Last 50 matches (deep)</option>
            </select>
          </div>
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {scanResult?.fallbackReason && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#8c5bf5]/35 bg-[#8c5bf5]/10 px-3.5 py-2 text-xs text-[#d4c4ff]">
            <Radio className="h-3.5 w-3.5 shrink-0 text-[#8c5bf5]" />
            <span>{scanResult.fallbackReason}</span>
          </div>
        )}
      </div>

      {/* Empty Prompt State */}
      {!scanResult && !scanning && (
        <div className="rounded-2xl border border-[#22304a] bg-[#121c30] p-8 text-center">
          {liveReady ? (
            <div className="mx-auto max-w-lg space-y-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-200">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                Live APIs Connected
              </div>
              <p className="text-sm text-[#cbd5e1]">
                Live APIs Connected — Enter your Riot ID above and click{" "}
                <strong className="text-white">Scan Matches</strong> to check
                your real Valorant match history against Twitch archive VODs.
              </p>
              <button
                type="button"
                onClick={() => applyPreset("DemoPlayer#NA1", "na")}
                className="inline-flex items-center gap-2 rounded-xl border border-[#2f4264] bg-[#0b1322] px-4 py-2 text-xs font-semibold text-[#d4c4ff] transition hover:border-[#8c5bf5]/60 hover:bg-[#17233a]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#8c5bf5]" />
                Run Demo Scan
              </button>
            </div>
          ) : (
            <p className="text-sm text-[#8c98af]">
              Enter any Riot ID above or click{" "}
              <button
                type="button"
                onClick={() => applyPreset("DemoPlayer#NA1", "na")}
                className="font-semibold text-[#ccb7ff] underline-offset-2 hover:underline"
              >
                DemoPlayer#NA1
              </button>{" "}
              to run a sample scan.
            </p>
          )}
        </div>
      )}

      {/* Results Area */}
      {scanResult && (
        <>
          {/* Summary KPI Row */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard
              icon={<Trophy className="h-4 w-4 text-[#8c5bf5]" />}
              label="Matches Scanned"
              value={String(scanResult.summary.matchesScanned)}
              sub={`${scanResult.account.name}#${scanResult.account.tag}`}
            />
            <StatCard
              icon={<Radio className="h-4 w-4 text-emerald-400" />}
              label="Streamers Detected"
              value={String(scanResult.summary.totalStreamersFound)}
              sub={`Across ${scanResult.summary.matchesWithStreamers} match(es)`}
            />
            <StatCard
              icon={<Film className="h-4 w-4 text-amber-300" />}
              label="Clips Matched"
              value={String(scanResult.summary.totalClipsFound)}
              sub={`In ${scanResult.summary.matchesWithClips} match(es)`}
            />
            <StatCard
              icon={<Timer className="h-4 w-4 text-sky-300" />}
              label="Scan Latency"
              value={`${scanResult.durationMs}ms`}
              sub={`Mode: ${scanResult.effectiveMode.toUpperCase()}`}
            />
          </div>

          {/* Two-Column Match Browser + Detail Panel */}
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Left: Match List */}
            <aside className="space-y-3 lg:col-span-4">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "all", label: "All matches" },
                    { id: "with_streamer", label: "With a streamer" },
                    { id: "enemy", label: "Enemy" },
                    { id: "teammate", label: "Your team" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                      filter === f.id
                        ? "border-[#8c5bf5]/60 bg-[#8c5bf5]/20 text-white"
                        : "border-[#22304a] bg-[#121c30] text-[#8c98af] hover:text-white"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="space-y-2.5">
                {filteredMatches.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#22304a] bg-[#121c30] p-4 text-center text-xs text-[#8c98af]">
                    No matches match this filter.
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
                        className={`w-full rounded-2xl border p-4 text-left transition ${
                          selected
                            ? "border-[#8c5bf5]/70 bg-[#17233a] shadow-[0_0_0_1px_rgba(140,91,245,0.28)]"
                            : "border-[#22304a] bg-[#121c30] hover:border-[#2f4264] hover:bg-[#17233a]/70"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-white">
                              {m.match.map}
                              <span className="ml-1.5 font-normal text-[#8c98af]">
                                · {formatRelativeDate(m.match.startedAtIso)}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center gap-2 text-xs">
                              <span
                                className={`font-semibold ${
                                  m.won ? "text-emerald-300" : "text-rose-300"
                                }`}
                              >
                                {m.scoreSummary}
                              </span>
                              <span className="text-[#6d7c98]">•</span>
                              <span className="text-[#b8c3d8]">
                                {m.searchedPlayerAgent}
                              </span>
                              <span className="text-[#6d7c98]">•</span>
                              <span className="tnum text-[#8c98af]">
                                {m.searchedPlayerStats.kills}/
                                {m.searchedPlayerStats.deaths}/
                                {m.searchedPlayerStats.assists}
                              </span>
                            </div>
                          </div>

                          {m.clips.length > 0 && (
                            <span className="rounded-md bg-[#8c5bf5]/25 px-2 py-0.5 text-[11px] font-bold text-[#e2d6ff] tnum">
                              {m.clips.length} clip
                              {m.clips.length === 1 ? "" : "s"}
                            </span>
                          )}
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.className}`}
                          >
                            {meta.label}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right: Selected Match Details */}
            <section className="lg:col-span-8">
              {activeMatch ? (
                <MatchDetailPanel
                  key={`${scanResult.scanId}-${activeMatch.match.matchId}`}
                  matchResult={activeMatch}
                  effectiveMode={scanResult.effectiveMode}
                  leadInSec={scanResult.leadInSec}
                  onQuickMapPlayer={onQuickMapPlayer}
                />
              ) : (
                <div className="rounded-2xl border border-dashed border-[#22304a] bg-[#121c30] p-10 text-center text-sm text-[#8c98af]">
                  Select a match on the left to inspect streamer detection and
                  VOD timestamps.
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-2xl border border-[#22304a] bg-[#121c30] px-4 py-3.5">
      <div className="flex items-center gap-2 text-xs text-[#8c98af]">
        {icon}
        {label}
      </div>
      <div className="mt-1.5 font-display text-3xl font-bold leading-none text-white tnum">
        {value}
      </div>
      <div className="mt-1 truncate text-[11px] text-[#6d7c98]">{sub}</div>
    </div>
  );
}
