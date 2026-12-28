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

// Calibrated 7x11 bitmap digits matching Valorant's tall DIN/Tungsten HUD font
const DIGIT_PATTERNS_7X11: Record<string, string[]> = {
  "0": [
    "0011100",
    "0110110",
    "1100011",
    "1100011",
    "1100011",
    "1100011",
    "1100011",
    "1100011",
    "1100011",
    "0110110",
    "0011100",
  ],
  "1": [
    "0001100",
    "0011100",
    "0111100",
    "0001100",
    "0001100",
    "0001100",
    "0001100",
    "0001100",
    "0001100",
    "0001100",
    "0111110",
  ],
  "2": [
    "0111110",
    "1100011",
    "1100011",
    "0000011",
    "0000110",
    "0001100",
    "0011000",
    "0110000",
    "1100000",
    "1111111",
    "1111111",
  ],
  "3": [
    "0111110",
    "1100011",
    "0000011",
    "0000011",
    "0011110",
    "0011110",
    "0000011",
    "0000011",
    "0000011",
    "1100011",
    "0111110",
  ],
  "4": [
    "0000110",
    "0001110",
    "0011110",
    "0110110",
    "1100110",
    "1100110",
    "1111111",
    "1111111",
    "0000110",
    "0000110",
    "0000110",
  ],
  "5": [
    "1111111",
    "1111111",
    "1100000",
    "1100000",
    "1111110",
    "1100011",
    "0000011",
    "0000011",
    "1100011",
    "1100011",
    "0111110",
  ],
  "6": [
    "0001110",
    "0011100",
    "0111000",
    "0110000",
    "1111110",
    "1110111",
    "1100011",
    "1100011",
    "1100011",
    "0111110",
    "0011100",
  ],
  "7": [
    "1111111",
    "1111111",
    "0000011",
    "0000110",
    "0000110",
    "0001100",
    "0001100",
    "0011000",
    "0011000",
    "0011000",
    "0011000",
  ],
  "8": [
    "0011100",
    "0110110",
    "1100011",
    "1100011",
    "0111110",
    "0111110",
    "1100011",
    "1100011",
    "1100011",
    "0110110",
    "0011100",
  ],
  "9": [
    "0011100",
    "0111110",
    "1100011",
    "1100011",
    "1100011",
    "0111111",
    "0000110",
    "0001100",
    "0011000",
    "0110000",
    "0110000",
  ],
};

