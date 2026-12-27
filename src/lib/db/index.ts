import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";

export type DatabaseSyncInstance = NodeDatabaseSync;

interface SqliteModule {
  DatabaseSync: new (path: string) => NodeDatabaseSync;
}

function loadSqliteModule(): SqliteModule {
  const mod = process.getBuiltinModule("node:sqlite") as
    | SqliteModule
    | undefined;
  if (!mod || !mod.DatabaseSync) {
    throw new Error(
      "Built-in node:sqlite module is not available in this runtime. Node.js 22.5+ (or 24+/26+) is required."
    );
  }
  return mod;
}

const DEFAULT_SEED_MAPPINGS = [
  {
    puuid: "demo-puuid-mooda",
    riotName: "whaamkabaam",
    riotTag: "EUW",
    twitchLogin: "mooda",
    twitchUserId: "demo-tw-mooda",
    twitchDisplayName: "mooda",
    source: "seed" as const,
    confidence: 1.0,
  },
  {
    puuid: "demo-puuid-joedabozo",
    riotName: "JoePeek",
    riotTag: "NA1",
    twitchLogin: "joedabozo",
    twitchUserId: "demo-tw-joedabozo",
    twitchDisplayName: "joedabozo",
    source: "seed" as const,
    confidence: 1.0,
  },
  {
    puuid: "demo-puuid-temet",
    riotName: "NeonDiff",
    riotTag: "001",
    twitchLogin: "temet",
    twitchUserId: "demo-tw-temet",
    twitchDisplayName: "temet",
    source: "seed" as const,
    confidence: 1.0,
  },
  {
    puuid: "demo-puuid-turnuptaco",
    riotName: "taco_aim",
    riotTag: "NA1",
    twitchLogin: "turnuptaco",
    twitchUserId: "demo-tw-turnuptaco",
    twitchDisplayName: "turnuptaco",
    source: "seed" as const,
    confidence: 1.0,
  },
  {
    puuid: "demo-puuid-novavod",
    riotName: "SilentVod",
    riotTag: "NA1",
    twitchLogin: "silentvodtv",
    twitchUserId: "demo-tw-silentvod",
    twitchDisplayName: "SilentVodTV",
    source: "seed" as const,
    confidence: 1.0,
  },
  {
    puuid: "demo-puuid-optedout",
    riotName: "PrivacyMain",
    riotTag: "NA1",
    twitchLogin: "optedout_val",
    twitchUserId: "demo-tw-optedout",
    twitchDisplayName: "optedout_val",
    source: "seed" as const,
    confidence: 1.0,
  },
];

