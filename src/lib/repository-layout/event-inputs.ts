/**
 * Git inputs of an event version (spec docs/superpowers/specs/2026-11-18-event-version-inputs-design.md): the payload, headers and
 * key schema of every message, the CloudEvents envelope (`<event>.metadata.yaml`), one example per message, and the consolidated
 * AsyncAPI (`generated/asyncapi/<event>.event.yaml`) annotated with the input files each message came from.
 *
 * Pure: the caller passes the published AsyncAPI, the published `resolvedSpec` (the assembler's input) and the payload entity of each
 * message. Nothing is re-rendered: the input files are the resolved artifacts, the generated document is the published one.
 */
import { isDeepStrictEqual } from "node:util";
import { parseDocument, stringify } from "yaml";
import { DeliveryError, type ArtifactFile } from "@/lib/deployments/contracts";
import { normalizeProfile, payloadKindOf } from "@/lib/event-specs/schema-format";
import type { JsonObject, ResolvedEventSpec, ResolvedMessage, ResolvedTrait, SchemaArtifact } from "@/lib/event-specs/types";
import { CORE_ATTRIBUTES, describeHeaderIssue, scanHeaderExtensions, unprefixed, type Extension } from "./cloudevents-extensions";
import { LOGICAL_DIR, eventExampleFileName, eventFileName, eventHeadersFileName, eventKeyFileName, eventMetadataFileName, eventPayloadFileName, messageSegment } from "./paths";
import { layoutNameOrNull, layoutNameProblem } from "./layout-name";

export const INPUT_EXTENSION = "x-superschema-input";
export const ENTITY_EXTENSION = "x-superschema-entity";
/** The stable message key (the source document's): versions match messages by it, whatever the message is named. */
export const KEY_EXTENSION = "x-superschema-key";

export type EventPayloadFormat = "avro" | "json-schema";
export type EventEntityRef = { id: string; name: string; version: string };
export type EventMessageFiles = { payload: string; headers?: string; key?: string; example?: string };
/** One message of an event version: its key, name, file-name segment, input files and payload entity (the generated document's extensions). */
export type EventManifestMessage = { key: string; message: string; segment: string; files: EventMessageFiles; entity?: EventEntityRef };
export type EventInputs = {
  /** Relative to the version directory; includes `generated/asyncapi/<event>.event.yaml`. */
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

/** Identity attributes the repository policy derives (spec D8): written to an example only when its headers carry them. */
const POLICY_ATTRIBUTES = ["specversion", "source", "type", "dataschema"] as const;
const EXAMPLE_TIME = "2026-01-01T00:00:00Z";

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Key-sorted copy, for comparing JSON documents regardless of key order. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  return value;
}

function formatOf(name: string, payload: unknown): EventPayloadFormat {
  const schemaFormat = isObject(payload) && typeof payload.schemaFormat === "string" ? payload.schemaFormat : undefined;
  // The same classification the deploy panel and code generation defaults read (GIT_PAYLOAD_KINDS: avro, json-schema).
  const kind = payloadKindOf(schemaFormat);
  if (kind === "avro" || kind === "json-schema") return kind;
  if (!isObject(payload)) throw new DeliveryError(`Message ${name} has no payload in the published document; pin its payload entity and publish a new version`);
  if (kind === "json-schema-draft-07") {
    throw new DeliveryError(`Message ${name} was published with a JSON Schema draft-07 payload; Git delivery needs Avro or JSON Schema 2020-12. Publish a new version: JSON Schema payloads are now published as 2020-12 unless the channel names draft-07`);
  }
  if (kind === "protobuf") throw new DeliveryError(`${name} uses Protobuf; events delivered to Git need Avro or JSON Schema 2020-12`);
  throw new DeliveryError(`${name} uses the unsupported payload format ${schemaFormat}`);
}

const matches = (a: SchemaArtifact, format: EventPayloadFormat) => a.format === format && (format === "avro" || normalizeProfile(a).dialect === "2020-12");

/** Undo `rebaseLocalRefs`: `#/components/messages/<m>/payload/schema/…` → `#/…`. */
export function unrebase(value: unknown, pointer: string): unknown {
  if (Array.isArray(value)) return value.map((v) => unrebase(v, pointer));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "$ref" && typeof v === "string" && v.startsWith(`#${pointer}`) ? `#${v.slice(pointer.length + 1)}` : unrebase(v, pointer)]));
}

export { CORE_ATTRIBUTES, headerExtensions } from "./cloudevents-extensions";

type PublishedDocument = { channels?: Record<string, unknown>; components?: { messages?: Record<string, JsonObject> } };
type DeliveryEntry = { name: string; message: JsonObject; resolvedMessage: ResolvedMessage; format?: EventPayloadFormat };

const traitHeaders = (trait: ResolvedTrait) => (isObject(trait.headers?.schema) ? trait.headers.schema : isObject(trait.spec.headers) ? trait.spec.headers : undefined);

/**
 * Every Git delivery rule the event breaks, together: D2 one topic (one channel, which may list several protocols), D4 one payload
 * format (Avro or JSON Schema 2020-12), D3 unique file segments, the ce_ prefix, and the CloudEvents extension rules of its message
 * traits (spec: trait header mapping). Also the messages and the extensions the event delivers, for `buildEventInputs`.
 */
