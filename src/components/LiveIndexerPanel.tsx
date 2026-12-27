"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Camera,
  Check,
  Copy,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  ScanEye,
  Terminal,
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
  IndexerStatusResponse,
  StreamHudSnapshot,
} from "@/lib/types";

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
  { value: "en", label: "English (en)" },
  { value: "all", label: "All languages" },
  { value: "de", label: "German (de)" },
  { value: "fr", label: "French (fr)" },
  { value: "es", label: "Spanish (es)" },
  { value: "pt", label: "Portuguese (pt)" },
  { value: "ko", label: "Korean (ko)" },
  { value: "ja", label: "Japanese (ja)" },
];

const MAX_OPTIONS = [25, 100, 300, 500, 1000];

export function LiveIndexerPanel() {
  const [status, setStatus] = useState<IndexerStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [language, setLanguage] = useState("en");
  const [maxStreams, setMaxStreams] = useState(500);
  const [sweeping, setSweeping] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedCli, setCopiedCli] = useState(false);

  const [inspectInput, setInspectInput] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [hudZoomMode, setHudZoomMode] = useState<"top_bar" | "full">("top_bar");
  const [inspected, setInspected] = useState<InspectedStreamResponse | null>(
    null
  );

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/indexer/status");
      if (res.ok) {
        setStatus((await res.json()) as IndexerStatusResponse);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const cliCmd = `npm run indexer -- --language=${language} --max=1000 --interval=180`;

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
        setNotice(
          `Sweep complete: fetched ${data.sweep.streamsFetched} streams, analyzed ${data.sweep.thumbnailsAnalyzed} thumbnails, detected ${data.sweep.inGameDetected} in-game in ${(data.sweep.durationMs / 1000).toFixed(1)}s.`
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
        setNotice(
          `VOD backfill complete: fetched ${data.sweep.streamsFetched} VODs, analyzed ${data.sweep.thumbnailsAnalyzed} thumbnails, indexed ${data.sweep.inGameDetected} in-game VODs in ${(data.sweep.durationMs / 1000).toFixed(1)}s.`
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

  return (
    <div className="space-y-6">
      {/* Controls Card */}
      <div className="rounded-2xl border border-[#22304a] bg-gradient-to-br from-[#161e36] via-[#121c30] to-[#11192c] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 font-display text-2xl font-bold tracking-wide text-white sm:text-3xl">
              <ScanEye className="h-6 w-6 text-[#8c5bf5]" />
              Live Twitch HUD Indexer &amp; Visual Debugger
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-[#8c98af]">
              Scans live Valorant 1280×720 preview thumbnails using local
              computer vision (template matching on{" "}
              <code className="text-[#ccb7ff]">valorant-api.com</code> agent
              icons) and stores in-game 5v5 snapshots in SQLite.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2f4264] bg-[#0b1322] px-3 py-1.5 text-xs font-medium text-[#cbd5e1] transition hover:bg-[#17233a]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-12 md:items-center">
          <div className="md:col-span-3">
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              aria-label="Stream language"
              className="h-10 w-full rounded-xl border border-[#22304a] bg-[#0b1322] px-3 text-sm text-white focus:border-[#8c5bf5] focus:outline-none"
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
              aria-label="Max streams per sweep"
              className="h-10 w-full rounded-xl border border-[#22304a] bg-[#0b1322] px-3 text-sm text-white focus:border-[#8c5bf5] focus:outline-none"
            >
              {MAX_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  Up to {n} streams
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <button
              type="button"
              disabled={sweeping || status?.isSweeping}
              onClick={handleRunSweep}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-[#986bf8] to-[#7645d6] px-4 text-sm font-semibold text-white shadow-[0_6px_22px_rgba(118,69,214,0.38)] transition hover:from-[#a47bfa] hover:to-[#8453e6] disabled:opacity-60"
            >
              {sweeping || status?.isSweeping ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Sweeping…
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  Run Sweep Now
                </>
              )}
            </button>
          </div>

          <div className="md:col-span-3">
            <button
              type="button"
              onClick={handleCopyCli}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#2f4264] bg-[#0b1322] px-3 text-xs font-semibold text-[#d4c4ff] transition hover:border-[#8c5bf5]/60 hover:bg-[#17233a]"
            >
              {copiedCli ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  Copied CLI Command
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Worker CLI
                </>
              )}
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#22304a] bg-[#0b1322]/90 px-3 py-2 font-mono text-[11px] text-[#9fb0cc]">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-[#8c5bf5]" />
          <span className="min-w-0 flex-1 truncate">{cliCmd}</span>
          <button
            type="button"
            disabled={backfilling || sweeping || status?.isSweeping}
            onClick={handleBackfillVods}
            className="shrink-0 rounded-md border border-[#8c5bf5]/45 bg-[#8c5bf5]/15 px-2.5 py-1 font-sans text-[11px] font-semibold text-[#e0d4ff] transition hover:bg-[#8c5bf5]/25 disabled:opacity-60"
          >
            {backfilling ? "Backfilling VODs…" : "Backfill Recent VODs (150)"}
          </button>
        </div>
        <p className="mt-1.5 text-[11px] text-[#6d7c98]">
          Tip: using <code className="text-[#9fb0cc]">--max=1000</code>{" "}
          captures small 1–15 viewer channels where most ranked streamers play.
        </p>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="mt-3 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-3.5 py-2.5 text-xs text-emerald-200">
            {notice}
          </div>
        )}
      </div>

      {/* KPI Stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard
          label="In-Game Snapshots"
          value={loading ? "…" : String(status?.inGameSnapshots ?? 0)}
          sub="Stored in SQLite (7d TTL)"
        />
        <KpiCard
          label="Unique Streamers Indexed"
          value={loading ? "…" : String(status?.uniqueStreamersIndexed ?? 0)}
          sub="Distinct live channels"
        />
        <KpiCard
          label="Cached Agent Templates"
          value={loading ? "…" : String(status?.templateCount ?? 0)}
          sub="valorant-api.com icons"
        />
        <KpiCard
          label="Last Sweep"
          value={
            lastSweep
              ? `${lastSweep.inGameDetected}/${lastSweep.thumbnailsAnalyzed}`
              : "—"
          }
          sub={
            lastSweep
              ? `${(lastSweep.durationMs / 1000).toFixed(1)}s · ${formatRelativeDate(lastSweep.finishedAt)}`
              : "No sweep yet"
          }
        />
      </div>

      {/* Visual HUD Debugger */}
      <div className="rounded-2xl border border-[#22304a] bg-[#121c30] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-white">
              <Camera className="h-5 w-5 text-[#8c5bf5]" />
              Visual HUD Debugger
            </h2>
            <p className="text-xs text-[#8c98af]">
              Inspect any live Valorant Twitch channel&apos;s 1280×720 thumbnail
              with calibrated agent-slot and score overlay boxes.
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
              placeholder="Twitch login (e.g. zikzlol)"
              className="h-9 w-full rounded-lg border border-[#22304a] bg-[#0b1322] px-3 text-xs text-white placeholder-[#6d7c98] focus:border-[#8c5bf5] focus:outline-none sm:w-56"
            />
            <button
              type="submit"
              disabled={inspecting}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#7645d6] px-3.5 text-xs font-semibold text-white transition hover:bg-[#8c5bf5] disabled:opacity-60"
            >
              {inspecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ScanEye className="h-3.5 w-3.5" />
              )}
              Inspect
            </button>
          </form>
        </div>

        {inspected ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-white">
                  @{inspected.stream.userName}
                </span>
                <span className="text-[#8c98af]">
                  ({inspected.stream.viewerCount.toLocaleString()} viewers)
                </span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    inspected.parseResult.inGame
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  }`}
                >
                  {inspected.parseResult.inGame ? "IN-GAME HUD" : "NOT IN-GAME"}
                </span>
                <span className="font-mono text-[#ccb7ff] tnum">
                  Score:{" "}
                  {inspected.parseResult.leftScore ?? "?"}–
                  {inspected.parseResult.rightScore ?? "?"}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex rounded-lg border border-[#22304a] bg-[#0b1322] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setHudZoomMode("top_bar")}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      hudZoomMode === "top_bar"
                        ? "bg-[#8c5bf5] text-white"
                        : "text-[#8c98af] hover:text-white"
                    }`}
                  >
                    Top Bar Crop
                  </button>
                  <button
                    type="button"
                    onClick={() => setHudZoomMode("full")}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      hudZoomMode === "full"
                        ? "bg-[#8c5bf5] text-white"
                        : "text-[#8c98af] hover:text-white"
                    }`}
                  >
                    Full Frame
                  </button>
                </div>
                <span className="font-mono text-[11px] text-[#8c98af] tnum">
                  {inspected.parseResult.timingMs}ms · tint{" "}
                  {inspected.parseResult.allyTintScore}/
                  {inspected.parseResult.enemyTintScore}
                </span>
              </div>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-[#22304a] bg-black">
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
                {/* Left agent slots */}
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
                {/* Right agent slots */}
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
                        stroke={hit ? "#a78bfa" : "#64748b"}
                        strokeWidth={hit ? 2.5 : 1.5}
                      />
                      {hit && slot.agent && (
                        <text
                          x={box.x + box.w / 2}
                          y={box.y + box.h + 15}
                          textAnchor="middle"
                          fontSize="12"
                          fontWeight="700"
                          fill="#ddd6fe"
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
                {/* Score & Timer boxes */}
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

            <div className="text-xs text-[#8c98af]">
              Gate reason: <span className="text-[#eef2f8]">{inspected.parseResult.reason}</span>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-[#22304a] bg-[#0b1322]/60 px-4 py-8 text-center text-xs text-[#8c98af]">
            Enter a live Valorant Twitch login above, or click{" "}
            <strong className="text-white">Inspect</strong> on any snapshot row
            below to visualize the detected HUD boxes.
          </div>
        )}
      </div>

      {/* Recent In-Game Snapshots Table */}
      <div className="rounded-2xl border border-[#22304a] bg-[#121c30] p-5">
        <div className="mb-3 flex items-center gap-2">
          <Radio className="h-4 w-4 text-emerald-400" />
          <h2 className="font-display text-2xl font-bold text-white">
            Recent In-Game Snapshots
          </h2>
        </div>

        <div className="overflow-x-auto rounded-xl border border-[#22304a]">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0b1322]/80 text-[11px] uppercase tracking-wider text-[#6d7c98]">
              <tr>
                <th className="px-4 py-2.5">Streamer</th>
                <th className="px-3 py-2.5">Left Team Agents</th>
                <th className="px-3 py-2.5">Score</th>
                <th className="px-3 py-2.5">Right Team Agents</th>
                <th className="px-3 py-2.5">Conf</th>
                <th className="px-3 py-2.5">Captured</th>
                <th className="px-4 py-2.5 text-right">Debug</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#22304a]/70">
              {!status?.recentSnapshots.length ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center text-[#8c98af]"
                  >
                    No in-game snapshots indexed yet. Click{" "}
                    <strong className="text-white">Run Sweep Now</strong> above
                    to scan live Valorant streams.
                  </td>
                </tr>
              ) : (
                status.recentSnapshots.map((s: StreamHudSnapshot) => (
                  <tr
                    key={`${s.id ?? s.streamId}-${s.capturedAtMs}`}
                    className="hover:bg-[#17233a]/40"
                  >
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-white">
                        @{s.twitchDisplayName}
                      </div>
                      <div className="text-[11px] text-[#8c98af] tnum">
                        {s.viewerCount.toLocaleString()} viewers
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {s.leftAgents.map((a, idx) => (
                          <span
                            key={`${a}-${idx}`}
                            className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200"
                          >
                            {a}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-white tnum">
                      {s.leftScore !== null || s.rightScore !== null
                        ? `${s.leftScore ?? "?"}–${s.rightScore ?? "?"}`
                        : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {s.rightAgents.map((a, idx) => (
                          <span
                            key={`${a}-${idx}`}
                            className="rounded bg-[#8c5bf5]/20 px-1.5 py-0.5 text-[10px] font-medium text-[#ddd0ff]"
                          >
                            {a}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-[#ccb7ff] tnum">
                      {Math.round(s.hudConfidence * 100)}%
                    </td>
                    <td className="px-3 py-2.5 text-[#8c98af]">
                      {formatRelativeDate(new Date(s.capturedAtMs).toISOString())}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleInspect(s.twitchLogin)}
                        className="rounded-md border border-[#2f4264] bg-[#0b1322] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:border-[#8c5bf5]/60 hover:bg-[#8c5bf5]/20"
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
    <div className="rounded-2xl border border-[#22304a] bg-[#121c30] px-4 py-3.5">
      <div className="text-xs text-[#8c98af]">{label}</div>
      <div className="mt-1.5 font-display text-3xl font-bold leading-none text-white tnum">
        {value}
      </div>
      <div className="mt-1 truncate text-[11px] text-[#6d7c98]">{sub}</div>
    </div>
  );
}
