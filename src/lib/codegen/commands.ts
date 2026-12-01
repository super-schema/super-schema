import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { CodegenEntry, CodegenStepRequirement } from "./catalog";

/** ZenWave SDK CLI and plugins, resolved at install time from tools/codegen/zenwave/pom.xml. */
export const ZENWAVE_LIB = "zenwave/lib";
export const ZENWAVE_MAIN = "io.zenwave360.sdk.Main";
export const MODELINA_SCRIPT = "modelina.mjs";

/** Options with a value worth passing: empty text means "not set". */
const setOptions = (options: Record<string, string | boolean>) => Object.entries(options).filter(([, v]) => v !== "");

type Command = { executable: string; args: string[] };
const zenwave = (artifact: string, options: Record<string, string | boolean>, p: { toolkit: string; input: string; out: string }, apiFile = true): Command => ({
  executable: "java",
  // `dir/*` is expanded by the JVM itself (no shell involved).
  args: ["-cp", `${path.join(p.toolkit, ZENWAVE_LIB)}/*`, ZENWAVE_MAIN, "-p", artifact, ...(apiFile ? [`apiFile=${p.input}`] : []), `targetFolder=${p.out}`, ...setOptions(options).map(([k, v]) => `${k}=${v}`)],
});

/**
 * The argv for each process of one generator run, in order, all writing to the same output folder (one, except ZenWave
 * entries with `steps`). Never a shell: option values were validated by the catalog and go in as single arguments.
 */
/**
 * `doc.modelsInput`: for a contract without operations, a copy with one synthetic send operation per message, so the steps that
 * still run (models) see every message; the steps that need real operations are skipped. `doc.messagingInput`: the document the
 * operation steps read instead of `p.input`.
 */
export function commandsFor(
  entry: CodegenEntry,
  options: Record<string, string | boolean>,
  p: { toolkit: string; input: string; out: string },
  doc: { hasOperations: boolean; hasJsonSchema?: boolean; avroDir?: string; modelsInput?: string; messagingInput?: string } = { hasOperations: true },
): { commands: Command[]; skipped: string[] } {
  if (entry.engine !== "zenwave" || !entry.steps) {
    // Modelina reads the operations-complete copy of a contract without operations, plus the Avro payloads directly.
    if (entry.engine !== "modelina") return { commands: [commandFor(entry, options, p)], skipped: [] };
    const models = { ...p, input: !doc.hasOperations && doc.modelsInput ? doc.modelsInput : p.input };
    return { commands: [commandFor(entry, options, models, { hasJsonSchema: doc.hasJsonSchema, avroDir: doc.avroDir })], skipped: [] };
  }
  const meets = (requires: CodegenStepRequirement | undefined) =>
    requires === "operations" ? doc.hasOperations : requires === "json-schema" ? doc.hasJsonSchema ?? true : requires === "avro" ? !!doc.avroDir : true;
  const runs = entry.steps.filter((step) => meets(step.requires));
  const input = !doc.hasOperations && doc.modelsInput ? doc.modelsInput : p.input;
  return {
    commands: runs.map((step) => step.requires === "avro"
      // The Avro compiler reads the `.avsc` files, not the contract; String (not CharSequence) and BigDecimal (not ByteBuffer) are what a payload class is used with.
      ? zenwave(step.artifact, { "avroCompilerProperties.sourceDirectory": doc.avroDir!, "avroCompilerProperties.stringType": "String", "avroCompilerProperties.enableDecimalLogicalType": true }, { ...p, out: path.join(p.out, "src/main/java") }, false)
      // `messagingInput`: the document for the steps that need operations, without header runtime expressions (header-helper.ts).
      : zenwave(step.artifact, Object.fromEntries(Object.entries(options).filter(([k]) => step.options.includes(k))), { ...p, input: step.requires === "operations" && doc.messagingInput ? doc.messagingInput : input })),
    // Only missing operations are worth a note: a payload format the contract does not use is simply not generated.
    skipped: entry.steps.filter((step) => step.requires === "operations" && !runs.includes(step)).map((step) => step.label),
  };
}

