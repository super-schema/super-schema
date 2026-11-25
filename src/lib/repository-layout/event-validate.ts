/**
 * Repository checks for event version directories (spec docs/superpowers/specs/2026-11-18-event-version-inputs-design.md,
 * *Consistency rules* and *Evolution across versions*). Pure: the caller passes the repository files it read.
 *
 * A version directory is checked when its `.superschema/asyncapi.manifest.json` lists `messages` (the input-file layout);
 * versions delivered before it carry only `generated/<event>.event.yaml` and are skipped.
 *
 * Example payloads (`data`) are not validated against their schema here: that needs a JSON Schema 2020-12 validator the
 * project does not declare (see `event-specs/validation/parser-core.ts`), and Event Schema Central validates examples in
 * authored mode. Headers and key files are not compared with the generated document, which may down-convert them.
 */
import { parse } from "yaml";
import { SCHEMA_FORMATS } from "@/lib/event-specs/schema-format";
import type { JsonObject } from "@/lib/event-specs/types";
import { sourceFromExpression } from "@/lib/event-specs/effective-headers";
import type { HeaderSources } from "@/lib/events/header-sources";
import { ENTITY_EXTENSION, INPUT_EXTENSION, canonical, headerExtensions, unrebase, type EventManifestMessage } from "./event-inputs";
import { LOGICAL_DIR, eventFileName, eventMetadataFileName } from "./paths";

export type EventIssue = { path: string; message: string };
type RepoFile = { path: string; content: string };

const MANIFEST = `${LOGICAL_DIR}/asyncapi.manifest.json`;
/** Files the event checks read: the manifest, the generated document and the inputs beside it. */
export const isEventLayoutPath = (path: string): boolean =>
  /(?:^|\/)[^/]+\/[^/]+\/(?:\.superschema\/asyncapi\.manifest\.json|generated\/[^/]+\.event\.yaml|[^/]+\.(?:schema\.(?:avsc|json)|metadata\.yaml|example\.yaml))$/.test(path);

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const formatOfFile = (name: string) => (name.endsWith(".avsc") ? "avro" : "json-schema");

/** `1.2.0` / `1.2.0_snapshot` → [1, 2, 0]; undefined for anything else. */
function semver(label: string): [number, number, number] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:_snapshot)?$/.exec(label);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

type Version = { root: string; schemaDir: string; event: string; label: string; keys: string[] };

function parseFile<T>(file: RepoFile | undefined, kind: "json" | "yaml", issues: EventIssue[]): T | undefined {
  if (!file) return undefined;
  try { return (kind === "json" ? JSON.parse(file.content) : parse(file.content)) as T; } catch (e) {
    issues.push({ path: file.path, message: `is not valid ${kind === "json" ? "JSON" : "YAML"}: ${(e as Error).message}` });
    return undefined;
  }
}

