#!/usr/bin/env node
/**
 * Builds the static embedding assets under public/ai/potion-base-8M from a downloaded copy of the model2vec model
 * `minishlab/potion-base-8M` (MIT). Usage: node scripts/build-embedder-assets.mjs <model-dir> [revision]
 *
 * Writes vocab.txt (one WordPiece token per line, by id), vectors.i8 (one int8 row of `dim` values per token, row-wise
 * scaled to ±127), scales.f32 (the per-row scale, float32 little-endian), LICENSE and README.md. The vectors are the model's
 * own; the int8 copy scores the same as float32 on field retrieval (checked against the float model).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [modelDir, revision = "unknown"] = process.argv.slice(2);
if (!modelDir) {
  console.error("Usage: node scripts/build-embedder-assets.mjs <model-dir> [revision]");
  process.exit(1);
}
const out = path.join(process.cwd(), "public/ai/potion-base-8M");
mkdirSync(out, { recursive: true });

const tokenizer = JSON.parse(readFileSync(path.join(modelDir, "tokenizer.json"), "utf8"));
if (tokenizer.model?.type !== "WordPiece") throw new Error(`Expected a WordPiece tokenizer, got ${tokenizer.model?.type}`);
const vocabEntries = Object.entries(tokenizer.model.vocab).sort((a, b) => a[1] - b[1]);
vocabEntries.forEach(([, id], i) => { if (id !== i) throw new Error(`Vocabulary ids are not dense at ${i}`); });

const buf = readFileSync(path.join(modelDir, "model.safetensors"));
const headerLen = Number(buf.readBigUInt64LE(0));
const header = JSON.parse(buf.subarray(8, 8 + headerLen).toString("utf8"));
const [name, info] = Object.entries(header).find(([k]) => k !== "__metadata__");
if (info.dtype !== "F32") throw new Error(`Expected F32 tensor ${name}, got ${info.dtype}`);
const [rows, dim] = info.shape;
if (rows !== vocabEntries.length) throw new Error(`Tensor rows ${rows} != vocabulary ${vocabEntries.length}`);
const start = 8 + headerLen + info.data_offsets[0];
const floats = new Float32Array(buf.buffer.slice(buf.byteOffset + start, buf.byteOffset + start + rows * dim * 4));

const vectors = new Int8Array(rows * dim);
const scales = new Float32Array(rows);
for (let r = 0; r < rows; r++) {
  let max = 0;
  for (let c = 0; c < dim; c++) max = Math.max(max, Math.abs(floats[r * dim + c]));
  const scale = max / 127 || 1;
  scales[r] = scale;
  for (let c = 0; c < dim; c++) vectors[r * dim + c] = Math.round(floats[r * dim + c] / scale);
}

writeFileSync(path.join(out, "vocab.txt"), vocabEntries.map(([token]) => token).join("\n") + "\n");
writeFileSync(path.join(out, "vectors.i8"), Buffer.from(vectors.buffer));
writeFileSync(path.join(out, "scales.f32"), Buffer.from(scales.buffer));
writeFileSync(
  path.join(out, "LICENSE"),
  `MIT License

Copyright (c) 2024 Thomas van Dongen, Stephan Tulkens (The Minish Lab)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files
(the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE
FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
`
);
writeFileSync(
  path.join(out, "README.md"),
  `# potion-base-8M (int8)

Static word-piece embeddings used to match spoken field names to enterprise fields (\`src/lib/ai/embed/\`).

- Source: https://huggingface.co/minishlab/potion-base-8M (model2vec, MIT, see LICENSE), revision \`${revision}\`
- ${rows} WordPiece tokens (BERT uncased vocabulary), ${dim} dimensions
- \`vocab.txt\`: one token per line, line number = token id
- \`vectors.i8\`: int8 rows, row-wise scaled; \`scales.f32\`: one float32 scale per row
- A text's embedding is the mean of its tokens' rows, L2-normalised (the model2vec encoding)

Rebuild: \`node scripts/build-embedder-assets.mjs <downloaded-model-dir> <revision>\`
`
);
console.log(`Wrote ${rows} x ${dim} to ${path.relative(process.cwd(), out)}`);
