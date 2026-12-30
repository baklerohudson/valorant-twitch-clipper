import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  ALLY_SCORE_YOLO_BOX,
  ENEMY_SCORE_YOLO_BOX,
  HUD_HEIGHT,
  HUD_WIDTH,
} from "@/lib/vision/hud-layout";
import { SCORE_DIGIT_TEMPLATES } from "@/lib/vision/score-templates";

const CROP_W = ALLY_SCORE_YOLO_BOX.w; // 48
const CROP_H = ALLY_SCORE_YOLO_BOX.h; // 30

interface CliOpts {
  train: number;
  val: number;
  live: number;
  outDir: string;
  noLive: boolean;
}

function parseArgs(argv: string[]): CliOpts {
  const opts: CliOpts = {
    train: 3200,
    val: 480,
    live: 80,
    outDir: path.join(process.cwd(), "data", "yolo-score-dataset"),
    noLive: false,
  };
  for (const arg of argv) {
    if (arg === "--no-live") opts.noLive = true;
    else if (arg.startsWith("--train="))
      opts.train = Math.max(100, Number(arg.split("=")[1]) || 3200);
    else if (arg.startsWith("--val="))
      opts.val = Math.max(40, Number(arg.split("=")[1]) || 480);
    else if (arg.startsWith("--live="))
      opts.live = Math.max(0, Math.min(300, Number(arg.split("=")[1]) || 80));
    else if (arg.startsWith("--out="))
      opts.outDir = path.resolve(process.cwd(), arg.split("=")[1]);
  }
  return opts;
}

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!(key in process.env)) process.env[key] = val;
  }
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}
function randInt(min: number, max: number): number {
  return Math.floor(rand(min, max + 1));
}
function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

interface GlyphMask {
  digit: number;
  w: number;
  h: number;
  alpha: Float32Array;
}

const GLYPH_MASKS: GlyphMask[] = SCORE_DIGIT_TEMPLATES.map((t) => {
  const vals = Array.from(t.vecNative);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1e-6, maxV - minV);
  const alpha = new Float32Array(vals.length);
  for (let i = 0; i < vals.length; i++) {
    const norm = (vals[i] - minV) / span;
    alpha[i] = Math.max(0, Math.min(1, (norm - 0.06) / 0.88));
  }
  return { digit: t.digit, w: t.nativeWidth, h: 14, alpha };
});

function pickScoreValue(): number {
  const r = Math.random();
  if (r < 0.1) return -1; // negative / empty / flashbang sample
  if (r < 0.58) return randInt(0, 9); // single digit
  if (r < 0.88) return randInt(10, 15); // common double digit
  return randInt(16, 24); // overtime
}

function makeProceduralBackground(buf: Uint8Array): void {
  const palettes: Array<[number, number, number]> = [
    [68, 122, 118], // ally teal
    [88, 148, 142], // bright ally teal
    [138, 72, 78], // enemy red
    [164, 96, 102], // bright enemy red
    [132, 118, 56], // yellow colorblind
    [118, 74, 142], // purple colorblind
    [52, 62, 78], // dark indoor shadow
    [172, 178, 188], // bright outdoor sky
  ];
  const base = palettes[randInt(0, palettes.length - 1)];
  const gradX = rand(-22, 22);
  const gradY = rand(-18, 18);
  const hasBarSplit = Math.random() < 0.55;
  const splitX = randInt(8, CROP_W - 8);
  const barTone = rand(-28, 28);

  for (let y = 0; y < CROP_H; y++) {
    for (let x = 0; x < CROP_W; x++) {
      const fx = x / CROP_W - 0.5;
      const fy = y / CROP_H - 0.5;
      let r = base[0] + fx * gradX + fy * gradY;
      let g = base[1] + fx * gradX + fy * gradY;
      let b = base[2] + fx * gradX + fy * gradY;

      if (hasBarSplit && x > splitX) {
        r += barTone;
        g += barTone;
        b += barTone;
      }
      const n = rand(-7, 7);
      const idx = (y * CROP_W + x) * 3;
      buf[idx] = clampByte(r + n);
      buf[idx + 1] = clampByte(g + n);
      buf[idx + 2] = clampByte(b + n);
    }
  }
}

