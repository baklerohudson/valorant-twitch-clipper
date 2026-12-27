import type { EffectiveMode, EngineMode } from "@/lib/types";

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export class UpstreamApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 502,
    public readonly provider: "henrik" | "twitch"
  ) {
    super(message);
    this.name = "UpstreamApiError";
  }
}

export interface EngineEnvConfig {
  henrikApiKey: string;
  twitchClientId: string;
  twitchClientSecret: string;
  defaultLeadInSec: number;
  henrikConfigured: boolean;
  twitchConfigured: boolean;
  liveReady: boolean;
}

export function getEngineConfig(): EngineEnvConfig {
  const henrikApiKey = (process.env.HENRIK_API_KEY ?? "").trim();
  const twitchClientId = (process.env.TWITCH_CLIENT_ID ?? "").trim();
  const twitchClientSecret = (process.env.TWITCH_CLIENT_SECRET ?? "").trim();
  const rawLead = Number(
    process.env.VTC_DEFAULT_LEAD_IN_SEC ??
      process.env.KLIPS_DEFAULT_LEAD_IN_SEC ??
      "7"
  );
  const defaultLeadInSec =
    Number.isFinite(rawLead) && rawLead >= 0 && rawLead <= 30
      ? Math.round(rawLead)
      : 7;

  const henrikConfigured = henrikApiKey.length > 0;
  const twitchConfigured =
    twitchClientId.length > 0 && twitchClientSecret.length > 0;

  return {
    henrikApiKey,
    twitchClientId,
    twitchClientSecret,
    defaultLeadInSec,
    henrikConfigured,
    twitchConfigured,
    liveReady: henrikConfigured && twitchConfigured,
  };
}

export function resolveEffectiveMode(
  requestedMode: EngineMode,
  config: EngineEnvConfig = getEngineConfig()
): { effectiveMode: EffectiveMode; fallbackReason?: string } {
  const missing: string[] = [];
  if (!config.henrikConfigured) missing.push("HENRIK_API_KEY");
  if (!config.twitchClientId) missing.push("TWITCH_CLIENT_ID");
  if (!config.twitchClientSecret) missing.push("TWITCH_CLIENT_SECRET");

  if (requestedMode === "demo") {
    return { effectiveMode: "demo" };
  }

  if (requestedMode === "live") {
    if (!config.liveReady) {
      throw new ConfigurationError(
        `Live mode requires ${missing.join(", ")} in .env.local. Switch to Demo or Auto mode to run without API keys.`
      );
    }
    return { effectiveMode: "live" };
  }

  // auto mode
  if (config.liveReady) {
    return { effectiveMode: "live" };
  }

  return {
    effectiveMode: "demo",
    fallbackReason: `Missing ${missing.join(", ")} in .env.local — running built-in Demo Mode.`,
  };
}
