import { getDb } from "@/lib/db";
import { KlipsRepository } from "@/lib/db/repository";
import { getEngineConfig } from "@/lib/providers/config";
import { DemoTwitchProvider, HelixTwitchProvider } from "@/lib/providers/twitch";
import {
  DemoValorantProvider,
  HenrikValorantProvider,
  getDemoAnchorEpochMs,
} from "@/lib/providers/valorant";
import type { EffectiveMode } from "@/lib/types";

export function getRepository(): KlipsRepository {
  return new KlipsRepository(getDb());
}

export function createProviders(
  effectiveMode: EffectiveMode,
  repo: KlipsRepository
) {
  if (effectiveMode === "live") {
    const config = getEngineConfig();
    return {
      valorantProvider: new HenrikValorantProvider(config.henrikApiKey, repo),
      twitchProvider: new HelixTwitchProvider(
        config.twitchClientId,
        config.twitchClientSecret,
        repo
      ),
    };
  }

  const anchor = getDemoAnchorEpochMs();
  return {
    valorantProvider: new DemoValorantProvider(anchor),
    twitchProvider: new DemoTwitchProvider(repo, anchor),
  };
}
