/**
 * Downloads and caches the static word-piece embedding model (model2vec potion-base-8M, int8)
 * directly from HuggingFace (or a configured mirror) into a local cache directory.
 * Node-only; never import from browser code.
 */
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export const DEFAULT_EMBEDDER_REPO = "minishlab/potion-base-8M";
export const DEFAULT_EMBEDDER_REVISION = "bf8b056651a2c21b8d2565580b8569da283cab23";
export const EMBEDDER_FILES = ["vocab.txt", "vectors.i8", "scales.f32"] as const;
export type EmbedderFileName = (typeof EMBEDDER_FILES)[number];

export interface EmbedderConfig {
  repo: string;
  revision: string;
  sourceUrl: string | null;
  cacheDir: string;
  autoDownload: boolean;
}

export interface EmbedderCacheStatus {
  installed: boolean;
  downloading: boolean;
  cacheDir: string;
  totalBytes: number;
  repo: string;
  revision: string;
  sourceUrl: string | null;
  autoDownload: boolean;
}

export function getEmbedderConfig(): EmbedderConfig {
  return {
    repo: process.env.EMBEDDER_MODEL_REPO?.trim() || DEFAULT_EMBEDDER_REPO,
    revision: process.env.EMBEDDER_MODEL_REVISION?.trim() || DEFAULT_EMBEDDER_REVISION,
    sourceUrl: process.env.EMBEDDER_SOURCE_URL?.trim() || null,
    cacheDir: process.env.EMBEDDER_CACHE_DIR?.trim() || path.join(process.cwd(), ".cache", "ai-models", "potion-base-8M"),
    autoDownload: process.env.EMBEDDER_AUTO_DOWNLOAD !== "false",
  };
}

const inFlight = new Map<string, Promise<void>>();

export async function hasEmbedderAssets(dir: string): Promise<boolean> {
  try {
    await Promise.all(EMBEDDER_FILES.map((file) => stat(path.join(dir, file))));
    return true;
  } catch {
    return false;
  }
}

export async function getEmbedderCacheStatus(dir?: string): Promise<EmbedderCacheStatus> {
  const cfg = getEmbedderConfig();
  const cacheDir = dir ?? cfg.cacheDir;
  let totalBytes = 0;
  let installed = true;
  for (const file of EMBEDDER_FILES) {
    try {
      const s = await stat(path.join(cacheDir, file));
      totalBytes += s.size;
    } catch {
      installed = false;
      totalBytes = 0;
      break;
    }
  }
  return {
    installed,
    downloading: inFlight.has(cacheDir),
    cacheDir,
    totalBytes,
    repo: cfg.repo,
    revision: cfg.revision,
    sourceUrl: cfg.sourceUrl,
    autoDownload: cfg.autoDownload,
  };
}

/** Quantizes a HuggingFace model2vec WordPiece model (`tokenizer.json` + `model.safetensors`) to int8 + per-row f32 scales. */
export function quantizeSafetensors(tokenizerJson: string, safetensorsBuf: Buffer): {
  vocabTxt: string;
  vectors: Buffer;
  scales: Buffer;
  rows: number;
  dim: number;
} {
  const tokenizer = JSON.parse(tokenizerJson) as { model?: { type?: string; vocab?: Record<string, number> } };
  if (tokenizer.model?.type !== "WordPiece" || !tokenizer.model.vocab) {
    throw new Error(`Expected a WordPiece tokenizer, got ${tokenizer.model?.type ?? "unknown"}`);
  }
  const vocabEntries = Object.entries(tokenizer.model.vocab).sort((a, b) => a[1] - b[1]);
  vocabEntries.forEach(([, id], i) => {
    if (id !== i) throw new Error(`Vocabulary ids are not dense at ${i}`);
  });

  const headerLen = Number(safetensorsBuf.readBigUInt64LE(0));
  const header = JSON.parse(safetensorsBuf.subarray(8, 8 + headerLen).toString("utf8")) as Record<
    string,
    { dtype: string; shape: [number, number]; data_offsets: [number, number] }
  >;
  const tensorEntry = Object.entries(header).find(([k]) => k !== "__metadata__");
  if (!tensorEntry) throw new Error("No tensor found in model.safetensors");
  const [name, info] = tensorEntry;
  if (info.dtype !== "F32") throw new Error(`Expected F32 tensor ${name}, got ${info.dtype}`);
  const [rows, dim] = info.shape;
  if (rows !== vocabEntries.length) throw new Error(`Tensor rows ${rows} != vocabulary ${vocabEntries.length}`);

  const start = 8 + headerLen + info.data_offsets[0];
  const floats = new Float32Array(
    safetensorsBuf.buffer.slice(safetensorsBuf.byteOffset + start, safetensorsBuf.byteOffset + start + rows * dim * 4),
  );

  const vectors = new Int8Array(rows * dim);
  const scales = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    let max = 0;
    for (let c = 0; c < dim; c++) max = Math.max(max, Math.abs(floats[r * dim + c]));
    const scale = max / 127 || 1;
    scales[r] = scale;
    for (let c = 0; c < dim; c++) vectors[r * dim + c] = Math.round(floats[r * dim + c] / scale);
  }

  return {
    vocabTxt: vocabEntries.map(([token]) => token).join("\n") + "\n",
    vectors: Buffer.from(vectors.buffer),
    scales: Buffer.from(scales.buffer),
    rows,
    dim,
  };
}

