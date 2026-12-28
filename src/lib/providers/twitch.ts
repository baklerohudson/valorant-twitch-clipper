import type { KlipsRepository } from "@/lib/db/repository";
import {
  formatTwitchTimestamp,
  parseTwitchDurationToSec,
} from "@/lib/engine/time";
import type {
  TwitchChannelSignals,
  TwitchUser,
  TwitchVod,
} from "@/lib/types";
import { UpstreamApiError } from "./config";
import type { LiveTwitchStream, TwitchProvider } from "./types";
import {
  DEMO_MATCH_WINDOWS,
  DEMO_STREAMER_BLUEPRINTS,
  getDemoAnchorEpochMs,
} from "./valorant";

const TEN_MINUTES_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export class DemoTwitchProvider implements TwitchProvider {
  constructor(
    private readonly repo?: KlipsRepository,
    private readonly anchorEpochMs: number = getDemoAnchorEpochMs()
  ) {}

  async getUsersByLogins(logins: string[]): Promise<Map<string, TwitchUser>> {
    const result = new Map<string, TwitchUser>();

    for (const raw of logins) {
      const login = raw.trim().toLowerCase();
      if (!login) continue;

      const blueprint = DEMO_STREAMER_BLUEPRINTS[login];
      if (blueprint) {
        result.set(login, {
          id: blueprint.userId,
          login: blueprint.login,
          displayName: blueprint.displayName,
        });
        continue;
      }

      // Dynamically support custom user-added mappings in SQLite during Demo Mode!
      const mapping = this.repo?.findMappingByTwitchLogin(login);
      if (mapping) {
        result.set(login, {
          id: mapping.twitchUserId || `tw-${login}`,
          login,
          displayName: mapping.twitchDisplayName || mapping.twitchLogin,
        });
      }
    }

    return result;
  }

  async getArchiveVods(userId: string): Promise<TwitchVod[]> {
    // Check known demo streamer blueprints first
    for (const blueprint of Object.values(DEMO_STREAMER_BLUEPRINTS)) {
      if (blueprint.userId === userId) {
        return blueprint.vods.map((v) => {
          const startEpochMs = this.anchorEpochMs + v.startOffsetMsFromAnchor;
          return {
            id: v.id,
            userId: blueprint.userId,
            userLogin: blueprint.login,
            userName: blueprint.displayName,
            title: v.title,
            url: `https://www.twitch.tv/videos/${v.id}`,
            createdAtIso: new Date(startEpochMs).toISOString(),
            startEpochMs,
            durationStr: formatTwitchTimestamp(v.durationSec),
            durationSec: v.durationSec,
            endEpochMs: startEpochMs + v.durationSec * 1000,
            viewCount: v.viewCount,
          };
        });
      }
    }

    // For custom mappings added by the user in Demo Mode, synthesize archive VODs
    // covering each demo match window so re-scanning immediately produces timestamps.
    if (userId.startsWith("tw-")) {
      const login = userId.slice(3);
      return DEMO_MATCH_WINDOWS.map((w, idx) => {
        const startEpochMs =
          this.anchorEpochMs + w.startOffsetMsFromAnchor - HOUR_MS;
        const durationSec = 4 * 3600 + idx * 120;
        const id = `299000${idx + 1}${String(login.length).padStart(2, "0")}`;
        return {
          id,
          userId,
          userLogin: login,
          userName: login,
          title: `Live Ranked Grind (Demo VOD for @${login})`,
          url: `https://www.twitch.tv/videos/${id}`,
          createdAtIso: new Date(startEpochMs).toISOString(),
          startEpochMs,
          durationStr: formatTwitchTimestamp(durationSec),
          durationSec,
          endEpochMs: startEpochMs + durationSec * 1000,
          viewCount: 1200 + idx * 140,
        };
      });
    }

    return [];
  }
}

interface CachedAppToken {
  accessToken: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, CachedAppToken>();

export class HelixTwitchProvider implements TwitchProvider {
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly repo?: KlipsRepository
  ) {}

  private async getAppAccessToken(): Promise<string> {
    const cacheKey = `${this.clientId}`;
    const existing = tokenCache.get(cacheKey);
    if (existing && existing.expiresAtMs - Date.now() > 60_000) {
      return existing.accessToken;
    }

    const res = await fetch("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        grant_type: "client_credentials",
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      throw new UpstreamApiError(
        `Twitch OAuth failed with HTTP ${res.status} (check TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET).`,
        res.status === 400 || res.status === 401 ? 401 : 502,
        "twitch"
      );
    }

    const data = (await res.json()) as {
      access_token: string;
      expires_in: number;
    };
    tokenCache.set(cacheKey, {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + data.expires_in * 1000,
    });
    return data.access_token;
  }

