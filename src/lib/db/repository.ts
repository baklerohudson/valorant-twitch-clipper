import type {
  EffectiveMode,
  IndexerSweepSummary,
  Region,
  ScanResult,
  ScanRunSummaryRow,
  StreamHudSnapshot,
  StreamerMapping,
  StreamerOptOut,
  StreamerRejection,
  TwitchChannelSignals,
  TwitchUser,
  TwitchVod,
  ValorantMatch,
  VodVerificationResult,
} from "@/lib/types";
import type { DatabaseSyncInstance } from "@/lib/db";

interface MappingRow {
  id: number;
  puuid: string | null;
  riot_name: string;
  riot_tag: string;
  riot_id_norm: string;
  twitch_login: string;
  twitch_user_id: string | null;
  twitch_display_name: string | null;
  source: "seed" | "manual" | "verified" | "visual_match";
  confidence: number;
  created_at: string;
}

interface OptOutRow {
  twitch_login: string;
  reason: string | null;
  created_at: string;
}

interface ScanSummaryDbRow {
  id: string;
  riot_name: string;
  riot_tag: string;
  puuid: string;
  region: string;
  effective_mode: string;
  matches_scanned: number;
  streamers_found: number;
  clips_found: number;
  duration_ms: number;
  created_at: string;
}

function mapRowToMapping(row: MappingRow): StreamerMapping {
  return {
    id: row.id,
    puuid: row.puuid,
    riotName: row.riot_name,
    riotTag: row.riot_tag,
    riotIdNorm: row.riot_id_norm,
    twitchLogin: row.twitch_login,
    twitchUserId: row.twitch_user_id,
    twitchDisplayName: row.twitch_display_name,
    source: row.source,
    confidence: row.confidence,
    createdAt: row.created_at,
  };
}

function normalizeRiotKey(riotName: string, riotTag: string): string {
  return `${riotName.trim().toLowerCase()}#${riotTag.trim().toLowerCase()}`;
}

export interface UpsertMappingInput {
  puuid?: string | null;
  riotName: string;
  riotTag: string;
  twitchLogin: string;
  twitchUserId?: string | null;
  twitchDisplayName?: string | null;
  source?: "seed" | "manual" | "verified" | "visual_match";
  confidence?: number;
}

export class KlipsRepository {
  constructor(private readonly db: DatabaseSyncInstance) {}

  listMappings(search?: string): StreamerMapping[] {
    const q = search?.trim().toLowerCase();
    if (!q) {
      const rows = this.db
        .prepare("SELECT * FROM streamer_mappings ORDER BY id DESC")
        .all() as unknown as MappingRow[];
      return rows.map(mapRowToMapping);
    }

    const like = `%${q}%`;
    const rows = this.db
      .prepare(
        `SELECT * FROM streamer_mappings
         WHERE LOWER(riot_id_norm) LIKE ?
            OR LOWER(twitch_login) LIKE ?
            OR LOWER(COALESCE(twitch_display_name, '')) LIKE ?
            OR LOWER(COALESCE(puuid, '')) LIKE ?
         ORDER BY id DESC`
      )
      .all(like, like, like, like) as unknown as MappingRow[];
    return rows.map(mapRowToMapping);
  }

  findMappingByPuuid(puuid: string): StreamerMapping | null {
    if (!puuid) return null;
    const row = this.db
      .prepare("SELECT * FROM streamer_mappings WHERE puuid = ? LIMIT 1")
      .get(puuid) as unknown as MappingRow | undefined;
    return row ? mapRowToMapping(row) : null;
  }

  findMappingByRiotId(riotName: string, riotTag: string): StreamerMapping | null {
    const norm = normalizeRiotKey(riotName, riotTag);
    const row = this.db
      .prepare("SELECT * FROM streamer_mappings WHERE riot_id_norm = ? LIMIT 1")
      .get(norm) as unknown as MappingRow | undefined;
    return row ? mapRowToMapping(row) : null;
  }