export interface DownloadEmbedderOptions {
  dir?: string;
  repo?: string;
  revision?: string;
  sourceUrl?: string | null;
  force?: boolean;
  fetchImpl?: typeof fetch;
}

function resolveDownloadBaseUrl(cfg: EmbedderConfig, opts?: DownloadEmbedderOptions): string {
  const custom = opts?.sourceUrl !== undefined ? opts.sourceUrl : cfg.sourceUrl;
  if (custom) return custom.replace(/\/+$/, "");
  const repo = opts?.repo?.trim() || cfg.repo;
  const revision = opts?.revision?.trim() || cfg.revision;
  return `https://huggingface.co/${repo}/resolve/${revision}`;
}

/** Downloads and quantizes the embedding model into `dir`. Deduplicates concurrent calls for the same directory. */
export async function downloadEmbedderAssets(opts?: DownloadEmbedderOptions): Promise<void> {
  const cfg = getEmbedderConfig();
  const dir = opts?.dir ?? cfg.cacheDir;
  if (!opts?.force && (await hasEmbedderAssets(dir))) return;

  const existing = inFlight.get(dir);
  if (existing) return existing;

  const task = (async () => {
    const fetchImpl = opts?.fetchImpl ?? fetch;
    const baseUrl = resolveDownloadBaseUrl(cfg, opts);

    const fetchFile = async (file: string) => {
      const res = await fetchImpl(`${baseUrl}/${file}`, { redirect: "follow" });
      if (!res.ok) throw new Error(`Failed to download ${file} from ${baseUrl} (${res.status})`);
      return res;
    };

    const [tokenizerJson, safetensorsBuf] = await Promise.all([
      fetchFile("tokenizer.json").then((r) => r.text()),
      fetchFile("model.safetensors").then(async (r) => Buffer.from(await r.arrayBuffer())),
    ]);

    const { vocabTxt, vectors, scales } = quantizeSafetensors(tokenizerJson, safetensorsBuf);

    await mkdir(dir, { recursive: true });
    const suffix = `.tmp-${process.pid}-${Date.now()}`;
    const writes: Array<[EmbedderFileName, string | Buffer]> = [
      ["vocab.txt", vocabTxt],
      ["vectors.i8", vectors],
      ["scales.f32", scales],
    ];
    await Promise.all(writes.map(([file, data]) => writeFile(path.join(dir, `${file}${suffix}`), data)));
    await Promise.all(writes.map(([file]) => rename(path.join(dir, `${file}${suffix}`), path.join(dir, file))));
  })().finally(() => {
    inFlight.delete(dir);
  });

  inFlight.set(dir, task);
  return task;
}

export async function clearEmbedderCache(dir?: string): Promise<void> {
  const cacheDir = dir ?? getEmbedderConfig().cacheDir;
  await Promise.all(EMBEDDER_FILES.map((file) => rm(path.join(cacheDir, file), { force: true })));
}