function runMigrations(db: NodeDatabaseSync) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS streamer_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      puuid TEXT UNIQUE,
      riot_name TEXT NOT NULL,
      riot_tag TEXT NOT NULL,
      riot_id_norm TEXT NOT NULL UNIQUE,
      twitch_login TEXT NOT NULL,
      twitch_user_id TEXT,
      twitch_display_name TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      confidence REAL NOT NULL DEFAULT 0.98,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS streamer_opt_outs (
      twitch_login TEXT PRIMARY KEY,
      reason TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scan_runs (
      id TEXT PRIMARY KEY,
      riot_name TEXT NOT NULL,
      riot_tag TEXT NOT NULL,
      puuid TEXT NOT NULL,
      region TEXT NOT NULL,
      effective_mode TEXT NOT NULL,
      matches_scanned INTEGER NOT NULL,
      streamers_found INTEGER NOT NULL,
      clips_found INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      result_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS twitch_vod_cache (
      twitch_user_id TEXT PRIMARY KEY,
      fetched_at INTEGER NOT NULL,
      vods_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stream_hud_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stream_id TEXT NOT NULL,
      twitch_user_id TEXT NOT NULL,
      twitch_login TEXT NOT NULL,
      twitch_display_name TEXT NOT NULL,
      stream_title TEXT NOT NULL,
      language TEXT NOT NULL,
      viewer_count INTEGER NOT NULL,
      captured_at_ms INTEGER NOT NULL,
      in_game INTEGER NOT NULL,
      hud_confidence REAL NOT NULL,
      left_agents_json TEXT NOT NULL,
      right_agents_json TEXT NOT NULL,
      left_score INTEGER,
      right_score INTEGER,
      thumbnail_url TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_hud_captured
      ON stream_hud_snapshots (captured_at_ms);

    CREATE INDEX IF NOT EXISTS idx_hud_login_time
      ON stream_hud_snapshots (twitch_login, captured_at_ms);

    CREATE TABLE IF NOT EXISTS indexer_sweeps (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      streams_fetched INTEGER NOT NULL,
      thumbnails_analyzed INTEGER NOT NULL,
      in_game_detected INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS streamer_rejections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      puuid TEXT,
      riot_name TEXT NOT NULL,
      riot_tag TEXT NOT NULL,
      riot_id_norm TEXT NOT NULL,
      twitch_login TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(riot_id_norm, twitch_login)
    );

    CREATE TABLE IF NOT EXISTS vod_verification_cache (
      vod_id TEXT PRIMARY KEY,
      checked_at INTEGER NOT NULL,
      result_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS twitch_channel_cache (
      twitch_user_id TEXT PRIMARY KEY,
      fetched_at INTEGER NOT NULL,
      info_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS valorant_match_cache (
      match_id TEXT PRIMARY KEY,
      region TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      match_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS twitch_search_cache (
      query_norm TEXT PRIMARY KEY,
      fetched_at INTEGER NOT NULL,
      users_json TEXT NOT NULL
    );
  `);
}

export function seedDefaultRegistry(db: NodeDatabaseSync) {
  const countRow = db
    .prepare("SELECT COUNT(*) AS count FROM streamer_mappings")
    .get() as { count: number } | undefined;

  if (countRow && countRow.count > 0) {
    return;
  }

  const now = new Date().toISOString();
  const insertMapping = db.prepare(`
    INSERT OR IGNORE INTO streamer_mappings (
      puuid, riot_name, riot_tag, riot_id_norm, twitch_login, twitch_user_id,
      twitch_display_name, source, confidence, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const m of DEFAULT_SEED_MAPPINGS) {
    const norm = `${m.riotName.trim().toLowerCase()}#${m.riotTag.trim().toLowerCase()}`;
    insertMapping.run(
      m.puuid,
      m.riotName,
      m.riotTag,
      norm,
      m.twitchLogin.toLowerCase(),
      m.twitchUserId,
      m.twitchDisplayName,
      m.source,
      m.confidence,
      now
    );
  }

  db.prepare(`
    INSERT OR IGNORE INTO streamer_opt_outs (twitch_login, reason, created_at)
    VALUES (?, ?, ?)
  `).run("optedout_val", "Demo streamer opt-out request", now);
}

export function createDatabase(
  dbPath: string = ":memory:",
  options: { seed?: boolean } = {}
): NodeDatabaseSync {
  const { DatabaseSync } = loadSqliteModule();
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(/*turbopackIgnore: true*/ dbPath)), {
      recursive: true,
    });
  }
  const db = new DatabaseSync(dbPath);
  runMigrations(db);
  if (options.seed !== false) {
    seedDefaultRegistry(db);
  }
  return db;
}

const globalForDb = globalThis as unknown as {
  __klipsDb?: NodeDatabaseSync;
  __klipsDbPath?: string;
};

export function getDb(): NodeDatabaseSync {
  const legacyPath = path.join(process.cwd(), "data", "klips.sqlite");
  const defaultPath = fs.existsSync(legacyPath)
    ? legacyPath
    : path.join(process.cwd(), "data", "vtc.sqlite");
  const targetPath =
    process.env.VTC_DB_PATH?.trim() ||
    process.env.KLIPS_DB_PATH?.trim() ||
    defaultPath;

  if (globalForDb.__klipsDb && globalForDb.__klipsDbPath === targetPath) {
    return globalForDb.__klipsDb;
  }

  const db = createDatabase(targetPath, { seed: true });
  globalForDb.__klipsDb = db;
  globalForDb.__klipsDbPath = targetPath;
  return db;
}
