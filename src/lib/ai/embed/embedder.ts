/**
 * Static word-piece embeddings (model2vec potion-base-8M, int8): a text's vector is the mean of its tokens' rows, L2-normalised.
 * No runtime, no network after the assets load; the same code embeds in the browser and on the server. Pure and browser-safe.
 */
import { createWordPiece } from "./wordpiece";

export interface Embedder {
  dim: number;
  /** Unit vector of `text`; the zero vector when no token of it is known. */
  embed(text: string): Float32Array;
}

export interface EmbedderAssets {
  vocab: string[];
  vectors: Int8Array;
  scales: Float32Array;
  dim: number;
}

export const EMBEDDER_ASSET_BASE = "/ai/potion-base-8M";

export function createEmbedder({ vocab, vectors, scales, dim }: EmbedderAssets): Embedder {
  if (vectors.length !== vocab.length * dim || scales.length !== vocab.length) throw new Error("Embedding assets do not match the vocabulary");
  const tokenize = createWordPiece(vocab);
  return {
    dim,
    embed(text) {
      const out = new Float32Array(dim);
      const ids = tokenize(text);
      if (ids.length === 0) return out;
      for (const id of ids) {
        const scale = scales[id];
        const row = id * dim;
        for (let c = 0; c < dim; c++) out[c] += vectors[row + c] * scale;
      }
      let norm = 0;
      for (let c = 0; c < dim; c++) norm += out[c] * out[c];
      norm = Math.sqrt(norm);
      if (norm > 0) for (let c = 0; c < dim; c++) out[c] /= norm;
      return out;
    },
  };
}

/** The assets' three files decoded; `vocab.txt` has one token per line. */
export function decodeAssets(vocabText: string, vectors: ArrayBuffer, scales: ArrayBuffer): EmbedderAssets {
  const vocab = vocabText.split("\n");
  if (vocab[vocab.length - 1] === "") vocab.pop();
  const v = new Int8Array(vectors);
  return { vocab, vectors: v, scales: new Float32Array(scales), dim: v.length / vocab.length };
}

/** Loads the embedder over HTTP (the browser caches the files). */
export async function loadEmbedderFromUrl(base = EMBEDDER_ASSET_BASE, fetchImpl: typeof fetch = fetch): Promise<Embedder> {
  const get = async (file: string) => {
    const res = await fetchImpl(`${base}/${file}`);
    if (!res.ok) throw new Error(`Could not load ${file} (${res.status})`);
    return res;
  };
  const [vocab, vectors, scales] = await Promise.all([get("vocab.txt").then((r) => r.text()), get("vectors.i8").then((r) => r.arrayBuffer()), get("scales.f32").then((r) => r.arrayBuffer())]);
  return createEmbedder(decodeAssets(vocab, vectors, scales));
}
