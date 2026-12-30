import sharp from "sharp";
import type { DetectedHudSlot, HudParseResult } from "@/lib/types";
import {
  computeGradientMagnitude,
  normalizeVector,
  type AgentTemplate,
  type AgentTemplateSet,
} from "./agent-templates";
import {
  ALLY_BAR_SAMPLE,
  ALLY_SCORE_BOX,
  ALLY_SCORE_YOLO_BOX,
  ENEMY_BAR_SAMPLE,
  ENEMY_SCORE_BOX,
  ENEMY_SCORE_YOLO_BOX,
  HUD_HEIGHT,
  HUD_WIDTH,
  LEFT_AGENT_SLOTS,
  RIGHT_AGENT_SLOTS,
  TEMPLATE_SIZE,
  TIMER_BOX,
  type HudBox,
} from "./hud-layout";
import {
  SCORE_DIGIT_TEMPLATES,
  type ScoreDigitTemplate,
} from "./score-templates";
import {
  getYoloScoreModelStatus,
  readScoreBoxYolo,
} from "./yolo-score-ocr";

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

function maskedScalarNcc(
  patchGrad: Float32Array,
  tmplGrad: Float32Array,
  mask: Uint8Array,
  opaqueCount: number
): number {
  if (opaqueCount === 0) return 0;
  let sum = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    sum += patchGrad[i];
  }
  const mean = sum / opaqueCount;

  let sq = 0;
  let sDot = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    const d = patchGrad[i] - mean;
    sq += d * d;
    sDot += d * tmplGrad[i];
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

    const patchGrad = computeGradientMagnitude(patch, TEMPLATE_SIZE);
    const scores: Array<{ agent: string; score: number }> = [];
    for (const t of templates) {
      const rgbNormal = maskedNcc(
        patch,
        t.rgbNormal,
        t.maskNormal,
        t.opaqueCountNormal
      );
      const gradNormal = maskedScalarNcc(
        patchGrad,
        t.gradNormal,
        t.maskNormal,
        t.opaqueCountNormal
      );
      const simNormal = 0.84 * rgbNormal + 0.16 * gradNormal;

      const rgbFlipped = maskedNcc(
        patch,
        t.rgbFlipped,
        t.maskFlipped,
        t.opaqueCountFlipped
      );
      const gradFlipped = maskedScalarNcc(
        patchGrad,
        t.gradFlipped,
        t.maskFlipped,
        t.opaqueCountFlipped
      );
      const simFlipped = 0.84 * rgbFlipped + 0.16 * gradFlipped;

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

  // Micro-align borderline matches across 1-2px neighbor shifts
  if (result.best.score >= 0.4 && result.best.score < 0.78) {
    const shifts: Array<[number, number]> = [
      [-1, 0],
      [1, 0],
      [0, 1],
      [0, -1],
      [0, 2],
    ];
    for (const [dx, dy] of shifts) {
      const cand = scoreBox({ x: box.x + dx, y: box.y + dy, w: box.w, h: box.h });
      if (cand && cand.best.score > result.best.score) {
        result = cand;
      }
    }
  }

  const { best, second, median } = result;
  const present =
    best.score >= 0.6 &&
    best.score - median >= 0.23 &&
    best.score - second.score >= 0.06;
  return {
    side,
    slot,
    agent: present ? best.agent : null,
    score: Number(best.score.toFixed(3)),
    secondBestScore: Number(second.score.toFixed(3)),
    present,
  };
}