  private async helixGet<T>(url: string): Promise<T> {
    const token = await this.getAppAccessToken();
    const res = await fetch(url, {
      headers: {
        "Client-Id": this.clientId,
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      cache: "no-store",
    });

    if (res.status === 401 || res.status === 403) {
      throw new UpstreamApiError(
        "Twitch Helix API rejected authorization credentials.",
        res.status,
        "twitch"
      );
    }
    if (res.status === 429) {
      throw new UpstreamApiError(
        "Twitch Helix API rate limit reached. Please retry shortly.",
        429,
        "twitch"
      );
    }
    if (!res.ok) {
      throw new UpstreamApiError(
        `Twitch Helix API returned HTTP ${res.status}.`,
        502,
        "twitch"
      );
    }

    return (await res.json()) as T;
  }

  async getUsersByLogins(logins: string[]): Promise<Map<string, TwitchUser>> {
    const validLoginRe = /^[a-z0-9][a-z0-9_]{3,24}$/;
    const unique = [
      ...new Set(
        logins
          .map((l) => l.trim().toLowerCase())
          .filter((l) => validLoginRe.test(l))
      ),
    ];
    const map = new Map<string, TwitchUser>();
    if (unique.length === 0) return map;

    const CHUNK = 100;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const qs = slice
        .map((l) => `login=${encodeURIComponent(l)}`)
        .join("&");
      const json = await this.helixGet<{
        data: Array<{
          id: string;
          login: string;
          display_name: string;
          profile_image_url?: string;
        }>;
      }>(`https://api.twitch.tv/helix/users?${qs}`);

      for (const u of json.data ?? []) {
        map.set(u.login.toLowerCase(), {
          id: u.id,
          login: u.login.toLowerCase(),
          displayName: u.display_name,
          profileImageUrl: u.profile_image_url,
        });
      }
    }

    return map;
  }

  async getArchiveVods(userId: string): Promise<TwitchVod[]> {
    const cached = this.repo?.getCachedVods(userId, TEN_MINUTES_MS);
    if (cached) return cached;

    const json = await this.helixGet<{
      data: Array<{
        id: string;
        user_id: string;
        user_login: string;
        user_name: string;
        title: string;
        url: string;
        thumbnail_url?: string;
        created_at: string;
        duration: string;
        view_count: number;
      }>;
    }>(
      `https://api.twitch.tv/helix/videos?user_id=${encodeURIComponent(userId)}&type=archive&first=20`
    );

    const vods: TwitchVod[] = (json.data ?? []).map((v) => {
      const startEpochMs = Date.parse(v.created_at);
      const durationSec = parseTwitchDurationToSec(v.duration);
      return {
        id: v.id,
        userId: v.user_id,
        userLogin: v.user_login.toLowerCase(),
        userName: v.user_name,
        title: v.title,
        url: v.url,
        thumbnailUrl: v.thumbnail_url,
        createdAtIso: v.created_at,
        startEpochMs: Number.isFinite(startEpochMs) ? startEpochMs : 0,
        durationStr: v.duration,
        durationSec,
        endEpochMs:
          (Number.isFinite(startEpochMs) ? startEpochMs : 0) +
          durationSec * 1000,
        viewCount: v.view_count ?? 0,
      };
    });

    this.repo?.setCachedVods(userId, vods);
    return vods;
  }

