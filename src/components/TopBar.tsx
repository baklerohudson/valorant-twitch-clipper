"use client";

import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FolderArchive,
  KeyRound,
  Loader2,
  Play,
  Radar,
  ScanEye,
  ShieldCheck,
  Square,
} from "lucide-react";
import type { IndexerDaemonStatus, ProviderStatus } from "@/lib/types";

export type ActiveTab = "scanner" | "indexer" | "library";

interface TopBarProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  status: ProviderStatus | null;
  daemon: IndexerDaemonStatus | null;
  daemonBusy: boolean;
  onToggleDaemon: (action: "start" | "stop") => void;
}

export function TopBar({
  activeTab,
  onTabChange,
  status,
  daemon,
  daemonBusy,
  onToggleDaemon,
}: TopBarProps) {
  const [showEnvGuide, setShowEnvGuide] = useState(false);

  const liveReady = status?.liveReady ?? false;
  const twitchReady = status?.twitchConfigured ?? false;
  const running = Boolean(daemon?.running);

  const tabs: Array<{
    id: ActiveTab;
    label: string;
    icon: React.ReactNode;
    dot?: boolean;
  }> = [
    {
      id: "scanner",
      label: "Matches",
      icon: <Radar className="h-4 w-4" />,
    },
    {
      id: "indexer",
      label: "Live indexer",
      icon: <ScanEye className="h-4 w-4" />,
      dot: running,
    },
    {
      id: "library",
      label: "Library",
      icon: <FolderArchive className="h-4 w-4" />,
    },
  ];

  const daemonLabel = running
    ? daemon?.phase === "sweeping"
      ? "Sweeping"
      : daemon?.phase === "repolling"
        ? "Repolling"
        : `Indexing (${daemon?.totalFull5v5Captured ?? 0})`
    : "Start indexer";

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#0c0f15]/92 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1380px] items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => onTabChange("scanner")}
            className="flex items-center gap-2.5 text-left"
            title="Valorant Twitch Clipper"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/icon.svg"
              alt=""
              width={28}
              height={28}
              className="h-7 w-7 rounded-lg"
            />
            <span className="font-display text-xl font-bold tracking-wide text-[#f1f3f8]">
              VTC
            </span>
          </button>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Main">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onTabChange(tab.id)}
                  className={`relative flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                    active
                      ? "bg-white/[0.08] text-white"
                      : "text-[#8f98ab] hover:bg-white/[0.04] hover:text-[#f1f3f8]"
                  }`}
                >
                  {tab.icon}
                  {tab.label}
                  {tab.dot && (
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {twitchReady && (
            <button
              type="button"
              disabled={daemonBusy}
              onClick={() => onToggleDaemon(running ? "stop" : "start")}
              className={`hidden items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition sm:inline-flex disabled:opacity-60 ${
                running
                  ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20"
                  : "border-white/[0.1] bg-[#131722] text-[#e2e8f0] hover:border-white/[0.2] hover:bg-[#191f2d]"
              }`}
              title={
                running
                  ? "Stop background live Twitch indexer"
                  : "Start indexing all live English Valorant streams in the background"
              }
            >
              {daemonBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : running ? (
                <Square className="h-3 w-3 fill-current" />
              ) : (
                <Play className="h-3 w-3 fill-current text-[#9146ff]" />
              )}
              <span>{daemonLabel}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowEnvGuide((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              liveReady
                ? "border-white/[0.08] bg-[#131722] text-[#cbd5e1] hover:border-white/[0.18]"
                : "border-[#9146ff]/40 bg-[#9146ff]/15 text-[#dec9ff] hover:bg-[#9146ff]/25"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                liveReady ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
            <span className="hidden sm:inline">
              {liveReady ? "Live APIs" : "Demo mode"}
            </span>
            {showEnvGuide ? (
              <ChevronUp className="h-3.5 w-3.5 text-[#8f98ab]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-[#8f98ab]" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile navigation */}
      <div className="flex gap-1 border-t border-white/[0.06] px-4 py-1.5 md:hidden">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                active
                  ? "bg-white/[0.08] text-white"
                  : "text-[#8f98ab]"
              }`}
            >
              {tab.icon}
              {tab.label}
              {tab.dot && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
          );
        })}
      </div>

      {showEnvGuide && (
        <div className="border-t border-white/[0.08] bg-[#090b10]">
          <div className="mx-auto grid max-w-[1380px] gap-4 px-4 py-4 sm:px-6 md:grid-cols-2">
            <div className="space-y-2 text-xs text-[#cbd5e1]">
              <div className="flex items-center gap-2 font-semibold text-white">
                <KeyRound className="h-4 w-4 text-[#9146ff]" />
                API configuration
              </div>
              <div className="flex flex-wrap gap-2">
                <span
                  className={`rounded-md border px-2 py-1 ${
                    status?.henrikConfigured
                      ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200"
                      : "border-white/[0.08] bg-[#131722] text-[#8f98ab]"
                  }`}
                >
                  HenrikDev API:{" "}
                  {status?.henrikConfigured ? "Connected" : "Not set"}
                </span>
                <span
                  className={`rounded-md border px-2 py-1 ${
                    status?.twitchConfigured
                      ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200"
                      : "border-white/[0.08] bg-[#131722] text-[#8f98ab]"
                  }`}
                >
                  Twitch Helix API:{" "}
                  {status?.twitchConfigured ? "Connected" : "Not set"}
                </span>
              </div>
              <p className="text-[#8f98ab]">
                Both the background live HUD indexer and post-match clip scanner
                run inside this local server. Launch anytime with{" "}
                <code className="text-[#e2e8f0]">npm run app</code> or{" "}
                <code className="text-[#e2e8f0]">start-vtc.bat</code>.
              </p>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#131722] p-3 font-mono text-[11px] leading-relaxed text-[#cbd5e1]">
              <div className="mb-1 flex items-center gap-1.5 font-sans text-[11px] font-medium text-[#8f98ab]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#9146ff]" />
                Credentials in <code className="text-white">.env.local</code>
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
