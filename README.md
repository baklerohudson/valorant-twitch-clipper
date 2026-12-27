# Valorant Twitch Clipper (VTC)

Find out whether anyone was streaming your Valorant matches on Twitch and jump straight to the exact VOD timestamp of your kills and reactions.

Built with **Next.js 16 (App Router, TypeScript, Tailwind CSS)**, **SQLite** (Node's built-in `node:sqlite`), and **local computer vision** (`sharp` alpha-masked template matching on official Valorant agent icons).

## Features

- **Deep Match History + Permanent Cache** — Scans up to **50** recent Competitive (or All Modes) matches via HenrikDev (`v4/matches`, `v1/stored-matches`, `v4/match`) and caches hydrated match payloads in SQLite so repeat scans don't burn API quota.
- **Multi-Tier Streamer Resolution**
  1. SQLite PUUID & Riot ID registry (with auto-learning across repeated visual matches)
  2. Visual 5v5 HUD matching from indexed Twitch live preview thumbnails
  3. Explicit `TTV` / `Twitch` / `TV` / `Live` handle heuristics
  4. Strict Twitch Valorant Channel Search (`GET /helix/search/channels`, catching variants like `DaNAKM#hehe` → `@DaNAKMxd`)
- **Pure-HTTP Verification & Strict Clip Bounds** — Verifies candidate VODs using Twitch Helix channel/clip signals plus `1280×720` VOD thumbnails (`thumb0`–`thumb3`), drops out-of-bounds kills (never clamping to `t=0s`), separates **Possible / Unverified Candidates** with 1-click **Confirm** and **Not Them** dismissals, and filters clips by **All / Enemy Reactions / Teammate POV (`3K+`) / Duels**.
- **Local CV Live Stream Indexer & Visual HUD Debugger** — Indexes live Valorant Twitch `1280×720` preview thumbnails (no `ffmpeg` required) with alpha-masked agent icon matching (~7ms/frame) and includes an interactive SVG HUD overlay debugger plus a recent-VOD backfill button.
- **Built-in Demo Mode** — Works out of the box without any API keys using realistic simulated matches and VOD windows.

## Requirements

- **Node.js 22.5+** (uses built-in `node:sqlite`; tested on Node 26)
- Optional for Live Mode:
  - [HenrikDev Valorant API key](https://docs.henrikdev.xyz/)
  - [Twitch Developer App](https://dev.twitch.tv/console/apps) (Client ID + Client Secret, Confidential client type)

## Quickstart

```bash
npm install
cp .env.example .env.local
# Add HENRIK_API_KEY, TWITCH_CLIENT_ID, and TWITCH_CLIENT_SECRET to .env.local
# (or leave them blank to run in Demo Mode)
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Background Live Stream Indexer

Run the standalone CLI worker while you play to build a local index of live Valorant streams (including small 1–15 viewer channels):

```bash
npm run indexer -- --language=en --max=1000 --interval=180
```

Flags:
- `--language=en` (or `all`, `de`, `fr`, `es`, `pt`, `ko`, `ja`)
- `--max=1000` (1–1000 live streams per sweep)
- `--interval=180` (seconds between sweeps)
- `--concurrency=12` (parallel thumbnail downloads)
- `--once` (run a single sweep and exit)

## Scripts

- `npm run dev` — Start the Next.js development server
- `npm run build` — Build for production
- `npm run start` — Start the production server
- `npm run lint` — Run ESLint
- `npm test` — Run Vitest unit & integration tests
- `npm run indexer` — Run the live Twitch HUD indexer worker

## Environment Variables

See [`.env.example`](.env.example):

```env
HENRIK_API_KEY=
TWITCH_CLIENT_ID=
TWITCH_CLIENT_SECRET=
VTC_DEFAULT_LEAD_IN_SEC=7
VTC_DB_PATH=data/vtc.sqlite
```

*(Runtime data in `data/` and `.env.local` are ignored by git.)*

## Disclaimer

VTC is an independent fan project and isn't endorsed by Riot Games or Twitch. Agent icons are cached locally at runtime from `valorant-api.com`.