  async getChannelSignals(
    userIds: string[]
  ): Promise<Map<string, TwitchChannelSignals>> {
    const SIX_HOURS_MS = 6 * 3600 * 1000;
    const unique = [...new Set(userIds.filter((id) => id.trim().length > 0))];
    const result = new Map<string, TwitchChannelSignals>();
    const uncached: string[] = [];

    for (const id of unique) {
      const cached = this.repo?.getCachedChannelSignals(id, SIX_HOURS_MS);
      if (cached) {
        result.set(id, cached);
      } else {
        uncached.push(id);
      }
    }

    if (uncached.length === 0) return result;

    // Batch-fetch channel metadata (up to 100 per call)
    const channelMeta = new Map<
      string,
      { gameId: string; gameName: string; title: string }
    >();
    const CHUNK = 100;
    for (let i = 0; i < uncached.length; i += CHUNK) {
      const slice = uncached.slice(i, i + CHUNK);
      const qs = slice
        .map((id) => `broadcaster_id=${encodeURIComponent(id)}`)
        .join("&");
      try {
        const json = await this.helixGet<{
          data: Array<{
            broadcaster_id: string;
            game_id: string;
            game_name: string;
            title: string;
          }>;
        }>(`https://api.twitch.tv/helix/channels?${qs}`);
        for (const ch of json.data ?? []) {
          channelMeta.set(ch.broadcaster_id, {
            gameId: ch.game_id ?? "",
            gameName: ch.game_name ?? "",
            title: ch.title ?? "",
          });
        }
      } catch {
        // Leave metadata empty on transient failure
      }
    }

    // Check recent 10 clips per uncached channel for Valorant activity
    await Promise.all(
      uncached.map(async (id) => {
        const meta = channelMeta.get(id) ?? {
          gameId: "",
          gameName: "",
          title: "",
        };
        let totalClips = 0;
        let valorantClips = 0;
        try {
          const clipsJson = await this.helixGet<{
            data: Array<{ game_id: string }>;
          }>(
            `https://api.twitch.tv/helix/clips?broadcaster_id=${encodeURIComponent(id)}&first=10`
          );
          const clips = clipsJson.data ?? [];
          totalClips = clips.length;
          valorantClips = clips.filter((c) => c.game_id === "516575").length;
        } catch {
          totalClips = 0;
          valorantClips = 0;
        }

        const signals: TwitchChannelSignals = {
          userId: id,
          gameId: meta.gameId,
          gameName: meta.gameName,
          title: meta.title,
          totalClips,
          valorantClips,
        };
        this.repo?.setCachedChannelSignals(signals);
        result.set(id, signals);
      })
    );

    return result;
  }

  async searchValorantChannels(query: string): Promise<TwitchUser[]> {
    const ONE_DAY_MS = 24 * 3600 * 1000;
    const q = query
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "");
    if (q.length < 5) return [];

    const cached = this.repo?.getCachedTwitchSearch(q, ONE_DAY_MS);
    if (cached) return cached;

    let rows: Array<{
      id: string;
      broadcaster_login: string;
      display_name: string;
      game_id: string;
      thumbnail_url?: string;
    }> = [];
    try {
      const json = await this.helixGet<{ data: typeof rows }>(
        `https://api.twitch.tv/helix/search/channels?query=${encodeURIComponent(q)}&first=5`
      );
      rows = json.data ?? [];
    } catch {
      return [];
    }

    const matched: TwitchUser[] = [];
    for (const c of rows) {
      if (c.game_id !== "516575") continue;
      const login = c.broadcaster_login.toLowerCase();
      const stemMatch =
        login === q ||
        (login.startsWith(q) && q.length >= 5) ||
        (q.startsWith(login) && login.length >= 5);
      if (!stemMatch) continue;
      matched.push({
        id: c.id,
        login,
        displayName: c.display_name,
        profileImageUrl: c.thumbnail_url,
      });
    }

    // Prefer exact match, then shortest suffix variant (e.g. danakmxd over longer)
    matched.sort((a, b) => {
      if (a.login === q && b.login !== q) return -1;
      if (b.login === q && a.login !== q) return 1;
      return a.login.length - b.login.length;
    });

