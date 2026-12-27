import sharp from "sharp";
import type { DetectedHudSlot, HudParseResult } from "@/lib/types";
import {
  normalizeVector,
  type AgentTemplate,
  type AgentTemplateSet,
} from "./agent-templates";
import {
  ALLY_BAR_SAMPLE,
  ALLY_SCORE_BOX,
  ENEMY_BAR_SAMPLE,
  ENEMY_SCORE_BOX,
  HUD_HEIGHT,
  HUD_WIDTH,
  LEFT_AGENT_SLOTS,
  RIGHT_AGENT_SLOTS,
  TEMPLATE_SIZE,
  TIMER_BOX,
  type HudBox,
} from "./hud-layout";

// Clean 5x7 bitmap digits for lightweight white-on-HUD score reading (0-9)
const DIGIT_PATTERNS_5X7: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
};

const DIGIT_TEMPLATES: Array<{ digit: number; vec: Float32Array }> =
  Object.entries(DIGIT_PATTERNS_5X7).map(([d, rows]) => {
    const raw = new Float32Array(7 * 5);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 5; x++) {
        raw[y * 5 + x] = rows[y][x] === "1" ? 1 : 0;
      }
    }
    return { digit: Number(d), vec: normalizeVector(raw) };
  });

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function extractPatchRgb(
  rawFrame: Uint8Array,
  frameW: number,
  frameH: number,
  box: HudBox,
  outSize: number
): Float32Array {
  const out = new Float32Array(outSize * outSize * 3);
  const scaleX = box.w / outSize;
  const scaleY = box.h / outSize;

  for (let oy = 0; oy < outSize; oy++) {
    const sy = Math.min(frameH - 1, Math.max(0, box.y + (oy + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(frameH - 1, y0 + 1);
    const wy = sy - y0;

    for (let ox = 0; ox < outSize; ox++) {
      const sx = Math.min(frameW - 1, Math.max(0, box.x + (ox + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(frameW - 1, x0 + 1);
      const wx = sx - x0;

      const idx00 = (y0 * frameW + x0) * 3;
      const idx10 = (y0 * frameW + x1) * 3;
      const idx01 = (y1 * frameW + x0) * 3;
      const idx11 = (y1 * frameW + x1) * 3;
      const outIdx = (oy * outSize + ox) * 3;

      for (let c = 0; c < 3; c++) {
        const top = rawFrame[idx00 + c] * (1 - wx) + rawFrame[idx10 + c] * wx;
        const bot = rawFrame[idx01 + c] * (1 - wx) + rawFrame[idx11 + c] * wx;
        out[outIdx + c] = top * (1 - wy) + bot * wy;
      }
    }
  }

  return out;
}

function patchStdDev(rgb: Float32Array): number {
  const n = rgb.length / 3;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    sum += 0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2];
  }
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    const lum = 0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2];
    const d = lum - mean;
    sq += d * d;
  }
  return Math.sqrt(sq / n);
}

function maskedNcc(
  patchRgb: Float32Array,
  tmplVec: Float32Array,
  mask: Uint8Array,
  opaqueCount: number
): number {
  if (opaqueCount === 0) return 0;
  let sum = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    const j = i * 3;
    sum += patchRgb[j] + patchRgb[j + 1] + patchRgb[j + 2];
  }
  const mean = sum / (opaqueCount * 3);

  let sq = 0;
  let sDot = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    const j = i * 3;
    const dr = patchRgb[j] - mean;
    const dg = patchRgb[j + 1] - mean;
    const db = patchRgb[j + 2] - mean;
    sq += dr * dr + dg * dg + db * db;
    sDot += dr * tmplVec[j] + dg * tmplVec[j + 1] + db * tmplVec[j + 2];
  }
  return sq > 1e-6 ? sDot / Math.sqrt(sq) : 0;
}

function matchAgentPatch(
  rawFrame: Uint8Array,
  frameW: number,
  frameH: number,
  box: HudBox,
  side: "left" | "right",
  slot: number,
  templates: AgentTemplate[]
): DetectedHudSlot {
  const patch = extractPatchRgb(rawFrame, frameW, frameH, box, TEMPLATE_SIZE);
  const std = patchStdDev(patch);
  if (std < 22) {
    return {
      side,
      slot,
      agent: null,
      score: 0,
      secondBestScore: 0,
      present: false,
    };
  }

  const scores: Array<{ agent: string; score: number }> = [];
  for (const t of templates) {
    const simNormal = maskedNcc(
      patch,
      t.rgbNormal,
      t.maskNormal,
      t.opaqueCountNormal
    );
    const simFlipped = maskedNcc(
      patch,
      t.rgbFlipped,
      t.maskFlipped,
      t.opaqueCountFlipped
    );
    const score = Math.max(simNormal, simFlipped);
    scores.push({ agent: t.displayName, score });
  }

  scores.sort((a, b) => b.score - a.score);
  const best = scores[0];
  const second = scores[1] ?? { score: 0 };
  const median = scores[Math.floor(scores.length / 2)]?.score ?? 0;

  const present = best.score >= 0.60 && best.score - median >= 0.22;
  return {
    side,
    slot,
    agent: present ? best.agent : null,
    score: Number(best.score.toFixed(3)),
    secondBestScore: Number(second.score.toFixed(3)),
    present,
  };
}

