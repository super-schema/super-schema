import { describe, expect, it, vi } from "vitest";
import { codegenEntry, type CodegenEntry } from "@/lib/codegen/catalog";
import { CODEGEN_MANIFEST, generateCodeFiles } from "@/lib/codegen/plan";
import type { GeneratorRunner, GeneratorRunInput } from "@/lib/codegen/runner";
import { payloadHash, validateFiles } from "@/lib/deployments/artifact";
import type { ArtifactBundle } from "@/lib/deployments/contracts";

const bundle: ArtifactBundle = {
  subjectKind: "event", versionLabel: "1.2.0", format: "asyncapi", version: 1, sourceEntityVersion: 1, generatedAt: "2026-11-10T00:00:00.000Z",
  entity: { id: "e", name: "AccountChanged", tenant: "t", domain: "identity", product: "accounts", schema: "account-changed" },
  files: [{ path: "asyncapi.json", content: "{}" }, { path: "asyncapi.yaml", content: "asyncapi: 3.0.0\n" }], primaryFile: "asyncapi.yaml", contentHash: "sha256:x", referenceEntityIds: [],
};
const zen = { entry: codegenEntry("code")!, options: { role: "provider", style: "imperative", apiPackage: "a.b", modelPackage: "a.b.m" } };
const ts = { entry: codegenEntry("modelina-typescript")!, options: {} };
const fakeRunner = (impl?: (input: GeneratorRunInput) => Promise<{ files: { path: string; content: string }[]; skippedBinary: string[] }>): GeneratorRunner & { run: ReturnType<typeof vi.fn> } => ({
  availability: vi.fn(async () => ({})),
  run: vi.fn(impl ?? (async (input: GeneratorRunInput) => ({ files: [{ path: "src/A.txt", content: `${input.entry.id}:${input.asyncapiYaml}` }], skippedBinary: input.entry.engine === "zenwave" ? ["gradle/wrapper.jar"] : [] }))),
});
const generate = (runner: GeneratorRunner, selection: { entry: CodegenEntry; options: Record<string, string | boolean>; asyncapiYaml?: string }[] = [zen, ts], budgetMs?: number) =>
  generateCodeFiles({ bundle, root: "identity/accounts/account-changed/1.2.0", selection, runner, sourceDateEpoch: 1731196800, budgetMs });