function deliveryAnalysis(published: PublishedDocument, resolved: ResolvedEventSpec) {
  const issues: string[] = [];
  // D2: the protocol boxes of one channel are published as several channels sharing a `group`; together they are one topic. A
  // published channel the resolved spec does not have is a topic of its own.
  const topics = new Set(resolved.channels.map((c) => c.group ?? c.id)).size
    + Math.max(0, Object.keys(published.channels ?? {}).length - resolved.channels.length);
  if (topics > 1) issues.push(`This event declares ${topics} channels; an event delivered to Git is one topic. Keep one channel (it may list several protocols) and republish`);

  const components = Object.entries(published.components?.messages ?? {});
  if (!components.length) issues.push("This event version has no messages");
  const seen = new Map<string, string>();
  const entries: DeliveryEntry[] = [];
  for (const [name, message] of components) {
    const resolvedMessage = resolved.messages.find((m) => (m.messageName ?? m.name) === message.name) ?? resolved.messages.find((m) => m.name === name || m.id === name);
    if (!resolvedMessage) { issues.push(`Message ${name} is missing from the published event's resolved inputs; republish this event version`); continue; }
    const other = seen.get(resolvedMessage.id);
    if (other) { issues.push(`Message ${resolvedMessage.name} is emitted in several formats (${other}, ${name}); an event delivered to Git uses one payload format`); continue; }
    seen.set(resolvedMessage.id, name);
    let format: EventPayloadFormat | undefined;
    try { format = formatOf(name, message.payload); } catch (e) { if (!(e instanceof DeliveryError)) throw e; issues.push(e.message); }
    entries.push({ name, message, resolvedMessage, format });
  }
  // D4: one payload format for the topic.
  const formatted = entries.filter((e) => e.format);
  const mixed = formatted.find((e) => e.format !== formatted[0].format);
  if (mixed) issues.push(`Messages ${formatted[0].name} (${formatted[0].format}) and ${mixed.name} (${mixed.format}) use different payload formats; one topic has one format`);
  // D3: per-message file names when there are several messages; segments (the keys as written) must be usable and unique, ignoring case
  // (a case-insensitive file system would write both to one file). A single message names no file.
  const segments = new Map<string, string>();
  for (const e of entries.length > 1 ? entries : []) {
    const problem = layoutNameProblem(e.resolvedMessage.id);
    if (problem) { issues.push(`Message key "${e.resolvedMessage.id}" names its files: ${problem}; rename it`); continue; }
    const clash = segments.get(e.resolvedMessage.id.toLowerCase());
    if (clash) issues.push(`Messages ${clash} and ${e.resolvedMessage.id} produce the same file name segment (ignoring case); rename one`);
    else segments.set(e.resolvedMessage.id.toLowerCase(), e.resolvedMessage.id);
  }

  const extensions: Record<string, Extension> = {};
  const extensionOwner: Record<string, string> = {};
  const scanned = new Map<string, Record<string, Extension>>();
  for (const { name, resolvedMessage: rm } of entries) {
    const schema = rm.headers?.schema;
    const props = isObject(schema) && isObject(schema.properties) ? Object.keys(schema.properties) : [];
    const prefixed = props.find((p) => /^ce_/i.test(p));
    if (prefixed) issues.push(`Message ${name}: application header ${prefixed} uses the ce_ prefix reserved for CloudEvents attributes`);
    for (const id of rm.traitRefs) {
      const trait = resolved.traits.find((t) => t.id === id && t.kind === "MESSAGE");
      if (!trait) continue;
      let traitExtensions = scanned.get(trait.id);
      if (!traitExtensions) {
        const scan = scanHeaderExtensions(traitHeaders(trait), trait.headerSources);
        issues.push(...scan.issues.map((i) => describeHeaderIssue(trait.name, i)));
        scanned.set(trait.id, (traitExtensions = scan.extensions));
      }
      for (const [ext, def] of Object.entries(traitExtensions)) {
        if (extensions[ext] && !isDeepStrictEqual(extensions[ext], def)) {
          issues.push(`CloudEvents extension ${ext} is defined differently by traits ${extensionOwner[ext]} and ${trait.name}`);
          continue;
        }
        extensions[ext] = def;
        extensionOwner[ext] = trait.name;
      }
    }
  }
  return { issues: [...new Set(issues)], entries, extensions };
}

/**
 * What Git delivery would refuse in this event, every issue at once, without building anything: the publish dialog lists them as
 * warnings, since a version is published before anyone picks a Git target. `document` is the emitted AsyncAPI (as an object).
 */
export function gitDeliveryIssues(document: unknown, resolved: ResolvedEventSpec): string[] {
  return deliveryAnalysis(isObject(document) ? (document as PublishedDocument) : {}, resolved).issues;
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
  const published = doc.toJS() as PublishedDocument;
  const notes: string[] = [];

  const analysis = deliveryAnalysis(published, resolved);
  if (analysis.issues.length) throw new DeliveryError(analysis.issues.join("; "));
  const { entries, extensions } = analysis;
  const format = entries[0].format!; // one format: every entry has it, the same (else an issue above)
  const many = entries.length > 1;

  const files: ArtifactFile[] = [];
  const messages: EventManifestMessage[] = [];
  const f = format;
  for (const { name, message, resolvedMessage: rm } of entries) {
    // A single message's key names no file, so one that is no usable file name falls back to the event's name.
    const segment = many ? messageSegment(rm.id) : layoutNameOrNull(rm.id) ?? event;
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
    const entity = source.entities[rm.id];
    doc.setIn(["components", "messages", name, KEY_EXTENSION], rm.id);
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

/**
 * The logical schema of an event version: the TypeSpec source (with its metadata decorators) of each message's payload entity version,
 * `.superschema/<event>.tsp` for a single message, `.superschema/<event>.<message>.tsp` for each of several; none for an inline payload.
 */
export function eventLogicalSources(event: string, keys: readonly string[], sources: Readonly<Record<string, string>>): ArtifactFile[] {
  return keys.flatMap((key) => {
    const content = sources[key];
    if (!content) return [];
    return [{ path: `${LOGICAL_DIR}/${keys.length > 1 ? `${event}.${messageSegment(key)}` : event}.tsp`, content }];
  });
}