function checkVersion(root: string, event: string, manifest: { messages: EventManifestMessage[] }, byPath: Map<string, RepoFile>, issues: EventIssue[]): void {
  const at = (rel: string) => `${root}/${rel}`;
  const issue = (rel: string, message: string) => issues.push({ path: at(rel), message });
  const generatedPath = eventFileName(event);
  const doc = parseFile<JsonObject>(byPath.get(at(generatedPath)), "yaml", issues);
  if (!byPath.has(at(generatedPath))) { issue(generatedPath, "is missing: every event version has its generated AsyncAPI document"); return; }
  if (!isObject(doc)) return;
  const components = isObject(doc.components) ? doc.components : {};
  const messages = isObject(components.messages) ? components.messages : {};
  const names = Object.keys(messages);
  if (!names.length) { issue(generatedPath, "declares no messages"); return; }

  // Rule 4: one channel at most, carrying exactly the event's messages; one protocol.
  const channels = isObject(doc.channels) ? Object.entries(doc.channels) : [];
  if (channels.length > 1) issue(generatedPath, `declares ${channels.length} channels; an event is one topic with at most one channel`);
  if (channels.length === 1) {
    const [channelName, channel] = channels[0];
    const refs = isObject(channel) && isObject(channel.messages) ? Object.values(channel.messages).map((m) => (isObject(m) && typeof m.$ref === "string" ? m.$ref.split("/").at(-1)! : "")) : [];
    if (!same([...refs].sort(), [...names].sort())) issue(generatedPath, `channel ${channelName} carries ${refs.join(", ") || "no messages"}, not the event's messages ${names.join(", ")}`);
  }
  const protocols = new Set(Object.values(isObject(doc.servers) ? doc.servers : {}).map((s) => (isObject(s) ? s.protocol : undefined)).filter(Boolean));
  if (protocols.size > 1) issue(generatedPath, `uses ${protocols.size} protocols (${[...protocols].join(", ")}); an event uses one`);

  // Rule 2: one input per message, every input named by exactly one message; the manifest agrees.
  const named = new Map<string, string>();
  const formats = new Set<string>();
  const many = names.length > 1;
  for (const name of names) {
    const message = messages[name];
    const input = isObject(message) && isObject(message[INPUT_EXTENSION]) ? message[INPUT_EXTENSION] : undefined;
    const payloadName = typeof input?.payload === "string" ? input.payload : undefined;
    if (!payloadName) { issue(generatedPath, `message ${name} has no ${INPUT_EXTENSION}.payload`); continue; }
    // Provenance is optional (an inline payload has no entity), but a declared one names the entity and its version.
    const entity = isObject(message) ? message[ENTITY_EXTENSION] : undefined;
    if (entity !== undefined && (!isObject(entity) || typeof entity.name !== "string" || typeof entity.version !== "string")) issue(generatedPath, `message ${name}: ${ENTITY_EXTENSION} needs name and version`);
    for (const [role, file] of Object.entries(input!)) {
      if (typeof file !== "string") continue;
      if (file.includes("/")) { issue(generatedPath, `message ${name}: ${role} input ${file} must sit in the version directory`); continue; }
      if (!byPath.has(at(file))) issue(file, `is named by message ${name} (${role}) but missing`);
      const other = named.get(file);
      if (other) issue(file, `is named by messages ${other} and ${name}; each input belongs to one message`);
      named.set(file, name);
    }
    // Rule 5: the payload's declared format matches its file, and is Avro or JSON Schema 2020-12.
    const payload = isObject(message) && isObject(message.payload) ? message.payload : {};
    const schemaFormat = typeof payload.schemaFormat === "string" ? payload.schemaFormat : "";
    const declared = schemaFormat.startsWith("application/vnd.apache.avro") ? "avro" : schemaFormat === SCHEMA_FORMATS.jsonSchema202012 ? "json-schema" : undefined;
    if (!declared) issue(generatedPath, `message ${name} uses ${schemaFormat || "an untagged schema"}; event payloads are Avro or JSON Schema 2020-12`);
    else if (declared !== formatOfFile(payloadName)) issue(payloadName, `does not match message ${name}'s payload format ${schemaFormat}`);
    formats.add(formatOfFile(payloadName));
    // Rule 1: embedded ≡ input.
    const inputPayload = parseFile<unknown>(byPath.get(at(payloadName)), "json", issues);
    if (inputPayload !== undefined) {
      const embedded = declared === "json-schema" ? unrebase(payload.schema, `/components/messages/${name}/payload/schema`) : payload.schema;
      if (!same(embedded, inputPayload)) issue(payloadName, `differs from the payload embedded in ${generatedPath} for message ${name}`);
    }
    // Rule 7: application headers never use the CloudEvents ce_ prefix.
    if (typeof input!.headers === "string") {
      const headers = parseFile<JsonObject>(byPath.get(at(input!.headers)), "json", issues);
      const prefixed = isObject(headers) && isObject(headers.properties) ? Object.keys(headers.properties).filter((p) => /^ce_/i.test(p)) : [];
      if (prefixed.length) issue(input!.headers, `uses the ce_ prefix reserved for CloudEvents attributes: ${prefixed.join(", ")}`);
    }
  }
  if (formats.size > 1) issue(generatedPath, "mixes Avro and JSON Schema payloads; one topic has one payload format");
  for (const rel of [...byPath.keys()].filter((p) => p.startsWith(`${root}/`)).map((p) => p.slice(root.length + 1))) {
    if (rel.includes("/") || !/\.schema\.(?:avsc|json)$/.test(rel) || /\.(?:headers|key)\.schema\.(?:avsc|json)$/.test(rel)) continue;
    if (!named.has(rel)) issue(rel, "is a payload file no message names; remove it or name it in x-superschema-input");
  }
  const manifestNames = manifest.messages.map((m) => m.message).sort();
  if (!same(manifestNames, [...names].sort())) issue(MANIFEST, `lists messages ${manifestNames.join(", ")}, not ${names.join(", ")}`);

  // Rule 3: the envelope's extensions are the mapped trait headers; several messages need the message map.
  const metadataPath = eventMetadataFileName(event);
  const metadata = parseFile<JsonObject>(byPath.get(at(metadataPath)), "yaml", issues);
  if (!byPath.has(at(metadataPath))) { issue(metadataPath, "is missing"); return; }
  const traits = isObject(components.messageTraits) ? components.messageTraits : {};
  const traitNames = new Set(names.flatMap((n) => {
    const m = messages[n];
    return isObject(m) && Array.isArray(m.traits) ? m.traits.map((t) => (isObject(t) && typeof t.$ref === "string" ? t.$ref.split("/").at(-1)! : "")).filter(Boolean) : [];
  }));
  const expected: Record<string, unknown> = {};
  for (const t of traitNames) {
    const trait = traits[t];
    try { Object.assign(expected, headerExtensions(t, isObject(trait) && isObject(trait.headers) ? trait.headers : undefined, emittedSources(trait))); } catch (e) { issue(generatedPath, (e as Error).message); }
  }
  const declaredExtensions = isObject(metadata) && isObject(metadata.cloudEvents) && isObject(metadata.cloudEvents.extensions) ? metadata.cloudEvents.extensions : {};
  if (!same(declaredExtensions, expected)) issue(metadataPath, `cloudEvents.extensions (${Object.keys(declaredExtensions).join(", ") || "none"}) do not match the message traits' headers (${Object.keys(expected).join(", ") || "none"})`);
  const map = isObject(metadata) && isObject(metadata.messages) ? metadata.messages : undefined;
  if (many) {
    const wanted = Object.fromEntries(manifest.messages.map((m) => [m.segment, { message: m.message, ...m.files }]));
    if (!map || !same(map, wanted)) issue(metadataPath, "messages must map each message segment to its message and input files");
  } else if (map) issue(metadataPath, "has a messages map, but a single-message event uses the file names without a message segment");

  // Rule 6 (envelope): each example is a logical CloudEvent with data and the required extensions.
  for (const [file, name] of named) {
    if (!file.endsWith(".example.yaml")) continue;
    const example = parseFile<JsonObject>(byPath.get(at(file)), "yaml", issues);
    if (!isObject(example)) { if (byPath.has(at(file))) issue(file, "must be a mapping (a logical CloudEvent)"); continue; }
    if (typeof example.id !== "string" || !example.id) issue(file, `example of ${name} needs an id`);
    if (!("data" in example)) issue(file, `example of ${name} needs data`);
    for (const [ext, def] of Object.entries(expected)) {
      const d = isObject(def) ? def : {};
      const value = example[ext];
      if (value === undefined) { if (d.required === true) issue(file, `example of ${name} lacks the required extension ${ext}`); continue; }
      if (typeof value !== "string") issue(file, `extension ${ext} must be a string`);
      else if (Array.isArray(d.enum) && !d.enum.includes(value)) issue(file, `extension ${ext} is "${value}", not one of ${d.enum.join(", ")}`);
    }
    for (const attr of Object.keys(example)) if (/^ce_/i.test(attr)) issue(file, `attribute ${attr} keeps the ce_ wire prefix; examples use logical names`);
  }
}