/**
 * The contract with one synthetic channel and send operation per `components.messages` entry, for generating the models of a
 * contract that declares messages but no operations. Never published: it only feeds the models step. Null when there are no messages.
 */
export function withMessageOperations(asyncapiYaml: string): string | null {
  let doc: { channels?: Record<string, unknown>; operations?: Record<string, unknown>; components?: { messages?: Record<string, unknown> } } | null;
  try { doc = parseYaml(asyncapiYaml); } catch { return null; }
  const names = Object.keys(doc?.components?.messages ?? {});
  if (!doc || !names.length) return null;
  const pointer = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");
  const channels: Record<string, unknown> = { ...doc.channels }, operations: Record<string, unknown> = {};
  for (const name of names) {
    const channel = `models-${name}`;
    channels[channel] = { address: name, messages: { [name]: { $ref: `#/components/messages/${pointer(name)}` } } };
    operations[`send-${name}`] = { action: "send", channel: { $ref: `#/channels/${pointer(channel)}` }, messages: [{ $ref: `#/channels/${pointer(channel)}/messages/${pointer(name)}` }] };
  }
  return stringifyYaml({ ...doc, channels, operations });
}

/**
 * Whether a message of an AsyncAPI document has a JSON Schema payload: a schema without `schemaFormat` (the AsyncAPI default), a JSON Schema
 * `schemaFormat`, or a `$ref` (a payload hoisted to `components.schemas` by `prepareCodegenDocument`). Unparsable YAML counts as yes.
 */
export function hasJsonSchemaPayloads(asyncapiYaml: string): boolean {
  try {
    const doc = parseYaml(asyncapiYaml) as { components?: { messages?: Record<string, { payload?: unknown } | null> } } | null;
    return Object.values(doc?.components?.messages ?? {}).some((message) => {
      const payload = message?.payload;
      if (!payload || typeof payload !== "object") return false;
      const format = (payload as { schemaFormat?: unknown }).schemaFormat;
      return typeof format !== "string" || /schema\+json|vnd\.aai\.asyncapi/i.test(format);
    });
  } catch { return true; }
}

/** Whether an AsyncAPI document declares at least one operation (send/receive); unparsable YAML counts as yes. */
export function hasAsyncApiOperations(asyncapiYaml: string): boolean {
  try {
    const doc = parseYaml(asyncapiYaml) as { operations?: unknown } | null;
    return !!doc?.operations && typeof doc.operations === "object" && Object.keys(doc.operations).length > 0;
  } catch { return true; }
}

/**
 * The argv for a single-process generator run. Modelina: `doc.avroDir` holds the Avro payload schemas it reads directly, and
 * `doc.hasJsonSchema === false` skips its AsyncAPI input (which would write an empty model for a contract without JSON Schema payloads).
 */
export function commandFor(entry: CodegenEntry, options: Record<string, string | boolean>, p: { toolkit: string; input: string; out: string }, doc: { hasJsonSchema?: boolean; avroDir?: string } = {}): Command {
  switch (entry.engine) {
    case "asyncapi-template":
      return {
        executable: path.join(p.toolkit, "node_modules/.bin/asyncapi"),
        args: ["generate", "fromTemplate", p.input, path.join(p.toolkit, "node_modules", entry.artifact), "-o", p.out, "--force-write", "--no-interactive", ...setOptions(options).flatMap(([k, v]) => ["-p", `${k}=${v}`])],
      };
    case "zenwave":
      return zenwave(entry.artifact, options, p);
    case "modelina":
      return {
        executable: process.execPath,
        args: [path.join(p.toolkit, MODELINA_SCRIPT), "--language", entry.artifact, "--input", p.input, "--out", p.out,
          ...(doc.avroDir ? ["--avro", doc.avroDir] : []), ...(doc.hasJsonSchema === false ? ["--asyncapi", "false"] : []),
          ...setOptions(options).flatMap(([k, v]) => [`--${k}`, String(v)])],
      };
  }
}
