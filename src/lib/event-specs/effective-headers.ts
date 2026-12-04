// src/lib/event-specs/effective-headers.ts
// A message's EFFECTIVE headers: every message trait's headers then the message's own, merged, `required` unioned, header value
// sources applied (see docs/superpowers/specs/2026-11-20-header-value-sources-design.md §2 and §3). Pure.
import type { Diagnostic, JsonObject, JsonValue } from "./types";
import { diagnostic } from "./diagnostics";
import { jsonPointer } from "./json-pointer";
import { CLOUDEVENTS_ATTRIBUTES, POINTER, SUPPLIER_NAME, type CloudEventsAttribute, type HeaderSource, type HeaderSources } from "@/lib/events/header-sources";

type CloudEventsDefaults = Partial<Record<CloudEventsAttribute, string>>;

export interface HeaderContributor {
  /** Trait name, or `"message"`. */
  name: string;
  schema: JsonObject;
  sources?: HeaderSources;
}

/** CloudEvents header-name prefix on the wire, by channel protocol. */
export function cloudEventsPrefix(protocol: string): string {
  switch (protocol) {
    case "http": case "https": case "ws": case "wss": return "ce-";
    case "amqp": case "amqp1": return "cloudEvents_";
    case "mqtt": case "mqtt5": return "";
    default: return "ce_";
  }
}
export const KNOWN_PREFIXES = ["ce_", "ce-", "cloudEvents_"];

/**
 * The header a CloudEvents attribute travels in, in binary content mode, on `protocol`: the binding's prefix and the attribute name, except
 * `datacontenttype`, which the Kafka and HTTP bindings map to the protocol's own content-type header. Pulsar has no CloudEvents binding and
 * follows Kafka's. AMQP and MQTT map `datacontenttype` to a message property rather than a header, so there it keeps the prefixed name.
 */
export function cloudEventsHeaderName(attribute: string, protocol: string): string {
  if (attribute === "datacontenttype") {
    switch (protocol) {
      case "kafka": case "pulsar": return "content-type";
      case "http": case "https": case "ws": case "wss": return "Content-Type";
    }
  }
  return `${cloudEventsPrefix(protocol)}${attribute}`;
}
/** Protocols with the same dialect name every CloudEvents header the same way, so one document's headers fit them all. */
export function cloudEventsDialect(protocol: string): string {
  return `${cloudEventsPrefix(protocol)}|${cloudEventsHeaderName("datacontenttype", protocol)}`;
}
/** The header names that stand for a CloudEvents attribute, with or without a prefix: the importer reads them back to the attribute. */
export const CONTENT_TYPE_HEADERS = ["content-type", "Content-Type"];
const isAttributeName = (name: string): boolean => (CLOUDEVENTS_ATTRIBUTES as readonly string[]).includes(name);

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
/** Structural equality: object key order does not matter, array order does. */
export function sameJson(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameJson(a[k], b[k]));
}
const isCloudEvents = (s: HeaderSource | undefined): s is Extract<HeaderSource, { kind: "cloudevents" }> => s?.kind === "cloudevents";

/** The emission table (design §3): what a source adds to one header property. A caller-supplied value always wins at send time. */
/**
 * The inverse of `applySourceToProperty` for `x-runtime-expression`: the source an emitted expression stands for, or undefined for
 * any shape the emitter never produces. `$cloudEventsIdSupplier` and `$cloudEventsTimeSupplier` are reserved and always mean CloudEvents.
 */
export function sourceFromExpression(expr: string): HeaderSource | undefined {
  const payload = /^\$message\.payload#(\/.*)$/.exec(expr);
  if (payload) return POINTER.test(payload[1]) ? { kind: "payload", pointer: payload[1] } : undefined;
  if (expr === "$cloudEventsIdSupplier") return { kind: "cloudevents", attribute: "id" };
  if (expr === "$cloudEventsTimeSupplier") return { kind: "cloudevents", attribute: "time" };
  const name = expr.startsWith("$") ? expr.slice(1) : undefined;
  return name !== undefined && SUPPLIER_NAME.test(name) ? { kind: "supplier", name } : undefined;
}

