import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { CodegenEntry } from "./catalog";

/** ZenWave SDK CLI and plugins, resolved at install time from tools/codegen/zenwave/pom.xml. */
export const ZENWAVE_LIB = "zenwave/lib";
export const ZENWAVE_MAIN = "io.zenwave360.sdk.Main";
export const MODELINA_SCRIPT = "modelina.mjs";

/** Options with a value worth passing: empty text means "not set". */
const setOptions = (options: Record<string, string | boolean>) => Object.entries(options).filter(([, v]) => v !== "");

type Command = { executable: string; args: string[] };
const zenwave = (artifact: string, options: Record<string, string | boolean>, p: { toolkit: string; input: string; out: string }): Command => ({
  executable: "java",
  // `dir/*` is expanded by the JVM itself (no shell involved).
  args: ["-cp", `${path.join(p.toolkit, ZENWAVE_LIB)}/*`, ZENWAVE_MAIN, "-p", artifact, `apiFile=${p.input}`, `targetFolder=${p.out}`, ...setOptions(options).map(([k, v]) => `${k}=${v}`)],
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
export function commandsFor(entry: CodegenEntry, options: Record<string, string | boolean>, p: { toolkit: string; input: string; out: string }, doc: { hasOperations: boolean; modelsInput?: string; messagingInput?: string } = { hasOperations: true }): { commands: Command[]; skipped: string[] } {
  if (entry.engine !== "zenwave" || !entry.steps) return { commands: [commandFor(entry, options, p)], skipped: [] };
  const runs = entry.steps.filter((step) => step.requires !== "operations" || doc.hasOperations);
  const input = !doc.hasOperations && doc.modelsInput ? doc.modelsInput : p.input;
  return {
    // `messagingInput`: the document for the steps that need operations, without header runtime expressions (header-helper.ts).
    commands: runs.map((step) => zenwave(step.artifact, Object.fromEntries(Object.entries(options).filter(([k]) => step.options.includes(k))), { ...p, input: step.requires === "operations" && doc.messagingInput ? doc.messagingInput : input })),
    skipped: entry.steps.filter((step) => !runs.includes(step)).map((step) => step.label),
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

/** Whether an AsyncAPI document declares at least one operation (send/receive); unparsable YAML counts as yes. */
export function hasAsyncApiOperations(asyncapiYaml: string): boolean {
  try {
    const doc = parseYaml(asyncapiYaml) as { operations?: unknown } | null;
    return !!doc?.operations && typeof doc.operations === "object" && Object.keys(doc.operations).length > 0;
  } catch { return true; }
}

/** The argv for a single-process generator run. */
export function commandFor(entry: CodegenEntry, options: Record<string, string | boolean>, p: { toolkit: string; input: string; out: string }): Command {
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
        args: [path.join(p.toolkit, MODELINA_SCRIPT), "--language", entry.artifact, "--input", p.input, "--out", p.out, ...setOptions(options).flatMap(([k, v]) => [`--${k}`, String(v)])],
      };
  }
}
