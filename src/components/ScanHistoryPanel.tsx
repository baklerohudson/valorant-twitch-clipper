"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, History } from "lucide-react";
import { formatRelativeDate } from "@/lib/formatters";
import type { ScanRunSummaryRow } from "@/lib/types";

interface ScanHistoryPanelProps {
  onLoadScan: (scanId: string) => void;
}

export function ScanHistoryPanel({ onLoadScan }: ScanHistoryPanelProps) {
  const [scans, setScans] = useState<ScanRunSummaryRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch("/api/scans?limit=30")
      .then((res) => res.json())
      .then((data: { scans?: ScanRunSummaryRow[] }) => {
        if (active) setScans(data.scans ?? []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="rounded-2xl border border-[#22304a] bg-[#121c30] p-5">
      <div className="mb-4">
        <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-white">
          <History className="h-5 w-5 text-[#8c5bf5]" />
          Saved Scan History
        </h2>
        <p className="text-xs text-[#8c98af]">
          Every match scan is persisted to SQLite so you can reopen past results
          instantly without burning API quota.
        </p>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[#22304a]">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#0b1322]/80 text-[11px] uppercase tracking-wider text-[#6d7c98]">
            <tr>
              <th className="px-4 py-2.5">Riot ID</th>
              <th className="px-3 py-2.5">Region</th>
              <th className="px-3 py-2.5">Mode</th>
              <th className="px-3 py-2.5">Matches</th>
              <th className="px-3 py-2.5">Streamers</th>
              <th className="px-3 py-2.5">Clips</th>
              <th className="px-3 py-2.5">Latency</th>
              <th className="px-3 py-2.5">When</th>
              <th className="px-4 py-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#22304a]/70">
            {loading ? (
              <tr>
                <td
                  colSpan={9}
                  className="px-4 py-8 text-center text-[#8c98af]"
                >
                  Loading scan history…
                </td>
              </tr>
            ) : scans.length === 0 ? (
              <tr>
                <td
                  colSpan={9}
                  className="px-4 py-8 text-center text-[#8c98af]"
                >
                  No saved scans yet. Run a scan in the Match Scanner tab.
                </td>
              </tr>
            ) : (
              scans.map((s) => (
                <tr key={s.id} className="hover:bg-[#17233a]/40">
                  <td className="px-4 py-2.5 font-semibold text-white">
                    {s.riotName}
                    <span className="text-[#6d7c98]">#{s.riotTag}</span>
                  </td>
                  <td className="px-3 py-2.5 uppercase text-[#8c98af]">
                    {s.region}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        s.effectiveMode === "live"
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                          : "border-[#8c5bf5]/40 bg-[#8c5bf5]/15 text-[#d4c4ff]"
                      }`}
                    >
                      {s.effectiveMode}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 tnum text-white">
                    {s.matchesScanned}
                  </td>
                  <td className="px-3 py-2.5 tnum text-emerald-300">
                    {s.streamersFound}
                  </td>
                  <td className="px-3 py-2.5 tnum text-[#ccb7ff]">
                    {s.clipsFound}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-[#8c98af] tnum">
                    {s.durationMs}ms
                  </td>
                  <td className="px-3 py-2.5 text-[#8c98af]">
                    {formatRelativeDate(s.createdAt)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => onLoadScan(s.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#2f4264] bg-[#0b1322] px-2.5 py-1 text-[11px] font-semibold text-white transition hover:border-[#8c5bf5]/60 hover:bg-[#8c5bf5]/20"
                    >
                      Load Results
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
