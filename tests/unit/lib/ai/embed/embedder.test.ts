import { describe, expect, it } from "vitest";
import path from "node:path";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { createWordPiece } from "@/lib/ai/embed/wordpiece";
import reference from "./reference-vectors.json";

const dir = path.join(process.cwd(), "public/ai/potion-base-8M");
const cosine = (a: Float32Array, b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0) / Math.hypot(...b);

describe("static embedder", () => {
  it("matches the model2vec library's vectors", async () => {
    const embedder = await loadEmbedderFromDisk(dir);
    expect(embedder.dim).toBe(256);
    for (const { text, vector } of reference) expect(cosine(embedder.embed(text), vector), text).toBeGreaterThanOrEqual(0.999);
  });

  it("gives a zero vector, never NaN, when nothing is known", async () => {
    const embedder = await loadEmbedderFromDisk(dir);
    for (const text of ["", "   ", "🙂"]) {
      const v = embedder.embed(text);
      expect(Array.from(v).every((x) => x === 0)).toBe(true);
    }
  });

  it("returns unit vectors", async () => {
    const v = (await loadEmbedderFromDisk(dir)).embed("Device Type Code");
    expect(Math.hypot(...v)).toBeCloseTo(1, 5);
  });
});

describe("createWordPiece", () => {
  const vocab = ["[PAD]", "[UNK]", "postal", "area", "code", "cafe", "x", "##y", "##zzy", "-", "id"];
  const tokenize = createWordPiece(vocab);
  it("lowercases, strips accents, splits punctuation and drops unknown pieces", () => {
    expect(tokenize("Postal Area Code")).toEqual([2, 3, 4]);
    expect(tokenize("Café")).toEqual([5]);
    expect(tokenize("xyzzy")).toEqual([6, 7, 8]);
    expect(tokenize("area-ID")).toEqual([3, 9, 10]);
    expect(tokenize("unknownword")).toEqual([]);
  });
});
