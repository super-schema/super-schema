// src/lib/events/import/header-lift.ts
// Reads header value sources back out of an AsyncAPI headers schema, the inverse of `effectiveHeaders` (src/lib/event-specs/effective-headers.ts).
// The assembler emits a message's EFFECTIVE headers: trait headers flattened onto it, CloudEvents names prefixed per protocol, sources as
// `x-runtime-expression` / `default` / `const`. Here the expressions become `HeaderSources`, CloudEvents names lose their prefix, and what the
// message's traits contribute is taken away again, so only the message's own headers remain. Pure — client-safe.
import { KNOWN_PREFIXES, sourceFromExpression } from "@/lib/event-specs/effective-headers";
import { setOwn } from "@/lib/event-specs/own-property";
import type { JsonObject, JsonValue } from "@/lib/event-specs/types";
import { CLOUDEVENTS_ATTRIBUTES, type CloudEventsAttribute, type HeaderSource, type HeaderSources } from "@/lib/events/header-sources";

const EXPRESSION_KEY = "x-runtime-expression";
/** The attributes whose `default` the assembler derives from the event (cloudevents.ts), so a `default` on them reads back as derived. */
const DERIVED_ATTRIBUTES: ReadonlySet<string> = new Set<CloudEventsAttribute>(["type", "source", "datacontenttype", "dataschema"]);

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const omitKey = (o: JsonObject, key: string): JsonObject => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** `ce_id` → `id`; undefined when the name carries no CloudEvents prefix. */
function unprefixed(name: string): string | undefined {
  const prefix = KNOWN_PREFIXES.find((p) => name.startsWith(p) && name.length > p.length);
  return prefix === undefined ? undefined : name.slice(prefix.length);
}

export interface LiftedHeaders {
  /** The schema without the expressions and the defaults that became sources; CloudEvents headers carry their unprefixed names. */
  schema: JsonObject;
  /** By the (unprefixed) name the header has in `schema`. */
  sources: HeaderSources;
  /** The `default` of every header whose source was read from it (a plain schema default is indistinguishable from a constant). */
  fromDefault: Record<string, JsonValue>;
}

/**
 * `defaults: true` also reads `default` / `const` (a message's effective headers); `false` reads expressions only (a trait component carries
 * nothing else as a source, and a `default` there is the schema's own).
 */
export function liftHeaderSources(schema: JsonObject, options: { defaults: boolean }): LiftedHeaders {
  const props = schema.properties;
  if (!isObject(props)) return { schema, sources: {}, fromDefault: {} };
  const outProps: JsonObject = {};
  const sources: HeaderSources = {};
  const fromDefault: Record<string, JsonValue> = {};
  const renamed = new Map<string, string>();
  for (const [name, def] of Object.entries(props)) {
    let source: HeaderSource | undefined;
    let cleaned: JsonObject | undefined;
    let usedDefault = false;
    const base = unprefixed(name);
    if (isObject(def)) {
      const expression = def[EXPRESSION_KEY];
      if (typeof expression === "string") {
        source = sourceFromExpression(expression);
        if (source) { cleaned = omitKey(def, EXPRESSION_KEY); }
      } else if (options.defaults) {
        if (base === "specversion" && def.const === "1.0") {
          source = { kind: "cloudevents", attribute: "specversion" };
          cleaned = def;
        } else if (typeof def.default === "string") {
          source = base !== undefined && DERIVED_ATTRIBUTES.has(base)
            ? { kind: "cloudevents", attribute: base as CloudEventsAttribute }
            : { kind: "constant", value: def.default };
          cleaned = omitKey(def, "default");
          usedDefault = true;
        }
      }
    }
    // a CloudEvents header is authored unprefixed; when that name is taken the header stays as it is
    let target = name;
    if (source?.kind === "cloudevents" && base !== undefined) {
      if (own(props, base)) { source = undefined; cleaned = undefined; usedDefault = false; } else target = base;
    }
    setOwn(outProps, target, cleaned ?? def);
    renamed.set(name, target);
    if (source) {
      setOwn(sources, target, source);
      if (usedDefault && isObject(def)) setOwn(fromDefault, target, def.default as JsonValue);
    }
  }
  const out: JsonObject = { ...schema, properties: outProps };
  if (Array.isArray(schema.required)) out.required = schema.required.map((r) => (typeof r === "string" ? renamed.get(r) ?? r : r));
  return { schema: out, sources, fromDefault };
}

const sameValue = (a: JsonValue | undefined, b: JsonValue | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * `schema` (a message's lifted headers) without every property and `required` entry its `traits` contribute (keywords they share stay while
 * the message has headers of its own). A property matches a trait's by name, a CloudEvents name also with its prefix (`ce_subject` for `subject`). Undefined when nothing of the message's own is left.
 */
export function removeTraitHeaders(schema: JsonObject, traits: readonly JsonObject[]): JsonObject | undefined {
  const traitNames = new Set<string>();
  for (const t of traits) if (isObject(t.properties)) for (const n of Object.keys(t.properties)) traitNames.add(n);
  const contributed = (name: string): boolean => {
    if (traitNames.has(name)) return true;
    const base = unprefixed(name);
    return base !== undefined && (CLOUDEVENTS_ATTRIBUTES as readonly string[]).includes(base) && traitNames.has(base);
  };
  const out: JsonObject = {};
  let ownKeyword = false;
  for (const [k, v] of Object.entries(schema)) {
    if (k === "properties" || k === "required") continue;
    setOwn(out, k, v);
    if (!traits.some((t) => own(t, k) && sameValue(t[k], v))) ownKeyword = true;
  }
  if (isObject(schema.properties)) {
    const kept: JsonObject = {};
    for (const [n, d] of Object.entries(schema.properties)) if (!contributed(n)) setOwn(kept, n, d);
    if (Object.keys(kept).length > 0) out.properties = kept;
  }
  if (Array.isArray(schema.required)) {
    const required = schema.required.filter((r) => typeof r !== "string" || !contributed(r));
    if (required.length > 0) out.required = required;
  }
  // the keywords alone (`type: object`) are the traits' too when they all match theirs
  return out.properties !== undefined || out.required !== undefined || ownKeyword ? out : undefined;
}
