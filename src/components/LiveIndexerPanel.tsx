"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Filter,
  Loader2,
  Play,
  RefreshCw,
  ScanEye,
  Search,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { formatRelativeDate } from "@/lib/formatters";
import {
  ALLY_SCORE_BOX,
  ENEMY_SCORE_BOX,
  HUD_HEIGHT,
  HUD_TOP_STRIP_VIEWBOX,
  HUD_WIDTH,
  LEFT_AGENT_SLOTS,
  RIGHT_AGENT_SLOTS,
  TIMER_BOX,
} from "@/lib/vision/hud-layout";
import type {
  HudParseResult,
  IndexerDaemonStatus,
  IndexerStatusResponse,
  StreamHudSnapshot,
} from "@/lib/types";

interface LiveIndexerPanelProps {
  daemon: IndexerDaemonStatus | null;
  daemonBusy: boolean;
  twitchReady: boolean;
  onToggleDaemon: (
    action: "start" | "stop",
    opts?: {
      language?: string;
      maxStreams?: number;
      intervalSec?: number;
      repollSec?: number;
    }
  ) => void;
}

interface InspectedStreamResponse {
  stream: {
    id: string;
    userLogin: string;
    userName: string;
    title: string;
    viewerCount: number;
    language: string;
  };
  thumbnailDataUrl: string;
  parseResult: HudParseResult;
}

const LANGUAGES = [
  { value: "en", label: "English" },
  { value: "all", label: "All languages" },
  { value: "de", label: "German" },
  { value: "fr", label: "French" },
  { value: "es", label: "Spanish" },
  { value: "pt", label: "Portuguese" },
  { value: "ko", label: "Korean" },
  { value: "ja", label: "Japanese" },
];

const MAX_OPTIONS = [
  { value: 0, label: "All live streams" },
  { value: 500, label: "Top 500 streams" },
  { value: 1000, label: "Top 1,000 streams" },
  { value: 2500, label: "Top 2,500 streams" },
];