function applyCenterPackingFilter(
  slots: DetectedHudSlot[],
  side: "left" | "right"
): DetectedHudSlot[] {
  // Innermost slot is index 4 on left, index 0 on right
  const ordered = side === "left" ? [...slots].reverse() : [...slots];

  let seenEmpty = false;
  for (const s of ordered) {
    if (!s.present) {
      seenEmpty = true;
      continue;
    }
    if (seenEmpty && s.score < 0.78) {
      s.present = false;
      s.agent = null;
    }
  }
  return slots;
}

function sampleBarTint(
  rawFrame: Uint8Array,
  frameW: number,
  box: HudBox,
  kind: "ally" | "enemy"
): number {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  for (let y = box.y; y < box.y + box.h; y++) {
    for (let x = box.x; x < box.x + box.w; x++) {
      const idx = (y * frameW + x) * 3;
      sumR += rawFrame[idx];
      sumG += rawFrame[idx + 1];
      sumB += rawFrame[idx + 2];
      count += 1;
    }
  }
  if (count === 0) return 0;
  const r = sumR / count;
  const g = sumG / count;
  const b = sumB / count;
  return kind === "ally" ? (g + b) / 2 - r : r - (g + b) / 2;
}

function sampleTimerContrast(
  rawFrame: Uint8Array,
  frameW: number,
  box: HudBox
): number {
  let whiteCount = 0;
  let total = 0;
  let lumSum = 0;
  const lums: number[] = [];

  for (let y = box.y; y < box.y + box.h; y++) {
    for (let x = box.x; x < box.x + box.w; x++) {
      const idx = (y * frameW + x) * 3;
      const r = rawFrame[idx];
      const g = rawFrame[idx + 1];
      const b = rawFrame[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 210 && sat < 35) whiteCount += 1;
      lumSum += lum;
      lums.push(lum);
      total += 1;
    }
  }
  if (total === 0) return 0;
  const mean = lumSum / total;
  let sq = 0;
  for (const lum of lums) {
    const d = lum - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / total);
  const whiteFrac = whiteCount / total;
  // Ideal Valorant timer has ~10-35% crisp white digit pixels and high contrast
  if (whiteFrac < 0.04 || whiteFrac > 0.55 || std < 28) return whiteFrac * 0.3;
  return Math.min(1, whiteFrac + std / 220);
}