function addBackgroundArtifacts(buf: Uint8Array, isNegative: boolean): void {
  if (isNegative && Math.random() < 0.55) {
    // Blown-out flashbang or pure bright sky
    const lvl = randInt(220, 252);
    for (let i = 0; i < buf.length; i += 3) {
      buf[i] = clampByte(lvl + rand(-8, 8));
      buf[i + 1] = clampByte(lvl + rand(-8, 8));
      buf[i + 2] = clampByte(lvl + rand(-8, 8));
    }
    return;
  }

  // Optional bright vertical pillar / wall edge / HUD glare streak
  if (Math.random() < 0.42) {
    const px = randInt(0, CROP_W - 4);
    const pw = randInt(1, 5);
    const py0 = Math.random() < 0.5 ? 0 : randInt(0, CROP_H - 10);
    const py1 = Math.random() < 0.5 ? CROP_H : randInt(py0 + 6, CROP_H);
    const boost = rand(40, 125);
    const alpha = rand(0.35, 0.85);
    for (let y = py0; y < py1; y++) {
      for (let x = px; x < Math.min(CROP_W, px + pw); x++) {
        const i = (y * CROP_W + x) * 3;
        buf[i] = clampByte(buf[i] + boost * alpha);
        buf[i + 1] = clampByte(buf[i + 1] + boost * alpha);
        buf[i + 2] = clampByte(buf[i + 2] + boost * alpha);
      }
    }
  }

  // Optional horizontal translucent bar border / map beam
  if (Math.random() < 0.35) {
    const py = randInt(0, CROP_H - 2);
    const ph = randInt(1, 2);
    const boost = rand(35, 110);
    for (let y = py; y < Math.min(CROP_H, py + ph); y++) {
      for (let x = 0; x < CROP_W; x++) {
        const i = (y * CROP_W + x) * 3;
        buf[i] = clampByte(buf[i] + boost);
        buf[i + 1] = clampByte(buf[i + 1] + boost);
        buf[i + 2] = clampByte(buf[i + 2] + boost);
      }
    }
  }

  // Optional subtle Gaussian-like sensor noise
  if (Math.random() < 0.5) {
    for (let i = 0; i < buf.length; i++) {
      buf[i] = clampByte(buf[i] + rand(-5, 5));
    }
  }
}

function drawGlyph(
  buf: Uint8Array,
  glyph: GlyphMask,
  x0: number,
  y0: number,
  targetW: number,
  targetH: number,
  color: [number, number, number],
  opacity: number,
  gamma: number
): void {
  for (let dy = 0; dy < targetH; dy++) {
    const py = y0 + dy;
    if (py < 0 || py >= CROP_H) continue;
    const sy = ((dy + 0.5) * glyph.h) / targetH - 0.5;
    const sy0 = Math.max(0, Math.min(glyph.h - 1, Math.floor(sy)));
    const sy1 = Math.max(0, Math.min(glyph.h - 1, sy0 + 1));
    const wy = Math.max(0, Math.min(1, sy - sy0));

    for (let dx = 0; dx < targetW; dx++) {
      const px = x0 + dx;
      if (px < 0 || px >= CROP_W) continue;
      const sx = ((dx + 0.5) * glyph.w) / targetW - 0.5;
      const sx0 = Math.max(0, Math.min(glyph.w - 1, Math.floor(sx)));
      const sx1 = Math.max(0, Math.min(glyph.w - 1, sx0 + 1));
      const wx = Math.max(0, Math.min(1, sx - sx0));

      const top =
        glyph.alpha[sy0 * glyph.w + sx0] * (1 - wx) +
        glyph.alpha[sy0 * glyph.w + sx1] * wx;
      const bot =
        glyph.alpha[sy1 * glyph.w + sx0] * (1 - wx) +
        glyph.alpha[sy1 * glyph.w + sx1] * wx;
      const a = Math.pow(Math.max(0, top * (1 - wy) + bot * wy), gamma) * opacity;
      if (a <= 0.01) continue;

      const idx = (py * CROP_W + px) * 3;
      buf[idx] = clampByte(buf[idx] * (1 - a) + color[0] * a);
      buf[idx + 1] = clampByte(buf[idx + 1] * (1 - a) + color[1] * a);
      buf[idx + 2] = clampByte(buf[idx + 2] * (1 - a) + color[2] * a);
    }
  }
}

