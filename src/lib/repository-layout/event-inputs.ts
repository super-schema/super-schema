/**
 * Git inputs of an event version (spec docs/superpowers/specs/2026-11-18-event-version-inputs-design.md): the payload, headers and
 * key schema of every message, the CloudEvents envelope (`<event>.metadata.yaml`), one example per message, and the consolidated
 * AsyncAPI (`generated/<event>.event.yaml`) annotated with the input files each message came from.
 *
 * Pure: the caller passes the published AsyncAPI, the published `resolvedSpec` (the assembler's input) and the payload entity of each
 * message. Nothing is re-rendered: the input files are the resolved artifacts, the generated document is the published one.
 */
import { isDeepStrictEqual } from "node:util";
import { parseDocument, stringify } from "yaml";
import { DeliveryError, type ArtifactFile } from "@/lib/deployments/contracts";
import { SCHEMA_FORMATS, normalizeProfile } from "@/lib/event-specs/schema-format";
import type { JsonObject, ResolvedEventSpec, SchemaArtifact } from "@/lib/event-specs/types";
import type { HeaderSources } from "@/lib/events/header-sources";
import { eventExampleFileName, eventFileName, eventHeadersFileName, eventKeyFileName, eventMetadataFileName, eventPayloadFileName, messageSegment } from "./paths";

export const INPUT_EXTENSION = "x-superschema-input";
export const ENTITY_EXTENSION = "x-superschema-entity";

export type EventPayloadFormat = "avro" | "json-schema";
export type EventEntityRef = { id: string; name: string; version: string };
export type EventMessageFiles = { payload: string; headers?: string; key?: string; example?: string };
/** One message in `.superschema/asyncapi.manifest.json`. */
export type EventManifestMessage = { key: string; message: string; segment: string; files: EventMessageFiles; entity?: EventEntityRef };
export type EventInputs = {
  /** Relative to the version directory; includes `generated/<event>.event.yaml`. */
  files: ArtifactFile[];
  format: EventPayloadFormat;
  messages: EventManifestMessage[];
  /** Preview warnings. */
  notes: string[];
};
export type EventInputsSource = {
  /** Positional event name (kebab-case). */
  event: string;
  /** The published AsyncAPI as YAML (internal keys already removed). */
  yaml: string;
  resolved: ResolvedEventSpec;
  /** Payload entity of each message, by message key (= `ResolvedMessage.id`). */
  entities: Readonly<Record<string, EventEntityRef>>;
  /** Removes the tenant's internal metadata keys from a resolved artifact, as the published document had them removed. */
  stripInternal?: <T>(value: T) => T;
};

/** CloudEvents core attributes: never envelope extensions (ESC `CORE_ATTRIBUTE_NAMES`). */
export const CORE_ATTRIBUTES: ReadonlySet<string> = new Set(["specversion", "id", "source", "type", "time", "subject", "dataschema", "datacontenttype", "partitionkey"]);
/** Identity attributes the repository policy derives (spec D8): written to an example only when its headers carry them. */
const POLICY_ATTRIBUTES = ["specversion", "source", "type", "dataschema"] as const;
const EXTENSION_FORMATS = new Set(["date-time", "uri", "uuid", "byte"]);
const EXTENSION_KEYS = ["description", "type", "required", "enum", "pattern", "format", "minLength", "maxLength", "example"] as const;
const EXAMPLE_TIME = "2026-01-01T00:00:00Z";

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const unprefixed = (name: string) => name.replace(/^ce_/i, "");

