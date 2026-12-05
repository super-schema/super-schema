/** Server-side loader for the static embedder: reads the assets from `public/` once per process. Import only from server code. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createEmbedder, decodeAssets, EMBEDDER_ASSET_BASE, type Embedder } from "./embedder";

const loaded = new Map<string, Promise<Embedder>>();

const toArrayBuffer = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export function loadEmbedderFromDisk(dir = path.join(process.cwd(), "public", EMBEDDER_ASSET_BASE)): Promise<Embedder> {
  let embedder = loaded.get(dir);
  if (!embedder) {
    embedder = Promise.all([readFile(path.join(dir, "vocab.txt"), "utf8"), readFile(path.join(dir, "vectors.i8")), readFile(path.join(dir, "scales.f32"))])
      .then(([vocab, vectors, scales]) => createEmbedder(decodeAssets(vocab, toArrayBuffer(vectors), toArrayBuffer(scales))));
    embedder.catch(() => loaded.delete(dir));
    loaded.set(dir, embedder);
  }
  return embedder;
}
