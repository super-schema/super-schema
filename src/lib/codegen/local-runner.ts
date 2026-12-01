import { access, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DeliveryError } from "@/lib/deployments/errors";
import type { ArtifactFile } from "@/lib/deployments/contracts";
import { runBounded } from "@/lib/process/run-bounded";
import { CODE_GENERATOR_ID, codegenEntry, type CodegenEntry } from "./catalog";
import { avroNamedTypeFiles, avroPayloads } from "./avro-files";
import { headerHelperFiles, withoutRuntimeExpressions } from "./header-helper";
import { commandsFor, hasAsyncApiOperations, hasJsonSchemaPayloads, MODELINA_SCRIPT, withMessageOperations, ZENWAVE_LIB } from "./commands";
import type { GeneratorAvailability, GeneratorRunInput, GeneratorRunner, GeneratorRunOutput } from "./runner";

export const MAX_FILES_PER_GENERATOR = 2000;
export const MAX_BYTES_PER_GENERATOR = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

const exists = (p: string, mode = constants.F_OK) => access(p, mode).then(() => true, () => false);
const notInstalled = (entry: CodegenEntry) => `${entry.label} is not installed on this server`;

/**
 * Every jar `tools/codegen/zenwave/pom.xml` installs that a run needs: the CLI, and the Avro schema compiler (Avro payloads). A toolkit
 * installed before a jar was added counts as not installed, so the UI offers to install it again instead of failing at generation.
 */
const ZENWAVE_JARS = [/^zenwave-sdk-cli-.*\.jar$/, /^avro-schema-compiler-.*\.jar$/];
const zenwaveInstalled = (lib: string) => readdir(lib).then((names) => ZENWAVE_JARS.every((jar) => names.some((n) => jar.test(n))), () => false);

