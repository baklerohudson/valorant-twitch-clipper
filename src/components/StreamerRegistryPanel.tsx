"use client";

import { useEffect, useState } from "react";
import { Database, Plus, Search, ShieldBan, Trash2, XCircle } from "lucide-react";
import type {
  StreamerMapping,
  StreamerOptOut,
  StreamerRejection,
} from "@/lib/types";

export interface PrefillMappingDraft {
  riotId: string;
  puuid: string;
  twitchLogin: string;
}

interface StreamerRegistryPanelProps {
  prefill: PrefillMappingDraft | null;
  onMutated: () => void;
}

export function StreamerRegistryPanel({
  prefill,
  onMutated,
}: StreamerRegistryPanelProps) {
  const [mappings, setMappings] = useState<StreamerMapping[]>([]);
  const [optOuts, setOptOuts] = useState<StreamerOptOut[]>([]);
  const [rejections, setRejections] = useState<StreamerRejection[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    prefill
      ? `Prefilled ${prefill.riotId} from Match Diagnostics — enter their Twitch login and save, then re-scan!`
      : null
  );

  const [riotId, setRiotId] = useState(prefill?.riotId ?? "");
  const [puuid, setPuuid] = useState(prefill?.puuid ?? "");
  const [twitchLogin, setTwitchLogin] = useState(prefill?.twitchLogin ?? "");

  const [optLogin, setOptLogin] = useState("");
  const [optReason, setOptReason] = useState("");

  const loadAll = async (q = search) => {
    setLoading(true);
    try {
      const [mRes, oRes, rRes] = await Promise.all([
        fetch(`/api/mappings${q ? `?q=${encodeURIComponent(q)}` : ""}`),
        fetch("/api/opt-outs"),
        fetch("/api/rejections"),
      ]);
      const mData = (await mRes.json()) as { mappings?: StreamerMapping[] };
      const oData = (await oRes.json()) as { optOuts?: StreamerOptOut[] };
      const rData = (await rRes.json()) as {
        rejections?: StreamerRejection[];
      };
      setMappings(mData.mappings ?? []);
      setOptOuts(oData.optOuts ?? []);
      setRejections(rData.rejections ?? []);
    } catch {
      setError("Failed to load streamer registry from SQLite.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/mappings"),
      fetch("/api/opt-outs"),
      fetch("/api/rejections"),
    ])
      .then(async ([mRes, oRes, rRes]) => {
        const mData = (await mRes.json()) as { mappings?: StreamerMapping[] };
        const oData = (await oRes.json()) as { optOuts?: StreamerOptOut[] };
        const rData = (await rRes.json()) as {
          rejections?: StreamerRejection[];
        };
        if (!active) return;
        setMappings(mData.mappings ?? []);
        setOptOuts(oData.optOuts ?? []);
        setRejections(rData.rejections ?? []);
      })
      .catch(() => {
        if (active) setError("Failed to load streamer registry from SQLite.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAddMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/mappings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        riotId,
        puuid: puuid || undefined,
        twitchLogin,
      }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? "Failed to save mapping.");
      return;
    }
    setRiotId("");
    setPuuid("");
    setTwitchLogin("");
    setNotice("Mapping saved to SQLite. Re-run a scan to see it resolve!");
    await loadAll();
    onMutated();
  };

  const handleDeleteMapping = async (id: number) => {
    setError(null);
    await fetch(`/api/mappings/${id}`, { method: "DELETE" });
    await loadAll();
    onMutated();
  };

  const handleAddOptOut = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/opt-outs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ twitchLogin: optLogin, reason: optReason }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(data.error ?? "Failed to save opt-out.");
      return;
    }
    setOptLogin("");
    setOptReason("");
    setNotice("Opt-out added. That channel will now be excluded on scans.");
    await loadAll();
    onMutated();
  };

  const handleDeleteOptOut = async (login: string) => {
    await fetch(`/api/opt-outs/${encodeURIComponent(login)}`, {
      method: "DELETE",
    });
    await loadAll();
    onMutated();
  };

  const handleDeleteRejection = async (id: number) => {
    await fetch(`/api/rejections/${id}`, { method: "DELETE" });
    await loadAll();
    onMutated();
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#9146ff]/45 bg-[#9146ff]/12 px-4 py-2.5 text-xs text-[#e0d4ff]">
          {notice}
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-12">
        {/* Riot ID <-> Twitch Mappings */}
        <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#131722] p-5 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-white">
                <Database className="h-5 w-5 text-[#9146ff]" />
                Riot ID ↔ Twitch Mappings
              </h2>
              <p className="text-xs text-[#8f98ab]">
                Maps players whose Riot ID differs from their Twitch handle
                (Tier 1 PUUID + Tier 2 Riot ID lookup).
              </p>
            </div>
            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#6b758a]" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  const next = e.target.value;
                  setSearch(next);
                  void loadAll(next);
                }}
                placeholder="Search mappings…"
                className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#090b10] pr-3 pl-8 text-xs text-white placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none"
              />
            </div>
          </div>

          <form
            onSubmit={handleAddMapping}
            className="grid gap-2.5 rounded-xl border border-white/[0.08] bg-[#090b10]/70 p-3.5 sm:grid-cols-12"
          >
            <input
              type="text"
              value={riotId}
              onChange={(e) => setRiotId(e.target.value)}
              placeholder="Riot ID (e.g. JettMain#NA1)"
              required
              className="h-9 rounded-lg border border-white/[0.08] bg-[#131722] px-3 text-xs text-white placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none sm:col-span-4"
            />
            <input
              type="text"
              value={twitchLogin}
              onChange={(e) => setTwitchLogin(e.target.value)}
              placeholder="Twitch login (e.g. myfriend_tv)"
              required
              className="h-9 rounded-lg border border-white/[0.08] bg-[#131722] px-3 text-xs text-white placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none sm:col-span-3"
            />
            <input
              type="text"
              value={puuid}
              onChange={(e) => setPuuid(e.target.value)}
              placeholder="PUUID (optional)"
              className="h-9 rounded-lg border border-white/[0.08] bg-[#131722] px-3 font-mono text-[11px] text-white placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none sm:col-span-3"
            />
            <button
              type="submit"
              className="inline-flex h-9 items-center justify-center gap-1 rounded-lg bg-[#9146ff] px-3 text-xs font-semibold text-white transition hover:bg-[#9146ff] sm:col-span-2"
            >
              <Plus className="h-3.5 w-3.5" />
              Save
            </button>
          </form>

          <div className="overflow-x-auto rounded-lg border border-white/[0.08]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#090b10] text-[11px] font-medium text-[#8f98ab]">
                <tr>
                  <th className="px-3.5 py-2.5">Riot ID</th>
                  <th className="px-3.5 py-2.5">Twitch</th>
                  <th className="px-3.5 py-2.5">PUUID</th>
                  <th className="px-3.5 py-2.5">Source</th>
                  <th className="px-3.5 py-2.5 text-right">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]/70">
                {loading ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-6 text-center text-[#8f98ab]"
                    >
                      Loading mappings…
                    </td>
                  </tr>
                ) : mappings.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-6 text-center text-[#8f98ab]"
                    >
                      No mappings found.
                    </td>
                  </tr>
                ) : (
                  mappings.map((m) => (
                    <tr key={m.id} className="hover:bg-[#191f2d]/40">
                      <td className="px-3.5 py-2.5 font-semibold text-white">
                        {m.riotName}
                        <span className="text-[#6b758a]">#{m.riotTag}</span>
                      </td>
                      <td className="px-3.5 py-2.5 text-[#ccb7ff]">
                        @{m.twitchDisplayName || m.twitchLogin}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#8f98ab]">
                        {m.puuid || "—"}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <span className="rounded-md border border-white/[0.14] bg-[#191f2d] px-2 py-0.5 text-[10px] font-semibold uppercase text-[#b8c3d8]">
                          {m.source}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteMapping(m.id)}
                          className="rounded-md p-1.5 text-[#6b758a] transition hover:bg-rose-500/15 hover:text-rose-300"
                          aria-label={`Delete mapping ${m.riotName}#${m.riotTag}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Streamer Opt-Outs */}
        <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#131722] p-5 xl:col-span-4">
          <div>
            <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-white">
              <ShieldBan className="h-5 w-5 text-rose-400" />
              Streamer Opt-Outs
            </h2>
            <p className="text-xs text-[#8f98ab]">
              Channels listed here are blocked during matching and produce no
              clips.
            </p>
          </div>

          <form
            onSubmit={handleAddOptOut}
            className="space-y-2 rounded-xl border border-white/[0.08] bg-[#090b10]/70 p-3.5"
          >
            <input
              type="text"
              value={optLogin}
              onChange={(e) => setOptLogin(e.target.value)}
              placeholder="Twitch login (e.g. mooda)"
              required
              className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#131722] px-3 text-xs text-white placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none"
            />
            <input
              type="text"
              value={optReason}
              onChange={(e) => setOptReason(e.target.value)}
              placeholder="Reason (optional)"
              className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#131722] px-3 text-xs text-white placeholder-[#6b758a] focus:border-[#9146ff] focus:outline-none"
            />
            <button
              type="submit"
              className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-rose-500/20 text-xs font-semibold text-rose-200 ring-1 ring-rose-500/35 transition hover:bg-rose-500/30"
            >
              <ShieldBan className="h-3.5 w-3.5" />
              Add Opt-Out
            </button>
          </form>

          <div className="space-y-2">
            {optOuts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.08] p-4 text-center text-xs text-[#8f98ab]">
                No opted-out channels.
              </div>
            ) : (
              optOuts.map((o) => (
                <div
                  key={o.twitchLogin}
                  className="flex items-start justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#090b10]/80 p-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-rose-200">
                      @{o.twitchLogin}
                    </div>
                    <div className="truncate text-[11px] text-[#8f98ab]">
                      {o.reason || "Streamer opt-out"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteOptOut(o.twitchLogin)}
                    className="rounded-md p-1.5 text-[#6b758a] transition hover:bg-[#191f2d] hover:text-white"
                    aria-label={`Remove opt-out ${o.twitchLogin}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          {/* Dismissed Pairs ('Not Them') */}
          <div className="border-t border-white/[0.08] pt-4">
            <h3 className="flex items-center gap-2 text-sm font-bold text-white">
              <XCircle className="h-4 w-4 text-amber-400" />
              Dismissed Pairs (&quot;Not Them&quot;)
            </h3>
            <p className="mt-0.5 text-[11px] text-[#8f98ab]">
              Wrong player↔channel guesses permanently ignored on future scans.
            </p>
            <div className="mt-2.5 space-y-2">
              {rejections.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.08] p-3 text-center text-xs text-[#8f98ab]">
                  No dismissed pairs yet.
                </div>
              ) : (
                rejections.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#090b10]/80 px-3 py-2.5"
                  >
                    <div className="min-w-0 text-xs">
                      <span className="font-semibold text-white">
                        {r.riotName}#{r.riotTag}
                      </span>
                      <span className="mx-1.5 text-[#6b758a]">≠</span>
                      <span className="text-amber-200">@{r.twitchLogin}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteRejection(r.id)}
                      className="rounded-md p-1.5 text-[#6b758a] transition hover:bg-[#191f2d] hover:text-white"
                      aria-label={`Undo dismissal ${r.riotName}#${r.riotTag} not ${r.twitchLogin}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
