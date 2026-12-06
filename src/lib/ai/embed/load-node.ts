/** Server-side loader for the static embedder: reads the assets from the local cache once per process, downloading on demand when enabled. Import only from server code. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { downloadEmbedderAssets, getEmbedderConfig, hasEmbedderAssets } from "./downloader";
import { createEmbedder, decodeAssets, type Embedder } from "./embedder";

const loaded = new Map<string, Promise<Embedder>>();

const toArrayBuffer = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export function clearLoadedEmbedder(dir?: string): void {
  if (dir) loaded.delete(dir);
  else loaded.clear();
}

export function loadEmbedderFromDisk(dir?: string): Promise<Embedder> {
  const cfg = getEmbedderConfig();
  const targetDir = dir ?? cfg.cacheDir;
  let embedder = loaded.get(targetDir);
  if (!embedder) {
    embedder = (async () => {
      if (!(await hasEmbedderAssets(targetDir))) {
        if (!cfg.autoDownload) {
          throw new Error("Embedding model is not installed. Download it from Admin → AI or run `pnpm ai:download-embedder`.");
        }
        await downloadEmbedderAssets({ dir: targetDir });
      }
      const [vocab, vectors, scales] = await Promise.all([
        readFile(path.join(targetDir, "vocab.txt"), "utf8"),
        readFile(path.join(targetDir, "vectors.i8")),
        readFile(path.join(targetDir, "scales.f32")),
      ]);
      return createEmbedder(decodeAssets(vocab, toArrayBuffer(vectors), toArrayBuffer(scales)));
    })();
    embedder.catch(() => loaded.delete(targetDir));
    loaded.set(targetDir, embedder);
  }
  return embedder;
}
