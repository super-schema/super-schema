// src/features/events/builder/header-source-rows.ts
// Pure helpers behind the header-source authoring UI: the payload fields a header can be read from, and edits of a source map.
// The rows of a message's "Headers" card come from `effectiveHeaders` (one precedence, shared with the assembler).
import type { JsonObject } from "@/lib/event-specs/types";
import { effectiveHeaders, type HeaderContributor } from "@/lib/event-specs/effective-headers";
import { isLibraryTrait, type DocMessage, type EventDocument } from "@/lib/events/document/types";
import { HEADER_SOURCES_KEY, readHeaderSources, type HeaderSource, type HeaderSources } from "@/lib/events/header-sources";
import type { LibraryTraitOption } from "./EventBuilder";
import { optionOf, traitLabel } from "./traits";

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

/** `sources` with `header` set to `source`, or without it when `source` is absent. Never mutates. */
export function withHeaderSource(sources: HeaderSources, header: string, source: HeaderSource | undefined): HeaderSources {
  const next: HeaderSources = {};
  for (const [k, v] of Object.entries(sources)) if (k !== header) Object.defineProperty(next, k, { value: v, enumerable: true, writable: true, configurable: true });
  if (source) Object.defineProperty(next, header, { value: source, enumerable: true, writable: true, configurable: true });
  return next;
}

/** The header names a headers schema defines. */
export const headerNames = (headers: unknown): string[] => (isObject(headers) && isObject(headers.properties) ? Object.keys(headers.properties) : []);

/** `sources` without the headers that are not in `names` (a removed or renamed header leaves no orphan source). */
export function pruneSources(sources: HeaderSources, names: readonly string[]): HeaderSources {
  const out: HeaderSources = {};
  for (const [k, v] of Object.entries(sources)) if (names.includes(k)) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  return out;
}

/**
 * A trait `spec` with a new `headers` schema (removed when undefined) and its `x-header-sources` pruned to the headers that are left.
 * `pinned`: the trait's headers also come from an entity whose names are not known here, so nothing is pruned.
 */
export function withHeaders(spec: JsonObject, headers: JsonObject | undefined, pinned = false): JsonObject {
  const out: JsonObject = { ...spec };
  if (headers === undefined) delete out.headers; else out.headers = headers;
  const raw = out[HEADER_SOURCES_KEY];
  if (isObject(raw) && !pinned) {
    const kept = pruneSources(raw as unknown as HeaderSources, headerNames(headers));
    if (Object.keys(kept).length === 0) delete out[HEADER_SOURCES_KEY]; else out[HEADER_SOURCES_KEY] = kept as unknown as JsonObject;
  }
  return out;
}

/** The header schemas the message's traits contribute, in `traitKeys` order, then its own pinned headers (when loaded). */
export function messageContributors(
  doc: EventDocument, message: DocMessage, library: LibraryTraitOption[], ownHeaders: JsonObject | null,
): HeaderContributor[] {
  const out: HeaderContributor[] = [];
  for (const key of message.traitKeys) {
    const trait = doc.traits.find((t) => t.key === key);
    if (!trait || trait.kind !== "MESSAGE") continue;
    const spec = isLibraryTrait(trait) ? optionOf(trait, library)?.spec : trait.spec;
    if (!spec) continue;
    const schema = isObject(spec.headers) ? spec.headers : null;
    const sources = readHeaderSources(spec[HEADER_SOURCES_KEY] ?? {}, "").sources;
    if (schema || Object.keys(sources).length > 0) out.push({ name: traitLabel(trait, library), schema: schema ?? {}, sources });
  }
  if (ownHeaders) out.push({ name: "message", schema: ownHeaders });
  return out;
}

/**
 * Whether every message trait of the message resolves to its COMPLETE headers: a library miss (not offered, not loaded) and a trait that
 * pins a headers entity (`DocTrait.headers`, or a library trait's `headersPinned`; the pin wins over the inline `headers` and its schema
 * is not loaded here) both leave header names unknown, so nothing may be pruned or called an orphan.
 */
export function traitsResolve(doc: EventDocument, message: DocMessage, library: LibraryTraitOption[]): boolean {
  return message.traitKeys.every((key) => {
    const trait = doc.traits.find((t) => t.key === key);
    if (!trait) return false;
    if (trait.kind !== "MESSAGE") return true;
    if (!isLibraryTrait(trait)) return !trait.headers;
    const option = optionOf(trait, library);
    return option?.spec !== undefined && !option.headersPinned;
  });
}

/** Whether a message trait pins a headers entity: some of its headers are not known here, so an override of an unlisted header may be valid. */
export function traitsPinHeaders(doc: EventDocument, message: DocMessage, library: LibraryTraitOption[]): boolean {
  return message.traitKeys.some((key) => {
    const trait = doc.traits.find((t) => t.key === key);
    if (!trait || trait.kind !== "MESSAGE") return false;
    return isLibraryTrait(trait) ? optionOf(trait, library)?.headersPinned === true : !!trait.headers;
  });
}

/** Overrides of headers the message does not have (its effective headers are `rows`' headers). */
export const orphanOverrides = (overrides: HeaderSources | undefined, headers: readonly string[]): string[] =>
  Object.keys(overrides ?? {}).filter((name) => !headers.includes(name));

/**
 * `message` without the header overrides of headers it no longer has. The same message when there is nothing to prune, or when pruning
 * would be a guess: a trait that does not resolve, or a pinned headers entity whose schema (`ownHeaders`) is not known.
 */
export function pruneMessageOverrides(doc: EventDocument, message: DocMessage, library: LibraryTraitOption[], ownHeaders: JsonObject | null = null): DocMessage {
  if (!message.headerSources || Object.keys(message.headerSources).length === 0) return message;
  if (!traitsResolve(doc, message, library) || (message.headers && !ownHeaders)) return message;
  const names = effectiveHeaders({ contributors: messageContributors(doc, message, library, ownHeaders), protocol: "", pointer: "" }).rows.map((r) => r.header);
  if (orphanOverrides(message.headerSources, names).length === 0) return message;
  const kept = pruneSources(message.headerSources, names);
  const { headerSources: _drop, ...rest } = message;
  void _drop;
  return Object.keys(kept).length === 0 ? rest : { ...rest, headerSources: kept };
}
