"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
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
    <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-5">
      <div className="mb-4">
        <h2 className="font-display text-2xl font-bold text-white">
          Saved scan history
        </h2>
        <p className="text-xs text-[#8f98ab]">
          Reopen previous scans instantly from SQLite without using API quota.
        </p>
      </div>

      <div className="overflow-x-auto rounded-lg border border-white/[0.08]">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#090b10] text-[11px] font-medium text-[#8f98ab]">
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
          <tbody className="divide-y divide-white/[0.06]">
            {loading ? (
              <tr>
                <td
                  colSpan={9}
                  className="px-4 py-8 text-center text-[#8f98ab]"
                >
                  Loading scan history…
                </td>
              </tr>
            ) : scans.length === 0 ? (
              <tr>
                <td
                  colSpan={9}
                  className="px-4 py-8 text-center text-[#8f98ab]"
                >
                  No saved scans yet. Run a scan in Matches to save results here.
                </td>
              </tr>
            ) : (
              scans.map((s) => (
                <tr key={s.id} className="hover:bg-white/[0.03]">
                  <td className="px-4 py-2.5 font-semibold text-white">
                    {s.riotName}
                    <span className="text-[#6b758a]">#{s.riotTag}</span>
                  </td>
                  <td className="px-3 py-2.5 uppercase text-[#8f98ab]">
                    {s.region}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-medium uppercase ${
                        s.effectiveMode === "live"
                          ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200"
                          : "border-[#9146ff]/35 bg-[#9146ff]/15 text-[#dec9ff]"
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
                  <td className="px-3 py-2.5 tnum text-[#d5b8ff]">
                    {s.clipsFound}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-[#8f98ab] tnum">
                    {s.durationMs}ms
                  </td>
                  <td className="px-3 py-2.5 text-[#8f98ab]">
                    {formatRelativeDate(s.createdAt)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => onLoadScan(s.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#090b10] px-2.5 py-1 text-[11px] font-medium text-white transition hover:border-[#9146ff]/60 hover:bg-[#9146ff]/15"
                    >
                      Open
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