const DIGIT_TEMPLATES: Array<{ digit: number; vec: Float32Array }> =
  Object.entries(DIGIT_PATTERNS_7X11).map(([d, rows]) => {
    const raw = new Float32Array(11 * 7);
    for (let y = 0; y < 11; y++) {
      for (let x = 0; x < 7; x++) {
        raw[y * 7 + x] = rows[y][x] === "1" ? 1 : 0;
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
  const scoreBox = (
    b: HudBox
  ): {
    best: { agent: string; score: number };
    second: { score: number };
    median: number;
  } | null => {
    const patch = extractPatchRgb(rawFrame, frameW, frameH, b, TEMPLATE_SIZE);
    const std = patchStdDev(patch);
    if (std < 22) return null;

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
    return { best, second, median };
  };

  let result = scoreBox(box);
  if (!result) {
    return {
      side,
      slot,
      agent: null,
      score: 0,
      secondBestScore: 0,
      present: false,
    };
  }

  // Micro-align borderline matches across 4 one-pixel neighbors
  if (result.best.score >= 0.4 && result.best.score < 0.78) {
    const shifts: Array<[number, number]> = [
      [-1, 0],
      [1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const [dx, dy] of shifts) {
      const cand = scoreBox({ x: box.x + dx, y: box.y + dy, w: box.w, h: box.h });
      if (cand && cand.best.score > result.best.score) {
        result = cand;
      }
    }
  }

  const { best, second, median } = result;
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
    if (seenEmpty && s.score < 0.68) {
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
  // Estimate local HUD bar background luminance from rows just above & below the digit band
  const bgs: number[] = [];
  const sampleRows = [
    box.y - 3,
    box.y - 2,
    box.y + box.h + 1,
    box.y + box.h + 2,
  ];
  for (const sy of sampleRows) {
    if (sy < 0 || sy >= HUD_HEIGHT) continue;
    for (let x = box.x; x < box.x + box.w; x++) {
      const idx = (sy * frameW + x) * 3;
      bgs.push(
        0.299 * rawFrame[idx] +
          0.587 * rawFrame[idx + 1] +
          0.114 * rawFrame[idx + 2]
      );
    }
  }
  bgs.sort((a, b) => a - b);
  const bgMed = bgs.length > 0 ? bgs[Math.floor(bgs.length / 2)] : 100;
  const thr = Math.max(165, bgMed + 35);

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
      if ((lum > thr && sat < 90) || (lum > 225 && sat < 55)) {
        mask[y * box.w + x] = 1;
        brightCount += 1;
      }
    }
  }

  if (brightCount < 12 || brightCount > box.w * box.h * 0.52) return null;

  // 4-connected component extraction to isolate score digits from pillars/noise/sky
  const visited = new Uint8Array(box.w * box.h);
  const comps: Array<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    pts: Array<[number, number]>;
  }> = [];

  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const startIdx = y * box.w + x;
      if (mask[startIdx] === 0 || visited[startIdx] === 1) continue;

      const queue: Array<[number, number]> = [[x, y]];
      visited[startIdx] = 1;
      const pts: Array<[number, number]> = [];
      let bx0 = x;
      let bx1 = x;
      let by0 = y;
      let by1 = y;

      while (queue.length > 0) {
        const [cx, cy] = queue.pop()!;
        pts.push([cx, cy]);
        if (cx < bx0) bx0 = cx;
        if (cx > bx1) bx1 = cx;
        if (cy < by0) by0 = cy;
        if (cy > by1) by1 = cy;

        const neighbors: Array<[number, number]> = [
          [cx + 1, cy],
          [cx - 1, cy],
          [cx, cy + 1],
          [cx, cy - 1],
        ];
        for (const [nx, ny] of neighbors) {
          if (nx < 0 || nx >= box.w || ny < 0 || ny >= box.h) continue;
          const nIdx = ny * box.w + nx;
          if (mask[nIdx] === 1 && visited[nIdx] === 0) {
            visited[nIdx] = 1;
            queue.push([nx, ny]);
          }
        }
      }

      const bw = bx1 - bx0 + 1;
      const bh = by1 - by0 + 1;
      if (bh < 10 || bh > 16 || bw < 2 || bw > 14 || pts.length < 12) continue;
      if (by0 === 0 && by1 === box.h - 1 && bw > 10) continue;

      comps.push({ x0: bx0, y0: by0, x1: bx1, y1: by1, pts });
    }
  }

  comps.sort((a, b) => a.x0 - b.x0);
  if (comps.length === 0 || comps.length > 2) return null;

  let value = 0;
  for (const comp of comps) {
    const bw = comp.x1 - comp.x0 + 1;
    const bh = comp.y1 - comp.y0 + 1;

    // Narrow tall stroke => '1'
    if (bw <= 4 && bh >= 11) {
      value = value * 10 + 1;
      continue;
    }

    const ptSet = new Set(comp.pts.map(([px, py]) => py * box.w + px));
    const vecRaw = new Float32Array(11 * 7);
    for (let ty = 0; ty < 11; ty++) {
      for (let tx = 0; tx < 7; tx++) {
        const sx = Math.min(comp.x1, comp.x0 + Math.floor(((tx + 0.5) * bw) / 7));
        const sy = Math.min(comp.y1, comp.y0 + Math.floor(((ty + 0.5) * bh) / 11));
        vecRaw[ty * 7 + tx] = ptSet.has(sy * box.w + sx) ? 1 : 0;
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
    if (bestScore < 0.42 || bestDigit < 0) return null;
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

  const uniqueLeft = new Set(
    leftDetected.map((s) => (s.agent ?? "").toLowerCase())
  );
  const uniqueRight = new Set(
    rightDetected.map((s) => (s.agent ?? "").toLowerCase())
  );
  const allAlive =
    inGame &&
    leftDetected.length === 5 &&
    rightDetected.length === 5 &&
    uniqueLeft.size === 5 &&
    uniqueRight.size === 5;

  if (allAlive) {
    reason += " [5v5 all alive]";
  } else if (inGame) {
    reason += ` [partial ${leftDetected.length}v${rightDetected.length} — agents dead]`;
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
    allAlive,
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