/** Payload and supplier header sources of an emitted trait, read back from the `x-runtime-expression` the assembler stamped on them. */
function emittedSources(trait: unknown): HeaderSources {
  const props = isObject(trait) && isObject(trait.headers) && isObject(trait.headers.properties) ? trait.headers.properties : {};
  const out: HeaderSources = {};
  for (const [name, def] of Object.entries(props)) {
    const expr = isObject(def) ? def["x-runtime-expression"] : undefined;
    const source = typeof expr === "string" ? sourceFromExpression(expr) : undefined;
    if (source) Object.defineProperty(out, name, { value: source, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Every issue of the event version directories in `files` (spec rules 1–7) and of message changes between their versions. */
export function validateEventVersions(files: readonly RepoFile[]): EventIssue[] {
  const issues: EventIssue[] = [];
  const byPath = new Map(files.map((f) => [f.path, f]));
  const versions: Version[] = [];
  for (const file of files) {
    if (!file.path.endsWith(`/${MANIFEST}`)) continue;
    const root = file.path.slice(0, -(MANIFEST.length + 1));
    const parts = root.split("/");
    if (parts.length < 2) continue;
    const manifest = parseFile<{ messages?: unknown }>(file, "json", issues);
    if (!isObject(manifest) || !Array.isArray(manifest.messages)) continue;
    const event = parts.at(-2)!;
    checkVersion(root, event, manifest as { messages: EventManifestMessage[] }, byPath, issues);
    versions.push({ root, schemaDir: parts.slice(0, -1).join("/"), event, label: parts.at(-1)!, keys: (manifest.messages as EventManifestMessage[]).map((m) => m.key) });
  }
  // Evolution: messages are matched by key across versions, never by file name. A removed message is breaking (major); an
  // added one needs at least a minor version.
  const bySchema = Map.groupBy(versions.filter((v) => semver(v.label)), (v) => v.schemaDir);
  for (const list of bySchema.values()) {
    const sorted = list.toSorted((a, b) => {
      const [x, y] = [semver(a.label)!, semver(b.label)!];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a.label.endsWith("_snapshot") ? 1 : 0) - (b.label.endsWith("_snapshot") ? 1 : 0);
    });
    for (let i = 1; i < sorted.length; i++) {
      const [prev, next] = [sorted[i - 1], sorted[i]];
      const [p, n] = [semver(prev.label)!, semver(next.label)!];
      const removed = prev.keys.filter((k) => !next.keys.includes(k));
      const added = next.keys.filter((k) => !prev.keys.includes(k));
      if (removed.length && n[0] === p[0]) issues.push({ path: `${next.root}/${MANIFEST}`, message: `removes message ${removed.join(", ")} from ${prev.label}; removing a message is breaking and needs a new major version` });
      if (added.length && n[0] === p[0] && n[1] === p[1]) issues.push({ path: `${next.root}/${MANIFEST}`, message: `adds message ${added.join(", ")} to ${prev.label}; adding a message needs at least a new minor version` });
    }
  }
  return issues;
}
