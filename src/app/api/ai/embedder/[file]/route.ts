import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";
import {
  downloadEmbedderAssets,
  EMBEDDER_FILES,
  getEmbedderConfig,
  hasEmbedderAssets,
  type EmbedderFileName,
} from "@/lib/ai/embed/downloader";

const ALLOWED_FILES = new Set<string>(EMBEDDER_FILES);

/**
 * Serves the int8-quantized static embedding model assets (`vocab.txt`, `vectors.i8`, `scales.f32`)
 * from the server's local cache, downloading from HuggingFace on first request when auto-download is enabled.
 */
export const GET = withApiAuth(
  "ai.generate",
  async (_req, _api, ctx: { params: Promise<{ file: string }> }) => {
    const { file } = await ctx.params;
    if (!ALLOWED_FILES.has(file)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const fileName = file as EmbedderFileName;
    const cfg = getEmbedderConfig();

    if (!(await hasEmbedderAssets(cfg.cacheDir))) {
      if (!cfg.autoDownload) {
        return NextResponse.json(
          { error: "Embedding model is not installed. Download it from Admin → AI or run `npm run ai:download-embedder`." },
          { status: 503 },
        );
      }
      try {
        await downloadEmbedderAssets({ dir: cfg.cacheDir });
      } catch (e) {
        console.error("[embedder] failed to download embedding model", e);
        return NextResponse.json({ error: "Could not download the embedding model." }, { status: 503 });
      }
    }

    try {
      const data = await readFile(path.join(cfg.cacheDir, fileName));
      return new NextResponse(data, {
        status: 200,
        headers: {
          "Content-Type": fileName === "vocab.txt" ? "text/plain; charset=utf-8" : "application/octet-stream",
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      });
    } catch {
      return NextResponse.json({ error: "Embedding model asset unavailable." }, { status: 503 });
    }
  },
  { respond: APP_ERRORS, allowApiKey: false },
);
