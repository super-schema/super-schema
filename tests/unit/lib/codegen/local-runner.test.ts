import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { codegenEntry } from "@/lib/codegen/catalog";
import { LocalGeneratorRunner } from "@/lib/codegen/local-runner";
import { createSemaphore } from "@/lib/codegen/semaphore";
import { ZENWAVE_LIB } from "@/lib/codegen/commands";

// A fake `asyncapi` CLI: behaviour is chosen by a `# mode:` line in the AsyncAPI input, so the runner is exercised for real.
const FAKE_CLI = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2);
const input = fs.readFileSync(args[2], "utf8");
const out = args[args.indexOf("-o") + 1];
const mode = (input.match(/# mode: (\\S+)/) || [])[1] || "ok";
const pidfile = (input.match(/# pidfile: (\\S+)/) || [])[1];
if (pidfile) fs.writeFileSync(pidfile, String(process.pid));
if (mode === "none") process.exit(0);
if (mode === "outlink") { fs.symlinkSync(path.dirname(path.dirname(path.dirname(__filename))), out); process.exit(0); }
fs.mkdirSync(out, { recursive: true });
if (mode === "hardlink") { fs.linkSync(__filename, path.join(out, "copy.js")); }
if (mode === "ok") { fs.mkdirSync(path.join(out, "src"), { recursive: true }); fs.writeFileSync(path.join(out, "src/b.js"), "b"); fs.writeFileSync(path.join(out, "a.txt"), args.slice(8).join(" ")); }
if (mode === "binary") { fs.writeFileSync(path.join(out, "ok.txt"), "x"); fs.writeFileSync(path.join(out, "w.jar"), Buffer.from([1, 0, 2])); }
if (mode === "symlink") { fs.writeFileSync(path.join(out, "ok.txt"), "x"); fs.symlinkSync("/etc/hosts", path.join(out, "evil")); }
if (mode === "env") fs.writeFileSync(path.join(out, "env.json"), JSON.stringify(Object.keys(process.env).sort()));
if (mode === "fail") { process.stderr.write("x".repeat(5000) + "TAIL"); process.exit(3); }
if (mode === "many") for (let i = 0; i < 2001; i++) fs.writeFileSync(path.join(out, "f" + i + ".txt"), "x");
if (mode === "big") fs.writeFileSync(path.join(out, "big.txt"), "x".repeat(21 * 1024 * 1024));
if (mode === "stamped") fs.writeFileSync(path.join(out, "A.java"), '@jakarta.annotation.Generated(value = "x",\\n\\t\\tdate = "2026-11-17T17:38:41.757051-08:00")\\nclass A {}');
if (mode === "hang") { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); }
`;

let toolkit: string;
const entry = codegenEntry("asyncapi-markdown")!;
const runner = () => new LocalGeneratorRunner(toolkit);
const run = (mode: string, extra = "", deadline = Date.now() + 20_000) =>
  runner().run({ entry, options: { server: "production" }, asyncapiYaml: `asyncapi: 3.0.0\n# mode: ${mode}\n${extra}`, sourceDateEpoch: 1700000000, deadline });

beforeAll(async () => {
  toolkit = await mkdtemp(path.join(tmpdir(), "codegen-toolkit-"));
  await mkdir(path.join(toolkit, "node_modules/.bin"), { recursive: true });
  await mkdir(path.join(toolkit, "node_modules/@asyncapi/markdown-template"), { recursive: true });
  await writeFile(path.join(toolkit, "node_modules/@asyncapi/markdown-template/package.json"), "{}");
  await writeFile(path.join(toolkit, "node_modules/.bin/asyncapi"), FAKE_CLI);
  await chmod(path.join(toolkit, "node_modules/.bin/asyncapi"), 0o755);
});
afterAll(async () => { await rm(toolkit, { recursive: true, force: true }); });

describe("LocalGeneratorRunner", () => {
  it("collects text files sorted, relative to out", async () => {
    const result = await run("ok");
    expect(result.files.map((f) => f.path)).toEqual(["a.txt", "src/b.js"]);
    expect(result.files[0].content).toBe("-p server=production");
    expect(result.skippedBinary).toEqual([]);
  });

  it("skips binary files and reports them", async () => {
    const result = await run("binary");
    expect(result.files.map((f) => f.path)).toEqual(["ok.txt"]);
    expect(result.skippedBinary).toEqual(["w.jar"]);
  });

  it("normalizes generator timestamps to SOURCE_DATE_EPOCH so re-previews are unchanged", async () => {
    const result = await run("stamped");
    expect(result.files[0].content).toBe('@jakarta.annotation.Generated(value = "x",\n\t\tdate = "2023-11-14T22:13:20.000Z")\nclass A {}');
  });

  it("rejects a symlink in output", async () => {
    await expect(run("symlink")).rejects.toThrow(/Markdown documentation produced unsafe output/);
  });

  it("fails when a generator exits cleanly without writing output", async () => {
    await expect(run("none")).rejects.toThrow("Markdown documentation produced no files");
    await expect(run("empty")).rejects.toThrow("Markdown documentation produced no files");
  });

  it("refuses an output folder replaced by a symlink", async () => {
    await expect(run("outlink")).rejects.toThrow(/Markdown documentation produced unsafe output/);
  });

  it("refuses hard-linked output files", async () => {
    await expect(run("hardlink")).rejects.toThrow(/Markdown documentation produced unsafe output/);
  });

  it("passes only the allowed env", async () => {
    const result = await run("env");
    // The AsyncAPI CLI collects usage metrics unless told not to; generation never touches the network.
    // macOS CoreFoundation injects __CF_* into every process; it never comes from the app environment.
    expect((JSON.parse(result.files[0].content) as string[]).filter((k) => !k.startsWith("__CF"))).toEqual(["ASYNCAPI_METRICS", "HOME", "LANG", "PATH", "SOURCE_DATE_EPOCH", "npm_config_offline"]);
  });

  it("fails with sanitized stderr tail", async () => {
    const error = await run("fail").catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^Markdown documentation failed: x+TAIL$/);
    expect((error as Error).message.length).toBeLessThanOrEqual("Markdown documentation failed: ".length + 2000);
  });

  it("enforces the 2,000 file per-generator cap", async () => {
    await expect(run("many")).rejects.toThrow(/more than 2,000 files/);
  }, 30_000);

  it("enforces the 20 MB per-generator cap", async () => {
    await expect(run("big")).rejects.toThrow(/more than 20 MB/);
  }, 30_000);

  it("kills a hanging generator at the deadline", async () => {
    const pidfile = path.join(toolkit, "hang.pid");
    const started = Date.now();
    await expect(run("hang", `# pidfile: ${pidfile}\n`, Date.now() + 1500)).rejects.toThrow(/Markdown documentation timed out/);
    expect(Date.now() - started).toBeLessThan(3500);
    const pid = Number(await readFile(pidfile, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("availability reports missing toolkit pieces", async () => {
    const result = await runner().availability(["asyncapi-markdown", "asyncapi-html", "code", "modelina-typescript"]);
    expect(result["asyncapi-markdown"]).toEqual({ available: true });
    expect(result["asyncapi-html"]).toEqual({ available: false, reason: "Unknown code generator asyncapi-html" });
    expect(result["code"]).toEqual({ available: false, reason: "Java code generation is not installed on this server", installable: true });
    expect(result["modelina-typescript"].available).toBe(false);
  });

  it("counts a ZenWave toolkit installed before the Avro compiler jar as not installed, so it can be installed again", async () => {
    const lib = path.join(toolkit, ZENWAVE_LIB);
    await mkdir(lib, { recursive: true });
    await writeFile(path.join(lib, "zenwave-sdk-cli-2.8.1.jar"), "");
    try {
      expect((await runner().availability(["code"]))["code"]).toEqual({ available: false, reason: "Java code generation is not installed on this server", installable: true });
    } finally { await rm(path.join(toolkit, ZENWAVE_LIB.split("/")[0]), { recursive: true, force: true }); }
  });

  it("reports everything unavailable without a toolkit", async () => {
    expect(await new LocalGeneratorRunner(undefined).availability(["asyncapi-markdown"])).toEqual({ "asyncapi-markdown": { available: false, reason: "Markdown documentation is not installed on this server" } });
    await expect(new LocalGeneratorRunner(undefined).run({ entry, options: {}, asyncapiYaml: "", sourceDateEpoch: 0, deadline: Date.now() + 1000 })).rejects.toThrow(/not installed on this server/);
  });
});

describe("createSemaphore", () => {
  it("runs at most N at once", async () => {
    const limit = createSemaphore(2);
    let active = 0, peak = 0;
    await Promise.all(Array.from({ length: 6 }, () => limit(async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 20)); active--; })));
    expect(peak).toBe(2);
  });
});