  findMappingByTwitchLogin(twitchLogin: string): StreamerMapping | null {
    const login = twitchLogin.trim().toLowerCase();
    if (!login) return null;
    const row = this.db
      .prepare(
        "SELECT * FROM streamer_mappings WHERE LOWER(twitch_login) = ? LIMIT 1"
      )
      .get(login) as unknown as MappingRow | undefined;
    return row ? mapRowToMapping(row) : null;
  }

  upsertMapping(input: UpsertMappingInput): StreamerMapping {
    const riotName = input.riotName.trim();
    const riotTag = input.riotTag.trim();
    const norm = normalizeRiotKey(riotName, riotTag);
    const twitchLogin = input.twitchLogin.trim().toLowerCase();
    const puuid = input.puuid?.trim() || null;
    const twitchUserId = input.twitchUserId?.trim() || null;
    const twitchDisplayName =
      input.twitchDisplayName?.trim() || input.twitchLogin.trim();
    const source = input.source ?? "manual";
    const confidence = input.confidence ?? (puuid ? 1.0 : 0.98);
    const now = new Date().toISOString();

    const existing = this.db
      .prepare("SELECT id FROM streamer_mappings WHERE riot_id_norm = ?")
      .get(norm) as { id: number } | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE streamer_mappings
           SET puuid = COALESCE(?, puuid),
               riot_name = ?,
               riot_tag = ?,
               twitch_login = ?,
               twitch_user_id = COALESCE(?, twitch_user_id),
               twitch_display_name = ?,
               source = ?,
               confidence = ?
           WHERE id = ?`
        )
        .run(
          puuid,
          riotName,
          riotTag,
          twitchLogin,
          twitchUserId,
          twitchDisplayName,
          source,
          confidence,
          existing.id
        );
      const updated = this.db
        .prepare("SELECT * FROM streamer_mappings WHERE id = ?")
        .get(existing.id) as unknown as MappingRow;
      return mapRowToMapping(updated);
    }

    const res = this.db
      .prepare(
        `INSERT INTO streamer_mappings (
          puuid, riot_name, riot_tag, riot_id_norm, twitch_login, twitch_user_id,
          twitch_display_name, source, confidence, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        puuid,
        riotName,
        riotTag,
        norm,
        twitchLogin,
        twitchUserId,
        twitchDisplayName,
        source,
        confidence,
        now
      );

    const created = this.db
      .prepare("SELECT * FROM streamer_mappings WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as unknown as MappingRow;
    return mapRowToMapping(created);
  }

  deleteMapping(id: number): boolean {
    const res = this.db
      .prepare("DELETE FROM streamer_mappings WHERE id = ?")
      .run(id);
    return Number(res.changes) > 0;
  }

  listOptOuts(): StreamerOptOut[] {
    const rows = this.db
      .prepare("SELECT * FROM streamer_opt_outs ORDER BY created_at DESC")
      .all() as unknown as OptOutRow[];
    return rows.map((r) => ({
      twitchLogin: r.twitch_login,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }

  isOptedOut(twitchLogin: string): boolean {
    const login = twitchLogin.trim().toLowerCase();
    if (!login) return false;
    const row = this.db
      .prepare(
        "SELECT 1 AS found FROM streamer_opt_outs WHERE LOWER(twitch_login) = ? LIMIT 1"
      )
      .get(login) as { found: number } | undefined;
    return Boolean(row);
  }

  addOptOut(twitchLogin: string, reason?: string | null): StreamerOptOut {
    const login = twitchLogin.trim().toLowerCase();
    const cleanReason = reason?.trim() || null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO streamer_opt_outs (twitch_login, reason, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(twitch_login) DO UPDATE SET reason = excluded.reason, created_at = excluded.created_at`
      )
      .run(login, cleanReason, now);
    return {
      twitchLogin: login,
      reason: cleanReason,
      createdAt: now,
    };
  }

  removeOptOut(twitchLogin: string): boolean {
    const login = twitchLogin.trim().toLowerCase();
    const res = this.db
      .prepare("DELETE FROM streamer_opt_outs WHERE LOWER(twitch_login) = ?")
      .run(login);
    return Number(res.changes) > 0;
  }

  saveScanRun(result: ScanResult): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO scan_runs (
          id, riot_name, riot_tag, puuid, region, effective_mode,
          matches_scanned, streamers_found, clips_found, duration_ms, created_at, result_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        result.scanId,
        result.account.name,
        result.account.tag,
        result.account.puuid,
        result.account.region,
        result.effectiveMode,
        result.summary.matchesScanned,
        result.summary.totalStreamersFound,
        result.summary.totalClipsFound,
        result.durationMs,
        result.scannedAtIso,
        JSON.stringify(result)
      );
  }

  listScanRuns(limit = 20): ScanRunSummaryRow[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, riot_name, riot_tag, puuid, region, effective_mode,
                matches_scanned, streamers_found, clips_found, duration_ms, created_at
         FROM scan_runs
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(safeLimit) as unknown as ScanSummaryDbRow[];

    return rows.map((r) => ({
      id: r.id,
      riotName: r.riot_name,
      riotTag: r.riot_tag,
      puuid: r.puuid,
      region: r.region as Region,
      effectiveMode: r.effective_mode as EffectiveMode,
      matchesScanned: r.matches_scanned,
      streamersFound: r.streamers_found,
      clipsFound: r.clips_found,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
    }));
  }

  getScanRun(id: string): ScanResult | null {
    const row = this.db
      .prepare("SELECT result_json FROM scan_runs WHERE id = ? LIMIT 1")
      .get(id) as { result_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.result_json) as ScanResult;
    } catch {
      return null;
    }
  }

  getCachedVods(twitchUserId: string, maxAgeMs: number): TwitchVod[] | null {
    const row = this.db
      .prepare(
        "SELECT fetched_at, vods_json FROM twitch_vod_cache WHERE twitch_user_id = ? LIMIT 1"
      )
      .get(twitchUserId) as
      | { fetched_at: number; vods_json: string }
      | undefined;
    if (!row) return null;
    if (Date.now() - row.fetched_at > maxAgeMs) return null;
    try {
      return JSON.parse(row.vods_json) as TwitchVod[];
    } catch {
      return null;
    }
  }

  setCachedVods(twitchUserId: string, vods: TwitchVod[]): void {
    this.db
      .prepare(
        `INSERT INTO twitch_vod_cache (twitch_user_id, fetched_at, vods_json)
         VALUES (?, ?, ?)
         ON CONFLICT(twitch_user_id) DO UPDATE SET fetched_at = excluded.fetched_at, vods_json = excluded.vods_json`
      )
      .run(twitchUserId, Date.now(), JSON.stringify(vods));
  }

  getCounts(): {
    mappingCount: number;
    optOutCount: number;
    scanCount: number;
  } {
    const mappings = this.db
      .prepare("SELECT COUNT(*) AS count FROM streamer_mappings")
      .get() as { count: number };
    const optOuts = this.db
      .prepare("SELECT COUNT(*) AS count FROM streamer_opt_outs")
      .get() as { count: number };
    const scans = this.db
      .prepare("SELECT COUNT(*) AS count FROM scan_runs")
      .get() as { count: number };
    return {
      mappingCount: mappings.count,
      optOutCount: optOuts.count,
      scanCount: scans.count,
    };
  }

  insertHudSnapshots(snapshots: Omit<StreamHudSnapshot, "id">[]): void {
    if (!snapshots.length) return;
    const stmt = this.db.prepare(`
      INSERT INTO stream_hud_snapshots (
        stream_id, twitch_user_id, twitch_login, twitch_display_name,
        stream_title, language, viewer_count, captured_at_ms,
        in_game, hud_confidence, left_agents_json, right_agents_json,
        left_score, right_score, thumbnail_url
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const s of snapshots) {
      stmt.run(
        s.streamId,
        s.twitchUserId,
        s.twitchLogin.toLowerCase(),
        s.twitchDisplayName,
        s.streamTitle,
        s.language,
        s.viewerCount,
        s.capturedAtMs,
        s.inGame ? 1 : 0,
        s.hudConfidence,
        JSON.stringify(s.leftAgents),
        JSON.stringify(s.rightAgents),
        s.leftScore,
        s.rightScore,
        s.thumbnailUrl
      );
    }
  }

  private mapHudRow(row: {
    id: number;
    stream_id: string;
    twitch_user_id: string;
    twitch_login: string;
    twitch_display_name: string;
    stream_title: string;
    language: string;
    viewer_count: number;
    captured_at_ms: number;
    in_game: number;
    hud_confidence: number;
    left_agents_json: string;
    right_agents_json: string;
    left_score: number | null;
    right_score: number | null;
    thumbnail_url: string;
  }): StreamHudSnapshot {
    let leftAgents: string[] = [];
    let rightAgents: string[] = [];
    try {
      leftAgents = JSON.parse(row.left_agents_json) as string[];
    } catch {
      leftAgents = [];
    }
    try {
      rightAgents = JSON.parse(row.right_agents_json) as string[];
    } catch {
      rightAgents = [];
    }
    return {
      id: row.id,
      streamId: row.stream_id,
      twitchUserId: row.twitch_user_id,
      twitchLogin: row.twitch_login,
      twitchDisplayName: row.twitch_display_name,
      streamTitle: row.stream_title,
      language: row.language,
      viewerCount: row.viewer_count,
      capturedAtMs: row.captured_at_ms,
      inGame: row.in_game === 1,
      hudConfidence: row.hud_confidence,
      leftAgents,
      rightAgents,
      leftScore: row.left_score,
      rightScore: row.right_score,
      thumbnailUrl: row.thumbnail_url,
    };
  }

  queryInGameSnapshotsInWindow(
    startMs: number,
    endMs: number
  ): StreamHudSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM stream_hud_snapshots
         WHERE in_game = 1
           AND captured_at_ms >= ?
           AND captured_at_ms <= ?
         ORDER BY captured_at_ms ASC`
      )
      .all(startMs, endMs) as unknown as Parameters<
      KlipsRepository["mapHudRow"]
    >[0][];
    return rows.map((r) => this.mapHudRow(r));
  }

  listRecentHudSnapshots(
    limit = 40,
    inGameOnly = true
  ): StreamHudSnapshot[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const sql = inGameOnly
      ? `SELECT * FROM stream_hud_snapshots WHERE in_game = 1 ORDER BY captured_at_ms DESC LIMIT ?`
      : `SELECT * FROM stream_hud_snapshots ORDER BY captured_at_ms DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(safeLimit) as unknown as Parameters<
      KlipsRepository["mapHudRow"]
    >[0][];
    return rows.map((r) => this.mapHudRow(r));
  }

  listFilteredHudSnapshots(options: {
    search?: string;
    agents?: string[];
    teamA?: string[];
    teamB?: string[];
    mode?: "all" | "any";
    windowMinutes?: number;
    dedupeByStreamer?: boolean;
    limit?: number;
    page?: number;
    pageSize?: number;
  }): {
    snapshots: StreamHudSnapshot[];
    totalMatches: number;
    page: number;
    pageSize: number;
    totalPages: number;
  } {
    const norm = (name: string) =>
      name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

    const q = (options.search ?? "").trim().toLowerCase().replace(/^@+/, "");
    const agents = (options.agents ?? []).map(norm).filter(Boolean);
    const teamA = (options.teamA ?? []).map(norm).filter(Boolean);
    const teamB = (options.teamB ?? []).map(norm).filter(Boolean);
    const mode = options.mode === "any" ? "any" : "all";
    const windowMinutes =
      typeof options.windowMinutes === "number" && options.windowMinutes > 0
        ? options.windowMinutes
        : 0;
    const dedupeByStreamer = options.dedupeByStreamer ?? true;
    const effectivePageSize =
      options.pageSize !== undefined
        ? Math.max(10, Math.min(100, Math.floor(options.pageSize)))
        : Math.max(1, Math.min(200, Math.floor(options.limit ?? 60)));

    const rows = (
      windowMinutes > 0
        ? this.db
            .prepare(
              `SELECT * FROM stream_hud_snapshots
               WHERE in_game = 1 AND captured_at_ms >= ?
               ORDER BY captured_at_ms DESC`
            )
            .all(Date.now() - windowMinutes * 60_000)
        : this.db
            .prepare(
              `SELECT * FROM stream_hud_snapshots
               WHERE in_game = 1
               ORDER BY captured_at_ms DESC`
            )
            .all()
    ) as unknown as Parameters<KlipsRepository["mapHudRow"]>[0][];

    const matched: StreamHudSnapshot[] = [];
    const seenLogins = new Set<string>();

    for (const row of rows) {
      const snap = this.mapHudRow(row);
      if (q) {
        const haystack =
          `${snap.twitchLogin} ${snap.twitchDisplayName} ${snap.streamTitle}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      const leftSet = new Set(snap.leftAgents.map(norm).filter(Boolean));
      const rightSet = new Set(snap.rightAgents.map(norm).filter(Boolean));

      if (agents.length > 0) {
        const allSet = new Set([...leftSet, ...rightSet]);
        const ok =
          mode === "any"
            ? agents.some((a) => allSet.has(a))
            : agents.every((a) => allSet.has(a));
        if (!ok) continue;
      }

      if (teamA.length > 0 || teamB.length > 0) {
        const normal =
          teamA.every((a) => leftSet.has(a)) &&
          teamB.every((a) => rightSet.has(a));
        const flipped =
          teamA.every((a) => rightSet.has(a)) &&
          teamB.every((a) => leftSet.has(a));
        if (!normal && !flipped) continue;
      }

      if (dedupeByStreamer) {
        const loginKey = snap.twitchLogin.toLowerCase();
        if (seenLogins.has(loginKey)) continue;
        seenLogins.add(loginKey);
      }

      matched.push(snap);
    }

    const totalMatches = matched.length;
    const totalPages = Math.max(1, Math.ceil(totalMatches / effectivePageSize));
    const safePage = Math.max(
      1,
      Math.min(totalPages, Math.floor(options.page ?? 1))
    );
    const start = (safePage - 1) * effectivePageSize;

    return {
      snapshots: matched.slice(start, start + effectivePageSize),
      totalMatches,
      page: safePage,
      pageSize: effectivePageSize,
      totalPages,
    };
  }

  pruneOldSnapshots(olderThanMs: number): number {
    const res = this.db
      .prepare("DELETE FROM stream_hud_snapshots WHERE captured_at_ms < ?")
      .run(olderThanMs);
    return Number(res.changes);
  }

  saveIndexerSweep(sweep: IndexerSweepSummary): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO indexer_sweeps (
          id, language, streams_fetched, thumbnails_analyzed,
          in_game_detected, duration_ms, started_at, finished_at, error
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sweep.id,
        sweep.language,
        sweep.streamsFetched,
        sweep.thumbnailsAnalyzed,
        sweep.inGameDetected,
        sweep.durationMs,
        sweep.startedAt,
        sweep.finishedAt,
        sweep.error
      );
  }

  listIndexerSweeps(limit = 15): IndexerSweepSummary[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM indexer_sweeps ORDER BY started_at DESC LIMIT ?`
      )
      .all(safeLimit) as unknown as Array<{
      id: string;
      language: string;
      streams_fetched: number;
      thumbnails_analyzed: number;
      in_game_detected: number;
      duration_ms: number;
      started_at: string;
      finished_at: string;
      error: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      language: r.language,
      streamsFetched: r.streams_fetched,
      thumbnailsAnalyzed: r.thumbnails_analyzed,
      inGameDetected: r.in_game_detected,
      durationMs: r.duration_ms,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      error: r.error,
    }));
  }

  getIndexerStats(): {
    totalSnapshots: number;
    inGameSnapshots: number;
    uniqueStreamersIndexed: number;
  } {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN in_game = 1 THEN 1 ELSE 0 END), 0) AS in_game,
           COUNT(DISTINCT CASE WHEN in_game = 1 THEN twitch_login END) AS uniq
         FROM stream_hud_snapshots`
      )
      .get() as { total: number; in_game: number; uniq: number };
    return {
      totalSnapshots: row.total ?? 0,
      inGameSnapshots: row.in_game ?? 0,
      uniqueStreamersIndexed: row.uniq ?? 0,
    };
  }

  isRejectedPair(
    puuid: string | null | undefined,
    riotName: string,
    riotTag: string,
    twitchLogin: string
  ): boolean {
    const login = twitchLogin.trim().toLowerCase();
    const norm = normalizeRiotKey(riotName, riotTag);
    if (!login) return false;
    if (puuid && puuid.trim()) {
      const row = this.db
        .prepare(
          `SELECT 1 AS found FROM streamer_rejections
           WHERE LOWER(twitch_login) = ?
             AND (puuid = ? OR riot_id_norm = ?)
           LIMIT 1`
        )
        .get(login, puuid.trim(), norm) as { found: number } | undefined;
      return Boolean(row);
    }
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM streamer_rejections
         WHERE LOWER(twitch_login) = ? AND riot_id_norm = ?
         LIMIT 1`
      )
      .get(login, norm) as { found: number } | undefined;
    return Boolean(row);
  }

