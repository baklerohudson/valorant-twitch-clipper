"use client";

import { useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Database,
  History,
  KeyRound,
  Radar,
  ScanEye,
  ShieldCheck,
} from "lucide-react";
import type { ProviderStatus } from "@/lib/types";

export type ActiveTab = "scanner" | "indexer" | "registry" | "history";

interface TopBarProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  status: ProviderStatus | null;
}

export function TopBar({ activeTab, onTabChange, status }: TopBarProps) {
  const [showEnvGuide, setShowEnvGuide] = useState(false);

  const tabs: Array<{ id: ActiveTab; label: string; icon: React.ReactNode }> = [
    {
      id: "scanner",
      label: "Match Scanner",
      icon: <Radar className="h-4 w-4" />,
    },
    {
      id: "indexer",
      label: "Live Indexer",
      icon: <ScanEye className="h-4 w-4" />,
    },
    {
      id: "registry",
      label: "Streamer Registry",
      icon: <Database className="h-4 w-4" />,
    },
    {
      id: "history",
      label: "Scan History",
      icon: <History className="h-4 w-4" />,
    },
  ];

  const liveReady = status?.liveReady ?? false;

  return (
    <header className="sticky top-0 z-30 border-b border-[#22304a] bg-[#0b1322]/90 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#8c5bf5] to-[#5f30b3] shadow-[0_0_20px_rgba(140,91,245,0.35)]">
              <Activity className="h-4 w-4 text-white" />
            </div>
            <div className="leading-tight" title="Valorant Twitch Clipper">
              <div className="font-display text-lg font-bold tracking-wide text-white">
                VTC <span className="text-[#8c5bf5]">CLIPPER</span>
              </div>
            </div>
          </div>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Main">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onTabChange(tab.id)}
                  className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                    active
                      ? "bg-[#8c5bf5]/20 text-white ring-1 ring-[#8c5bf5]/45"
                      : "text-[#8c98af] hover:bg-[#17233a] hover:text-[#eef2f8]"
                  }`}
                >
                  {tab.icon}
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowEnvGuide((v) => !v)}
            className={`flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold transition ${
              liveReady
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/20"
                : "border-[#8c5bf5]/45 bg-[#8c5bf5]/15 text-[#d4c4ff] hover:bg-[#8c5bf5]/25"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                liveReady ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
            {liveReady ? "Live APIs Connected" : "Demo Mode"}
            {showEnvGuide ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile tab strip */}
      <div className="flex gap-1 border-t border-[#22304a]/70 px-4 py-1.5 md:hidden">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                active
                  ? "bg-[#8c5bf5]/20 text-white ring-1 ring-[#8c5bf5]/45"
                  : "text-[#8c98af]"
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {showEnvGuide && (
        <div className="border-t border-[#22304a] bg-[#0f182a]">
          <div className="mx-auto grid max-w-[1360px] gap-4 px-4 py-4 sm:px-6 md:grid-cols-2">
            <div className="space-y-2 text-xs text-[#b8c3d8]">
              <div className="flex items-center gap-2 font-semibold text-white">
                <KeyRound className="h-4 w-4 text-[#8c5bf5]" />
                API Configuration Status
              </div>
              <div className="flex flex-wrap gap-2">
                <span
                  className={`rounded-md border px-2 py-1 ${
                    status?.henrikConfigured
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                      : "border-[#22304a] bg-[#121c30] text-[#8c98af]"
                  }`}
                >
                  HenrikDev Valorant API:{" "}
                  {status?.henrikConfigured ? "Configured" : "Not set"}
                </span>
                <span
                  className={`rounded-md border px-2 py-1 ${
                    status?.twitchConfigured
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                      : "border-[#22304a] bg-[#121c30] text-[#8c98af]"
                  }`}
                >
                  Twitch Helix API:{" "}
                  {status?.twitchConfigured ? "Configured" : "Not set"}
                </span>
              </div>
              <p className="text-[#8c98af]">
                In Demo Mode, the engine runs the exact same SQLite registry,
                heuristic matching, VOD overlap math, and highlight ranker
                against realistic simulated matches and Twitch archive VODs.
              </p>
            </div>
            <div className="rounded-lg border border-[#22304a] bg-[#0b1322] p-3 font-mono text-[11px] leading-relaxed text-[#cbd5e1]">
              <div className="mb-1 flex items-center gap-1.5 font-sans text-[11px] font-semibold text-[#8c98af]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#8c5bf5]" />
                Add to <code className="text-white">.env.local</code> to enable
                Live Mode:
              </div>
              <div>HENRIK_API_KEY=your_henrikdev_key</div>
              <div>TWITCH_CLIENT_ID=your_twitch_client_id</div>
              <div>TWITCH_CLIENT_SECRET=your_twitch_client_secret</div>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