describe("generateCodeFiles", () => {
  it("separates generators of one language by role, else by id", async () => {
    const other = { entry: { ...zen.entry, id: "code-b", label: "Other Java" }, options: {} };
    const consumer = { entry: zen.entry, options: { ...zen.options, role: "consumer" } };
    const result = await generate(fakeRunner(), [zen, other, ts]);
    expect(result.files.map((f) => f.path).filter((p) => p.includes("/generated/"))).toEqual([
      "identity/accounts/account-changed/1.2.0/generated/java/provider/src/A.txt",
      "identity/accounts/account-changed/1.2.0/generated/java/code-b/src/A.txt",
      "identity/accounts/account-changed/1.2.0/generated/typescript/src/A.txt",
    ]);
    await expect(generate(fakeRunner(), [zen, { ...consumer, entry: { ...zen.entry, id: "x" }, options: { role: "provider" } }])).rejects.toThrow(/once/);
  });
  it("prefixes generated/<language>/ and writes a manifest with hashes", async () => {
    const runner = fakeRunner();
    const result = await generate(runner);
    expect(result.files.map((f) => f.path)).toEqual([
      "identity/accounts/account-changed/1.2.0/generated/java/src/A.txt",
      "identity/accounts/account-changed/1.2.0/generated/typescript/src/A.txt",
      `identity/accounts/account-changed/1.2.0/${CODEGEN_MANIFEST}`,
    ]);
    expect(result.files[0].content).toBe("code:asyncapi: 3.0.0\n");
    expect(runner.run.mock.calls[0][0]).toMatchObject({ sourceDateEpoch: 1731196800, options: zen.options });
    const manifest = JSON.parse(result.files[2].content);
    expect(manifest.generators[0]).toEqual({ id: "code", label: "Code generator", version: zen.entry.version, options: zen.options, dir: "generated/java", files: [{ path: "src/A.txt", hash: payloadHash(result.files[0].content) }] });
    expect(result.files[2].content.endsWith("\n")).toBe(true);
    expect(result.validation).toEqual([
      `Generated 1 file with Code generator ${zen.entry.version}`,
      "Skipped 1 binary file from Code generator: gradle/wrapper.jar",
      `Generated 1 file with TypeScript models · Modelina ${ts.entry.version}`,
    ]);
  });

  it("runs a generator on its own prepared document when it has one", async () => {
    const runner = fakeRunner();
    await generate(runner, [{ ...zen, asyncapiYaml: "asyncapi: 3.0.0\n# prepared\n" }, ts]);
    expect(runner.run.mock.calls.map((c) => c[0].asyncapiYaml)).toEqual(["asyncapi: 3.0.0\n# prepared\n", "asyncapi: 3.0.0\n"]);
  });

  it("returns nothing for an empty selection", async () => {
    expect(await generate(fakeRunner(), [])).toEqual({ files: [], validation: [] });
  });

  it("fails whole step when one generator fails", async () => {
    const runner = fakeRunner(async (input) => { if (input.entry.engine === "modelina") throw new Error("TypeScript models · Modelina failed: boom"); return { files: [{ path: "a", content: "a" }], skippedBinary: [] }; });
    await expect(generate(runner)).rejects.toThrow("TypeScript models · Modelina failed: boom");
  });

  it("enforces the 3,000 file total", async () => {
    const many = Array.from({ length: 1600 }, (_, i) => ({ path: `f${i}.txt`, content: "x" }));
    await expect(generate(fakeRunner(async () => ({ files: many, skippedBinary: [] })))).rejects.toThrow(/more than 3,000 files/);
  });

  it("enforces the 40 MB total", async () => {
    const big = [{ path: "big.txt", content: "x".repeat(15 * 1024 * 1024) }];
    await expect(generate(fakeRunner(async () => ({ files: big, skippedBinary: [] })), [zen, ts, { entry: codegenEntry("modelina-python")!, options: {} }])).rejects.toThrow(/more than 40 MB/);
  });

  it("names the generators that did not finish within the budget", async () => {
    const runner = fakeRunner(async (input) => { await new Promise((r) => setTimeout(r, Math.max(0, input.deadline - Date.now()) + 50)); throw new Error(`${input.entry.label} timed out`); });
    await expect(generate(runner, [zen, ts], 100)).rejects.toThrow(/did not finish: Code generator, TypeScript models · Modelina/);
  });

  it("output order is deterministic", async () => {
    const runner = fakeRunner(async (input) => {
      if (input.entry.engine === "zenwave") await new Promise((r) => setTimeout(r, 30));
      return { files: [{ path: "x.txt", content: input.entry.id }], skippedBinary: [] };
    });
    expect(await generate(runner)).toEqual(await generate(runner));
    expect((await generate(runner)).files[0].path).toContain("generated/java/");
  });
});

describe("validateFiles limits", () => {
  it("keeps the 500 file default and accepts larger codegen limits", () => {
    const files = Array.from({ length: 501 }, (_, i) => ({ path: `f${i}`, content: "x" }));
    expect(() => validateFiles(files)).toThrow("A delivery requires 1–500 complete artifact files");
    expect(() => validateFiles(files, { maxFiles: 3001, maxBytes: 40 * 1024 * 1024 })).not.toThrow();
    expect(() => validateFiles([{ path: "a", content: "x".repeat(11) }], { maxFiles: 10, maxBytes: 10 })).toThrow(/exceeds the 10 B delivery limit|exceeds/);
  });
});