async function harvestLiveBackgroundPatches(maxStreams: number): Promise<Uint8Array[]> {
  const clientId = (process.env.TWITCH_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.TWITCH_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret || maxStreams <= 0) return [];

  try {
    const tRes = await fetch("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "client_credentials",
      }),
    });
    if (!tRes.ok) return [];
    const { access_token } = (await tRes.json()) as { access_token: string };

    const sRes = await fetch(
      `https://api.twitch.tv/helix/streams?game_id=516575&language=en&first=${Math.min(100, maxStreams)}`,
      {
        headers: {
          "Client-Id": clientId,
          Authorization: `Bearer ${access_token}`,
        },
      }
    );
    if (!sRes.ok) return [];
    const json = (await sRes.json()) as {
      data?: Array<{ thumbnail_url: string }>;
    };
    const streams = (json.data ?? []).slice(0, maxStreams);
    const patches: Uint8Array[] = [];

    let idx = 0;
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        while (idx < streams.length) {
          const s = streams[idx++];
          try {
            const url = s.thumbnail_url
              .replace("{width}", "1280")
              .replace("{height}", "720");
            const r = await fetch(url, { signal: AbortSignal.timeout(5_000) });
            if (!r.ok) continue;
            const buf = Buffer.from(await r.arrayBuffer());
            const raw = await sharp(buf)
              .resize(HUD_WIDTH, HUD_HEIGHT, { fit: "fill" })
              .removeAlpha()
              .raw()
              .toBuffer();

            // Sample clean 48x30 HUD bar patches *adjacent* to score boxes (real bar color + compression!)
            const sampleBoxes = [
              { x: 486, y: 18 },
              { x: 754, y: 18 },
              { x: 600, y: 52 },
              { x: 660, y: 52 },
            ];
            for (const sb of sampleBoxes) {
              const patch = new Uint8Array(CROP_W * CROP_H * 3);
              for (let y = 0; y < CROP_H; y++) {
                for (let x = 0; x < CROP_W; x++) {
                  const si = ((sb.y + y) * HUD_WIDTH + (sb.x + x)) * 3;
                  const di = (y * CROP_W + x) * 3;
                  patch[di] = raw[si];
                  patch[di + 1] = raw[si + 1];
                  patch[di + 2] = raw[si + 2];
                }
              }
              patches.push(patch);
            }
          } catch {
            // Skip unreachable thumbnail
          }
        }
      })
    );

    return patches;
  } catch {
    return [];
  }
}

async function generateSample(
  livePatches: Uint8Array[]
): Promise<{ jpeg: Buffer; labelLines: string[] }> {
  const buf = new Uint8Array(CROP_W * CROP_H * 3);
  if (livePatches.length > 0 && Math.random() < 0.55) {
    const src = livePatches[randInt(0, livePatches.length - 1)];
    buf.set(src);
    // Random slight brightness tint so patches generalize across maps
    const shift = rand(-22, 22);
    for (let i = 0; i < buf.length; i++) {
      buf[i] = clampByte(buf[i] + shift);
    }
  } else {
    makeProceduralBackground(buf);
  }

  const score = pickScoreValue();
  const labelLines: string[] = [];

  if (score < 0) {
    addBackgroundArtifacts(buf, true);
  } else {
    const chars = String(score).split("").map(Number);
    const scaleH = rand(0.92, 1.08);
    const scaleW = rand(0.92, 1.12);
    const gap = chars.length === 2 ? randInt(1, 3) : 0;

    const dims = chars.map((d) => {
      const g = GLYPH_MASKS[d];
      return {
        g,
        w: Math.max(4, Math.round(g.w * scaleW)),
        h: Math.max(12, Math.round(g.h * scaleH)),
      };
    });

    const totalW = dims.reduce((s, d) => s + d.w, 0) + gap * (dims.length - 1);
    const maxH = Math.max(...dims.map((d) => d.h));

    // Centered inside 48x30 with ±4px shift to handle 4:3 / 16:10 / OBS offsets
    let cursorX =
      Math.floor((CROP_W - totalW) / 2) + randInt(-4, 4);
    const baseY =
      Math.floor((CROP_H - maxH) / 2) + randInt(-4, 4);

    const whiteLvl = randInt(232, 255);
    const tint = rand(-8, 8);
    const color: [number, number, number] = [
      clampByte(whiteLvl + tint),
      clampByte(whiteLvl),
      clampByte(whiteLvl - tint),
    ];
    const opacity = rand(0.82, 1.0);
    const gamma = rand(0.75, 1.25);

    addBackgroundArtifacts(buf, false);

    for (const item of dims) {
      const x0 = Math.max(1, Math.min(CROP_W - item.w - 1, cursorX));
      const y0 = Math.max(1, Math.min(CROP_H - item.h - 1, baseY));
      drawGlyph(buf, item.g, x0, y0, item.w, item.h, color, opacity, gamma);

      const cx = (x0 + item.w / 2) / CROP_W;
      const cy = (y0 + item.h / 2) / CROP_H;
      const bw = item.w / CROP_W;
      const bh = item.h / CROP_H;
      labelLines.push(
        `${item.g.digit} ${cx.toFixed(6)} ${cy.toFixed(6)} ${bw.toFixed(6)} ${bh.toFixed(6)}`
      );
      cursorX += item.w + gap;
    }
  }

  let pipeline = sharp(Buffer.from(buf), {
    raw: { width: CROP_W, height: CROP_H, channels: 3 },
  });
  if (Math.random() < 0.25) {
    pipeline = pipeline.blur(rand(0.35, 0.75));
  }
  const jpeg = await pipeline.jpeg({ quality: randInt(48, 88) }).toBuffer();
  return { jpeg, labelLines };
}