export function LiveIndexerPanel({
  daemon,
  daemonBusy,
  twitchReady,
  onToggleDaemon,
}: LiveIndexerPanelProps) {
  const [status, setStatus] = useState<IndexerStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [language, setLanguage] = useState("en");
  const [maxStreams, setMaxStreams] = useState(0); // 0 = all live
  const [sweeping, setSweeping] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showCli, setShowCli] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);

  const [inspectInput, setInspectInput] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [hudZoomMode, setHudZoomMode] = useState<"top_bar" | "full">("top_bar");
  const [inspected, setInspected] = useState<InspectedStreamResponse | null>(
    null
  );

  // Agent & time-window filter state for indexed 5v5 snapshots
  const [filterTab, setFilterTab] = useState<"any_side" | "split_teams">(
    "any_side"
  );
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [agentMatchMode, setAgentMatchMode] = useState<"all" | "any">("all");
  const [teamAAgents, setTeamAAgents] = useState<string[]>([]);
  const [teamBAgents, setTeamBAgents] = useState<string[]>([]);
  const [activeTeamTarget, setActiveTeamTarget] = useState<"A" | "B">("A");
  const [windowMin, setWindowMin] = useState<number>(0);
  const [agentQuery, setAgentQuery] = useState("");
  const [showAgentPicker, setShowAgentPicker] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [dedupeByStreamer, setDedupeByStreamer] = useState(true);
  const [streamQuery, setStreamQuery] = useState("");
  const [debouncedStreamQuery, setDebouncedStreamQuery] = useState("");

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedStreamQuery(streamQuery.trim());
    }, 200);
    return () => window.clearTimeout(t);
  }, [streamQuery]);

  const hasActiveFilter =
    Boolean(debouncedStreamQuery) ||
    (filterTab === "any_side"
      ? selectedAgents.length > 0 || windowMin > 0
      : teamAAgents.length > 0 || teamBAgents.length > 0 || windowMin > 0);

  const loadStatus = useCallback(async () => {
    const qs = new URLSearchParams();
    if (debouncedStreamQuery) {
      qs.set("q", debouncedStreamQuery);
    }
    if (filterTab === "any_side" && selectedAgents.length > 0) {
      qs.set("agents", selectedAgents.join(","));
      qs.set("mode", agentMatchMode);
    } else if (
      filterTab === "split_teams" &&
      (teamAAgents.length > 0 || teamBAgents.length > 0)
    ) {
      if (teamAAgents.length > 0) qs.set("teamA", teamAAgents.join(","));
      if (teamBAgents.length > 0) qs.set("teamB", teamBAgents.join(","));
    }
    if (windowMin > 0) qs.set("windowMin", String(windowMin));
    qs.set("page", String(page));
    qs.set("pageSize", String(pageSize));
    qs.set("dedupe", dedupeByStreamer ? "1" : "0");

    const url = `/api/indexer/status?${qs.toString()}`;

    try {
      const res = await fetch(url);
      if (res.ok) {
        setStatus((await res.json()) as IndexerStatusResponse);
      }
    } finally {
      setLoading(false);
    }
  }, [
    debouncedStreamQuery,
    filterTab,
    selectedAgents,
    agentMatchMode,
    teamAAgents,
    teamBAgents,
    windowMin,
    page,
    pageSize,
    dedupeByStreamer,
  ]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const availableAgents = status?.availableAgents ?? [];
  const filteredAgentOptions = agentQuery.trim()
    ? availableAgents.filter((a) =>
        a.toLowerCase().includes(agentQuery.trim().toLowerCase())
      )
    : availableAgents;

  const normKey = (name: string) =>
    name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

  const highlightedKeys = new Set(
    (filterTab === "any_side"
      ? selectedAgents
      : [...teamAAgents, ...teamBAgents]
    ).map(normKey)
  );

  const toggleAgentChip = (agent: string) => {
    setPage(1);
    if (filterTab === "any_side") {
      setSelectedAgents((prev) =>
        prev.includes(agent) ? prev.filter((x) => x !== agent) : [...prev, agent]
      );
      return;
    }
    if (activeTeamTarget === "A") {
      setTeamAAgents((prev) =>
        prev.includes(agent)
          ? prev.filter((x) => x !== agent)
          : prev.length < 5
            ? [...prev, agent]
            : prev
      );
    } else {
      setTeamBAgents((prev) =>
        prev.includes(agent)
          ? prev.filter((x) => x !== agent)
          : prev.length < 5
            ? [...prev, agent]
            : prev
      );
    }
  };

  const clearFilters = () => {
    setSelectedAgents([]);
    setTeamAAgents([]);
    setTeamBAgents([]);
    setWindowMin(0);
    setAgentQuery("");
    setStreamQuery("");
    setDebouncedStreamQuery("");
    setPage(1);
  };

  const totalCount = status?.snapshotsTotalCount ?? status?.recentSnapshots.length ?? 0;
  const currentPage = status?.snapshotsPage ?? page;
  const totalPages = status?.snapshotsTotalPages ?? 1;
  const effectivePageSize = status?.snapshotsPageSize ?? pageSize;
  const rangeStart = totalCount === 0 ? 0 : (currentPage - 1) * effectivePageSize + 1;
  const rangeEnd = Math.min(totalCount, currentPage * effectivePageSize);

  const pageNumbers: Array<number | "ellipsis"> = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pageNumbers.push(i);
  } else {
    pageNumbers.push(1);
    if (currentPage > 3) pageNumbers.push("ellipsis");
    const lo = Math.max(2, currentPage - 1);
    const hi = Math.min(totalPages - 1, currentPage + 1);
    for (let i = lo; i <= hi; i++) pageNumbers.push(i);
    if (currentPage < totalPages - 2) pageNumbers.push("ellipsis");
    pageNumbers.push(totalPages);
  }

  const activeDaemon = daemon ?? status?.daemon ?? null;
  const running = Boolean(activeDaemon?.running);

  // Refresh snapshot table when the background daemon finishes a sweep or captures more frames
  const daemonCaptureCount = activeDaemon?.totalFull5v5Captured ?? 0;
  useEffect(() => {
    if (!running || daemonCaptureCount === 0) return;
    void loadStatus();
  }, [running, daemonCaptureCount, loadStatus]);

  const cliCmd = `npm run indexer -- --language=${language} --max=${maxStreams === 0 ? "all" : maxStreams} --interval=180 --repoll=30`;

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCmd);
      setCopiedCli(true);
      setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleRunSweep = async () => {
    setSweeping(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/indexer/sweep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language, maxStreams }),
      });
      const data = (await res.json()) as {
        error?: string;
        partialInGameSkipped?: number;
        unchanged304?: number;
        sweep?: {
          streamsFetched: number;
          thumbnailsAnalyzed: number;
          inGameDetected: number;
          durationMs: number;
        };
      };
      if (!res.ok) {
        setError(data.error ?? "Sweep failed.");
        return;
      }
      if (data.sweep) {
        const skipped = data.partialInGameSkipped ?? 0;
        const cached = data.unchanged304 ?? 0;
        setNotice(
          `Swept ${data.sweep.streamsFetched} streams in ${(data.sweep.durationMs / 1000).toFixed(1)}s: saved ${data.sweep.inGameDetected} full 5v5 snapshots, skipped ${skipped} partial, reused ${cached} unchanged (304).`
        );
      }
      await loadStatus();
    } catch {
      setError("Network error while running sweep.");
    } finally {
      setSweeping(false);
    }
  };

  const handleBackfillVods = async () => {
    setBackfilling(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/indexer/backfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language, maxVods: 150 }),
      });
      const data = (await res.json()) as {
        error?: string;
        partialInGameSkipped?: number;
        sweep?: {
          streamsFetched: number;
          thumbnailsAnalyzed: number;
          inGameDetected: number;
          durationMs: number;
        };
      };
      if (!res.ok) {
        setError(data.error ?? "VOD backfill failed.");
        return;
      }
      if (data.sweep) {
        const skipped = data.partialInGameSkipped ?? 0;
        setNotice(
          `Backfilled ${data.sweep.streamsFetched} VODs in ${(data.sweep.durationMs / 1000).toFixed(1)}s: saved ${data.sweep.inGameDetected} full 5v5 VODs, skipped ${skipped} partial.`
        );
      }
      await loadStatus();
    } catch {
      setError("Network error during VOD backfill.");
    } finally {
      setBackfilling(false);
    }
  };

  const handleInspect = async (loginOverride?: string) => {
    const target = (loginOverride ?? inspectInput).trim().toLowerCase();
    if (!target) return;
    if (loginOverride) setInspectInput(target);
    setInspecting(true);
    setError(null);
    try {
      const res = await fetch("/api/indexer/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ twitchLogin: target }),
      });
      const data = (await res.json()) as InspectedStreamResponse & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Inspect failed.");
        return;
      }
      setInspected(data);
    } catch {
      setError("Network error while inspecting stream.");
    } finally {
      setInspecting(false);
    }
  };

  const lastSweep = status?.recentSweeps[0];

  const phaseText = !running
    ? "Stopped"
    : activeDaemon?.phase === "sweeping"
      ? "Sweeping live streams"
      : activeDaemon?.phase === "repolling"
        ? "Repolling partial streams"
        : "Waiting for next cycle";

  return (
    <div className="space-y-5">
      {/* Header + Background Daemon Control Deck */}
      <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 font-display text-3xl font-bold tracking-wide text-white">
              <ScanEye className="h-6 w-6 text-[#9146ff]" />
              Live HUD indexer
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-[#8f98ab]">
              Scans Twitch Valorant 1280×720 previews in the background and
              stores full 5v5 all-alive snapshots in SQLite. Partial mid-round
              bars are repolled every 30s via ETag until all 10 agents are alive.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              title={
                status?.yoloScoreModel?.available
                  ? `Using YOLOv8n ONNX score model (${status.yoloScoreModel.modelPath})`
                  : "Drop score-yolov8n.onnx in data/models/ to enable YOLOv8n score OCR"
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                status?.yoloScoreModel?.available
                  ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200"
                  : "border-white/[0.08] bg-[#090b10] text-[#8f98ab]"
              }`}
            >
              Score OCR:{" "}
              {status?.yoloScoreModel?.available ? "YOLOv8n ONNX" : "Classical"}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                running
                  ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200"
                  : "border-white/[0.08] bg-[#090b10] text-[#8f98ab]"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  running ? "bg-emerald-400" : "bg-white/25"
                }`}
              />
              {phaseText}
            </span>
            <button
              type="button"
              onClick={() => void loadStatus()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#090b10] px-3 py-1.5 text-xs font-medium text-[#cbd5e1] transition hover:border-white/[0.18]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-2.5 md:grid-cols-12 md:items-center">
          <div className="md:col-span-3">
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              aria-label="Stream language"
              className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090b10] px-3 text-sm text-[#f1f3f8] focus:border-[#9146ff] focus:outline-none"
            >
              {LANGUAGES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <select
              value={maxStreams}
              onChange={(e) => setMaxStreams(Number(e.target.value))}
              aria-label="Stream limit per sweep"
              className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090b10] px-3 text-sm text-[#f1f3f8] focus:border-[#9146ff] focus:outline-none"
            >
              {MAX_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <button
              type="button"
              disabled={!twitchReady || daemonBusy}
              onClick={() =>
                onToggleDaemon(running ? "stop" : "start", {
                  language,
                  maxStreams,
                  intervalSec: 180,
                  repollSec: 30,
                })
              }
              className={`flex h-10 w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold text-white transition disabled:opacity-50 ${
                running
                  ? "bg-[#ff4655]/85 hover:bg-[#ff4655]"
                  : "bg-[#9146ff] hover:bg-[#a15fff]"
              }`}
            >
              {daemonBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Updating
                </>
              ) : running ? (
                <>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Stop background indexer
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  Start background indexer
                </>
              )}
            </button>
          </div>

          <div className="flex gap-2 md:col-span-3">
            <button
              type="button"
              disabled={!twitchReady || sweeping || Boolean(status?.isSweeping)}
              onClick={handleRunSweep}
              className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#090b10] px-3 text-xs font-medium text-[#e2e8f0] transition hover:border-white/[0.22] disabled:opacity-50"
            >
              {sweeping ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                "Sweep once"
              )}
            </button>
            <button
              type="button"
              disabled={
                !twitchReady || backfilling || sweeping || Boolean(status?.isSweeping)
              }
              onClick={handleBackfillVods}
              className="flex h-10 flex-1 items-center justify-center rounded-lg border border-white/[0.1] bg-[#090b10] px-3 text-xs font-medium text-[#cbd5e1] transition hover:border-white/[0.22] disabled:opacity-50"
            >
              {backfilling ? "Backfilling" : "Backfill VODs"}
            </button>
          </div>
        </div>

        {/* Live Daemon Activity Log */}
        {activeDaemon && activeDaemon.recentEvents.length > 0 && (
          <div className="mt-4 rounded-lg border border-white/[0.06] bg-[#090b10] p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#8f98ab]">
              <span className="font-medium text-[#cbd5e1]">Activity log</span>
              <span className="tnum">
                {activeDaemon.pendingPartialCount} pending repoll,{" "}
                {activeDaemon.totalFull5v5Captured} 5v5 saved,{" "}
                {activeDaemon.total304Saved} skipped via ETag (304)
              </span>
            </div>
            <div className="max-h-36 space-y-1 overflow-y-auto font-mono text-[11px]">
              {activeDaemon.recentEvents.map((ev, i) => (
                <div
                  key={`${ev.at}-${i}`}
                  className="flex gap-2.5 text-[#9aa4b8]"
                >
                  <span className="shrink-0 text-[#6b758a] tnum">
                    {new Date(ev.at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    })}
                  </span>
                  <span
                    className={
                      ev.kind === "error"
                        ? "text-rose-300"
                        : ev.kind === "sweep"
                          ? "text-emerald-300"
                          : ev.kind === "repoll"
                            ? "text-[#d5b8ff]"
                            : "text-[#cbd5e1]"
                    }
                  >
                    {ev.message}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Collapsible Headless CLI */}
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowCli((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-[#8f98ab] transition hover:text-white"
          >
            <Terminal className="h-3.5 w-3.5" />
            Optional headless CLI command
            {showCli ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
          {showCli && (
            <div className="mt-2 flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#090b10] px-3 py-2 font-mono text-[11px] text-[#cbd5e1]">
              <span className="min-w-0 flex-1 truncate">{cliCmd}</span>
              <button
                type="button"
                onClick={handleCopyCli}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-white/[0.1] px-2 py-1 font-sans text-[11px] text-[#e2e8f0] hover:bg-white/[0.06]"
              >
                {copiedCli ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#ff4655]/35 bg-[#ff4655]/10 px-3 py-2 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#ff4655]" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 py-2 text-xs text-emerald-200">
            {notice}
          </div>
        )}
      </div>

      {/* Compact Stats Row */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard
          label="5v5 snapshots"
          value={loading ? "…" : String(status?.inGameSnapshots ?? 0)}
          sub="7-day local retention"
        />
        <KpiCard
          label="Unique channels"
          value={loading ? "…" : String(status?.uniqueStreamersIndexed ?? 0)}
          sub="Distinct streamers"
        />
        <KpiCard
          label="Agent templates"
          value={loading ? "…" : String(status?.templateCount ?? 0)}
          sub="Cached icon masks"
        />
        <KpiCard
          label="Last sweep"
          value={
            lastSweep
              ? `${lastSweep.inGameDetected}/${lastSweep.thumbnailsAnalyzed}`
              : "—"
          }
          sub={
            lastSweep
              ? `${(lastSweep.durationMs / 1000).toFixed(1)}s, ${formatRelativeDate(lastSweep.finishedAt)}`
              : "None yet"
          }
        />
      </div>

      {/* Visual HUD Debugger */}
      <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-white">
              <Camera className="h-5 w-5 text-[#9146ff]" />
              HUD debugger
            </h2>
            <p className="text-xs text-[#8f98ab]">
              Inspect any live Valorant stream thumbnail with agent slot and
              score overlays.
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleInspect();
            }}
            className="flex w-full gap-2 sm:w-auto"
          >
            <input
              type="text"
              value={inspectInput}
              onChange={(e) => setInspectInput(e.target.value)}
              placeholder="Twitch login"
              className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#090b10] px-3 text-xs text-[#f1f3f8] placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none sm:w-52"
            />
            <button
              type="submit"
              disabled={inspecting || !twitchReady}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#9146ff] px-3.5 text-xs font-semibold text-white transition hover:bg-[#a15fff] disabled:opacity-50"
            >
              {inspecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                "Inspect"
              )}
            </button>
          </form>
        </div>

        {inspected ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-white">
                  @{inspected.stream.userName}
                </span>
                <span className="text-[#8f98ab] tnum">
                  {inspected.stream.viewerCount.toLocaleString()} viewers
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                    inspected.parseResult.allAlive
                      ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200"
                      : inspected.parseResult.inGame
                        ? "border-sky-500/35 bg-sky-500/12 text-sky-200"
                        : "border-amber-500/35 bg-amber-500/12 text-amber-200"
                  }`}
                >
                  {inspected.parseResult.allAlive
                    ? "5v5 all alive"
                    : inspected.parseResult.inGame
                      ? "Partial HUD (agents dead)"
                      : "Not in game"}
                </span>
                <span className="font-mono text-[#d5b8ff] tnum">
                  Score {inspected.parseResult.leftScore ?? "?"}–
                  {inspected.parseResult.rightScore ?? "?"}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <div className="inline-flex rounded-md border border-white/[0.08] bg-[#090b10] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setHudZoomMode("top_bar")}
                    className={`rounded px-2 py-0.5 font-medium transition ${
                      hudZoomMode === "top_bar"
                        ? "bg-white/[0.12] text-white"
                        : "text-[#8f98ab] hover:text-white"
                    }`}
                  >
                    Top bar
                  </button>
                  <button
                    type="button"
                    onClick={() => setHudZoomMode("full")}
                    className={`rounded px-2 py-0.5 font-medium transition ${
                      hudZoomMode === "full"
                        ? "bg-white/[0.12] text-white"
                        : "text-[#8f98ab] hover:text-white"
                    }`}
                  >
                    Full frame
                  </button>
                </div>
                <span className="font-mono text-[11px] text-[#8f98ab] tnum">
                  {inspected.parseResult.timingMs}ms
                </span>
              </div>
            </div>

            <div className="relative overflow-hidden rounded-lg border border-white/[0.08] bg-black">
              <svg
                viewBox={
                  hudZoomMode === "top_bar"
                    ? `${HUD_TOP_STRIP_VIEWBOX.x} ${HUD_TOP_STRIP_VIEWBOX.y} ${HUD_TOP_STRIP_VIEWBOX.w} ${HUD_TOP_STRIP_VIEWBOX.h}`
                    : `0 0 ${HUD_WIDTH} ${HUD_HEIGHT}`
                }
                className="block w-full"
              >
                <image
                  href={inspected.thumbnailDataUrl}
                  width={HUD_WIDTH}
                  height={HUD_HEIGHT}
                />
                {LEFT_AGENT_SLOTS.map((box, i) => {
                  const slot = inspected.parseResult.leftAgents[i];
                  const hit = slot?.present;
                  return (
                    <g key={`L-${i}`}>
                      <rect
                        x={box.x}
                        y={box.y}
                        width={box.w}
                        height={box.h}
                        fill="none"
                        stroke={hit ? "#34d399" : "#64748b"}
                        strokeWidth={hit ? 2.5 : 1.5}
                      />
                      {hit && slot.agent && (
                        <text
                          x={box.x + box.w / 2}
                          y={box.y + box.h + 15}
                          textAnchor="middle"
                          fontSize="12"
                          fontWeight="700"
                          fill="#6ee7b7"
                          stroke="#000"
                          strokeWidth="3"
                          paintOrder="stroke"
                        >
                          {slot.agent} {Math.round(slot.score * 100)}%
                        </text>
                      )}
                    </g>
                  );
                })}
                {RIGHT_AGENT_SLOTS.map((box, i) => {
                  const slot = inspected.parseResult.rightAgents[i];
                  const hit = slot?.present;
                  return (
                    <g key={`R-${i}`}>
                      <rect
                        x={box.x}
                        y={box.y}
                        width={box.w}
                        height={box.h}
                        fill="none"
                        stroke={hit ? "#c084fc" : "#64748b"}
                        strokeWidth={hit ? 2.5 : 1.5}
                      />
                      {hit && slot.agent && (
                        <text
                          x={box.x + box.w / 2}
                          y={box.y + box.h + 15}
                          textAnchor="middle"
                          fontSize="12"
                          fontWeight="700"
                          fill="#e9d5ff"
                          stroke="#000"
                          strokeWidth="3"
                          paintOrder="stroke"
                        >
                          {slot.agent} {Math.round(slot.score * 100)}%
                        </text>
                      )}
                    </g>
                  );
                })}
                <rect
                  x={ALLY_SCORE_BOX.x}
                  y={ALLY_SCORE_BOX.y}
                  width={ALLY_SCORE_BOX.w}
                  height={ALLY_SCORE_BOX.h}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth={2}
                />
                {inspected.parseResult.leftScore !== null && (
                  <text
                    x={ALLY_SCORE_BOX.x + ALLY_SCORE_BOX.w / 2}
                    y={ALLY_SCORE_BOX.y + ALLY_SCORE_BOX.h + 15}
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="700"
                    fill="#7dd3fc"
                    stroke="#000"
                    strokeWidth="3"
                    paintOrder="stroke"
                  >
                    {inspected.parseResult.leftScore}
                  </text>
                )}
                <rect
                  x={ENEMY_SCORE_BOX.x}
                  y={ENEMY_SCORE_BOX.y}
                  width={ENEMY_SCORE_BOX.w}
                  height={ENEMY_SCORE_BOX.h}
                  fill="none"
                  stroke="#fb7185"
                  strokeWidth={2}
                />
                {inspected.parseResult.rightScore !== null && (
                  <text
                    x={ENEMY_SCORE_BOX.x + ENEMY_SCORE_BOX.w / 2}
                    y={ENEMY_SCORE_BOX.y + ENEMY_SCORE_BOX.h + 15}
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="700"
                    fill="#fda4af"
                    stroke="#000"
                    strokeWidth="3"
                    paintOrder="stroke"
                  >
                    {inspected.parseResult.rightScore}
                  </text>
                )}
                <rect
                  x={TIMER_BOX.x}
                  y={TIMER_BOX.y}
                  width={TIMER_BOX.w}
                  height={TIMER_BOX.h}
                  fill="none"
                  stroke="#fbbf24"
                  strokeWidth={2}
                />
              </svg>
            </div>

            <div className="text-xs text-[#8f98ab]">
              {inspected.parseResult.reason}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#090b10]/60 px-4 py-7 text-center text-xs text-[#8f98ab]">
            Enter a live Twitch login or click Inspect on a snapshot row below.
          </div>
        )}
      </div>

      {/* Recent Snapshots Table + Agent Filter */}
      <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-2xl font-bold text-white">
              Recent 5v5 snapshots
            </h2>
            {status?.snapshotsTotalCount !== undefined && (
              <span className="rounded-md border border-[#9146ff]/40 bg-[#9146ff]/15 px-2 py-0.5 text-[11px] font-medium text-[#e2ccff] tnum">
                {status.snapshotsTotalCount}{" "}
                {hasActiveFilter
                  ? "matching"
                  : dedupeByStreamer
                    ? "streams"
                    : "snapshots"}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative w-full sm:w-52">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#6b758a]" />
              <input
                type="text"
                value={streamQuery}
                onChange={(e) => {
                  setStreamQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search streamer or title…"
                aria-label="Search indexed streams"
                className="h-8 w-full rounded-lg border border-white/[0.08] bg-[#090b10] pr-7 pl-8 text-xs text-[#f1f3f8] placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none"
              />
              {streamQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setStreamQuery("");
                    setDebouncedStreamQuery("");
                    setPage(1);
                  }}
                  aria-label="Clear stream search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-[#6b758a] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#090b10] p-0.5">
              <button
                type="button"
                onClick={() => {
                  setFilterTab("any_side");
                  setPage(1);
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  filterTab === "any_side"
                    ? "bg-white/[0.12] text-white"
                    : "text-[#8f98ab] hover:text-white"
                }`}
              >
                Any side
              </button>
              <button
                type="button"
                onClick={() => {
                  setFilterTab("split_teams");
                  setPage(1);
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  filterTab === "split_teams"
                    ? "bg-white/[0.12] text-white"
                    : "text-[#8f98ab] hover:text-white"
                }`}
              >
                Split teams
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#090b10] p-0.5">
              {(
                [
                  { value: 15, label: "15m" },
                  { value: 60, label: "1h" },
                  { value: 360, label: "6h" },
                  { value: 0, label: "All" },
                ] as const
              ).map((w) => (
                <button
                  key={w.value}
                  type="button"
                  onClick={() => {
                    setWindowMin(w.value);
                    setPage(1);
                  }}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    windowMin === w.value
                      ? "bg-white/[0.12] text-white"
                      : "text-[#8f98ab] hover:text-white"
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowAgentPicker((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#090b10] px-2.5 py-1.5 font-medium text-[#cbd5e1] transition hover:border-white/[0.18]"
            >
              <Filter className="h-3.5 w-3.5 text-[#9146ff]" />
              {showAgentPicker ? "Hide filter" : "Filter agents"}
            </button>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#090b10] px-2.5 py-1.5 font-medium text-[#8f98ab] transition hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Agent Filter Bar */}
        {showAgentPicker && (
          <div className="mb-4 space-y-3 rounded-lg border border-white/[0.08] bg-[#090b10] p-3.5">
            {filterTab === "any_side" && selectedAgents.length >= 2 && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#8f98ab]">
                <span>Match mode:</span>
                <div className="inline-flex rounded-md border border-white/[0.08] bg-[#131722] p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setAgentMatchMode("all");
                      setPage(1);
                    }}
                    className={`rounded px-2 py-0.5 font-medium transition ${
                      agentMatchMode === "all"
                        ? "bg-white/[0.12] text-white"
                        : "text-[#8f98ab] hover:text-white"
                    }`}
                  >
                    Match all
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAgentMatchMode("any");
                      setPage(1);
                    }}
                    className={`rounded px-2 py-0.5 font-medium transition ${
                      agentMatchMode === "any"
                        ? "bg-white/[0.12] text-white"
                        : "text-[#8f98ab] hover:text-white"
                    }`}
                  >
                    Match any
                  </button>
                </div>
              </div>
            )}

            {filterTab === "split_teams" && (
              <div className="space-y-2">
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setActiveTeamTarget("A")}
                    className={`rounded-lg border px-3 py-2 text-left transition ${
                      activeTeamTarget === "A"
                        ? "border-emerald-500/50 bg-emerald-500/10"
                        : "border-white/[0.08] bg-[#131722] hover:border-white/[0.16]"
                    }`}
                  >
                    <div className="text-[11px] font-medium text-emerald-300">
                      Team A ({teamAAgents.length}/5)
                    </div>
                    <div className="mt-1 flex min-h-5 flex-wrap gap-1">
                      {teamAAgents.length === 0 ? (
                        <span className="text-[11px] text-[#6b758a]">
                          Click agents below to add
                        </span>
                      ) : (
                        teamAAgents.map((a) => (
                          <span
                            key={`ta-${a}`}
                            className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-100"
                          >
                            {a}
                          </span>
                        ))
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTeamTarget("B")}
                    className={`rounded-lg border px-3 py-2 text-left transition ${
                      activeTeamTarget === "B"
                        ? "border-[#9146ff]/60 bg-[#9146ff]/12"
                        : "border-white/[0.08] bg-[#131722] hover:border-white/[0.16]"
                    }`}
                  >
                    <div className="text-[11px] font-medium text-[#d5b8ff]">
                      Team B ({teamBAgents.length}/5)
                    </div>
                    <div className="mt-1 flex min-h-5 flex-wrap gap-1">
                      {teamBAgents.length === 0 ? (
                        <span className="text-[11px] text-[#6b758a]">
                          Click agents below to add
                        </span>
                      ) : (
                        teamBAgents.map((a) => (
                          <span
                            key={`tb-${a}`}
                            className="rounded bg-[#9146ff]/25 px-1.5 py-0.5 text-[10px] font-medium text-[#efe5ff]"
                          >
                            {a}
                          </span>
                        ))
                      )}
                    </div>
                  </button>
                </div>
                <p className="text-[11px] text-[#6b758a]">
                  Matches either left/right HUD side automatically.
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-52">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#6b758a]" />
                <input
                  type="text"
                  value={agentQuery}
                  onChange={(e) => setAgentQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && filteredAgentOptions.length > 0) {
                      e.preventDefault();
                      toggleAgentChip(filteredAgentOptions[0]);
                      setAgentQuery("");
                    }
                  }}
                  placeholder="Find agent (Enter to toggle)"
                  aria-label="Search agents"
                  className="h-8 w-full rounded-md border border-white/[0.08] bg-[#131722] pr-2.5 pl-8 text-xs text-[#f1f3f8] placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none"
                />
              </div>
              {selectedAgents.length > 0 && filterTab === "any_side" && (
                <div className="flex flex-wrap items-center gap-1">
                  {selectedAgents.map((a) => (
                    <button
                      key={`sel-${a}`}
                      type="button"
                      onClick={() => toggleAgentChip(a)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#9146ff]/50 bg-[#9146ff]/20 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#9146ff]/30"
                    >
                      {a}
                      <X className="h-3 w-3" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {filteredAgentOptions.map((agent) => {
                const isSelected =
                  filterTab === "any_side"
                    ? selectedAgents.includes(agent)
                    : activeTeamTarget === "A"
                      ? teamAAgents.includes(agent)
                      : teamBAgents.includes(agent);
                const onOtherTeam =
                  filterTab === "split_teams" &&
                  (activeTeamTarget === "A"
                    ? teamBAgents.includes(agent)
                    : teamAAgents.includes(agent));

                return (
                  <button
                    key={agent}
                    type="button"
                    onClick={() => toggleAgentChip(agent)}
                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                      isSelected
                        ? filterTab === "split_teams" && activeTeamTarget === "A"
                          ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-100"
                          : "border-[#9146ff]/60 bg-[#9146ff]/25 text-white"
                        : onOtherTeam
                          ? "border-white/[0.14] bg-white/[0.06] text-[#cbd5e1]"
                          : "border-white/[0.06] bg-[#131722] text-[#8f98ab] hover:border-white/[0.18] hover:text-white"
                    }`}
                  >
                    {agent}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-white/[0.08]">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#090b10] text-[11px] font-medium text-[#8f98ab]">
              <tr>
                <th className="px-4 py-2.5">Streamer</th>
                <th className="px-3 py-2.5">Left team</th>
                <th className="px-3 py-2.5">Score</th>
                <th className="px-3 py-2.5">Right team</th>
                <th className="px-3 py-2.5">Conf</th>
                <th className="px-3 py-2.5">Captured</th>
                <th className="px-4 py-2.5 text-right">Debug</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {!status?.recentSnapshots.length ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center text-[#8f98ab]"
                  >
                    {hasActiveFilter
                      ? "No indexed snapshots match these agent filters."
                      : "No snapshots saved yet. Start the background indexer or run a single sweep above."}
                  </td>
                </tr>
              ) : (
                status.recentSnapshots.map((s: StreamHudSnapshot) => (
                  <tr
                    key={`${s.id ?? s.streamId}-${s.capturedAtMs}`}
                    className="hover:bg-white/[0.03]"
                  >
                    <td className="px-4 py-2.5">
                      <a
                        href={`https://www.twitch.tv/${encodeURIComponent(s.twitchLogin)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-white hover:text-[#d5b8ff]"
                      >
                        @{s.twitchDisplayName}
                      </a>
                      <div className="text-[11px] text-[#8f98ab] tnum">
                        {s.viewerCount.toLocaleString()} viewers
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {s.leftAgents.map((a, idx) => {
                          const hit = highlightedKeys.has(normKey(a));
                          return (
                            <span
                              key={`${a}-${idx}`}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                hit
                                  ? "bg-emerald-500/25 text-emerald-100 ring-1 ring-emerald-400/60"
                                  : "bg-emerald-500/10 text-emerald-200/80"
                              }`}
                            >
                              {a}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-white tnum">
                      {s.leftScore !== null || s.rightScore !== null
                        ? `${s.leftScore ?? "?"}–${s.rightScore ?? "?"}`
                        : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {s.rightAgents.map((a, idx) => {
                          const hit = highlightedKeys.has(normKey(a));
                          return (
                            <span
                              key={`${a}-${idx}`}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                hit
                                  ? "bg-[#9146ff]/35 text-white ring-1 ring-[#b688ff]/70"
                                  : "bg-[#9146ff]/15 text-[#e2ccff]/80"
                              }`}
                            >
                              {a}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-[#d5b8ff] tnum">
                      {Math.round(s.hudConfidence * 100)}%
                    </td>
                    <td className="px-3 py-2.5 text-[#8f98ab]">
                      {formatRelativeDate(new Date(s.capturedAtMs).toISOString())}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleInspect(s.twitchLogin)}
                        className="rounded-md border border-white/[0.1] bg-[#090b10] px-2.5 py-1 text-[11px] font-medium text-white transition hover:border-[#9146ff]/60 hover:bg-[#9146ff]/15"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#8f98ab]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="tnum">
              {totalCount === 0
                ? "0 results"
                : `Showing ${rangeStart}–${rangeEnd} of ${totalCount}`}
            </span>

            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              aria-label="Streams per page"
              className="h-7 rounded-md border border-white/[0.08] bg-[#090b10] px-2 text-xs text-[#f1f3f8] focus:border-[#9146ff] focus:outline-none"
            >
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>

            <button
              type="button"
              onClick={() => {
                setDedupeByStreamer((v) => !v);
                setPage(1);
              }}
              className={`h-7 rounded-md border px-2.5 text-xs font-medium transition ${
                dedupeByStreamer
                  ? "border-white/[0.14] bg-white/[0.08] text-white"
                  : "border-white/[0.08] bg-[#090b10] text-[#8f98ab] hover:text-white"
              }`}
            >
              {dedupeByStreamer ? "Unique streams" : "All captures"}
            </button>
          </div>

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-7 rounded-md border border-white/[0.08] bg-[#090b10] px-2.5 font-medium text-[#cbd5e1] transition hover:border-white/[0.18] hover:text-white disabled:opacity-40"
              >
                Prev
              </button>

              {pageNumbers.map((entry, idx) =>
                entry === "ellipsis" ? (
                  <span
                    key={`el-${idx}`}
                    className="px-1.5 text-[#6b758a]"
                  >
                    …
                  </span>
                ) : (
                  <button
                    key={entry}
                    type="button"
                    onClick={() => setPage(entry)}
                    className={`h-7 min-w-7 rounded-md border px-2 font-medium tnum transition ${
                      entry === currentPage
                        ? "border-[#9146ff]/60 bg-[#9146ff]/25 text-white"
                        : "border-white/[0.08] bg-[#090b10] text-[#8f98ab] hover:border-white/[0.18] hover:text-white"
                    }`}
                  >
                    {entry}
                  </button>
                )
              )}

              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-7 rounded-md border border-white/[0.08] bg-[#090b10] px-2.5 font-medium text-[#cbd5e1] transition hover:border-white/[0.18] hover:text-white disabled:opacity-40"
              >
                Next
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#131722] px-4 py-3">
      <div className="text-xs text-[#8f98ab]">{label}</div>
      <div className="mt-1 font-display text-3xl font-bold leading-none text-white tnum">
        {value}
      </div>
      <div className="mt-1 truncate text-[11px] text-[#6b758a]">{sub}</div>
    </div>
  );
}
