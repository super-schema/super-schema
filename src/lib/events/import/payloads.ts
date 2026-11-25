// src/lib/events/import/payloads.ts
// Every payload and headers schema of every message of an AsyncAPI 3.0 document, ready to become an entity. Pure — client-safe.
import { err, ok, type Result } from "@/types/result";
import { boundText } from "./bound";
import { createRefResolver, refTargetSegments, type RefResolver } from "./refs";
import { assertDocumentBounds } from "./source";
import { indexMessages, isBag, type IndexedMessage, type MessageIndex } from "./message-index";
import type { JsonObject } from "@/lib/event-specs/types";
import { liftHeaderSources, removeTraitHeaders, type LiftedHeaders } from "./header-lift";
import type { ExtractedPayload, RawAsyncApi3 } from "./types";

type Format = ExtractedPayload["format"];

/** What a message's `payload` / `headers` value is. */
export interface PayloadDescription {
  format: Format;
  /** The `schemaFormat` string of a multi-format payload, as written. */
  schemaFormat?: string;
  /** The schema with every local `$ref` inlined (a protobuf source is text); `undefined` for `unsupported` and `none`. */
  raw?: unknown;
  /** Set when the `schemaFormat` is not one the importer knows but the schema is an ordinary JSON Schema object, so it was read as JSON Schema. */
  assumedJsonSchema?: boolean;
  /** Set when the schema refers to itself (a recursive type): the chain of references that closes the loop. The format is then `unsupported`. */
  recursive?: string[];
  /** Headers only: the header value sources read from the schema (see `header-lift.ts`); the `raw` is then the message's OWN headers, without them. */
  lifted?: LiftedHeaders;
}

/** MIME types of the schema formats the importer reads, without parameters (`;version=…`) and with or without the `+json` / `+yaml` suffix. */
const FORMATS: ReadonlyArray<{ format: "json-schema" | "avro" | "protobuf"; mimeTypes: readonly string[] }> = [
  // CloudEvents' JSON envelope is described with a JSON Schema in practice (a message's schema $refs the CloudEvents definition).
  { format: "json-schema", mimeTypes: ["application/vnd.aai.asyncapi", "application/schema", "application/cloudevents"] },
  { format: "avro", mimeTypes: ["application/vnd.apache.avro"] },
  { format: "protobuf", mimeTypes: ["application/vnd.google.protobuf"] },
];

/** Formats that are really other schema languages: never read as JSON Schema, whatever the shape of the value. */
const OTHER_LANGUAGES = /openapi|swagger|raml|graphql|wsdl|xsd|xml|avro|protobuf|proto/i;
/** Vendor media types (`application/vnd.…`, `…+json`) are the ones a team uses for "our JSON, with our envelope": an unknown `application/x-…` stays unsupported. */
const VENDOR_JSON_CARRIER = /^\s*application\/(vnd\.|[^;]*\+json)/i;
/** A plain object that looks like a JSON Schema (it types something, has properties, combines schemas or references one). */
const looksLikeJsonSchema = (value: unknown): boolean =>
  isBag(value) && ["type", "properties", "allOf", "anyOf", "oneOf", "$ref", "enum", "items", "$schema"].some((k) => Object.hasOwn(value, k));

/** AsyncAPI `schemaFormat` string → the importer's format; anything else (OpenAPI, RAML, …) is `unsupported`. */
export function detectSchemaFormat(schemaFormat: string): "json-schema" | "avro" | "protobuf" | "unsupported" {
  const mime = schemaFormat.split(";")[0].trim().toLowerCase().replace(/\+(json|yaml)$/, "");
  return FORMATS.find((entry) => entry.mimeTypes.includes(mime))?.format ?? "unsupported";
}

/** "order created" / "orderCreated" / "order.created" → "OrderCreated": letters and digits only, starts with a letter, at most 64 characters. */
export function pascalName(text: string): string {
  const words = text.match(/[A-Za-z0-9]+/g) ?? [];
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  const name = joined === "" ? "Message" : /^[A-Za-z]/.test(joined) ? joined : `Message${joined}`;
  return name.slice(0, 64);
}

const nonBlank = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

/** The entity name for a message: its `name`, else its `title`, else its key. */
export function suggestPayloadName(message: IndexedMessage, role: "payload" | "headers"): string {
  const base = pascalName(nonBlank(message.node.name) ?? nonBlank(message.node.title) ?? message.key);
  return role === "headers" ? `${base.slice(0, 57)}Headers` : base;
}

/**
 * What a message's field (`payload` or `headers`) holds: nothing, a schema in a format the importer reads (inlined, so it is self-contained),
 * or one it cannot use. A schema that refers to itself cannot become an entity: it is `unsupported` with `recursive` set, and ONLY that schema
 * is affected (any other broken reference still fails). `null` = the field is absent.
 * Headers are always JSON Schema (the assembler emits nothing else as headers), so headers in Avro or Protobuf are `unsupported`.
 */
