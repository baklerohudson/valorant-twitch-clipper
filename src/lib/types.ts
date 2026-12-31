export type Region = "na" | "eu" | "ap" | "kr" | "latam" | "br";

export type EngineMode = "auto" | "demo" | "live";

export type EffectiveMode = "demo" | "live";

export interface ValorantAccount {
  puuid: string;
  name: string;
  tag: string;
  region: Region;
  accountLevel: number;
  cardSmallUrl?: string;
}

export interface ValorantPlayer {
  puuid: string;
  name: string;
  tag: string;
  team: "Red" | "Blue";
  agent: string;
  rank: string;
  kills: number;
  deaths: number;
  assists: number;
}

export interface ValorantKill {
  roundNumber: number;
  timeInMatchMs: number;
  timeInRoundMs: number;
  killerPuuid: string;
  killerName: string;
  killerTag: string;
  killerTeam: "Red" | "Blue";
  victimPuuid: string;
  victimName: string;
  victimTag: string;
  victimTeam: "Red" | "Blue";
  weapon: string;
  isHeadshot?: boolean;
}

export interface ValorantMatch {
  matchId: string;
  map: string;
  mode: string;
  queueId: string;
  startedAtIso: string;
  startEpochMs: number;
  durationMs: number;
  endEpochMs: number;
  redRounds: number;
  blueRounds: number;
  roundWinners?: Array<"Red" | "Blue">;
  players: ValorantPlayer[];
  kills: ValorantKill[];
}

export interface TwitchUser {
  id: string;
  login: string;
  displayName: string;
  profileImageUrl?: string;
}

export interface TwitchVod {
  id: string;
  userId: string;
  userLogin: string;
  userName: string;
  title: string;
  url: string;
  thumbnailUrl?: string;
  createdAtIso: string;
  startEpochMs: number;
  durationStr: string;
  durationSec: number;
  endEpochMs: number;
  viewCount: number;
}

export interface StreamerMapping {
  id: number;
  puuid: string | null;
  riotName: string;
  riotTag: string;
  riotIdNorm: string;
  twitchLogin: string;
  twitchUserId: string | null;
  twitchDisplayName: string | null;
  source: "seed" | "manual" | "verified" | "visual_match";
  confidence: number;
  createdAt: string;
}

export interface StreamerOptOut {
  twitchLogin: string;
  reason: string | null;
  createdAt: string;
}

export type QueueFilter = "competitive" | "all";

export type IdentityMethod =
  | "puuid_registry"
  | "riot_id_registry"
  | "visual_hud_match"
  | "ttv_heuristic"
  | "search_valorant_channel"
  | "username_heuristic"
  | "opted_out"
  | "unmatched";

export interface PlayerResolutionDiagnostic {
  player: ValorantPlayer;
  relation: "enemy" | "teammate";
  method: IdentityMethod;
  confidence: number;
  candidateLogins: string[];
  matchedTwitchUser?: TwitchUser;
  note: string;
}

export type VodMatchStatus =
  | "vod_matched"
  | "no_vod"
  | "vod_no_overlap"
  | "opted_out";

export type VerificationStatus = "verified" | "unverified";

export interface StreamerRejection {
  id: number;
  puuid: string | null;
  riotName: string;
  riotTag: string;
  riotIdNorm: string;
  twitchLogin: string;
  createdAt: string;
}

export interface VodVerificationResult {
  vodId: string;
  checkedFrames: number;
  valorantHudFrames: number;
  bestHudConfidence: number;
  detectedLeftAgents: string[];
  detectedRightAgents: string[];
}

export interface TwitchChannelSignals {
  userId: string;
  gameId: string;
  gameName: string;
  title: string;
  totalClips: number;
  valorantClips: number;
}

export interface MatchedStreamer {
  player: ValorantPlayer;
  relation: "enemy" | "teammate";
  method: IdentityMethod;
  confidence: number;
  twitchUser: TwitchUser;
  status: VodMatchStatus;
  vod?: TwitchVod;
  overlapSec: number;
  overlapPct?: number;
  isPartialVod?: boolean;
  verificationStatus: VerificationStatus;
  verificationEvidence: string;
  note: string;
  teamConfirmedOnly?: boolean;
  candidatePlayers?: ValorantPlayer[];
}

export type PlayBadge = "Ace" | "4K" | "3K" | "2K" | "Kill";

export type ClipRole =
  | "killed_streamer"
  | "killed_by_streamer"
  | "teammate_kill"
  | "enemy_team_highlight";

export interface MatchedClip {
  id: string;
  matchId: string;
  map: string;
  roundNumber: number;
  badge: PlayBadge;
  role: ClipRole;
  relation: "enemy" | "teammate";
  score: number;
  killTimeInMatchMs: number;
  killEpochMs: number;
  weapon: string;
  killerName: string;
  victimName: string;
  teamConfirmedOnly?: boolean;
  killsInRound?: number;
  killIndexInRound?: number;
  streamer: {
    twitchLogin: string;
    twitchDisplayName: string;
    riotName: string;
    riotTag: string;
    agent: string;
  };
  vod: {
    id: string;
    title: string;
    createdAtIso: string;
    startEpochMs: number;
    durationSec: number;
    durationStr: string;
    url: string;
  };
  timing: {
    rawOffsetSec: number;
    leadInSec: number;
    seekSec: number;
    timestampStr: string;
    directUrl: string;
    inBounds: boolean;
  };
}