    this.repo?.setCachedTwitchSearch(q, matched);
    return matched;
  }

  async getRecentValorantArchiveVods(options?: {
    language?: string;
    maxVods?: number;
  }): Promise<TwitchVod[]> {
    const language = options?.language?.trim().toLowerCase() ?? "en";
    const maxVods = Math.max(
      1,
      Math.min(500, Math.floor(options?.maxVods ?? 150))
    );
    const vods: TwitchVod[] = [];
    const seenIds = new Set<string>();
    let cursor: string | undefined;

    while (vods.length < maxVods) {
      const pageSize = Math.min(100, maxVods - vods.length);
      const params = new URLSearchParams({
        game_id: "516575",
        type: "archive",
        sort: "time",
        first: String(Math.min(100, Math.max(1, pageSize))),
      });
      if (language && language !== "all") {
        params.set("language", language);
      }
      if (cursor) {
        params.set("after", cursor);
      }

      const json = await this.helixGet<{
        data: Array<{
          id: string;
          user_id: string;
          user_login: string;
          user_name: string;
          title: string;
          url: string;
          thumbnail_url?: string;
          created_at: string;
          duration: string;
          view_count: number;
        }>;
        pagination?: { cursor?: string };
      }>(`https://api.twitch.tv/helix/videos?${params.toString()}`);

      const rows = json.data ?? [];
      if (rows.length === 0) break;

      for (const v of rows) {
        if (seenIds.has(v.id)) continue;
        seenIds.add(v.id);
        const startEpochMs = Date.parse(v.created_at);
        const durationSec = parseTwitchDurationToSec(v.duration);
        vods.push({
          id: v.id,
          userId: v.user_id,
          userLogin: v.user_login.toLowerCase(),
          userName: v.user_name,
          title: v.title,
          url: v.url,
          thumbnailUrl: v.thumbnail_url,
          createdAtIso: v.created_at,
          startEpochMs: Number.isFinite(startEpochMs) ? startEpochMs : 0,
          durationStr: v.duration,
          durationSec,
          endEpochMs:
            (Number.isFinite(startEpochMs) ? startEpochMs : 0) +
            durationSec * 1000,
          viewCount: v.view_count ?? 0,
        });
        if (vods.length >= maxVods) break;
      }

      cursor = json.pagination?.cursor;
      if (!cursor) break;
    }

    return vods;
  }

  async getLiveValorantStreams(options?: {
    language?: string;
    maxStreams?: number;
  }): Promise<LiveTwitchStream[]> {
    const MAX_LIVE_STREAMS_CEILING = 10_000;
    const MAX_LIVE_PAGES = 120;
    const language = options?.language?.trim().toLowerCase() ?? "en";
    const requestedMax = options?.maxStreams;
    const maxStreams =
      requestedMax === undefined || requestedMax === 0
        ? MAX_LIVE_STREAMS_CEILING
        : Math.max(1, Math.min(MAX_LIVE_STREAMS_CEILING, Math.floor(requestedMax)));
    const streams: LiveTwitchStream[] = [];
    const seenIds = new Set<string>();
    let cursor: string | undefined;
    let pagesFetched = 0;

    while (streams.length < maxStreams && pagesFetched < MAX_LIVE_PAGES) {
      const pageSize = Math.min(100, maxStreams - streams.length);
      const params = new URLSearchParams({
        game_id: "516575", // VALORANT
        first: String(Math.min(100, Math.max(1, pageSize))),
      });
      if (language && language !== "all") {
        params.set("language", language);
      }
      if (cursor) {
        params.set("after", cursor);
      }

      const json = await this.helixGet<{
        data: Array<{
          id: string;
          user_id: string;
          user_login: string;
          user_name: string;
          title: string;
          language: string;
          viewer_count: number;
          started_at: string;
          thumbnail_url: string;
        }>;
        pagination?: { cursor?: string };
      }>(`https://api.twitch.tv/helix/streams?${params.toString()}`);

      pagesFetched += 1;
      const rows = json.data ?? [];
      if (rows.length === 0) break;

      let addedThisPage = 0;
      for (const s of rows) {
        if (seenIds.has(s.id)) continue;
        seenIds.add(s.id);
        addedThisPage += 1;
        streams.push({
          id: s.id,
          userId: s.user_id,
          userLogin: s.user_login.toLowerCase(),
          userName: s.user_name,
          title: s.title,
          language: s.language,
          viewerCount: s.viewer_count,
          startedAtIso: s.started_at,
          thumbnailUrl: s.thumbnail_url,
        });
        if (streams.length >= maxStreams) break;
      }

      if (addedThisPage === 0) break;
      cursor = json.pagination?.cursor;
      if (!cursor) break;
    }

    return streams;
  }

  async getLiveStreamByLogin(login: string): Promise<LiveTwitchStream | null> {
    const clean = login.trim().toLowerCase();
    if (!clean) return null;
    const json = await this.helixGet<{
      data: Array<{
        id: string;
        user_id: string;
        user_login: string;
        user_name: string;
        title: string;
        language: string;
        viewer_count: number;
        started_at: string;
        thumbnail_url: string;
      }>;
    }>(
      `https://api.twitch.tv/helix/streams?user_login=${encodeURIComponent(clean)}`
    );
    const s = json.data?.[0];
    if (!s) return null;
    return {
      id: s.id,
      userId: s.user_id,
      userLogin: s.user_login.toLowerCase(),
      userName: s.user_name,
      title: s.title,
      language: s.language,
      viewerCount: s.viewer_count,
      startedAtIso: s.started_at,
      thumbnailUrl: s.thumbnail_url,
    };
  }
}