/** Key-sorted copy, for comparing JSON documents regardless of key order. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}

function formatOf(name: string, payload: unknown): EventPayloadFormat {
  const schemaFormat = isObject(payload) && typeof payload.schemaFormat === "string" ? payload.schemaFormat : undefined;
  if (schemaFormat?.startsWith("application/vnd.apache.avro")) return "avro";
  if (schemaFormat === SCHEMA_FORMATS.jsonSchema202012) return "json-schema";
  if (!isObject(payload)) throw new DeliveryError(`Message ${name} has no payload in the published document; pin its payload entity and publish a new version`);
  if (schemaFormat === SCHEMA_FORMATS.jsonSchemaDraft07 || schemaFormat === undefined) {
    throw new DeliveryError(`Message ${name} was published with a JSON Schema draft-07 payload; Git delivery needs Avro or JSON Schema 2020-12. Publish a new version: JSON Schema payloads are now published as 2020-12 unless the channel names draft-07`);
  }
  if (schemaFormat.startsWith("application/vnd.google.protobuf")) throw new DeliveryError(`${name} uses Protobuf; events delivered to Git need Avro or JSON Schema 2020-12`);
  throw new DeliveryError(`${name} uses the unsupported payload format ${schemaFormat}`);
}

const matches = (a: SchemaArtifact, format: EventPayloadFormat) => a.format === format && (format === "avro" || normalizeProfile(a).dialect === "2020-12");

/** Undo `rebaseLocalRefs`: `#/components/messages/<m>/payload/schema/…` → `#/…`. */
export function unrebase(value: unknown, pointer: string): unknown {
  if (Array.isArray(value)) return value.map((v) => unrebase(v, pointer));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "$ref" && typeof v === "string" && v.startsWith(`#${pointer}`) ? `#${v.slice(pointer.length + 1)}` : unrebase(v, pointer)]));
}

type Extension = Record<string, unknown>;
/** Non-core header properties of a message trait → CloudEvents extensions; refuses what ESC would reject (spec: trait header mapping). */
function traitExtensions(trait: ResolvedEventSpec["traits"][number]): Record<string, Extension> {
  return headerExtensions(trait.name, isObject(trait.headers?.schema) ? trait.headers.schema : isObject(trait.spec.headers) ? trait.spec.headers : undefined, trait.headerSources);
}

/** The CloudEvents extensions a trait's headers schema maps to (`<event>.metadata.yaml`); throws on a header ESC would reject. */
export function headerExtensions(traitName: string, headers: JsonObject | undefined, sources?: HeaderSources): Record<string, Extension> {
  const properties = isObject(headers?.properties) ? headers.properties : {};
  const required = new Set(Array.isArray(headers?.required) ? headers.required.filter((r): r is string => typeof r === "string") : []);
  const out: Record<string, Extension> = {};
  for (const [raw, value] of Object.entries(properties)) {
    const name = unprefixed(raw);
    // Filled from the payload or a runtime supplier: a plain transport header, not a CloudEvents extension.
    const kind = sources?.[raw]?.kind;
    if (kind === "payload" || kind === "supplier") continue;
    if (CORE_ATTRIBUTES.has(name.toLowerCase())) continue;
    const where = `Trait ${traitName}, header ${raw}`;
    const p = isObject(value) ? value : {};
    if (p.type !== undefined && p.type !== "string") throw new DeliveryError(`${where}: CloudEvents extensions are strings (found ${JSON.stringify(p.type)})`);
    if (typeof p.format === "string" && !EXTENSION_FORMATS.has(p.format)) throw new DeliveryError(`${where}: format ${p.format} is not one of ${[...EXTENSION_FORMATS].join(", ")}`);
    if (!/^[a-z][a-z0-9]+$/.test(name) || name.length > 20) throw new DeliveryError(`${where}: a CloudEvents extension name is 2–20 lowercase letters and digits, starting with a letter`);
    if (typeof p.description !== "string" || !p.description.trim()) throw new DeliveryError(`${where}: add a description`);
    const ext: Extension = {};
    for (const key of EXTENSION_KEYS) {
      if (key === "type") ext.type = p.contentEncoding === "base64" ? "binary" : "string";
      else if (key === "required") ext.required = required.has(raw);
      else if (key === "example") { const first = Array.isArray(p.examples) ? p.examples[0] : p.example; if (first !== undefined) ext.example = first; }
      else if (p[key] !== undefined) ext[key] = p[key];
    }
    out[name] = ext;
  }
  return out;
}

