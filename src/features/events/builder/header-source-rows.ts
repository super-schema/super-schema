// src/features/events/builder/header-source-rows.ts
// Pure helpers behind the header-source authoring UI: the payload fields a header can be read from, and the rows of a message's
// "Headers" card (one per effective header: type, required, effective source, where each comes from). Same precedence as the assembler's
// `effectiveHeaders`: message override > last trait (in `traitKeys` order) that sets a source > the caller.
import type { JsonObject } from "@/lib/event-specs/types";
import { cloudEventsPrefix } from "@/lib/event-specs/effective-headers";
import type { HeaderSource, HeaderSources } from "@/lib/events/header-sources";

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const escapeToken = (t: string) => t.replace(/~/g, "~0").replace(/\//g, "~1");
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Follows a local `$ref` (`#/$defs/Address`) once per step; anything else is left as it is. */
function resolve(root: JsonObject, node: unknown, seen = 0): unknown {
  if (!isObject(node) || typeof node.$ref !== "string" || !node.$ref.startsWith("#/") || seen > 8) return node;
  let at: unknown = root;
  for (const raw of node.$ref.slice(2).split("/")) {
    const token = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    at = isObject(at) && has(at, token) ? at[token] : undefined;
  }
  return resolve(root, at, seen + 1);
}

/**
 * The payload fields a header can be read from, as RFC 6901 pointers: top-level fields and the fields of nested objects. A pointer never
 * crosses an array, so an array field is listed but not entered. Tokens are escaped (`a/b` → `/a~1b`).
 */
export function payloadPointers(schema: JsonObject | null | undefined): string[] {
  if (!schema) return [];
  const out: string[] = [];
  const walk = (node: unknown, prefix: string, depth: number) => {
    const s = resolve(schema, node);
    if (!isObject(s) || !isObject(s.properties) || depth > 6) return;
    for (const [name, child] of Object.entries(s.properties)) {
      const pointer = `${prefix}/${escapeToken(name)}`;
      out.push(pointer);
      walk(child, pointer, depth + 1);
    }
  };
  walk(schema, "", 0);
  return out;
}

export interface ContributorInput {
  /** Trait name, or "message". */
  name: string;
  schema: JsonObject;
  sources?: HeaderSources;
}

export interface HeaderRow {
  /** The authored name: the key of every `headerSources` map. */
  header: string;
  /** The name on the wire for `protocol` (a CloudEvents header gets the protocol prefix). */
  emitted: string;
  type: string;
  required: boolean;
  /** Who defines the header (the last contributor that does). */
  definedBy: string;
  /** The source in effect, absent = set by the caller. */
  source?: HeaderSource;
  /** Where it comes from: "message" for an override, else the trait. */
  sourceFrom?: string;
}

const typeOf = (def: unknown): string => {
  if (!isObject(def)) return "any";
  if (typeof def.type === "string") return def.type;
  if (Array.isArray(def.type)) return def.type.join(" | ");
  return "any";
};

/** Rows for a message's effective headers, in the order the headers first appear. */
export function headerRows(input: { contributors: ContributorInput[]; overrides?: HeaderSources; protocol: string }): HeaderRow[] {
  const order: string[] = [];
  const defs = new Map<string, { def: unknown; by: string }>();
  const required = new Set<string>();
  const effective = new Map<string, { source: HeaderSource; from: string }>();
  for (const c of input.contributors) {
    const props = isObject(c.schema.properties) ? c.schema.properties : {};
    for (const [name, def] of Object.entries(props)) {
      if (!defs.has(name)) order.push(name);
      defs.set(name, { def, by: c.name });
    }
    if (Array.isArray(c.schema.required)) for (const r of c.schema.required) if (typeof r === "string") required.add(r);
    for (const [name, source] of Object.entries(c.sources ?? {})) effective.set(name, { source, from: c.name });
  }
  for (const [name, source] of Object.entries(input.overrides ?? {})) effective.set(name, { source, from: "message" });
  const prefix = cloudEventsPrefix(input.protocol);
  return order.flatMap((header) => {
    const d = defs.get(header);
    if (!d) return [];
    const e = effective.get(header);
    return [{
      header,
      emitted: e?.source.kind === "cloudevents" ? `${prefix}${header}` : header,
      type: typeOf(d.def),
      required: required.has(header),
      definedBy: d.by,
      ...(e && { source: e.source, sourceFrom: e.from }),
    }];
  });
}

/** `sources` with `header` set to `source`, or without it when `source` is absent. Never mutates. */
export function withHeaderSource(sources: HeaderSources, header: string, source: HeaderSource | undefined): HeaderSources {
  const next: HeaderSources = {};
  for (const [k, v] of Object.entries(sources)) if (k !== header) Object.defineProperty(next, k, { value: v, enumerable: true, writable: true, configurable: true });
  if (source) Object.defineProperty(next, header, { value: source, enumerable: true, writable: true, configurable: true });
  return next;
}
