"use client";

import { useCallback, useEffect, useState } from "react";
import { Database, History } from "lucide-react";
import { TopBar, type ActiveTab } from "@/components/TopBar";
import { ScannerWorkbench } from "@/components/ScannerWorkbench";
import { LiveIndexerPanel } from "@/components/LiveIndexerPanel";
import {
  StreamerRegistryPanel,
  type PrefillMappingDraft,
} from "@/components/StreamerRegistryPanel";
import { ScanHistoryPanel } from "@/components/ScanHistoryPanel";
import type {
  EngineMode,
  IndexerDaemonStatus,
  ProviderStatus,
  QueueFilter,
  Region,
  ScanResult,
  ValorantPlayer,
} from "@/lib/types";

const PREFS_KEY = "vtc:last-scan-prefs";

interface SavedPrefs {
  riotId?: string;
  region?: Region;
  queueFilter?: QueueFilter;
  matchLimit?: number;
}

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("scanner");
  const [librarySection, setLibrarySection] = useState<"registry" | "history">(
    "registry"
  );
  const [status, setStatus] = useState<ProviderStatus | null>(null);
  const [daemon, setDaemon] = useState<IndexerDaemonStatus | null>(null);
  const [daemonBusy, setDaemonBusy] = useState(false);

  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);

  const [lastScanParams, setLastScanParams] = useState<{
    riotId: string;
    region: Region;
    mode: EngineMode;
    queueFilter: QueueFilter;
    matchLimit: number;
  } | null>(null);
  const [savedPrefs, setSavedPrefs] = useState<SavedPrefs | null>(null);
  const [autoScanEnabled, setAutoScanEnabled] = useState(false);

  const [prefill, setPrefill] = useState<PrefillMappingDraft | null>(null);
  const [prefillKey, setPrefillKey] = useState(0);

  const refreshStatus = useCallback(async () => {
    try {
      const [sRes, dRes] = await Promise.all([
        fetch("/api/status"),
        fetch("/api/indexer/daemon"),
      ]);
      if (sRes.ok) {
        setStatus((await sRes.json()) as ProviderStatus);
      }
      if (dRes.ok) {
        setDaemon((await dRes.json()) as IndexerDaemonStatus);
      }
    } catch {
      // Ignore transient status fetch failure
    }
  }, []);

  const toggleDaemon = useCallback(
    async (
      action: "start" | "stop",
      opts?: {
        language?: string;
        maxStreams?: number;
        intervalSec?: number;
        repollSec?: number;
      }
    ) => {
      setDaemonBusy(true);
      try {
        const res = await fetch("/api/indexer/daemon", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...opts }),
        });
        const data = (await res.json()) as IndexerDaemonStatus & {
          error?: string;
        };
        if (res.ok) {
          setDaemon(data);
        } else {
          setScanError(data.error ?? "Could not update background indexer.");
        }
      } catch {
        setScanError("Network error while updating background indexer.");
      } finally {
        setDaemonBusy(false);
      }
    },
    []
  );

  const runScan = useCallback(
    async (params: {
      riotId: string;
      region: Region;
      mode: EngineMode;
      queueFilter?: QueueFilter;
      matchLimit?: number;
    }) => {
      const cleanId = params.riotId.trim();
      if (!cleanId) return;

      const normalized = {
        riotId: cleanId,
        region: params.region,
        mode: params.mode,
        queueFilter: params.queueFilter ?? "competitive",
        matchLimit: params.matchLimit ?? 25,
      };
      setLastScanParams(normalized);
      try {
        window.localStorage.setItem(
          PREFS_KEY,
          JSON.stringify({
            riotId: normalized.riotId,
            region: normalized.region,
            queueFilter: normalized.queueFilter,
            matchLimit: normalized.matchLimit,
          })
        );
      } catch {
        // Ignore storage errors
      }

      setScanning(true);
      setScanError(null);
      try {
        const res = await fetch("/api/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(normalized),
        });
        const data = (await res.json()) as ScanResult & { error?: string };
        if (!res.ok) {
          setScanError(data.error ?? "Scan failed.");
          return;
        }
        setScanResult(data);
        void refreshStatus();
      } catch {
        setScanError("Network error while communicating with /api/scan.");
      } finally {
        setScanning(false);
      }
    },
    [refreshStatus]
  );

  // Initial load: API status, daemon status, and saved form preferences
  useEffect(() => {
    let active = true;

    let prefs: SavedPrefs | null = null;
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      if (raw) {
        prefs = JSON.parse(raw) as SavedPrefs;
      }
    } catch {
      prefs = null;
    }

    Promise.all([
      fetch("/api/status").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/indexer/daemon").then((r) => (r.ok ? r.json() : null)),
    ])
      .then(async ([statusData, daemonData]: [ProviderStatus | null, IndexerDaemonStatus | null]) => {
        if (!active) return;
        if (prefs) setSavedPrefs(prefs);
        if (statusData) setStatus(statusData);
        if (daemonData) setDaemon(daemonData);

        if (statusData?.liveReady) {
          setScanning(false);
          return;
        }

        const res = await fetch("/api/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            riotId: "DemoPlayer#NA1",
            region: "na",
            mode: "demo",
          }),
        });
        const scanData = (await res.json()) as ScanResult & { error?: string };
        if (!active) return;
        if (!res.ok) {
          setScanError(scanData.error ?? "Scan failed.");
          return;
        }
        setScanResult(scanData);
        const sRes = await fetch("/api/status");
        if (active && sRes.ok) {
          setStatus((await sRes.json()) as ProviderStatus);
        }
      })
      .catch(() => {
        if (active) {
          setScanError("Network error while communicating with /api/scan.");
        }
      })
      .finally(() => {
        if (active) setScanning(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Poll daemon status every 4s while running so the top bar and indexer stay live
  useEffect(() => {
    if (!daemon?.running) return;
    const id = window.setInterval(() => {
      fetch("/api/indexer/daemon")
        .then((r) => (r.ok ? r.json() : null))
        .then((data: IndexerDaemonStatus | null) => {
          if (data) setDaemon(data);
        })
        .catch(() => {
          // Ignore transient poll errors
        });
    }, 4000);
    return () => window.clearInterval(id);
  }, [daemon?.running]);

  // After-match auto-scan every 3 minutes when enabled
  useEffect(() => {
    if (!autoScanEnabled || !lastScanParams?.riotId) return;
    const id = window.setInterval(() => {
      void runScan(lastScanParams);
    }, 180_000);
    return () => window.clearInterval(id);
  }, [autoScanEnabled, lastScanParams, runScan]);

  const handleQuickMapPlayer = useCallback((player: ValorantPlayer) => {
    setPrefill({
      riotId: `${player.name}#${player.tag}`,
      puuid: player.puuid,
      twitchLogin: "",
    });
    setPrefillKey((k) => k + 1);
    setLibrarySection("registry");
    setActiveTab("library");
  }, []);

  const handleLoadScan = useCallback(async (scanId: string) => {
    setScanError(null);
    const res = await fetch(`/api/scans/${encodeURIComponent(scanId)}`);
    if (!res.ok) {
      setScanError("Could not load saved scan.");
      return;
    }
    const data = (await res.json()) as ScanResult;
    setScanResult(data);
    setActiveTab("scanner");
  }, []);

  return (
    <div className="min-h-screen bg-[#0c0f15]">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        status={status}
        daemon={daemon}
        daemonBusy={daemonBusy}
        onToggleDaemon={(action) => void toggleDaemon(action)}
      />

      <main className="mx-auto max-w-[1380px] px-4 py-5 sm:px-6">
        {activeTab === "scanner" && (
          <ScannerWorkbench
            key={savedPrefs ? "prefs-loaded" : "prefs-init"}
            scanResult={scanResult}
            scanning={scanning}
            error={scanError}
            liveReady={status?.liveReady ?? false}
            twitchReady={status?.twitchConfigured ?? false}
            daemon={daemon}
            daemonBusy={daemonBusy}
            autoScanEnabled={autoScanEnabled}
            initialPrefs={savedPrefs}
            onToggleAutoScan={() => setAutoScanEnabled((v) => !v)}
            onToggleDaemon={(action) => void toggleDaemon(action)}
            onOpenIndexer={() => setActiveTab("indexer")}
            onScan={runScan}
            onQuickMapPlayer={handleQuickMapPlayer}
          />
        )}

        {activeTab === "indexer" && (
          <LiveIndexerPanel
            daemon={daemon}
            daemonBusy={daemonBusy}
            twitchReady={status?.twitchConfigured ?? false}
            onToggleDaemon={toggleDaemon}
          />
        )}

        {activeTab === "library" && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="font-display text-3xl font-bold tracking-wide text-white">
                Library
              </h1>
              <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#131722] p-1">
                <button
                  type="button"
                  onClick={() => setLibrarySection("registry")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    librarySection === "registry"
                      ? "bg-white/[0.1] text-white"
                      : "text-[#8f98ab] hover:text-white"
                  }`}
                >
                  <Database className="h-3.5 w-3.5" />
                  Streamer registry
                </button>
                <button
                  type="button"
                  onClick={() => setLibrarySection("history")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    librarySection === "history"
                      ? "bg-white/[0.1] text-white"
                      : "text-[#8f98ab] hover:text-white"
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  Scan history
                </button>
              </div>
            </div>

            {librarySection === "registry" ? (
              <StreamerRegistryPanel
                key={prefillKey}
                prefill={prefill}
                onMutated={refreshStatus}
              />
            ) : (
              <ScanHistoryPanel onLoadScan={handleLoadScan} />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