  addRejection(input: {
    puuid?: string | null;
    riotName: string;
    riotTag: string;
    twitchLogin: string;
  }): StreamerRejection {
    const riotName = input.riotName.trim();
    const riotTag = input.riotTag.trim();
    const norm = normalizeRiotKey(riotName, riotTag);
    const twitchLogin = input.twitchLogin.trim().toLowerCase();
    const puuid = input.puuid?.trim() || null;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO streamer_rejections (
          puuid, riot_name, riot_tag, riot_id_norm, twitch_login, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(riot_id_norm, twitch_login) DO UPDATE SET
          puuid = COALESCE(excluded.puuid, puuid),
          created_at = excluded.created_at`
      )
      .run(puuid, riotName, riotTag, norm, twitchLogin, now);

    const row = this.db
      .prepare(
        `SELECT * FROM streamer_rejections
         WHERE riot_id_norm = ? AND LOWER(twitch_login) = ? LIMIT 1`
      )
      .get(norm, twitchLogin) as unknown as {
      id: number;
      puuid: string | null;
      riot_name: string;
      riot_tag: string;
      riot_id_norm: string;
      twitch_login: string;
      created_at: string;
    };

    return {
      id: row.id,
      puuid: row.puuid,
      riotName: row.riot_name,
      riotTag: row.riot_tag,
      riotIdNorm: row.riot_id_norm,
      twitchLogin: row.twitch_login,
      createdAt: row.created_at,
    };
  }

  listRejections(): StreamerRejection[] {
    const rows = this.db
      .prepare("SELECT * FROM streamer_rejections ORDER BY created_at DESC")
      .all() as unknown as Array<{
      id: number;
      puuid: string | null;
      riot_name: string;
      riot_tag: string;
      riot_id_norm: string;
      twitch_login: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      puuid: r.puuid,
      riotName: r.riot_name,
      riotTag: r.riot_tag,
      riotIdNorm: r.riot_id_norm,
      twitchLogin: r.twitch_login,
      createdAt: r.created_at,
    }));
  }

  deleteRejection(id: number): boolean {
    const res = this.db
      .prepare("DELETE FROM streamer_rejections WHERE id = ?")
      .run(id);
    return Number(res.changes) > 0;
  }

  getCachedVodVerification(
    vodId: string,
    maxAgeMs: number
  ): VodVerificationResult | null {
    const row = this.db
      .prepare(
        "SELECT checked_at, result_json FROM vod_verification_cache WHERE vod_id = ? LIMIT 1"
      )
      .get(vodId) as { checked_at: number; result_json: string } | undefined;
    if (!row) return null;
    if (Date.now() - row.checked_at > maxAgeMs) return null;
    try {
      return JSON.parse(row.result_json) as VodVerificationResult;
    } catch {
      return null;
    }
  }

  setCachedVodVerification(result: VodVerificationResult): void {
    this.db
      .prepare(
        `INSERT INTO vod_verification_cache (vod_id, checked_at, result_json)
         VALUES (?, ?, ?)
         ON CONFLICT(vod_id) DO UPDATE SET
           checked_at = excluded.checked_at,
           result_json = excluded.result_json`
      )
      .run(result.vodId, Date.now(), JSON.stringify(result));
  }

  getCachedChannelSignals(
    userId: string,
    maxAgeMs: number
  ): TwitchChannelSignals | null {
    const row = this.db
      .prepare(
        "SELECT fetched_at, info_json FROM twitch_channel_cache WHERE twitch_user_id = ? LIMIT 1"
      )
      .get(userId) as { fetched_at: number; info_json: string } | undefined;
    if (!row) return null;
    if (Date.now() - row.fetched_at > maxAgeMs) return null;
    try {
      return JSON.parse(row.info_json) as TwitchChannelSignals;
    } catch {
      return null;
    }
  }

  setCachedChannelSignals(signals: TwitchChannelSignals): void {
    this.db
      .prepare(
        `INSERT INTO twitch_channel_cache (twitch_user_id, fetched_at, info_json)
         VALUES (?, ?, ?)
         ON CONFLICT(twitch_user_id) DO UPDATE SET
           fetched_at = excluded.fetched_at,
           info_json = excluded.info_json`
      )
      .run(signals.userId, Date.now(), JSON.stringify(signals));
  }

  getCachedValorantMatch(matchId: string): ValorantMatch | null {
    const row = this.db
      .prepare(
        "SELECT match_json FROM valorant_match_cache WHERE match_id = ? LIMIT 1"
      )
      .get(matchId) as { match_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.match_json) as ValorantMatch;
    } catch {
      return null;
    }
  }

  setCachedValorantMatch(region: string, match: ValorantMatch): void {
    this.db
      .prepare(
        `INSERT INTO valorant_match_cache (match_id, region, fetched_at, match_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(match_id) DO UPDATE SET
           fetched_at = excluded.fetched_at,
           match_json = excluded.match_json`
      )
      .run(match.matchId, region.toLowerCase(), Date.now(), JSON.stringify(match));
  }

  getCachedTwitchSearch(
    queryNorm: string,
    maxAgeMs: number
  ): TwitchUser[] | null {
    const q = queryNorm.trim().toLowerCase();
    const row = this.db
      .prepare(
        "SELECT fetched_at, users_json FROM twitch_search_cache WHERE query_norm = ? LIMIT 1"
      )
      .get(q) as { fetched_at: number; users_json: string } | undefined;
    if (!row) return null;
    if (Date.now() - row.fetched_at > maxAgeMs) return null;
    try {
      return JSON.parse(row.users_json) as TwitchUser[];
    } catch {
      return null;
    }
  }

  setCachedTwitchSearch(queryNorm: string, users: TwitchUser[]): void {
    const q = queryNorm.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO twitch_search_cache (query_norm, fetched_at, users_json)
         VALUES (?, ?, ?)
         ON CONFLICT(query_norm) DO UPDATE SET
           fetched_at = excluded.fetched_at,
           users_json = excluded.users_json`
      )
      .run(q, Date.now(), JSON.stringify(users));
  }
}