export function describeSchemaField(refs: RefResolver, value: unknown, at: string, role: "payload" | "headers" = "payload"): Result<PayloadDescription | null> {
  if (value === undefined || value === null) return ok(null);
  const field = refs.deref(value, at);
  if (!field.success) return field;
  const node = field.data.value;
  if (node === undefined || node === null) return ok(null);

  let format: Format;
  let schemaNode: unknown;
  let schemaAt = field.data.pointer;
  let assumedJsonSchema = false;
  const wrapped = isBag(node) && typeof node.schemaFormat === "string";
  if (wrapped) {
    // Multi Format Schema Object: { schemaFormat, schema }
    if (node.schema === undefined || node.schema === null) return ok({ format: "none", schemaFormat: node.schemaFormat as string });
    const schema = refs.deref(node.schema, `${field.data.pointer}/schema`);
    if (!schema.success) return schema;
    const detected = detectSchemaFormat(node.schemaFormat as string);
    const detectedForRole = role === "headers" && (detected === "avro" || detected === "protobuf") ? "unsupported" : detected;
    const usable = detectedForRole === "protobuf" ? typeof schema.data.value === "string" : (detectedForRole === "json-schema" || detectedForRole === "avro") && isBag(schema.data.value);
    // A vendor format (`application/vnd.acme.asyncapi+oml`, ...) whose value is an ordinary JSON Schema object: read it as one, and say so.
    const assumed = !usable && detected === "unsupported" && VENDOR_JSON_CARRIER.test(node.schemaFormat as string) && !OTHER_LANGUAGES.test(node.schemaFormat as string) && looksLikeJsonSchema(schema.data.value);
    assumedJsonSchema = assumed;
    format = usable ? detectedForRole : assumed ? "json-schema" : "unsupported";
    schemaNode = usable || assumed ? node.schema : undefined;
    schemaAt = `${field.data.pointer}/schema`;
  } else {
    // A bare Schema Object is the AsyncAPI schema format (JSON Schema)
    format = isBag(node) ? "json-schema" : "unsupported";
    schemaNode = isBag(node) ? node : undefined;
  }
  const schemaFormat = wrapped ? (node as { schemaFormat: string }).schemaFormat : undefined;
  const written = { ...(schemaFormat === undefined ? {} : { schemaFormat }), ...(assumedJsonSchema ? { assumedJsonSchema: true } : {}) };
  if (schemaNode === undefined) return ok({ format, ...written });

  const inlined = refs.inlineSchema(schemaNode, schemaAt);
  if (!inlined.success) return inlined;
  if ("recursive" in inlined.data) return ok({ format: "unsupported", ...written, recursive: inlined.data.recursive });
  return ok({ format, ...written, raw: inlined.data.value });
}

const PROTOCOL_SPELLINGS: Readonly<Record<string, string>> = { mqtts: "mqtt", "secure-mqtt": "mqtt", amqps: "amqp", websocket: "ws", websockets: "ws" };
const protocolName = (p: unknown): string | undefined => {
  if (typeof p !== "string" || p.trim() === "") return undefined;
  const name = p.trim().toLowerCase();
  return Object.hasOwn(PROTOCOL_SPELLINGS, name) ? PROTOCOL_SPELLINGS[name] : name;
};

/**
 * The protocol of one channel each message is on, by message key (a message on several channels is emitted once per prefix, so any one will
 * do): the channel's own servers, else its bindings, else the document's first server. A message on no channel has none (any prefix is read).
 */
export function messageProtocols(raw: RawAsyncApi3, refs: RefResolver, index: MessageIndex): Map<string, string> {
  const serverProtocol = (ref: unknown, at: string): string | undefined => {
    const t = refs.deref(ref, at);
    return t.success && isBag(t.data.value) ? protocolName(t.data.value.protocol) : undefined;
  };
  const documentProtocol = (): string | undefined => {
    for (const [k, v] of Object.entries(isBag(raw.servers) ? raw.servers : {})) {
      const p = serverProtocol(v, `/servers/${k}`);
      if (p) return p;
    }
    return undefined;
  };
  let fallback: string | undefined | null = null;
  const out = new Map<string, string>();
  for (const [channelKey, messages] of index.channels) {
    const channel = refs.deref(isBag(raw.channels) ? raw.channels[channelKey] : undefined, `/channels/${channelKey}`);
    const node = channel.success && isBag(channel.data.value) ? channel.data.value : {};
    let protocol: string | undefined;
    for (const entry of Array.isArray(node.servers) ? node.servers : []) {
      const seg = refTargetSegments(entry);
      const server = seg && seg.length === 2 && seg[0] === "servers" && isBag(raw.servers) ? raw.servers[seg[1]] : undefined;
      protocol = serverProtocol(server, `/servers/${seg?.[1] ?? ""}`);
      if (protocol) break;
    }
    protocol ??= isBag(node.bindings) ? protocolName(Object.keys(node.bindings)[0]) : undefined;
    if (!protocol) { if (fallback === null) fallback = documentProtocol(); protocol = fallback; }
    if (!protocol) continue;
    for (const m of messages.values()) if (!out.has(m.key)) out.set(m.key, protocol);
  }
  return out;
}