export function applySourceToProperty(property: JsonObject, source: HeaderSource, ceDefaults?: CloudEventsDefaults): JsonObject {
  const out: JsonObject = { ...property };
  switch (source.kind) {
    case "caller": break;
    case "payload": out["x-runtime-expression"] = `$message.payload#${source.pointer}`; break;
    case "supplier": out["x-runtime-expression"] = `$${source.name}`; break;
    case "constant": out.default = source.value; break;
    case "cloudevents":
      switch (source.attribute) {
        case "id": out["x-runtime-expression"] = "$cloudEventsIdSupplier"; break;
        case "time": out["x-runtime-expression"] = "$cloudEventsTimeSupplier"; break;
        case "specversion": out.const = "1.0"; break;
        case "type": case "source": case "datacontenttype": case "dataschema": {
          const value = ceDefaults?.[source.attribute];
          if (value !== undefined) out.default = value;
          break;
        }
        // subject: only the producer knows it. partitionkey: ZenWave has no `$message.key` (Phase 0 spike). Both stay caller-supplied.
        default: break;
      }
  }
  return out;
}

/** One effective header, for the authoring UI (the assembler reads `schema` and `sources`). */
export interface EffectiveHeaderRow {
  /** The name it is authored under: the key of every `headerSources` map. */
  header: string;
  /** The name on the wire (a CloudEvents header carries the protocol prefix). */
  emitted: string;
  /** Type keyword of the header's schema, "any" without one. */
  type: string;
  required: boolean;
  /** The contributor that defines the header (the last one that does). */
  definedBy: string;
  /** The source in effect; absent = set by the caller. */
  source?: HeaderSource;
  /** Who decides it: the message (an override, `{kind:"caller"}` included), the trait whose source wins, or the caller (nothing sets one). */
  sourceOrigin: string;
  /** What the traits alone would give the header (ignoring the message's override). */
  inherited?: HeaderSource;
}

