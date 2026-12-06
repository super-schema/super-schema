#!/usr/bin/env node
/**
 * Downloads (or converts from a local directory) the static embedding assets into the local cache
 * (default: `.cache/ai-models/potion-base-8M`, configurable via `EMBEDDER_CACHE_DIR`).
 *
 * Usage:
 *   node scripts/build-embedder-assets.mjs                  # download from HuggingFace (default repo/revision)
 *   node scripts/build-embedder-assets.mjs <local-model-dir> # build from a local checkout of tokenizer.json + model.safetensors
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const DEFAULT_REPO = "minishlab/potion-base-8M";
const DEFAULT_REVISION = "bf8b056651a2c21b8d2565580b8569da283cab23";

const [localModelDir] = process.argv.slice(2);
const out = process.env.EMBEDDER_CACHE_DIR?.trim() || path.join(process.cwd(), ".cache", "ai-models", "potion-base-8M");

let tokenizerJson;
let safetensorsBuf;

if (localModelDir) {
  tokenizerJson = readFileSync(path.join(localModelDir, "tokenizer.json"), "utf8");
  safetensorsBuf = readFileSync(path.join(localModelDir, "model.safetensors"));
} else {
  const sourceUrl = process.env.EMBEDDER_SOURCE_URL?.trim();
  const repo = process.env.EMBEDDER_MODEL_REPO?.trim() || DEFAULT_REPO;
  const revision = process.env.EMBEDDER_MODEL_REVISION?.trim() || DEFAULT_REVISION;
  const baseUrl = sourceUrl ? sourceUrl.replace(/\/+$/, "") : `https://huggingface.co/${repo}/resolve/${revision}`;
  console.log(`Downloading embedding model from ${baseUrl}...`);
  const fetchFile = async (file) => {
    const res = await fetch(`${baseUrl}/${file}`, { redirect: "follow" });
    if (!res.ok) throw new Error(`Failed to download ${file} from ${baseUrl} (${res.status})`);
    return res;
  };
  const [tokRes, stRes] = await Promise.all([fetchFile("tokenizer.json"), fetchFile("model.safetensors")]);
  tokenizerJson = await tokRes.text();
  safetensorsBuf = Buffer.from(await stRes.arrayBuffer());
}

const tokenizer = JSON.parse(tokenizerJson);
if (tokenizer.model?.type !== "WordPiece") throw new Error(`Expected a WordPiece tokenizer, got ${tokenizer.model?.type}`);
const vocabEntries = Object.entries(tokenizer.model.vocab).sort((a, b) => a[1] - b[1]);
vocabEntries.forEach(([, id], i) => {
  if (id !== i) throw new Error(`Vocabulary ids are not dense at ${i}`);
});

const headerLen = Number(safetensorsBuf.readBigUInt64LE(0));
const header = JSON.parse(safetensorsBuf.subarray(8, 8 + headerLen).toString("utf8"));
const [name, info] = Object.entries(header).find(([k]) => k !== "__metadata__");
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

mkdirSync(out, { recursive: true });
const suffix = `.tmp-${process.pid}-${Date.now()}`;
const files = [
  ["vocab.txt", vocabEntries.map(([token]) => token).join("\n") + "\n"],
  ["vectors.i8", Buffer.from(vectors.buffer)],
  ["scales.f32", Buffer.from(scales.buffer)],
];
for (const [file, data] of files) writeFileSync(path.join(out, `${file}${suffix}`), data);
for (const [file] of files) renameSync(path.join(out, `${file}${suffix}`), path.join(out, file));
console.log(`Wrote ${rows} x ${dim} int8 embeddings to ${path.relative(process.cwd(), out)}`);
