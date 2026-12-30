import fs from "node:fs";
import path from "node:path";
import type { YoloScoreModelStatus } from "@/lib/types";
import { YOLO_SCORE_INPUT_SIZE, type HudBox } from "./hud-layout";

export interface YoloDigitDetection {
  digit: number;
  confidence: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

interface OrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(
    feeds: Record<string, unknown>
  ): Promise<Record<string, { data: Float32Array | ArrayLike<number>; dims: readonly number[] }>>;
}

interface CachedYoloState {
  session: OrtSessionLike | null;
  modelPath: string;
  mtimeMs: number;
  error: string | null;
}

const globalForYolo = globalThis as unknown as {
  __vtcYoloScoreSession?: CachedYoloState;
  __vtcYoloScoreLoading?: Promise<OrtSessionLike | null>;
};

export function getYoloScoreModelPath(): string {
  const override = process.env.VTC_SCORE_YOLO_MODEL?.trim();
  if (override) return override;
  return path.join(
    /*turbopackIgnore: true*/ process.cwd(),
    "data",
    "models",
    "score-yolov8n.onnx"
  );
}

export function getYoloScoreModelStatus(): YoloScoreModelStatus {
  const modelPath = getYoloScoreModelPath();
  let available = false;
  let mtimeMs = 0;
  try {
    const stat = fs.statSync(modelPath);
    available = stat.isFile() && stat.size > 0;
    mtimeMs = stat.mtimeMs;
  } catch {
    available = false;
  }

  const cached = globalForYolo.__vtcYoloScoreSession;
  const loaded = Boolean(
    available &&
      cached?.session &&
      cached.modelPath === modelPath &&
      cached.mtimeMs === mtimeMs
  );

  return {
    available,
    loaded,
    modelPath,
    error: cached?.modelPath === modelPath ? cached.error : null,
  };
}

async function ensureYoloSession(): Promise<OrtSessionLike | null> {
  const modelPath = getYoloScoreModelPath();
  let stat: fs.Stats;
  try {
    stat = fs.statSync(modelPath);
    if (!stat.isFile() || stat.size === 0) return null;
  } catch {
    return null;
  }

  const cached = globalForYolo.__vtcYoloScoreSession;
  if (
    cached?.session &&
    cached.modelPath === modelPath &&
    cached.mtimeMs === stat.mtimeMs
  ) {
    return cached.session;
  }

  if (globalForYolo.__vtcYoloScoreLoading) {
    return globalForYolo.__vtcYoloScoreLoading;
  }

  const loadPromise = (async () => {
    try {
      const ort = await import("onnxruntime-node");
      const session = (await ort.InferenceSession.create(modelPath, {
        executionProviders: ["cpu"],
        graphOptimizationLevel: "all",
      })) as unknown as OrtSessionLike;

      globalForYolo.__vtcYoloScoreSession = {
        session,
        modelPath,
        mtimeMs: stat.mtimeMs,
        error: null,
      };
      return session;
    } catch (err) {
      globalForYolo.__vtcYoloScoreSession = {
        session: null,
        modelPath,
        mtimeMs: stat.mtimeMs,
        error: err instanceof Error ? err.message : String(err),
      };
      return null;
    } finally {
      globalForYolo.__vtcYoloScoreLoading = undefined;
    }
  })();

  globalForYolo.__vtcYoloScoreLoading = loadPromise;
  return loadPromise;
}

/**
 * Exact Ultralytics LetterBox(128, 128) preprocessing from an RGB frame buffer.
 * Resizes the crop (e.g. 48x30) to fit 128px width/height with aspect ratio preserved,
 * centers it over 114/255 grey padding, and returns NCHW float32 [3 * 128 * 128] in [0, 1].
 */
export function buildYoloScoreTensor(
  rawFrame: Uint8Array,
  frameW: number,
  frameH: number,
  box: HudBox
): Float32Array {
  const S = YOLO_SCORE_INPUT_SIZE;
  const planeSize = S * S;
  const tensor = new Float32Array(3 * planeSize);
  const padVal = 114 / 255;
  tensor.fill(padVal);

  const scale = Math.min(S / box.w, S / box.h);
  const newW = Math.round(box.w * scale);
  const newH = Math.round(box.h * scale);
  const padLeft = Math.floor((S - newW) / 2);
  const padTop = Math.floor((S - newH) / 2);

  for (let dy = 0; dy < newH; dy++) {
    const sy = Math.min(
      frameH - 1,
      Math.max(0, box.y + ((dy + 0.5) * box.h) / newH - 0.5)
    );
    const y0 = Math.floor(sy);
    const y1 = Math.min(frameH - 1, y0 + 1);
    const wy = sy - y0;
    const outY = padTop + dy;
    if (outY < 0 || outY >= S) continue;

    for (let dx = 0; dx < newW; dx++) {
      const sx = Math.min(
        frameW - 1,
        Math.max(0, box.x + ((dx + 0.5) * box.w) / newW - 0.5)
      );
      const x0 = Math.floor(sx);
      const x1 = Math.min(frameW - 1, x0 + 1);
      const wx = sx - x0;
      const outX = padLeft + dx;
      if (outX < 0 || outX >= S) continue;

      const i00 = (y0 * frameW + x0) * 3;
      const i10 = (y0 * frameW + x1) * 3;
      const i01 = (y1 * frameW + x0) * 3;
      const i11 = (y1 * frameW + x1) * 3;
      const outIdx = outY * S + outX;

      for (let c = 0; c < 3; c++) {
        const top = rawFrame[i00 + c] * (1 - wx) + rawFrame[i10 + c] * wx;
        const bot = rawFrame[i01 + c] * (1 - wx) + rawFrame[i11 + c] * wx;
        tensor[c * planeSize + outIdx] = (top * (1 - wy) + bot * wy) / 255;
      }
    }
  }

  return tensor;
}