async function main() {
  loadEnvLocal();
  const opts = parseArgs(process.argv.slice(2));

  console.log(
    `[dataset] Building YOLOv8 score dataset (train=${opts.train}, val=${opts.val}, live=${opts.noLive ? 0 : opts.live})`
  );

  const imgTrain = path.join(opts.outDir, "images", "train");
  const imgVal = path.join(opts.outDir, "images", "val");
  const lblTrain = path.join(opts.outDir, "labels", "train");
  const lblVal = path.join(opts.outDir, "labels", "val");

  fs.rmSync(opts.outDir, { recursive: true, force: true });
  for (const dir of [imgTrain, imgVal, lblTrain, lblVal]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const livePatches = opts.noLive
    ? []
    : await harvestLiveBackgroundPatches(opts.live);
  console.log(
    `[dataset] Harvested ${livePatches.length} real HUD background patch(es) from Twitch`
  );

  const writeSplit = async (
    count: number,
    imgDir: string,
    lblDir: string,
    prefix: string
  ) => {
    for (let i = 0; i < count; i++) {
      const { jpeg, labelLines } = await generateSample(livePatches);
      const name = `${prefix}_${String(i).padStart(5, "0")}`;
      fs.writeFileSync(path.join(imgDir, `${name}.jpg`), jpeg);
      fs.writeFileSync(
        path.join(lblDir, `${name}.txt`),
        labelLines.join("\n")
      );
    }
  };

  await writeSplit(opts.train, imgTrain, lblTrain, "tr");
  await writeSplit(opts.val, imgVal, lblVal, "vl");

  const dataYaml = [
    `path: .`,
    `train: images/train`,
    `val: images/val`,
    `names:`,
    ...Array.from({ length: 10 }, (_, d) => `  ${d}: "${d}"`),
    ``,
  ].join("\n");
  fs.writeFileSync(path.join(opts.outDir, "data.yaml"), dataYaml, "utf8");

  const zipPath = `${opts.outDir}.zip`;
  fs.rmSync(zipPath, { force: true });
  if (process.platform === "win32") {
    // PowerShell 5.1 Compress-Archive writes backslash entry names that break Linux unzip.
    // Use .NET ZipArchive directly with POSIX forward slashes.
    const psOut = opts.outDir.replace(/'/g, "''");
    const psZip = zipPath.replace(/'/g, "''");
    const psScript = [
      "Add-Type -AssemblyName System.IO.Compression",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      `$src = (Resolve-Path -LiteralPath '${psOut}').Path`,
      `$zip = [System.IO.Compression.ZipFile]::Open('${psZip}', 'Create')`,
      "try {",
      "  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {",
      "    $rel = $_.FullName.Substring($src.Length).TrimStart('\\', '/').Replace('\\', '/')",
      "    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, 'Optimal')",
      "  }",
      "} finally {",
      "  $zip.Dispose()",
      "}",
    ].join("; ");
    const res = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-Command", psScript],
      { stdio: "inherit" }
    );
    if (res.status !== 0) {
      throw new Error(`ZipArchive creation exited with status ${res.status}`);
    }
  } else {
    const res = spawnSync("zip", ["-r", "-q", zipPath, "."], {
      cwd: opts.outDir,
      stdio: "inherit",
    });
    if (res.status !== 0) {
      throw new Error(`zip exited with status ${res.status}`);
    }
  }

  const zipMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(2);
  console.log(
    `[dataset] Done! Upload ${zipPath} (${zipMb} MB) to ml/train_score_yolov8.ipynb in Google Colab.`
  );
  console.log(
    `[dataset] Expected enemy box ref: (${ENEMY_SCORE_YOLO_BOX.x},${ENEMY_SCORE_YOLO_BOX.y} ${ENEMY_SCORE_YOLO_BOX.w}x${ENEMY_SCORE_YOLO_BOX.h})`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