function readSingleScoreBox(
  rawFrame: Uint8Array,
  frameW: number,
  box: HudBox
): number | null {
  const mask = new Uint8Array(box.w * box.h);
  let brightCount = 0;

  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const idx = ((box.y + y) * frameW + (box.x + x)) * 3;
      const r = rawFrame[idx];
      const g = rawFrame[idx + 1];
      const b = rawFrame[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 205 && sat < 45) {
        mask[y * box.w + x] = 1;
        brightCount += 1;
      }
    }
  }

  // Bail out on empty background or washed-out white sky
  const frac = brightCount / (box.w * box.h);
  if (frac < 0.03 || frac > 0.45) return null;

  // Segment connected vertical column runs as digits
  const colCounts = new Int32Array(box.w);
  for (let x = 0; x < box.w; x++) {
    for (let y = 0; y < box.h; y++) {
      colCounts[x] += mask[y * box.w + x];
    }
  }

  const spans: Array<{ x0: number; x1: number }> = [];
  let inSpan = false;
  let start = 0;
  for (let x = 0; x < box.w; x++) {
    if (colCounts[x] >= 1 && !inSpan) {
      inSpan = true;
      start = x;
    } else if (colCounts[x] === 0 && inSpan) {
      inSpan = false;
      if (x - start >= 2) spans.push({ x0: start, x1: x - 1 });
    }
  }
  if (inSpan && box.w - start >= 2) {
    spans.push({ x0: start, x1: box.w - 1 });
  }

  if (spans.length === 0 || spans.length > 2) return null;

  let value = 0;
  for (const sp of spans) {
    let y0 = box.h;
    let y1 = -1;
    for (let y = 0; y < box.h; y++) {
      for (let x = sp.x0; x <= sp.x1; x++) {
        if (mask[y * box.w + x]) {
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    const dw = sp.x1 - sp.x0 + 1;
    const dh = y1 - y0 + 1;
    if (dh < 8 || dh > 20 || dw < 2 || dw > 16) return null;

    // Resample cropped digit bounding box into 5x7
    const vecRaw = new Float32Array(7 * 5);
    for (let ty = 0; ty < 7; ty++) {
      for (let tx = 0; tx < 5; tx++) {
        const sx = Math.min(sp.x1, sp.x0 + Math.floor((tx / 5) * dw));
        const sy = Math.min(y1, y0 + Math.floor((ty / 7) * dh));
        vecRaw[ty * 5 + tx] = mask[sy * box.w + sx];
      }
    }
    const norm = normalizeVector(vecRaw);

    let bestDigit = -1;
    let bestScore = -1;
    for (const tmpl of DIGIT_TEMPLATES) {
      const s = dot(norm, tmpl.vec);
      if (s > bestScore) {
        bestScore = s;
        bestDigit = tmpl.digit;
      }
    }
    if (bestScore < 0.48 || bestDigit < 0) return null;
    value = value * 10 + bestDigit;
  }

  return value >= 0 && value <= 30 ? value : null;
}

export async function parseValorantHud(
  imageBuffer: Buffer,
  templates: AgentTemplateSet
): Promise<HudParseResult> {
  const start = performance.now();

  const rawBuffer = await sharp(imageBuffer)
    .resize(HUD_WIDTH, HUD_HEIGHT, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();

  const raw = new Uint8Array(
    rawBuffer.buffer,
    rawBuffer.byteOffset,
    rawBuffer.byteLength
  );

  const leftAgents = applyCenterPackingFilter(
    LEFT_AGENT_SLOTS.map((box, i) =>
      matchAgentPatch(raw, HUD_WIDTH, HUD_HEIGHT, box, "left", i, templates.agents)
    ),
    "left"
  );
  const rightAgents = applyCenterPackingFilter(
    RIGHT_AGENT_SLOTS.map((box, i) =>
      matchAgentPatch(raw, HUD_WIDTH, HUD_HEIGHT, box, "right", i, templates.agents)
    ),
    "right"
  );

  const leftDetected = leftAgents.filter((s) => s.present);
  const rightDetected = rightAgents.filter((s) => s.present);
  const allDetected = [...leftDetected, ...rightDetected];
  const totalDetected = allDetected.length;

  const meanScore =
    totalDetected > 0
      ? allDetected.reduce((sum, s) => sum + s.score, 0) / totalDetected
      : 0;

  const allyTintScore = Number(
    sampleBarTint(raw, HUD_WIDTH, ALLY_BAR_SAMPLE, "ally").toFixed(2)
  );
  const enemyTintScore = Number(
    sampleBarTint(raw, HUD_WIDTH, ENEMY_BAR_SAMPLE, "enemy").toFixed(2)
  );
  const barColorSeparation = allyTintScore + enemyTintScore;
  const timerContrast = Number(
    sampleTimerContrast(raw, HUD_WIDTH, TIMER_BOX).toFixed(3)
  );

  const bothSides = leftDetected.length >= 1 && rightDetected.length >= 1;
  let inGame = false;
  let reason = "";

  if (
    totalDetected >= 2 &&
    bothSides &&
    meanScore >= 0.63 &&
    (barColorSeparation >= 15 || timerContrast >= 0.15 || totalDetected >= 4)
  ) {
    inGame = true;
    reason = `Detected ${leftDetected.length}v${rightDetected.length} agents (avg ${(meanScore * 100).toFixed(0)}%), timer contrast ${timerContrast.toFixed(2)}`;
  } else if (totalDetected >= 5 && bothSides && meanScore >= 0.60) {
    inGame = true;
    reason = `Detected ${totalDetected} agents across both teams (colorblind-safe gate, avg ${(meanScore * 100).toFixed(0)}%)`;
  } else {
    reason = `Not in-game HUD (${leftDetected.length}v${rightDetected.length} agents, avg ${(meanScore * 100).toFixed(0)}%, barSep ${barColorSeparation.toFixed(1)}, timer ${timerContrast.toFixed(2)})`;
  }

  const leftScore = inGame
    ? readSingleScoreBox(raw, HUD_WIDTH, ALLY_SCORE_BOX)
    : null;
  const rightScore = inGame
    ? readSingleScoreBox(raw, HUD_WIDTH, ENEMY_SCORE_BOX)
    : null;

  const hudConfidence = inGame
    ? Number(
        Math.min(
          0.99,
          meanScore * 0.7 +
            Math.min(1, totalDetected / 6) * 0.2 +
            Math.min(1, Math.max(0, timerContrast)) * 0.1
        ).toFixed(3)
      )
    : Number(Math.min(0.45, meanScore * 0.4).toFixed(3));

  return {
    inGame,
    hudConfidence,
    leftAgents,
    rightAgents,
    leftScore,
    rightScore,
    allyTintScore,
    enemyTintScore,
    timerContrast,
    timingMs: Number((performance.now() - start).toFixed(1)),
    reason,
  };
}
