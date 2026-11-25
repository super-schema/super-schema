// src/lib/event-specs/effective-headers.ts
// A message's EFFECTIVE headers: every message trait's headers then the message's own, merged, `required` unioned, header value
// sources applied (see docs/superpowers/specs/2026-11-20-header-value-sources-design.md §2 and §3). Pure.
import type { Diagnostic, JsonObject, JsonValue } from "./types";
import { diagnostic } from "./diagnostics";
import { jsonPointer } from "./json-pointer";
import { POINTER, SUPPLIER_NAME, type CloudEventsAttribute, type HeaderSource, type HeaderSources } from "@/lib/events/header-sources";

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

export function effectiveHeaders(input: {
  contributors: HeaderContributor[];
  overrides?: HeaderSources;
  protocol: string;
  cloudEventsDefaults?: CloudEventsDefaults;
  pointer: string;
}): { schema?: JsonObject; sources: HeaderSources; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  if (input.contributors.length === 0) return { sources: {}, diagnostics };

  // 1. Merge schemas: properties by name (later wins), required unioned, other keywords last wins.
  const merged: JsonObject = {};
  const properties: Record<string, JsonValue> = {};
  const owner = new Map<string, string>();
  const required: string[] = [];
  let hadProperties = false;
  for (const c of input.contributors) {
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
    }
  }

  // 2. Effective source per header: message override > last contributor that sets one.
  const effective: HeaderSources = {};
  const set = (name: string, source: HeaderSource, where: string) => {
    if (!Object.prototype.hasOwnProperty.call(properties, name)) {
      diagnostics.push(diagnostic("error", "HEADER_SOURCE_UNKNOWN_HEADER", `${where} sets a source for header "${name}", which the message does not have`, input.pointer));
      return;
    }
    Object.defineProperty(effective, name, { value: source, enumerable: true, writable: true, configurable: true });
  };
  for (const c of input.contributors) for (const [n, s] of Object.entries(c.sources ?? {})) set(n, s, `"${c.name}"`);
  for (const [n, s] of Object.entries(input.overrides ?? {})) set(n, s, "The message");

  // 3. Rename CloudEvents headers to the protocol prefix, then apply sources.
  const prefix = cloudEventsPrefix(input.protocol);
  const rename = (name: string): string => {
    if (!isCloudEvents(effective[name])) return name;
    if (KNOWN_PREFIXES.some((p) => name.startsWith(p))) {
      diagnostics.push(diagnostic("error", "CLOUDEVENTS_PREFIXED_NAME",
        `Header "${name}" has a CloudEvents source but is written with a protocol prefix; author CloudEvents names unprefixed (such as "id")`, input.pointer));
      return name;
    }
    return `${prefix}${name}`;
  };
  const outProps: JsonObject = {};
  const sources: HeaderSources = {};
  const names = new Map<string, string>();
  for (const [name, def] of Object.entries(properties)) {
    const emitted = rename(name);
    names.set(name, emitted);
    const source = Object.prototype.hasOwnProperty.call(effective, name) ? effective[name] : undefined;
    const value = source && isObject(def) ? applySourceToProperty(def, source, input.cloudEventsDefaults) : def;
    Object.defineProperty(outProps, emitted, { value, enumerable: true, writable: true, configurable: true });
    if (source) Object.defineProperty(sources, emitted, { value: source, enumerable: true, writable: true, configurable: true });
  }

  const schema: JsonObject = { ...merged };
  if (hadProperties) schema.properties = outProps;
  if (required.length > 0) schema.required = required.map((r) => names.get(r) ?? r);
  return { schema, sources, diagnostics };
}
