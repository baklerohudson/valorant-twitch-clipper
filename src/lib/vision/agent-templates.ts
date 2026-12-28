import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { TEMPLATE_SIZE } from "./hud-layout";

export interface AgentTemplate {
  uuid: string;
  displayName: string;
  rgbNormal: Float32Array;
  gradNormal: Float32Array;
  maskNormal: Uint8Array;
  opaqueCountNormal: number;
  rgbFlipped: Float32Array;
  gradFlipped: Float32Array;
  maskFlipped: Uint8Array;
  opaqueCountFlipped: number;
}

export interface AgentTemplateSet {
  size: number;
  agents: AgentTemplate[];
  fetchedAt: string;
}

interface ManifestEntry {
  uuid: string;
  displayName: string;
  file: string;
}

interface ManifestFile {
  fetchedAt: string;
  agents: ManifestEntry[];
}

export function normalizeVector(vec: Float32Array): Float32Array {
  const n = vec.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += vec[i];
  const mean = sum / n;

  const out = new Float32Array(n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const v = vec[i] - mean;
    out[i] = v;
    sq += v * v;
  }
  const norm = Math.sqrt(sq);
  if (norm > 1e-6) {
    const inv = 1 / norm;
    for (let i = 0; i < n; i++) out[i] *= inv;
  }
  return out;
}

export function computeGradientMagnitude(
  rgb: Uint8Array | Float32Array,
  size: number
): Float32Array {
  const gray = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const j = i * 3;
    gray[i] = 0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2];
  }

  const grad = new Float32Array(size * size);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const idx = y * size + x;
      const gx =
        -gray[idx - size - 1] +
        gray[idx - size + 1] -
        2 * gray[idx - 1] +
        2 * gray[idx + 1] -
        gray[idx + size - 1] +
        gray[idx + size + 1];
      const gy =
        -gray[idx - size - 1] -
        2 * gray[idx - size] -
        gray[idx - size + 1] +
        gray[idx + size - 1] +
        2 * gray[idx + size] +
        gray[idx + size + 1];
      grad[idx] = Math.hypot(gx, gy);
    }
  }
  return grad;
}

