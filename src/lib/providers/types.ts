import type {
  QueueFilter,
  Region,
  TwitchChannelSignals,
  TwitchUser,
  TwitchVod,
  ValorantAccount,
  ValorantMatch,
} from "@/lib/types";

export interface LiveTwitchStream {
  id: string;
  userId: string;
  userLogin: string;
  userName: string;
  title: string;
  language: string;
  viewerCount: number;
  startedAtIso: string;
  thumbnailUrl: string;
}

export interface ValorantProvider {
  getAccount(
    name: string,
    tag: string,
    region: Region
  ): Promise<ValorantAccount>;
  getRecentMatches(
    account: ValorantAccount,
    limit: number,
    options?: { queueFilter?: QueueFilter }
  ): Promise<ValorantMatch[]>;
}

export interface TwitchProvider {
  getUsersByLogins(logins: string[]): Promise<Map<string, TwitchUser>>;
  getArchiveVods(userId: string): Promise<TwitchVod[]>;
  getChannelSignals?(
    userIds: string[]
  ): Promise<Map<string, TwitchChannelSignals>>;
  searchValorantChannels?(query: string): Promise<TwitchUser[]>;
  getRecentValorantArchiveVods?(options?: {
    language?: string;
    maxVods?: number;
  }): Promise<TwitchVod[]>;
  getLiveValorantStreams?(options?: {
    language?: string;
    maxStreams?: number;
  }): Promise<LiveTwitchStream[]>;
  getLiveStreamByLogin?(login: string): Promise<LiveTwitchStream | null>;
}