/** The inlined `headers` of each message trait of `message` that has JSON Schema headers (unreadable traits are the mapper's to report). */
function traitHeaderSchemas(refs: RefResolver, message: IndexedMessage): JsonObject[] {
  const traits = message.node.traits;
  if (!Array.isArray(traits)) return [];
  const out: JsonObject[] = [];
  traits.forEach((entry, i) => {
    const trait = refs.deref(entry, `${message.pointer}/traits/${i}`);
    if (!trait.success || !isBag(trait.data.value)) return;
    const headers = describeSchemaField(refs, trait.data.value.headers, `${trait.data.pointer}/headers`, "headers");
    if (headers.success && headers.data?.format === "json-schema" && isBag(headers.data.raw)) out.push(headers.data.raw as JsonObject);
  });
  return out;
}

/**
 * Headers are the message's EFFECTIVE headers (traits flattened onto it, sources written as expressions): read the sources out, and take away
 * what the message's traits contribute. A message whose headers are all the traits' has none of its own (`format: "none"`; `lifted` stays).
 */
function ownHeaders(refs: RefResolver, message: IndexedMessage, description: PayloadDescription, protocol: string | undefined): PayloadDescription {
  if (description.format !== "json-schema" || !isBag(description.raw)) return description;
  const lifted = liftHeaderSources(description.raw as JsonObject, { defaults: true, protocol });
  const traits = traitHeaderSchemas(refs, message).map((t) => liftHeaderSources(t, { defaults: false, protocol }).schema);
  const own = traits.length > 0 ? removeTraitHeaders(lifted.schema, traits, protocol) : lifted.schema;
  return own ? { ...description, raw: own, lifted } : { format: "none", lifted };
}

/** The payload and the headers of one message, in that order; `headers` is absent when the message has none. */
export function describeMessageSchemas(refs: RefResolver, message: IndexedMessage, protocol?: string): Result<{ payload: PayloadDescription; headers: PayloadDescription | null }> {
  const payload = describeSchemaField(refs, message.node.payload, `${message.pointer}/payload`, "payload");
  if (!payload.success) return payload;
  const headers = describeSchemaField(refs, message.node.headers, `${message.pointer}/headers`, "headers");
  if (!headers.success) return headers;
  return ok({ payload: payload.data ?? { format: "none" }, headers: headers.data ? ownHeaders(refs, message, headers.data, protocol) : null });
}

/**
 * Every payload and headers schema of every message (component or inline), local `$ref`s inlined so each schema is self-contained.
 * A message without a payload still gets an entry (format `none`) so the event can pin a placeholder; headers are listed only when
 * the message has them. `messageKey` is the key the message gets in the event document (see `mapAsyncApiToEventDocument`).
 * A schema that refers to itself is listed as `unsupported` (no `raw`). An external or missing reference anywhere in the document, and a loop through a
 * chain of `$ref` wrappers in a payload or headers field, are errors. This reads schemas only: a loop through a trait, a binding, a message or an
 * example is found by the mapper (`mapAsyncApiToEventDocument`), not here.
 */
export function extractPayloads(raw: RawAsyncApi3): Result<ExtractedPayload[]> {
  try {
    const bounds = assertDocumentBounds(raw); // the caller normally parsed the text with `parseAsyncApiSource`; an object handed over directly is checked here
    if (!bounds.success) return bounds;
    const refs = createRefResolver(raw);
    const checked = refs.check({ tolerateCycles: true }); // a recursive SCHEMA is reported per payload below; other loops fail when they are read
    if (!checked.success) return checked;
    const index = indexMessages(raw, refs);
    if (!index.success) return index;
    const out: ExtractedPayload[] = [];
    const protocols = messageProtocols(raw, refs, index.data);
    for (const message of index.data.messages) {
      const described = describeMessageSchemas(refs, message, protocols.get(message.key));
      if (!described.success) return described;
      const roles: Array<["payload" | "headers", PayloadDescription | null]> = [["payload", described.data.payload], ["headers", described.data.headers]];
      for (const [role, description] of roles) {
        if (!description || (role === "headers" && description.format === "none")) continue; // no headers = no entry; no payload still needs a placeholder
        out.push({ messageKey: message.key, role, sourcePointer: `${message.pointer}/${role}`, format: description.format, raw: description.raw, suggestedName: suggestPayloadName(message, role), ...(description.assumedJsonSchema ? { assumedFormat: description.schemaFormat } : {}) });
      }
    }
    return ok(out);
  } catch (e) {
    return err({ code: "IMPORT_FAILED", message: "The AsyncAPI document could not be processed; it is probably too large or too deeply nested.", details: { reason: boundText(e instanceof Error ? e.message : e, 200) } });
  }
}