export function effectiveHeaders(input: {
  contributors: HeaderContributor[];
  overrides?: HeaderSources;
  protocol: string;
  cloudEventsDefaults?: CloudEventsDefaults;
  pointer: string;
}): { schema?: JsonObject; sources: HeaderSources; rows: EffectiveHeaderRow[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (input.contributors.length === 0) return { sources: {}, rows: [], diagnostics };

  // 1. Merge schemas: properties by name (later wins), required unioned, other keywords last wins.
  const merged: JsonObject = {};
  const properties: Record<string, JsonValue> = {};
  const owner = new Map<string, string>();
  const required: string[] = [];
  let hadProperties = false;
  // A contributor with any CloudEvents source is a CloudEvents envelope: each of its headers named after an attribute is that attribute,
  // a header with no source (`subject`) included, so it carries the protocol's name.
  const ceDefined = new Set<string>();
  for (const c of input.contributors) {
    const envelope = Object.values(c.sources ?? {}).some(isCloudEvents);
    for (const [k, v] of Object.entries(c.schema)) if (k !== "properties" && k !== "required") merged[k] = v;
    if (Array.isArray(c.schema.required)) for (const r of c.schema.required) if (typeof r === "string" && !required.includes(r)) required.push(r);
    if (isObject(c.schema.properties)) hadProperties = true;
    const props = isObject(c.schema.properties) ? c.schema.properties : {};
    for (const [name, def] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(properties, name) && !sameJson(properties[name], def)) {
        diagnostics.push(diagnostic("warning", "HEADER_REDEFINED",
          `Header "${name}" is defined differently by "${owner.get(name)}" and "${c.name}"; "${c.name}" is used`,
          `${input.pointer}${jsonPointer("properties", name)}`));
      }
      Object.defineProperty(properties, name, { value: structuredClone(def), enumerable: true, writable: true, configurable: true });
      owner.set(name, c.name);
      if (envelope && isAttributeName(name)) ceDefined.add(name);
    }
  }

  // 2. Effective source per header: message override > last contributor that sets one.
  const effective: HeaderSources = {};
  const origin = new Map<string, string>();
  const inherited = new Map<string, HeaderSource>();
  const set = (name: string, source: HeaderSource, where: string, from: string): boolean => {
    if (!Object.prototype.hasOwnProperty.call(properties, name)) {
      diagnostics.push(diagnostic("error", "HEADER_SOURCE_UNKNOWN_HEADER", `${where} sets a source for header "${name}", which the message does not have`, input.pointer));
      return false;
    }
    // A CloudEvents source's attribute IS the header's name (before any protocol prefix): the value and the name cannot disagree.
    const knownPrefix = KNOWN_PREFIXES.find((p) => name.startsWith(p)) ?? "";
    if (source.kind === "cloudevents" && source.attribute !== name.slice(knownPrefix.length)) {
      diagnostics.push(diagnostic("error", "HEADER_SOURCE_ATTRIBUTE_MISMATCH",
        `${where} gives header "${name}" the CloudEvents attribute "${source.attribute}"; a CloudEvents source's attribute must equal the header name`, input.pointer));
      return false;
    }
    origin.set(name, from);
    // The message's `caller` clears whatever its traits set: the header is left to the caller.
    if (source.kind === "caller") { delete effective[name]; return true; }
    Object.defineProperty(effective, name, { value: source, enumerable: true, writable: true, configurable: true });
    return true;
  };
  for (const c of input.contributors) {
    for (const [n, s] of Object.entries(c.sources ?? {})) {
      if (set(n, s, `"${c.name}"`, c.name) && s.kind !== "caller") inherited.set(n, s);
    }
  }
  for (const [n, s] of Object.entries(input.overrides ?? {})) set(n, s, "The message", "message");

  // 3. Rename CloudEvents headers to the protocol's names, then apply sources. A header stays a CloudEvents header when the message leaves
  // it to the caller: the name on the wire does not depend on who sets the value.
  const isCloudEventsHeader = (name: string): boolean =>
    isCloudEvents(effective[name]) || isCloudEvents(inherited.get(name)) || ceDefined.has(name);
  const rename = (name: string): string => {
    if (!isCloudEventsHeader(name)) return name;
    if (KNOWN_PREFIXES.some((p) => name.startsWith(p))) {
      diagnostics.push(diagnostic("error", "CLOUDEVENTS_PREFIXED_NAME",
        `Header "${name}" has a CloudEvents source but is written with a protocol prefix; author CloudEvents names unprefixed (such as "id")`, input.pointer));
      return name;
    }
    return cloudEventsHeaderName(name, input.protocol);
  };
  const outProps: JsonObject = {};
  const sources: HeaderSources = {};
  const names = new Map<string, string>();
  const rows: EffectiveHeaderRow[] = [];
  for (const [name, def] of Object.entries(properties)) {
    const emitted = rename(name);
    names.set(name, emitted);
    const source = Object.prototype.hasOwnProperty.call(effective, name) ? effective[name] : undefined;
    const value = source && isObject(def) ? applySourceToProperty(def, source, input.cloudEventsDefaults) : def;
    Object.defineProperty(outProps, emitted, { value, enumerable: true, writable: true, configurable: true });
    if (source) Object.defineProperty(sources, emitted, { value: source, enumerable: true, writable: true, configurable: true });
    const type = isObject(def) ? (typeof def.type === "string" ? def.type : Array.isArray(def.type) ? def.type.join(" | ") : "any") : "any";
    rows.push({
      header: name, emitted, type, required: required.includes(name), definedBy: owner.get(name) ?? "",
      ...(source && { source }), sourceOrigin: origin.get(name) ?? "caller", ...(inherited.has(name) && { inherited: inherited.get(name) }),
    });
  }

  const schema: JsonObject = { ...merged };
  if (hadProperties) schema.properties = outProps;
  if (required.length > 0) schema.required = required.map((r) => names.get(r) ?? r);
  return { schema, sources, rows, diagnostics };
}