// Generators that stamp wall-clock time (e.g. ZenWave's @Generated(date = "…")) get the version's publish time instead,
// so a re-preview of the same version and options produces identical files.
const GENERATED_DATE = /(@(?:jakarta|javax)\.annotation(?:\.processing)?\.Generated\([^)]*?\bdate\s*=\s*")[^"]*(")/g;
function normalizeTimestamps(content: string, sourceDateEpoch: number): string {
  if (!content.includes("Generated(")) return content;
  const stamp = new Date(sourceDateEpoch * 1000).toISOString();
  return content.replace(GENERATED_DATE, (_m, head: string, tail: string) => `${head}${stamp}${tail}`);
}

// Only a found JRE is remembered, so installing Java later is picked up without a restart.
let javaCheck: Promise<boolean> | null = null;
function javaAvailable(): Promise<boolean> {
  javaCheck ??= runBounded("java", ["-version"], { cwd: tmpdir(), env: { PATH: process.env.PATH, LANG: "C.UTF-8" }, deadline: Date.now() + 15_000 }).then((r) => r.code === 0, () => false).then((ok) => { if (!ok) javaCheck = null; return ok; });
  return javaCheck;
}

export class LocalGeneratorRunner implements GeneratorRunner {
  constructor(readonly toolkit: string | undefined) {}

  private async installed(entry: CodegenEntry): Promise<boolean> {
    const toolkit = this.toolkit;
    if (!toolkit || !path.isAbsolute(toolkit)) return false;
    switch (entry.engine) {
      case "asyncapi-template": return (await exists(path.join(toolkit, "node_modules/.bin/asyncapi"), constants.X_OK)) && exists(path.join(toolkit, "node_modules", entry.artifact, "package.json"));
      case "zenwave": return (await zenwaveInstalled(path.join(toolkit, ZENWAVE_LIB))) && javaAvailable();
      case "modelina": return (await exists(path.join(toolkit, MODELINA_SCRIPT))) && exists(path.join(toolkit, "node_modules/@asyncapi/modelina/package.json"));
    }
  }

  async availability(ids: string[]): Promise<GeneratorAvailability> {
    const entries = await Promise.all(ids.map(async (id) => {
      const entry = codegenEntry(id);
      if (!entry) return [id, { available: false, reason: `Unknown code generator ${id}` }] as const;
      if (await this.installed(entry)) return [id, { available: true }] as const;
      // ZenWave installed but no JRE: installing again would not help, so say what is missing.
      const needsJava = entry.engine === "zenwave" && !!this.toolkit && path.isAbsolute(this.toolkit) && await zenwaveInstalled(path.join(this.toolkit, ZENWAVE_LIB));
      // Install can fetch the missing part into a configured toolkit; a missing JRE is not something it installs.
      const installable = !needsJava && !!this.toolkit && path.isAbsolute(this.toolkit);
      return [id, { available: false, reason: needsJava ? `${entry.label} needs Java 17+ on this server's PATH` : notInstalled(entry), ...(installable ? { installable: true } : {}) }] as const;
    }));
    return Object.fromEntries(entries);
  }

  async run({ entry, options, asyncapiYaml, sourceDateEpoch, deadline }: GeneratorRunInput): Promise<GeneratorRunOutput> {
    if (!(await this.installed(entry))) throw new DeliveryError(notInstalled(entry));
    // ZenWave generates Java from JSON Schema and Avro payloads; with neither (Protobuf only) it would write nothing. Say why instead.
    const hasJsonSchema = hasJsonSchemaPayloads(asyncapiYaml);
    // Avro payloads: ZenWave compiles one `.avsc` per named type; Modelina reads each payload schema whole (its AsyncAPI input cannot).
    const avroFiles = entry.engine === "zenwave" && entry.steps?.some((step) => step.requires === "avro") ? avroNamedTypeFiles(avroPayloads(asyncapiYaml))
      : entry.engine === "modelina" ? new Map(avroPayloads(asyncapiYaml).map((p, i) => [`${String(i).padStart(3, "0")}-${p.message.replace(/[^\w.-]/g, "_")}.json`, JSON.stringify(p.schema)]))
      : new Map<string, string>();
    if ((entry.engine === "zenwave" || entry.engine === "modelina") && !hasJsonSchema && avroFiles.size === 0) {
      throw new DeliveryError(`${entry.label} generates ${entry.engine === "zenwave" ? "Java" : "models"} from JSON Schema and Avro payloads, and this version has neither (Protobuf): untick it for this PR`);
    }
    const timeout = Number(process.env.CODEGEN_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
    const directory = await mkdtemp(path.join(tmpdir(), "superschema-codegen-"));
    try {
      const input = path.join(directory, "asyncapi.yaml"), out = path.join(directory, "out");
      await writeFile(input, asyncapiYaml);
      // Only what a generator needs: no app secrets, no npm network, a reproducible clock for templates that stamp dates.
      const env: Record<string, string | undefined> = { PATH: process.env.PATH, LANG: "C.UTF-8", HOME: directory, npm_config_offline: "true", ASYNCAPI_METRICS: "false", SOURCE_DATE_EPOCH: String(sourceDateEpoch) };
      // Every step shares the one timeout and writes into the same output folder; the first failure stops the run.
      const stop = Math.min(deadline, Date.now() + timeout);
      const hasOperations = hasAsyncApiOperations(asyncapiYaml);
      let modelsInput: string | undefined;
      // Models of a contract without operations: a copy with one send operation per message, so generators that walk operations see every message.
      const synthetic = !hasOperations && (entry.steps || entry.engine === "modelina") ? withMessageOperations(asyncapiYaml) : null;
      if (synthetic) { modelsInput = path.join(directory, "asyncapi.models.yaml"); await writeFile(modelsInput, synthetic); }
      // The Code generator only: header value sources are filled by a generated interceptor, not by ZenWave (header-helper.ts).
      const helper = entry.id === CODE_GENERATOR_ID && hasOperations && options.role !== "client";
      const stripped = helper ? withoutRuntimeExpressions(asyncapiYaml) : null;
      let messagingInput: string | undefined;
      if (stripped) { messagingInput = path.join(directory, "asyncapi.messaging.yaml"); await writeFile(messagingInput, stripped); }
      let avroDir: string | undefined;
      if (avroFiles.size > 0) {
        avroDir = path.join(directory, "avro");
        await mkdir(avroDir);
        for (const [name, content] of avroFiles) await writeFile(path.join(avroDir, name), content);
      }
      const { commands, skipped } = commandsFor(entry, options, { toolkit: this.toolkit!, input, out }, { hasOperations, hasJsonSchema, avroDir, modelsInput, messagingInput });
      for (const { executable, args } of commands) {
        const result = await runBounded(executable, args, { cwd: directory, env, deadline: stop });
        if (result.timedOut) throw new DeliveryError(`${entry.label} timed out`);
        if (result.code !== 0) throw new DeliveryError(`${entry.label} failed${result.stderrTail.trim() ? `: ${result.stderrTail.trim().slice(-2000)}` : ""}`);
      }
      const collected = await collect(entry, directory, out, sourceDateEpoch);
      const helped = helper ? headerHelperFiles({ asyncapiYaml, pkg: typeof options.apiPackage === "string" ? options.apiPackage : "", modelPackage: typeof options.modelPackage === "string" ? options.modelPackage : "", generated: collected.files }) : { files: [], notes: [] };
      const extra = helped.files;
      const output = extra.length ? { ...collected, files: [...collected.files, ...extra].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) } : collected;
      const notes = [...(skipped.length ? [`${entry.label}: no ${skipped.join(" or ")}, because the contract declares no operations`] : []), ...helped.notes];
      return notes.length ? { ...output, notes } : output;
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

/**
 * Read the output tree without following links: `out` must be a real folder inside the run's temp dir, and anything but plain
 * directories and singly-linked files is refused. No output at all fails the run (never a silent empty set).
 */
async function collect(entry: CodegenEntry, directory: string, out: string, sourceDateEpoch: number): Promise<GeneratorRunOutput> {
  const unsafe = (what: string) => new DeliveryError(`${entry.label} produced unsafe output (${what})`);
  const root = await lstat(out).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw new DeliveryError(`${entry.label} output could not be read`); });
  if (!root) throw new DeliveryError(`${entry.label} produced no files`);
  if (!root.isDirectory()) throw unsafe("output folder");
  const [realOut, realDir] = await Promise.all([realpath(out), realpath(directory)]);
  if (!realOut.startsWith(realDir + path.sep)) throw unsafe("output folder");
  const files: ArtifactFile[] = [], skippedBinary: string[] = [];
  let bytes = 0;
  async function walk(dir: string) {
    const names = (await readdir(dir).catch(() => { throw new DeliveryError(`${entry.label} output could not be read`); })).sort();
    for (const name of names) {
      const full = path.join(dir, name), rel = path.relative(out, full).split(path.sep).join("/");
      const stat = await lstat(full);
      if (stat.isDirectory()) { await walk(full); continue; }
      if (!stat.isFile() || stat.nlink > 1) throw unsafe(rel);
      const buffer = await readFile(full);
      if (buffer.includes(0)) { skippedBinary.push(rel); continue; }
      if (files.length + 1 > MAX_FILES_PER_GENERATOR) throw new DeliveryError(`${entry.label} produced more than 2,000 files`);
      bytes += buffer.length;
      if (bytes > MAX_BYTES_PER_GENERATOR) throw new DeliveryError(`${entry.label} produced more than 20 MB`);
      files.push({ path: rel, content: normalizeTimestamps(buffer.toString("utf8"), sourceDateEpoch) });
    }
  }
  await walk(out);
  if (!files.length) throw new DeliveryError(`${entry.label} produced no files`);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, skippedBinary: skippedBinary.sort() };
}