async function compileIconBuffer(
  pngBuffer: Buffer,
  size: number
): Promise<{
  rgbNormal: Float32Array;
  gradNormal: Float32Array;
  maskNormal: Uint8Array;
  opaqueCountNormal: number;
  rgbFlipped: Float32Array;
  gradFlipped: Float32Array;
  maskFlipped: Uint8Array;
  opaqueCountFlipped: number;
}> {
  const buildOne = async (flip: boolean) => {
    let pipeline = sharp(pngBuffer).resize(size, size, { fit: "fill" });
    if (flip) {
      pipeline = pipeline.flop();
    }
    const raw = await pipeline.ensureAlpha().raw().toBuffer();

    const pixelCount = size * size;
    const mask = new Uint8Array(pixelCount);
    const rgbBytes = new Uint8Array(pixelCount * 3);
    let sum = 0;
    let opaqueCount = 0;

    for (let i = 0; i < pixelCount; i++) {
      const ri = i * 4;
      const vi = i * 3;
      rgbBytes[vi] = raw[ri];
      rgbBytes[vi + 1] = raw[ri + 1];
      rgbBytes[vi + 2] = raw[ri + 2];

      const a = raw[ri + 3];
      if (a > 128) {
        mask[i] = 1;
        sum += raw[ri] + raw[ri + 1] + raw[ri + 2];
        opaqueCount += 1;
      }
    }

    const vec = new Float32Array(pixelCount * 3);
    const gradVec = new Float32Array(pixelCount);
    if (opaqueCount === 0) {
      return { rgb: vec, grad: gradVec, mask, opaqueCount: 0 };
    }

    const mean = sum / (opaqueCount * 3);
    let sq = 0;
    for (let i = 0; i < pixelCount; i++) {
      if (mask[i] === 0) continue;
      const ri = i * 4;
      const vi = i * 3;
      const dr = raw[ri] - mean;
      const dg = raw[ri + 1] - mean;
      const db = raw[ri + 2] - mean;
      vec[vi] = dr;
      vec[vi + 1] = dg;
      vec[vi + 2] = db;
      sq += dr * dr + dg * dg + db * db;
    }

    const norm = Math.sqrt(sq);
    if (norm > 1e-6) {
      const inv = 1 / norm;
      for (let i = 0; i < vec.length; i++) vec[i] *= inv;
    }

    // Alpha-masked Sobel gradient magnitude (color-invariant reinforcement)
    const rawGrad = computeGradientMagnitude(rgbBytes, size);
    let gSum = 0;
    for (let i = 0; i < pixelCount; i++) {
      if (mask[i] === 1) gSum += rawGrad[i];
    }
    const gMean = gSum / opaqueCount;
    let gSq = 0;
    for (let i = 0; i < pixelCount; i++) {
      if (mask[i] === 0) continue;
      const d = rawGrad[i] - gMean;
      gradVec[i] = d;
      gSq += d * d;
    }
    const gNorm = Math.sqrt(gSq);
    if (gNorm > 1e-6) {
      const gInv = 1 / gNorm;
      for (let i = 0; i < pixelCount; i++) gradVec[i] *= gInv;
    }

    return { rgb: vec, grad: gradVec, mask, opaqueCount };
  };

  const normal = await buildOne(false);
  const flipped = await buildOne(true);

  return {
    rgbNormal: normal.rgb,
    gradNormal: normal.grad,
    maskNormal: normal.mask,
    opaqueCountNormal: normal.opaqueCount,
    rgbFlipped: flipped.rgb,
    gradFlipped: flipped.grad,
    maskFlipped: flipped.mask,
    opaqueCountFlipped: flipped.opaqueCount,
  };
}

function getIconsDir(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "agent-icons");
}

function sanitizeFileName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_") + ".png";
}

const globalForTemplates = globalThis as unknown as {
  __klipsAgentTemplates?: AgentTemplateSet;
  __klipsAgentTemplatesPromise?: Promise<AgentTemplateSet>;
};

const FALLBACK_AGENT_NAMES = [
  "Astra",
  "Breach",
  "Brimstone",
  "Chamber",
  "Clove",
  "Cypher",
  "Deadlock",
  "Fade",
  "Gekko",
  "Harbor",
  "Hush",
  "Iso",
  "Jett",
  "KAY/O",
  "Killjoy",
  "Miks",
  "Neon",
  "Omen",
  "Phoenix",
  "Raze",
  "Reyna",
  "Sage",
  "Skye",
  "Sova",
  "Tejo",
  "Veto",
  "Viper",
  "Vyse",
  "Waylay",
  "Yoru",
];

export function getCachedAgentNames(): string[] {
  if (globalForTemplates.__klipsAgentTemplates) {
    return globalForTemplates.__klipsAgentTemplates.agents
      .map((a) => a.displayName)
      .sort((a, b) => a.localeCompare(b));
  }
  const manifestPath = path.join(getIconsDir(), "manifest.json");
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(
        fs.readFileSync(manifestPath, "utf8")
      ) as ManifestFile;
      const names = (manifest.agents ?? [])
        .map((a) => a.displayName)
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
      if (names.length > 0) return names;
    } catch {
      // Fall through to static list
    }
  }
  return [...FALLBACK_AGENT_NAMES];
}

export function getCachedTemplateCount(): number {
  if (globalForTemplates.__klipsAgentTemplates) {
    return globalForTemplates.__klipsAgentTemplates.agents.length;
  }
  const manifestPath = path.join(getIconsDir(), "manifest.json");
  if (!fs.existsSync(manifestPath)) return 0;
  try {
    const manifest = JSON.parse(
      fs.readFileSync(manifestPath, "utf8")
    ) as ManifestFile;
    return manifest.agents?.length ?? 0;
  } catch {
    return 0;
  }
}