function exampleFile(example: JsonObject, segment: string, format: EventPayloadFormat): string {
  const headers = Object.fromEntries(Object.entries(isObject(example.headers) ? example.headers : {}).map(([k, v]) => [unprefixed(k), v]));
  const out: Record<string, unknown> = {};
  for (const attr of ["specversion", "id", "source", "type", "time", "subject", "dataschema", "datacontenttype"]) {
    if (attr === "id") out.id = headers.id ?? `${segment}-example-1`;
    else if (attr === "time") out.time = headers.time ?? EXAMPLE_TIME;
    else if (attr === "datacontenttype") out.datacontenttype = headers.datacontenttype ?? (format === "avro" ? "application/avro" : "application/json");
    else if (headers[attr] !== undefined && ((POLICY_ATTRIBUTES as readonly string[]).includes(attr) || attr === "subject")) out[attr] = headers[attr];
  }
  for (const [k, v] of Object.entries(headers)) if (!CORE_ATTRIBUTES.has(k)) out[k] = v;
  out.data = example.payload ?? null;
  return stringify(out, { lineWidth: 0 });
}

export function buildEventInputs(source: EventInputsSource): EventInputs {
  const { event, resolved } = source;
  const strip = source.stripInternal ?? (<T,>(v: T) => v);
  const doc = parseDocument(source.yaml);
  const published = doc.toJS() as { channels?: Record<string, unknown>; components?: { messages?: Record<string, JsonObject> } };
  const notes: string[] = [];

  // D2: one event = one topic — at most one channel, one protocol.
  const channelCount = Math.max(Object.keys(published.channels ?? {}).length, resolved.channels.length);
  if (channelCount > 1) throw new DeliveryError(`This event declares ${channelCount} channels; an event delivered to Git is one topic. Keep one channel and republish`);
  const protocols = new Set(resolved.channels.map((c) => c.protocol));
  if (protocols.size > 1) throw new DeliveryError(`This event uses ${protocols.size} protocols (${[...protocols].join(", ")}); an event delivered to Git uses one`);

  const components = Object.entries(published.components?.messages ?? {});
  if (!components.length) throw new DeliveryError("This event version has no messages");
  const seen = new Map<string, string>();
  const entries = components.map(([name, message]) => {
    const resolvedMessage = resolved.messages.find((m) => (m.messageName ?? m.name) === message.name) ?? resolved.messages.find((m) => m.name === name || m.id === name);
    if (!resolvedMessage) throw new DeliveryError(`Message ${name} is missing from the published event's resolved inputs; republish this event version`);
    const other = seen.get(resolvedMessage.id);
    if (other) throw new DeliveryError(`Message ${resolvedMessage.name} is emitted in several formats (${other}, ${name}); an event delivered to Git uses one payload format`);
    seen.set(resolvedMessage.id, name);
    return { name, message, resolvedMessage, format: formatOf(name, message.payload) };
  });
  // D4: one payload format for the topic.
  const format = entries[0].format;
  const mixed = entries.find((e) => e.format !== format);
  if (mixed) throw new DeliveryError(`Messages ${entries[0].name} (${format}) and ${mixed.name} (${mixed.format}) use different payload formats; one topic has one format`);
  // D3: per-message file names when there are several messages; segments must be unique.
  const many = entries.length > 1;
  const segments = new Map<string, string>();
  for (const e of entries) {
    const segment = messageSegment(e.resolvedMessage.id);
    const clash = segments.get(segment);
    if (clash) throw new DeliveryError(`Messages ${clash} and ${e.resolvedMessage.id} produce the same file name segment "${segment}"; rename one`);
    segments.set(segment, e.resolvedMessage.id);
  }

  const files: ArtifactFile[] = [];
  const messages: EventManifestMessage[] = [];
  const extensions: Record<string, Extension> = {};
  const extensionOwner: Record<string, string> = {};
  for (const { name, message, resolvedMessage: rm, format: f } of entries) {
    const segment = messageSegment(rm.id);
    const fileSegment = many ? segment : undefined;
    // Payload: the resolved artifact in the event's format; the embedded copy is the same artifact rebased (consistency rule 1).
    const artifact = rm.payloads.find((a) => matches(a, f));
    if (!artifact || !isObject(artifact.schema)) throw new DeliveryError(`Message ${name} has no ${f === "avro" ? "Avro" : "JSON Schema 2020-12"} payload in its resolved inputs; republish this event version`);
    const payload = strip(artifact.schema);
    const embedded = isObject(message.payload) ? message.payload.schema : undefined;
    const pointer = `/components/messages/${name}/payload/schema`;
    if (!isDeepStrictEqual(canonical(f === "json-schema" ? unrebase(embedded, pointer) : embedded), canonical(payload))) {
      throw new DeliveryError(`The published document and the resolved payload of ${name} differ; republish this event version`);
    }
    const names: EventMessageFiles = { payload: eventPayloadFileName(event, f, fileSegment) };
    files.push({ path: names.payload, content: json(payload) });
    if (rm.headers) {
      const headers = strip(rm.headers.schema);
      const props = isObject(headers) && isObject(headers.properties) ? Object.keys(headers.properties) : [];
      const prefixed = props.find((p) => /^ce_/i.test(p));
      if (prefixed) throw new DeliveryError(`Message ${name}: application header ${prefixed} uses the ce_ prefix reserved for CloudEvents attributes`);
      names.headers = eventHeadersFileName(event, fileSegment);
      files.push({ path: names.headers, content: json(headers) });
    }
    const key = rm.keys?.find((a) => matches(a, f)) ?? rm.keys?.find((a) => a.format === f);
    if (key && typeof key.schema !== "string") {
      names.key = eventKeyFileName(event, f, fileSegment);
      files.push({ path: names.key, content: json(strip(key.schema)) });
    }
    const examples = Array.isArray(message.examples) ? message.examples.filter(isObject) : [];
    if (examples.length) {
      names.example = eventExampleFileName(event, fileSegment);
      files.push({ path: names.example, content: exampleFile(examples[0], segment, f) });
    } else notes.push(`Message ${name} has no example; no example file was written`);
    if (typeof rm.contentType === "string" && (f === "avro") === /json/i.test(rm.contentType)) notes.push(`Message ${name} declares contentType ${rm.contentType} for ${f === "avro" ? "an Avro" : "a JSON Schema"} payload`);
    for (const id of rm.traitRefs) {
      const trait = resolved.traits.find((t) => t.id === id && t.kind === "MESSAGE");
      if (!trait) continue;
      for (const [ext, def] of Object.entries(traitExtensions(trait))) {
        if (extensions[ext] && !isDeepStrictEqual(extensions[ext], def)) throw new DeliveryError(`CloudEvents extension ${ext} is defined differently by traits ${extensionOwner[ext]} and ${trait.name}`);
        extensions[ext] = def;
        extensionOwner[ext] = trait.name;
      }
    }
    const entity = source.entities[rm.id];
    doc.setIn(["components", "messages", name, INPUT_EXTENSION], doc.createNode(names));
    if (entity) doc.setIn(["components", "messages", name, ENTITY_EXTENSION], doc.createNode({ name: entity.name, version: entity.version }));
    messages.push({ key: rm.id, message: name, segment, files: names, ...(entity ? { entity } : {}) });
  }

  const metadata: Record<string, unknown> = {};
  if (Object.keys(extensions).length) metadata.cloudEvents = { extensions: Object.fromEntries(Object.entries(extensions).sort(([a], [b]) => a.localeCompare(b))) };
  if (many) metadata.messages = Object.fromEntries(messages.map((m) => [m.segment, { message: m.message, ...m.files }]));
  files.push({ path: eventMetadataFileName(event), content: stringify(metadata, { lineWidth: 0 }) });
  files.push({ path: eventFileName(event), content: doc.toString({ lineWidth: 0 }) });
  return { files, format, messages, notes };
}