function suppressSameTeamDuplicates(slots: DetectedHudSlot[]): DetectedHudSlot[] {
  const bestByAgent = new Map<string, DetectedHudSlot>();
  for (const s of slots) {
    if (!s.present || !s.agent) continue;
    const key = s.agent.toLowerCase();
    const prev = bestByAgent.get(key);
    if (!prev) {
      bestByAgent.set(key, s);
      continue;
    }
    if (s.score > prev.score) {
      prev.present = false;
      prev.agent = null;
      bestByAgent.set(key, s);
    } else {
      s.present = false;
      s.agent = null;
    }
  }
  return slots;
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

function extractWindowPatch(
  fg: Float32Array,
  boxW: number,
  x: number,
  y: number,
  w: number,
  h: number
): Float32Array {
  const patch = new Float32Array(w * h);
  for (let ty = 0; ty < h; ty++) {
    for (let tx = 0; tx < w; tx++) {
      patch[ty * w + tx] = fg[(y + ty) * boxW + (x + tx)];
    }
  }
  return patch;
}

function scoreWindowAt(
  fg: Float32Array,
  boxW: number,
  x: number,
  y: number,
  tmpl: ScoreDigitTemplate
): number {
  const patch = extractWindowPatch(fg, boxW, x, y, tmpl.nativeWidth, 14);
  let sSum = 0;
  for (const i of tmpl.strokeIdx) sSum += patch[i];
  const sMean = sSum / Math.max(1, tmpl.strokeIdx.length);
  if (sMean < 0.45) return -1;

  let bSum = 0;
  for (const i of tmpl.bgIdx) bSum += patch[i];
  const bMean = bSum / Math.max(1, tmpl.bgIdx.length);
  if (sMean - bMean < 0.25) return -1;

  return dot(normalizeVector(patch), tmpl.vecNative);
}

function disambiguateZeroEight(
  best: { digit: number; score: number },
  second: { digit: number; score: number },
  patch8x14: Float32Array
): [{ digit: number; score: number }, { digit: number; score: number }] {
  if (
    (best.digit === 0 && second.digit === 8) ||
    (best.digit === 8 && second.digit === 0)
  ) {
    let midCenter = 0;
    for (let y = 5; y <= 6; y++) {
      for (let x = 2; x <= 5; x++) {
        midCenter += patch8x14[y * 8 + x];
      }
    }
    midCenter /= 8;
    if (best.digit === 0 && midCenter > 0.45) return [second, best];
    if (best.digit === 8 && midCenter < 0.25) return [second, best];
  }
  return [best, second];
}

function slidingWindowReadScore(
  fg: Float32Array,
  boxW: number,
  boxH: number
): number | null {
  let maxFg = 0;
  for (let i = 0; i < fg.length; i++) {
    if (fg[i] > maxFg) maxFg = fg[i];
  }
  if (maxFg < 0.5) return null;

  const evalAllDigitsAt = (x: number, y: number) => {
    const scored: Array<{ digit: number; score: number; nw: number }> = [];
    for (const t of SCORE_DIGIT_TEMPLATES) {
      if (x + t.nativeWidth > boxW - 1) continue;
      const s = scoreWindowAt(fg, boxW, x, y, t);
      if (s > 0) scored.push({ digit: t.digit, score: s, nw: t.nativeWidth });
    }
    if (scored.length === 0) return null;
    scored.sort((a, b) => b.score - a.score);
    let best = { digit: scored[0].digit, score: scored[0].score };
    let second = {
      digit: scored[1]?.digit ?? -1,
      score: scored[1]?.score ?? 0,
    };
    if (
      x + 8 <= boxW &&
      ((best.digit === 0 && second.digit === 8) ||
        (best.digit === 8 && second.digit === 0))
    ) {
      const p8 = extractWindowPatch(fg, boxW, x, y, 8, 14);
      [best, second] = disambiguateZeroEight(best, second, p8);
    }
    const nw =
      SCORE_DIGIT_TEMPLATES.find((t) => t.digit === best.digit)?.nativeWidth ??
      8;
    return { best, second, nw };
  };

  // 1) Single-digit centered scan
  let bestSingle = { d: -1, s: -1, second: -1, x: 0, y: 0, nw: 8 };
  for (let y = 1; y <= boxH - 15; y++) {
    for (let x = 9; x <= 19; x++) {
      const r = evalAllDigitsAt(x, y);
      if (!r) continue;
      if (r.best.score > bestSingle.s) {
        bestSingle = {
          d: r.best.digit,
          s: r.best.score,
          second: r.second.score,
          x,
          y,
          nw: r.nw,
        };
      }
    }
  }

  // 2) Two-digit scan (10..29) aligned on same row
  const tensTmpls = SCORE_DIGIT_TEMPLATES.filter(
    (t) => t.digit === 1 || t.digit === 2
  );
  let bestPair = { val: -1, avgS: -1 };
  for (let y = 1; y <= boxH - 15; y++) {
    for (let x1 = 4; x1 <= 14; x1++) {
      for (const t1 of tensTmpls) {
        if (x1 + t1.nativeWidth > boxW - 1) continue;
        const s1 = scoreWindowAt(fg, boxW, x1, y, t1);
        if (s1 < 0.68) continue;

        const altT1 = tensTmpls.find((t) => t.digit !== t1.digit);
        const altS1 =
          altT1 && x1 + altT1.nativeWidth <= boxW - 1
            ? scoreWindowAt(fg, boxW, x1, y, altT1)
            : 0;
        if (s1 - Math.max(0, altS1) < 0.08) continue;

        for (let gap = 1; gap <= 4; gap++) {
          const x2 = x1 + t1.nativeWidth + gap;
          const r2 = evalAllDigitsAt(x2, y);
          if (!r2) continue;
          if (r2.best.score < 0.68 || r2.best.score - r2.second.score < 0.07) {
            continue;
          }
          const val = t1.digit * 10 + r2.best.digit;
          if (val > 30) continue;
          const avgS = (s1 + r2.best.score) / 2;
          if (avgS > bestPair.avgS) {
            bestPair = { val, avgS };
          }
        }
      }
    }
  }

  if (bestPair.val >= 10 && bestPair.avgS >= 0.72) {
    return bestPair.val;
  }

  if (
    bestSingle.d >= 0 &&
    bestSingle.s >= 0.73 &&
    bestSingle.s - bestSingle.second >= 0.08
  ) {
    // Flank guard: ensure a single-digit match isn't half of a double-digit score
    let leftPeak = 0;
    let rightPeak = 0;
    for (let y = bestSingle.y; y < bestSingle.y + 14; y++) {
      for (let x = 2; x < Math.max(2, bestSingle.x - 2); x++) {
        if (fg[y * boxW + x] > 0.65) leftPeak += 1;
      }
      for (
        let x = Math.min(boxW - 2, bestSingle.x + bestSingle.nw + 2);
        x < boxW - 2;
        x++
      ) {
        if (fg[y * boxW + x] > 0.65) rightPeak += 1;
      }
    }
    if (leftPeak <= 18 && rightPeak <= 18) {
      return bestSingle.d;
    }
  }

  return null;
}

export function readScoreBox(
  rawFrame: Uint8Array,
  frameW: number,
  box: HudBox
): number | null {
  // Estimate local HUD bar background luminance from 2 rows above & 2 rows below
  const bgs: number[] = [];
  const sampleRows = [
    box.y - 2,
    box.y - 1,
    box.y + box.h,
    box.y + box.h + 1,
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

  // Reject blown-out backgrounds (flashbangs / white skies) where digits lose contrast
  if (bgMed > 218) return null;

  // Build continuous soft foreground map (anti-aliasing preserved)
  const fg = new Float32Array(box.w * box.h);
  const lumArr = new Float32Array(box.w * box.h);
  const satArr = new Float32Array(box.w * box.h);
  const denom = Math.max(35, 248 - bgMed);

  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const idx = ((box.y + y) * frameW + (box.x + x)) * 3;
      const r = rawFrame[idx];
      const g = rawFrame[idx + 1];
      const b = rawFrame[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const chromaPenalty = Math.max(0, 1 - Math.max(0, sat - 35) / 75);
      const p = y * box.w + x;
      lumArr[p] = lum;
      satArr[p] = sat;
      fg[p] = Math.max(0, Math.min(1, (lum - bgMed) / denom)) * chromaPenalty;
    }
  }

  const attemptRead = (thrDelta: number): number | null => {
    const thr = Math.max(148, Math.min(244, bgMed + thrDelta));
    const mask = new Uint8Array(box.w * box.h);
    let brightCount = 0;

    for (let p = 0; p < mask.length; p++) {
      if (lumArr[p] > thr && satArr[p] < 85) {
        mask[p] = 1;
        brightCount += 1;
      }
    }

    if (brightCount < 12 || brightCount > box.w * box.h * 0.52) return null;

    // 8-connected components keep thin diagonal strokes (6, 4, 2, 7, 9) intact
    const visited = new Uint8Array(box.w * box.h);
    const comps: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    let droppedLargeComponent = false;

    for (let y = 0; y < box.h; y++) {
      for (let x = 0; x < box.w; x++) {
        const startIdx = y * box.w + x;
        if (mask[startIdx] === 0 || visited[startIdx] === 1) continue;

        const queue: Array<[number, number]> = [[x, y]];
        visited[startIdx] = 1;
        let count = 0;
        let bx0 = x;
        let bx1 = x;
        let by0 = y;
        let by1 = y;

        while (queue.length > 0) {
          const [cx, cy] = queue.pop()!;
          count += 1;
          if (cx < bx0) bx0 = cx;
          if (cx > bx1) bx1 = cx;
          if (cy < by0) by0 = cy;
          if (cy > by1) by1 = cy;

          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cx + dx;
              const ny = cy + dy;
              if (nx < 0 || nx >= box.w || ny < 0 || ny >= box.h) continue;
              const nIdx = ny * box.w + nx;
              if (mask[nIdx] === 1 && visited[nIdx] === 0) {
                visited[nIdx] = 1;
                queue.push([nx, ny]);
              }
            }
          }
        }

        const bw = bx1 - bx0 + 1;
        const bh = by1 - by0 + 1;
        if (bh < 10 || bh > 16 || bw < 2 || bw > 22 || count < 12) {
          // A large tall blob merged with noise/glare means one digit may be
          // hidden inside it — defer to sliding-window fallback instead of
          // returning only the surviving sibling digit (e.g. 12 -> 2).
          if (bh >= 10 && bw > 11 && count >= 12) {
            droppedLargeComponent = true;
          }
          continue;
        }
        if (by0 === 0 && by1 === box.h - 1 && bw > 11) {
          droppedLargeComponent = true;
          continue;
        }

        // Split touching double-digit components at vertical valley
        if (bw >= 13) {
          let bestSplit = Math.floor((bx0 + bx1) / 2);
          let minCol = Infinity;
          for (let sx = bx0 + 4; sx <= bx1 - 4; sx++) {
            let colSum = 0;
            for (let sy = by0; sy <= by1; sy++) {
              colSum += fg[sy * box.w + sx];
            }
            if (colSum < minCol) {
              minCol = colSum;
              bestSplit = sx;
            }
          }
          comps.push({ x0: bx0, y0: by0, x1: bestSplit - 1, y1: by1 });
          comps.push({ x0: bestSplit + 1, y0: by0, x1: bx1, y1: by1 });
        } else {
          comps.push({ x0: bx0, y0: by0, x1: bx1, y1: by1 });
        }
      }
    }

    if (droppedLargeComponent) return null;

    comps.sort((a, b) => a.x0 - b.x0);
    if (comps.length === 0 || comps.length > 2) return null;

    let value = 0;
    for (const comp of comps) {
      const bw = comp.x1 - comp.x0 + 1;
      const bh = comp.y1 - comp.y0 + 1;
      if (bw < 2) return null;

      // Bilinearly resample continuous grayscale foreground into 8x14
      const vecRaw = new Float32Array(14 * 8);
      for (let ty = 0; ty < 14; ty++) {
        const sy = comp.y0 + ((ty + 0.5) * bh) / 14 - 0.5;
        const y0 = Math.max(comp.y0, Math.min(comp.y1, Math.floor(sy)));
        const y1 = Math.max(comp.y0, Math.min(comp.y1, y0 + 1));
        const wy = Math.max(0, Math.min(1, sy - y0));
        for (let tx = 0; tx < 8; tx++) {
          const sx = comp.x0 + ((tx + 0.5) * bw) / 8 - 0.5;
          const x0 = Math.max(comp.x0, Math.min(comp.x1, Math.floor(sx)));
          const x1 = Math.max(comp.x0, Math.min(comp.x1, x0 + 1));
          const wx = Math.max(0, Math.min(1, sx - x0));
          const top =
            fg[y0 * box.w + x0] * (1 - wx) + fg[y0 * box.w + x1] * wx;
          const bot =
            fg[y1 * box.w + x0] * (1 - wx) + fg[y1 * box.w + x1] * wx;
          vecRaw[ty * 8 + tx] = top * (1 - wy) + bot * wy;
        }
      }

      const norm = normalizeVector(vecRaw);
      const ranked = SCORE_DIGIT_TEMPLATES.map((t) => ({
        digit: t.digit,
        score: dot(norm, t.vec8),
      })).sort((a, b) => b.score - a.score);

      let best = ranked[0];
      let second = ranked[1];

      // Width-aware rule for Valorant's narrow '1' glyph
      if (bw <= 5) {
        const one = ranked.find((r) => r.digit === 1);
        if (one && one.score >= 0.55) {
          best = one;
          second = ranked.find((r) => r.digit !== 1) ?? second;
        }
      } else if (best.digit === 1 && bw >= 7) {
        const nextBest = ranked.find((r) => r.digit !== 1);
        if (nextBest) {
          best = nextBest;
          second =
            ranked.find((r) => r.digit !== 1 && r.digit !== best.digit) ??
            second;
        }
      }

      [best, second] = disambiguateZeroEight(best, second, vecRaw);

      // Reject low-confidence or ambiguous digits instead of guessing wrong
      if (best.score < 0.62 || best.score - second.score < 0.07) return null;
      value = value * 10 + best.digit;
    }

    return value >= 0 && value <= 30 ? value : null;
  };

  return (
    attemptRead(28) ??
    attemptRead(20) ??
    slidingWindowReadScore(fg, box.w, box.h)
  );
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

  const leftAgents = suppressSameTeamDuplicates(
    applyCenterPackingFilter(
      LEFT_AGENT_SLOTS.map((box, i) =>
        matchAgentPatch(raw, HUD_WIDTH, HUD_HEIGHT, box, "left", i, templates.agents)
      ),
      "left"
    )
  );
  const rightAgents = suppressSameTeamDuplicates(
    applyCenterPackingFilter(
      RIGHT_AGENT_SLOTS.map((box, i) =>
        matchAgentPatch(raw, HUD_WIDTH, HUD_HEIGHT, box, "right", i, templates.agents)
      ),
      "right"
    )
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

  let leftScore: number | null = null;
  let rightScore: number | null = null;
  let scoreEngine: "yolov8n" | "classical" = "classical";

  if (inGame) {
    const yoloAvailable = getYoloScoreModelStatus().available;
    if (yoloAvailable) {
      const [yLeft, yRight] = await Promise.all([
        readScoreBoxYolo(raw, HUD_WIDTH, HUD_HEIGHT, ALLY_SCORE_YOLO_BOX),
        readScoreBoxYolo(raw, HUD_WIDTH, HUD_HEIGHT, ENEMY_SCORE_YOLO_BOX),
      ]);
      leftScore =
        yLeft !== null ? yLeft : readScoreBox(raw, HUD_WIDTH, ALLY_SCORE_BOX);
      rightScore =
        yRight !== null
          ? yRight
          : readScoreBox(raw, HUD_WIDTH, ENEMY_SCORE_BOX);
      scoreEngine = "yolov8n";
    } else {
      leftScore = readScoreBox(raw, HUD_WIDTH, ALLY_SCORE_BOX);
      rightScore = readScoreBox(raw, HUD_WIDTH, ENEMY_SCORE_BOX);
    }
  }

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
    scoreEngine,
    allyTintScore,
    enemyTintScore,
    timerContrast,
    timingMs: Number((performance.now() - start).toFixed(1)),
    reason,
  };
}
