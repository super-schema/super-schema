// src/lib/events/header-sources.ts
// Where each message header's value comes from. Pure and client-safe: used by the document parser and the assembler.
// Every kind except `caller` is a default; a caller-supplied value wins. Absent = `caller`, so `caller` entries are never stored.
import type { JsonObject } from "@/lib/event-specs/types";
import type { DocumentProblem } from "./document/types";

export const CLOUDEVENTS_ATTRIBUTES = [
  "id", "source", "specversion", "type", "time", "datacontenttype", "dataschema", "subject", "partitionkey",
] as const;
export type CloudEventsAttribute = (typeof CLOUDEVENTS_ATTRIBUTES)[number];

export type HeaderSource =
  | { kind: "caller" }
  | { kind: "cloudevents"; attribute: CloudEventsAttribute }
  | { kind: "payload"; pointer: string }
  | { kind: "supplier"; name: string }
  | { kind: "constant"; value: string };
/** Header name → source. */
export type HeaderSources = Record<string, HeaderSource>;

/** The trait `spec` key that carries a trait's header sources. */
export const HEADER_SOURCES_KEY = "x-header-sources";

export const SUPPLIER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** RFC 6901: "" is the whole document, otherwise `/`-led tokens with `~` only as `~0` / `~1`. A source needs a field, so "" is out. */
export const POINTER = /^(\/([^/~]|~[01])*)+$/;
const escapeToken = (t: string) => t.replace(/~/g, "~0").replace(/\//g, "~1");
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads one source; `string` is the problem message when it is invalid. `header`: the key it is stored under (a CloudEvents source must carry that attribute). */
function readOne(v: unknown, header: string): HeaderSource | string {
  if (!isObject(v)) return "a header source must be an object";
  switch (v.kind) {
    case "caller": return { kind: "caller" };
    case "cloudevents": {
      const a = CLOUDEVENTS_ATTRIBUTES.find((x) => x === v.attribute);
      if (!a) return `attribute must be one of ${CLOUDEVENTS_ATTRIBUTES.join(", ")}`;
      return a === header ? { kind: "cloudevents", attribute: a } : `a CloudEvents source's attribute must equal the header name ("${header}"), not "${a}"`;
    }
    case "payload":
      return typeof v.pointer === "string" && POINTER.test(v.pointer) ? { kind: "payload", pointer: v.pointer } : "pointer must be a JSON Pointer to a payload field, such as /tenantId";
    case "supplier":
      return typeof v.name === "string" && SUPPLIER_NAME.test(v.name) ? { kind: "supplier", name: v.name } : "name must be an identifier (letters, digits, underscore; not starting with a digit)";
    case "constant":
      return typeof v.value === "string" ? { kind: "constant", value: v.value } : "value must be a string";
    default:
      return "kind must be one of caller, cloudevents, payload, supplier, constant";
  }
}

/**
 * Validates a header-name → source map found at `pointer`. Never throws; invalid entries are reported and dropped. `caller` entries are
 * dropped (absent = caller), except with `keepCaller`, which a MESSAGE's overrides use: there `{kind:"caller"}` clears a source a trait sets.
 */
export function readHeaderSources(value: unknown, pointer: string, options: { keepCaller?: boolean } = {}): { sources: HeaderSources; problems: DocumentProblem[] } {
  const sources: HeaderSources = {};
  const problems: DocumentProblem[] = [];
  if (!isObject(value)) {
    problems.push({ pointer, message: "header sources must be an object of header name to source" });
    return { sources, problems };
  }
  for (const [name, raw] of Object.entries(value)) {
    const read = readOne(raw, name);
    if (typeof read === "string") problems.push({ pointer: `${pointer}/${escapeToken(name)}`, message: read });
    else if (read.kind !== "caller" || options.keepCaller) Object.defineProperty(sources, name, { value: read, enumerable: true, writable: true, configurable: true });
  }
  return { sources, problems };
}

/** Splits a trait spec into the spec as emitted (without `x-header-sources`) and its header sources. */
export function splitHeaderSources(spec: JsonObject, pointer: string): { spec: JsonObject; sources: HeaderSources; problems: DocumentProblem[] } {
  if (!Object.prototype.hasOwnProperty.call(spec, HEADER_SOURCES_KEY)) return { spec, sources: {}, problems: [] };
  const { [HEADER_SOURCES_KEY]: raw, ...rest } = spec;
  const { sources, problems } = readHeaderSources(raw, `${pointer}/${escapeToken(HEADER_SOURCES_KEY)}`);
  return { spec: rest, sources, problems };
}

/** Stable text for bump reasons and the UI, e.g. `payload /tenantId`. */
export function describeHeaderSource(source: HeaderSource): string {
  switch (source.kind) {
    case "caller": return "caller";
    case "cloudevents": return `cloudevents ${source.attribute}`;
    case "payload": return `payload ${source.pointer}`;
    case "supplier": return `supplier ${source.name}`;
    case "constant": return `constant ${JSON.stringify(source.value)}`;
  }
}

/** Whether a stored `ResolvedEventSpec` has any header source: a message override or a trait's source. Tolerates any shape. */
export function resolvedSpecHasHeaderSources(spec: unknown): boolean {
  if (!isObject(spec)) return false;
  const any = (items: unknown) => Array.isArray(items) && items.some((i) => isObject(i) && isObject(i.headerSources) && Object.keys(i.headerSources).length > 0);
  return any(spec.messages) || any(spec.traits);
}
