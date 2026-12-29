import { normalizeVector } from "./agent-templates";

export interface ScoreDigitTemplate {
  digit: number;
  nativeWidth: number;
  vec8: Float32Array;
  vecNative: Float32Array;
  strokeIdx: number[];
  bgIdx: number[];
}

// Averaged real-capture 8x14 Valorant DIN/Tungsten digit prototypes harvested
// from live 1280x720 Twitch previews (values 0..9 scaled to 0.0..1.0).
// Captures real anti-aliasing, stroke weight, and JPEG softness.
const REAL_CAPTURED_8X14: Record<number, string[]> = {
  0: [
    "03677620",
    "27866872",
    "58311484",
    "77100286",
    "77100186",
    "86100186",
    "86100186",
    "86100186",
    "86100186",
    "76100186",
    "77100285",
    "58311484",
    "27867871",
    "03677520",
  ],
  1: [
    "01124543",
    "23578976",
    "56888876",
    "44435876",
    "11114876",
    "00014876",
    "00014876",
    "00014876",
    "00014876",
    "00014876",
    "00014876",
    "00014876",
    "00014876",
    "00013655",
  ],
  2: [
    "04777630",
    "38755872",
    "68311485",
    "33100276",
    "00000285",
    "00001584",
    "00004761",
    "00037730",
    "00178300",
    "01684000",
    "04851000",
    "38721111",
    "79866664",
    "68888885",
  ],
  3: [
    "02677631",
    "38866873",
    "48311485",
    "23111286",
    "00011385",
    "01124783",
    "01268961",
    "00146883",
    "01111486",
    "11111177",
    "33111178",
    "68411486",
    "48866883",
    "13677631",
  ],
  4: [
    "00025310",
    "00147300",
    "00265100",
    "01374100",
    "01662100",
    "02751220",
    "04732640",
    "17612750",
    "38402751",
    "58535863",
    "68888986",
    "34445874",
    "00102751",
    "01112541",
  ],
  5: [
    "25544452",
    "59888884",
    "58322221",
    "58100000",
    "58111100",
    "58578620",
    "49866882",
    "47300384",
    "01000186",
    "00000187",
    "12000186",
    "48200394",
    "38755872",
    "03788620",
  ],
  6: [
    "10037310",
    "10168200",
    "00385100",
    "01572000",
    "02751000",
    "15864310",
    "27888751",
    "48644783",
    "78200385",
    "77110276",
    "77100286",
    "68312484",
    "37766872",
    "03787630",
  ],
  7: [
    "35656653",
    "79888895",
    "87211593",
    "65000681",
    "11003850",
    "00006820",
    "00018610",
    "00049300",
    "00077100",
    "00285000",
    "00582000",
    "01751000",
    "03830000",
    "13410000",
  ],
  8: [
    "13788731",
    "37855872",
    "59311494",
    "78100296",
    "78200395",
    "38633782",
    "17988961",
    "37755772",
    "78200396",
    "96000178",
    "96000178",
    "88211397",
    "49755883",
    "15788741",
  ],
  9: [
    "02566420",
    "26866862",
    "69411495",
    "96000178",
    "96000078",
    "87100287",
    "59522695",
    "26888982",
    "01457950",
    "00006810",
    "00029500",
    "00178100",
    "10394011",
    "00680100",
  ],
};

// Measured average glyph widths at 1280x720 (height = 14px)
const NATIVE_DIGIT_WIDTH: Record<number, number> = {
  0: 8,
  1: 5,
  2: 8,
  3: 8,
  4: 9,
  5: 8,
  6: 8,
  7: 8,
  8: 8,
  9: 8,
};

function resampleGrid(
  src: Float32Array,
  sw: number,
  sh: number,
  dw: number,
  dh: number
): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let ty = 0; ty < dh; ty++) {
    const sy = ((ty + 0.5) * sh) / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1));
    const wy = Math.max(0, Math.min(1, sy - y0));
    for (let tx = 0; tx < dw; tx++) {
      const sx = ((tx + 0.5) * sw) / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1));
      const wx = Math.max(0, Math.min(1, sx - x0));
      const top = src[y0 * sw + x0] * (1 - wx) + src[y0 * sw + x1] * wx;
      const bot = src[y1 * sw + x0] * (1 - wx) + src[y1 * sw + x1] * wx;
      out[ty * dw + tx] = top * (1 - wy) + bot * wy;
    }
  }
  return out;
}

export const SCORE_DIGIT_TEMPLATES: ScoreDigitTemplate[] = Object.entries(
  REAL_CAPTURED_8X14
).map(([d, rows]) => {
  const digit = Number(d);
  const raw8 = new Float32Array(14 * 8);
  for (let y = 0; y < 14; y++) {
    for (let x = 0; x < 8; x++) {
      raw8[y * 8 + x] = Number(rows[y][x]) / 9;
    }
  }
  const nativeWidth = NATIVE_DIGIT_WIDTH[digit] ?? 8;
  const rawNative =
    nativeWidth === 8 ? raw8 : resampleGrid(raw8, 8, 14, nativeWidth, 14);

  const strokeIdx: number[] = [];
  const bgIdx: number[] = [];
  for (let i = 0; i < rawNative.length; i++) {
    if (rawNative[i] >= 0.55) strokeIdx.push(i);
    else if (rawNative[i] <= 0.15) bgIdx.push(i);
  }

  return {
    digit,
    nativeWidth,
    vec8: normalizeVector(raw8),
    vecNative: normalizeVector(rawNative),
    strokeIdx,
    bgIdx,
  };
});
