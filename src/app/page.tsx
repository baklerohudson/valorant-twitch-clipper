"use client";

import { useCallback, useEffect, useState } from "react";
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
  ProviderStatus,
  QueueFilter,
  Region,
  ScanResult,
  ValorantPlayer,
} from "@/lib/types";

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("scanner");
  const [status, setStatus] = useState<ProviderStatus | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<PrefillMappingDraft | null>(null);
  const [prefillKey, setPrefillKey] = useState(0);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/status");
      if (res.ok) {
        const data = (await res.json()) as ProviderStatus;
        setStatus(data);
      }
    } catch {
      // Ignore transient status fetch failure
    }
  }, []);

  const runScan = useCallback(
    async (params: {
      riotId: string;
      region: Region;
      mode: EngineMode;
      queueFilter?: QueueFilter;
      matchLimit?: number;
    }) => {
      setScanning(true);
      setScanError(null);
      try {
        const res = await fetch("/api/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(params),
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

  useEffect(() => {
    let active = true;

    fetch("/api/status")
      .then((res) => (res.ok ? res.json() : null))
      .then(async (data: ProviderStatus | null) => {
        if (!active) return;
        if (data) setStatus(data);

        if (data?.liveReady) {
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

  const handleQuickMapPlayer = useCallback((player: ValorantPlayer) => {
    setPrefill({
      riotId: `${player.name}#${player.tag}`,
      puuid: player.puuid,
      twitchLogin: "",
    });
    setPrefillKey((k) => k + 1);
    setActiveTab("registry");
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
    <div className="min-h-screen bg-[#0b1322]">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        status={status}
      />

      <main className="mx-auto max-w-[1360px] px-4 py-6 sm:px-6">
        {activeTab === "scanner" && (
          <ScannerWorkbench
            scanResult={scanResult}
            scanning={scanning}
            error={scanError}
            liveReady={status?.liveReady ?? false}
            onScan={runScan}
            onQuickMapPlayer={handleQuickMapPlayer}
          />
        )}

        {activeTab === "indexer" && <LiveIndexerPanel />}

        {activeTab === "registry" && (
          <StreamerRegistryPanel
            key={prefillKey}
            prefill={prefill}
            onMutated={refreshStatus}
          />
        )}

        {activeTab === "history" && (
          <ScanHistoryPanel onLoadScan={handleLoadScan} />
        )}
      </main>
    </div>
  );
}