export type MatchStatus =
  | "enemy_streamer"
  | "teammate_streamer"
  | "both_teams"
  | "streamer_no_vod"
  | "no_streamer";

export interface MatchScanResult {
  match: ValorantMatch;
  searchedPlayerTeam: "Red" | "Blue";
  searchedPlayerAgent: string;
  searchedPlayerStats: {
    kills: number;
    deaths: number;
    assists: number;
  };
  won: boolean;
  scoreSummary: string;
  status: MatchStatus;
  streamers: MatchedStreamer[];
  unverifiedCandidates: MatchedStreamer[];
  clips: MatchedClip[];
  diagnostics: PlayerResolutionDiagnostic[];
}

export interface ScanSummary {
  matchesScanned: number;
  matchesWithStreamers: number;
  matchesWithClips: number;
  totalStreamersFound: number;
  totalClipsFound: number;
}

export interface ScanResult {
  scanId: string;
  effectiveMode: EffectiveMode;
  requestedMode: EngineMode;
  fallbackReason?: string;
  queueFilter?: QueueFilter;
  matchLimit?: number;
  warning?: string;
  account: ValorantAccount;
  leadInSec: number;
  scannedAtIso: string;
  durationMs: number;
  summary: ScanSummary;
  matches: MatchScanResult[];
}

export interface ScanRunSummaryRow {
  id: string;
  riotName: string;
  riotTag: string;
  puuid: string;
  region: Region;
  effectiveMode: EffectiveMode;
  matchesScanned: number;
  streamersFound: number;
  clipsFound: number;
  durationMs: number;
  createdAt: string;
}

export interface ProviderStatus {
  henrikConfigured: boolean;
  twitchConfigured: boolean;
  liveReady: boolean;
  effectiveDefaultMode: EffectiveMode;
  defaultLeadInSec: number;
  mappingCount: number;
  optOutCount: number;
  scanCount: number;
}

export interface DetectedHudSlot {
  side: "left" | "right";
  slot: number;
  agent: string | null;
  score: number;
  secondBestScore: number;
  present: boolean;
}

export interface HudParseResult {
  inGame: boolean;
  allAlive: boolean;
  hudConfidence: number;
  leftAgents: DetectedHudSlot[];
  rightAgents: DetectedHudSlot[];
  leftScore: number | null;
  rightScore: number | null;
  scoreEngine?: "yolov8n" | "classical";
  allyTintScore: number;
  enemyTintScore: number;
  timerContrast: number;
  timingMs: number;
  reason: string;
}

export interface StreamHudSnapshot {
  id?: number;
  streamId: string;
  twitchUserId: string;
  twitchLogin: string;
  twitchDisplayName: string;
  streamTitle: string;
  language: string;
  viewerCount: number;
  capturedAtMs: number;
  inGame: boolean;
  hudConfidence: number;
  leftAgents: string[];
  rightAgents: string[];
  leftScore: number | null;
  rightScore: number | null;
  thumbnailUrl: string;
}

export interface IndexerSweepSummary {
  id: string;
  language: string;
  streamsFetched: number;
  thumbnailsAnalyzed: number;
  inGameDetected: number;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
  error: string | null;
}

export interface IndexerDaemonEvent {
  at: string;
  kind: "sweep" | "repoll" | "info" | "error";
  message: string;
}

export interface IndexerDaemonStatus {
  running: boolean;
  phase: "idle" | "sweeping" | "repolling" | "waiting";
  language: string;
  maxStreams: number; // 0 = all live streams
  intervalSec: number;
  repollSec: number;
  concurrency: number;
  startedAtIso: string | null;
  lastSweepAtIso: string | null;
  nextActionAtIso: string | null;
  pendingPartialCount: number;
  lastSweepFetched: number;
  lastSweepFull5v5: number;
  lastSweepSkippedPartial: number;
  totalFull5v5Captured: number;
  total304Saved: number;
  lastError: string | null;
  recentEvents: IndexerDaemonEvent[];
}

export interface YoloScoreModelStatus {
  available: boolean;
  loaded: boolean;
  modelPath: string;
  error: string | null;
}

export interface IndexerStatusResponse {
  totalSnapshots: number;
  inGameSnapshots: number;
  uniqueStreamersIndexed: number;
  templateCount: number;
  isSweeping: boolean;
  daemon?: IndexerDaemonStatus;
  yoloScoreModel?: YoloScoreModelStatus;
  availableAgents?: string[];
  filteredMatchCount?: number;
  snapshotsPage?: number;
  snapshotsPageSize?: number;
  snapshotsTotalCount?: number;
  snapshotsTotalPages?: number;
  recentSweeps: IndexerSweepSummary[];
  recentSnapshots: StreamHudSnapshot[];
}