export async function ensureAgentTemplates(
  forceRefresh = false
): Promise<AgentTemplateSet> {
  if (!forceRefresh && globalForTemplates.__klipsAgentTemplates) {
    return globalForTemplates.__klipsAgentTemplates;
  }
  if (!forceRefresh && globalForTemplates.__klipsAgentTemplatesPromise) {
    return globalForTemplates.__klipsAgentTemplatesPromise;
  }

  const promise = loadOrFetchTemplates(forceRefresh);
  globalForTemplates.__klipsAgentTemplatesPromise = promise;
  try {
    const loaded = await promise;
    globalForTemplates.__klipsAgentTemplates = loaded;
    return loaded;
  } finally {
    globalForTemplates.__klipsAgentTemplatesPromise = undefined;
  }
}

async function loadOrFetchTemplates(
  forceRefresh: boolean
): Promise<AgentTemplateSet> {
  const dir = getIconsDir();
  const manifestPath = path.join(dir, "manifest.json");
  fs.mkdirSync(dir, { recursive: true });

  let manifest: ManifestFile | null = null;
  if (!forceRefresh && fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(manifestPath, "utf8")
      ) as ManifestFile;
      if (
        Array.isArray(parsed.agents) &&
        parsed.agents.length >= 15 &&
        parsed.agents.every((a) => fs.existsSync(path.join(dir, a.file)))
      ) {
        manifest = parsed;
      }
    } catch {
      manifest = null;
    }
  }

  if (!manifest) {
    const res = await fetch(
      "https://valorant-api.com/v1/agents?isPlayableCharacter=true",
      { signal: AbortSignal.timeout(10_000) }
    );
    if (!res.ok) {
      throw new Error(
        `Failed to fetch Valorant agents from valorant-api.com (HTTP ${res.status}).`
      );
    }
    const json = (await res.json()) as {
      data?: Array<{
        uuid: string;
        displayName: string;
        displayIcon: string | null;
        isPlayableCharacter: boolean;
      }>;
    };

    const validAgents = (json.data ?? []).filter(
      (a) => a.isPlayableCharacter && a.displayName && a.displayIcon
    );

    const entries: ManifestEntry[] = [];
    const seenNames = new Set<string>();

    // Download icons with bounded concurrency
    const concurrency = 8;
    let idx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (idx < validAgents.length) {
        const current = validAgents[idx++];
        const nameKey = current.displayName.toLowerCase();
        if (seenNames.has(nameKey)) continue;
        seenNames.add(nameKey);

        const file = sanitizeFileName(current.displayName);
        const dest = path.join(dir, file);
        const iconRes = await fetch(current.displayIcon!, {
          signal: AbortSignal.timeout(8_000),
        });
        if (!iconRes.ok) continue;
        const buf = Buffer.from(await iconRes.arrayBuffer());
        fs.writeFileSync(dest, buf);
        entries.push({
          uuid: current.uuid,
          displayName: current.displayName,
          file,
        });
      }
    });
    await Promise.all(workers);

    entries.sort((a, b) => a.displayName.localeCompare(b.displayName));
    manifest = {
      fetchedAt: new Date().toISOString(),
      agents: entries,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }

  const agents: AgentTemplate[] = [];
  for (const entry of manifest.agents) {
    const filePath = path.join(dir, entry.file);
    const pngBuffer = fs.readFileSync(filePath);
    const compiled = await compileIconBuffer(pngBuffer, TEMPLATE_SIZE);
    agents.push({
      uuid: entry.uuid,
      displayName: entry.displayName,
      ...compiled,
    });
  }

  return {
    size: TEMPLATE_SIZE,
    agents,
    fetchedAt: manifest.fetchedAt,
  };
}