function iou(a: YoloDigitDetection, b: YoloDigitDetection): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function makeDetection(
  digit: number,
  confidence: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): YoloDigitDetection {
  return {
    digit,
    confidence,
    x1,
    y1,
    x2,
    y2,
    cx: (x1 + x2) / 2,
    cy: (y1 + y2) / 2,
    w: x2 - x1,
    h: y2 - y1,
  };
}

/**
 * Decodes YOLOv8n ONNX output tensors into a Valorant score (0..30) or null.
 * Supports:
 * - Standard Ultralytics `[1, 14, N]` (`4 + 10` classes, channel-first)
 * - Transposed `[1, N, 14]`
 * - NMS-exported `[1, K, 6]` (`[x1, y1, x2, y2, conf, cls]`)
 */
export function decodeYoloScoreOutput(
  data: Float32Array | ArrayLike<number>,
  dims: readonly number[],
  confThreshold = 0.45,
  iouThreshold = 0.45
): { score: number | null; detections: YoloDigitDetection[] } {
  const candidates: YoloDigitDetection[] = [];

  if (dims.length === 3 && dims[0] === 1 && dims[2] === 6) {
    // NMS-exported [1, K, 6] => [x1, y1, x2, y2, conf, cls]
    const k = dims[1];
    for (let i = 0; i < k; i++) {
      const base = i * 6;
      const conf = Number(data[base + 4]);
      if (conf < confThreshold) continue;
      const cls = Math.round(Number(data[base + 5]));
      if (cls < 0 || cls > 9) continue;
      candidates.push(
        makeDetection(
          cls,
          conf,
          Number(data[base]),
          Number(data[base + 1]),
          Number(data[base + 2]),
          Number(data[base + 3])
        )
      );
    }
  } else if (dims.length === 3 && dims[0] === 1 && dims[1] === 14) {
    // Standard Ultralytics [1, 14, N]
    const n = dims[2];
    for (let i = 0; i < n; i++) {
      let bestCls = -1;
      let bestConf = 0;
      for (let c = 0; c < 10; c++) {
        const conf = Number(data[(4 + c) * n + i]);
        if (conf > bestConf) {
          bestConf = conf;
          bestCls = c;
        }
      }
      if (bestConf < confThreshold || bestCls < 0) continue;
      const cx = Number(data[i]);
      const cy = Number(data[n + i]);
      const w = Number(data[2 * n + i]);
      const h = Number(data[3 * n + i]);
      candidates.push(
        makeDetection(bestCls, bestConf, cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)
      );
    }
  } else if (dims.length === 3 && dims[0] === 1 && dims[2] === 14) {
    // Transposed [1, N, 14]
    const n = dims[1];
    for (let i = 0; i < n; i++) {
      const base = i * 14;
      let bestCls = -1;
      let bestConf = 0;
      for (let c = 0; c < 10; c++) {
        const conf = Number(data[base + 4 + c]);
        if (conf > bestConf) {
          bestConf = conf;
          bestCls = c;
        }
      }
      if (bestConf < confThreshold || bestCls < 0) continue;
      const cx = Number(data[base]);
      const cy = Number(data[base + 1]);
      const w = Number(data[base + 2]);
      const h = Number(data[base + 3]);
      candidates.push(
        makeDetection(bestCls, bestConf, cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)
      );
    }
  } else {
    return { score: null, detections: [] };
  }

  // Filter to valid letterboxed score band coordinates (content sits in y ∈ [24, 104])
  const bounded = candidates.filter(
    (d) =>
      d.cy >= 20 &&
      d.cy <= 108 &&
      d.h >= 18 &&
      d.h <= 66 &&
      d.w >= 6 &&
      d.w <= 44
  );

  // Class-agnostic NMS so duplicate class hypotheses on one glyph collapse to best digit
  bounded.sort((a, b) => b.confidence - a.confidence);
  const kept: YoloDigitDetection[] = [];
  for (const cand of bounded) {
    if (kept.some((prev) => iou(prev, cand) >= iouThreshold)) continue;
    kept.push(cand);
  }

  kept.sort((a, b) => a.cx - b.cx);

  if (kept.length === 1) {
    return { score: kept[0].digit, detections: kept };
  }

  if (kept.length === 2) {
    const [d1, d2] = kept;
    const dy = Math.abs(d1.cy - d2.cy);
    const dx = d2.cx - d1.cx;
    if (dy <= 18 && dx >= 8 && dx <= 52) {
      const value = d1.digit * 10 + d2.digit;
      if (value >= 0 && value <= 30) {
        return { score: value, detections: kept };
      }
    }
    return { score: null, detections: kept };
  }

  return { score: null, detections: kept };
}

export async function readScoreBoxYolo(
  rawFrame: Uint8Array,
  frameW: number,
  frameH: number,
  box: HudBox
): Promise<number | null> {
  const session = await ensureYoloSession();
  if (!session) return null;

  try {
    const ort = await import("onnxruntime-node");
    const inputData = buildYoloScoreTensor(rawFrame, frameW, frameH, box);
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    const tensor = new ort.Tensor("float32", inputData, [
      1,
      3,
      YOLO_SCORE_INPUT_SIZE,
      YOLO_SCORE_INPUT_SIZE,
    ]);
    const outputs = await session.run({ [inputName]: tensor });
    const out = outputs[outputName] ?? Object.values(outputs)[0];
    if (!out) return null;
    return decodeYoloScoreOutput(out.data, out.dims).score;
  } catch {
    return null;
  }
}
