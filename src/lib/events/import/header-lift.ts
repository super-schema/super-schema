// src/lib/events/import/header-lift.ts
// Reads header value sources back out of an AsyncAPI headers schema, the inverse of `effectiveHeaders` (src/lib/event-specs/effective-headers.ts).
// The assembler emits a message's EFFECTIVE headers: trait headers flattened onto it, CloudEvents names prefixed per protocol, sources as
// `x-runtime-expression` / `default` / `const`. Here the expressions become `HeaderSources`, CloudEvents names lose their prefix, and what the
// message's traits contribute is taken away again, so only the message's own headers remain. Pure — client-safe.
import { cloudEventsPrefix, CONTENT_TYPE_HEADERS, KNOWN_PREFIXES, sourceFromExpression } from "@/lib/event-specs/effective-headers";
import { setOwn } from "@/lib/event-specs/own-property";
import type { JsonObject, JsonValue } from "@/lib/event-specs/types";
import { CLOUDEVENTS_ATTRIBUTES, type CloudEventsAttribute, type HeaderSource, type HeaderSources } from "@/lib/events/header-sources";

const EXPRESSION_KEY = "x-runtime-expression";
/** The attributes whose `default` the assembler derives from the event (cloudevents.ts), so a `default` on them reads back as derived. */
const DERIVED_ATTRIBUTES: ReadonlySet<string> = new Set<CloudEventsAttribute>(["type", "source", "datacontenttype", "dataschema"]);

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const omitKey = (o: JsonObject, key: string): JsonObject => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

const isAttribute = (name: string): boolean => (CLOUDEVENTS_ATTRIBUTES as readonly string[]).includes(name);

/**
 * `ce_id` → `id`; undefined when the name is no CloudEvents name. With a known `protocol` its prefix is the one (none: a bare attribute name
 * such as `type` counts); without one, any prefix the assembler writes.
 */
function unprefixed(name: string, protocol: string | undefined): string | undefined {
  if (protocol !== undefined) {
    const prefix = cloudEventsPrefix(protocol);
    if (prefix === "") return isAttribute(name) ? name : undefined;
    return name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : undefined;
  }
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
export function liftHeaderSources(schema: JsonObject, options: { defaults: boolean; protocol?: string }): LiftedHeaders {
  const props = schema.properties;
  if (!isObject(props)) return { schema, sources: {}, fromDefault: {} };
  // A CloudEvents envelope (its `specversion`, or a header an expression makes a CloudEvents attribute): the assembler writes every attribute
  // of it under the protocol's name, a header with no source (`ce_subject`) and `datacontenttype` (`content-type`) included. Its prefix is
  // the one those headers carry; the other attribute-named headers with that prefix are read back to the attribute too.
  const envelopePrefix = ((): string | undefined => {
    for (const [name, def] of Object.entries(props)) {
      const base = unprefixed(name, options.protocol);
      const expression = isObject(def) ? def[EXPRESSION_KEY] : undefined;
      const ce = base === "specversion" || (typeof expression === "string" && sourceFromExpression(expression)?.kind === "cloudevents");
      if (ce && base !== undefined) return name.slice(0, name.length - base.length);
    }
    return undefined;
  })();
  /** The attribute an envelope header stands for: by its prefix, or `datacontenttype` for the protocol's content-type header. */
  const envelopeAttribute = (name: string): string | undefined => {
    if (envelopePrefix === undefined) return undefined;
    if (CONTENT_TYPE_HEADERS.includes(name)) return "datacontenttype";
    const base = name.startsWith(envelopePrefix) ? name.slice(envelopePrefix.length) : undefined;
    return base !== undefined && isAttribute(base) ? base : undefined;
  };
  const outProps: JsonObject = {};
  const sources: HeaderSources = {};
  const fromDefault: Record<string, JsonValue> = {};
  const renamed = new Map<string, string>();
  for (const [name, def] of Object.entries(props)) {
    let source: HeaderSource | undefined;
    let cleaned: JsonObject | undefined;
    let usedDefault = false;
    const attribute = envelopeAttribute(name);
    const base = attribute ?? unprefixed(name, options.protocol);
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
    if ((source?.kind === "cloudevents" || attribute !== undefined) && base !== undefined) {
      if (base !== name && own(props, base)) {
        if (source?.kind === "cloudevents") { source = undefined; cleaned = undefined; usedDefault = false; }
      } else target = base;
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
/** A header definition as compared with a trait's: a STRING `default` is a source here (see `liftHeaderSources`), so it does not count; any other stays. */
const comparable = (def: JsonValue | undefined): string => JSON.stringify(isObject(def) && typeof def.default === "string" ? omitKey(def, "default") : def, (_, v) => (isObject(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) : v));

/**
 * `schema` (a message's lifted headers) without every property and `required` entry its `traits` contribute (keywords they share stay while
 * the message has headers of its own). A property matches a trait's by name, a CloudEvents name also with its prefix (`ce_subject` for `subject`), and only when defined the same way; a `required` entry goes only when a trait
 * requires it too. Undefined when nothing of the message's own is left.
 */
export function removeTraitHeaders(schema: JsonObject, traits: readonly JsonObject[], protocol?: string): JsonObject | undefined {
  /** Trait header name → its definition (the last trait wins, as in the merge); `required` names. */
  const traitProps = new Map<string, JsonValue>();
  const traitRequired = new Set<string>();
  for (const t of traits) {
    if (isObject(t.properties)) for (const [n, d] of Object.entries(t.properties)) traitProps.set(n, d);
    if (Array.isArray(t.required)) for (const r of t.required) if (typeof r === "string") traitRequired.add(r);
  }
  /** The trait header a message header name stands for: the same name, or a CloudEvents name with its prefix. */
  const traitName = (name: string): string | undefined => {
    if (traitProps.has(name)) return name;
    const base = unprefixed(name, protocol) ?? unprefixed(name, undefined);
    return base !== undefined && isAttribute(base) && traitProps.has(base) ? base : undefined;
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
    // a header the trait defines the same way is the trait's; one the message defines differently is the message's own (its definition wins)
    for (const [n, d] of Object.entries(schema.properties)) {
      const t = traitName(n);
      if (t === undefined || comparable(d) !== comparable(traitProps.get(t))) setOwn(kept, n, d);
    }
    if (Object.keys(kept).length > 0) out.properties = kept;
  }
  if (Array.isArray(schema.required)) {
    const required = schema.required.filter((r) => {
      if (typeof r !== "string") return true;
      const t = traitName(r);
      return t === undefined || !traitRequired.has(t);
    });
    if (required.length > 0) out.required = required;
  }
  // the keywords alone (`type: object`) are the traits' too when they all match theirs
  return out.properties !== undefined || out.required !== undefined || ownKeyword ? out : undefined;
}
