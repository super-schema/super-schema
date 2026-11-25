// src/lib/event-specs/payload-pointer.ts
// Resolves a header value source's RFC 6901 payload pointer against a payload schema (JSON Schema or Avro). Pure.
import type { Diagnostic, JsonObject, JsonValue, SchemaArtifact } from "./types";
import type { HeaderSources } from "@/lib/events/header-sources";
import { diagnostic } from "./diagnostics";
import { jsonPointer } from "./json-pointer";
import { parseLocalRef, unescapePointerSegment } from "./json-pointer";

export type PointerResult =
  | { kind: "found"; type?: string; optional: boolean }
  | { kind: "missing" }
  | { kind: "array" };

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: JsonObject, k: string): JsonValue | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const MAX_DEPTH = 64;

/** What one step of the walk yields: the next node, and whether a segment may cross an array. */
type Step = { node: unknown; optional: boolean } | "missing" | "array";

// ── JSON Schema ──

function derefJson(node: unknown, root: JsonObject): unknown {
  let current = node;
  for (let i = 0; i < MAX_DEPTH && isObject(current) && typeof current.$ref === "string"; i++) {
    const segments = parseLocalRef(current.$ref);
    if (!segments) return undefined;
    let target: unknown = root;
    for (const s of segments) target = isObject(target) ? own(target, s) : undefined;
    current = target;
  }
  return current;
}

function jsonType(node: unknown, root: JsonObject): string | undefined {
  const n = derefJson(node, root);
  if (!isObject(n)) return undefined;
  if (typeof n.type === "string") return n.type;
  if (Array.isArray(n.type)) {
    const rest = n.type.filter((t) => t !== "null");
    return rest.length === 1 && typeof rest[0] === "string" ? rest[0] : undefined;
  }
  if (own(n, "items") !== undefined) return "array";
  return isObject(n.properties) ? "object" : undefined;
}

/** What looking `name` up in one schema node found. `open` = the node may have the property without declaring it. */
type Lookup = { hits: Array<{ node: unknown; optional: boolean }>; open: boolean; array: boolean; hasProps: boolean };

/**
 * `name` in a schema node, through `$ref`, `allOf`, `oneOf` and `anyOf`. `visited` (shared across one lookup) stops `$ref` cycles and
 * diamond re-walks. A property is `open` (found, untyped) via `additionalProperties`, `patternProperties`, `if`/`then`/`else`, or a
 * `$ref` that is not local or does not resolve.
 */
function jsonLookup(node: unknown, name: string, root: JsonObject, visited: Set<object>): Lookup {
  const out: Lookup = { hits: [], open: false, array: false, hasProps: false };
  let n = node;
  for (let i = 0; i < MAX_DEPTH && isObject(n) && typeof n.$ref === "string"; i++) {
    if (visited.has(n)) return out;
    visited.add(n);
    const segments = parseLocalRef(n.$ref);
    let target: unknown = root;
    for (const s of segments ?? []) target = isObject(target) ? own(target, s) : undefined;
    if (!segments || !isObject(target)) return { ...out, open: true };
    n = target;
  }
  if (!isObject(n)) return { ...out, open: true };
  if (visited.has(n)) return out;
  visited.add(n);
  if (jsonType(n, root) === "array") return { ...out, array: true };
  if (isObject(n.properties)) {
    out.hasProps = true;
    if (Object.prototype.hasOwnProperty.call(n.properties, name)) {
      out.hits.push({ node: n.properties[name], optional: !(Array.isArray(n.required) && n.required.includes(name)) });
    }
  }
  if (isObject(n.patternProperties) || (n.additionalProperties !== undefined && n.additionalProperties !== false)) out.open = true;
  if (n.if !== undefined || n.then !== undefined || n.else !== undefined) out.open = true;
  const merge = (l: Lookup) => {
    out.hits.push(...l.hits);
    out.open = out.open || l.open;
    out.array = out.array || l.array;
    out.hasProps = out.hasProps || l.hasProps;
  };
  if (Array.isArray(n.allOf)) for (const b of n.allOf) merge(jsonLookup(b, name, root, visited));
  for (const key of ["oneOf", "anyOf"] as const) {
    const branches = n[key];
    if (!Array.isArray(branches)) continue;
    const results = branches.map((b) => jsonLookup(b, name, root, visited));
    const everyRequired = results.length > 0 && results.every((r) => r.hits.some((h) => !h.optional));
    for (const r of results) merge({ ...r, hits: r.hits.map((h) => ({ ...h, optional: h.optional || !everyRequired })) });
  }
  return out;
}

// ── Avro ──

const AVRO_PRIMITIVE: Record<string, string> = {
  string: "string", int: "integer", long: "integer", float: "number", double: "number", boolean: "boolean", bytes: "string", null: "null",
};

function collectNamed(node: unknown, namespace: string | undefined, into: Map<string, unknown>): void {
  if (Array.isArray(node)) { for (const n of node) collectNamed(n, namespace, into); return; }
  if (!isObject(node)) return;
  let ns = namespace;
  if (typeof node.type === "string" && ["record", "enum", "fixed", "error"].includes(node.type) && typeof node.name === "string") {
    const full = node.name.includes(".") ? node.name : typeof node.namespace === "string" ? `${node.namespace}.${node.name}` : namespace ? `${namespace}.${node.name}` : node.name;
    ns = full.includes(".") ? full.slice(0, full.lastIndexOf(".")) : undefined;
    into.set(full, node);
    into.set(node.name, node);
  }
  if (Array.isArray(node.fields)) for (const f of node.fields) if (isObject(f)) collectNamed(f.type, ns, into);
  if (node.type !== undefined && typeof node.type !== "string") collectNamed(node.type, ns, into);
  if (node.items !== undefined) collectNamed(node.items, ns, into);
  if (node.values !== undefined) collectNamed(node.values, ns, into);
}

/** Resolve named references and unwrap `["null", T]`. `ambiguous` = a union with several non-null branches. */
function avroNode(node: unknown, named: Map<string, unknown>): { node: unknown; nullable: boolean; ambiguous: boolean } {
  let current = node;
  let nullable = false;
  for (let i = 0; i < MAX_DEPTH; i++) {
    if (Array.isArray(current)) {
      const rest = current.filter((b) => b !== "null" && !(isObject(b) && b.type === "null"));
      nullable = nullable || rest.length !== current.length;
      if (rest.length !== 1) return { node: undefined, nullable, ambiguous: true };
      current = rest[0];
    } else if (typeof current === "string" && named.has(current)) {
      current = named.get(current);
    } else if (isObject(current) && isObject(current.type) || (isObject(current) && Array.isArray(current.type))) {
      current = (current as JsonObject).type; // {"type": {"type": "record", ...}} / {"type": [...]}
    } else break;
  }
  return { node: current, nullable, ambiguous: false };
}

function avroType(node: unknown): string | undefined {
  if (typeof node === "string") return AVRO_PRIMITIVE[node];
  if (!isObject(node) || typeof node.type !== "string") return undefined;
  switch (node.type) {
    case "record": case "error": case "map": return "object";
    case "array": return "array";
    case "enum": return "string";
    default: return AVRO_PRIMITIVE[node.type];
  }
}

function avroStep(node: unknown, segment: string, named: Map<string, unknown>): Step {
  const { node: n } = avroNode(node, named);
  if (isObject(n) && n.type === "array") return "array";
  if (isObject(n) && n.type === "map") return { node: n.values, optional: true };
  if (isObject(n) && (n.type === "record" || n.type === "error") && Array.isArray(n.fields)) {
    const field = n.fields.find((f) => isObject(f) && f.name === segment);
    return isObject(field) ? { node: field.type, optional: false } : "missing";
  }
  return "missing";
}

// ── Public ──

/**
 * Walk `pointer` (RFC 6901, `~1` = `/`, `~0` = `~`) through the payload schema: JSON Schema `properties` (through local `$ref`s),
 * Avro record `fields` (through named types and `["null", T]` unions). A pointer that crosses an array is `array`. A field
 * reached through a union with several non-null branches is `found` with no type. Protobuf payloads are not walked: always `found`, untyped (known gap).
 */
export function resolvePayloadPointer(artifact: SchemaArtifact, pointer: string): PointerResult {
  if (!pointer.startsWith("/")) return { kind: "missing" };
  if (!isObject(artifact.schema)) return artifact.format === "protobuf" ? { kind: "found", optional: false } : { kind: "missing" };
  const root = artifact.schema;
  const segments = pointer.slice(1).split("/").map(unescapePointerSegment);
  const avro = artifact.format === "avro";
  const named = new Map<string, unknown>();
  if (avro) collectNamed(root, undefined, named);

  if (!avro) return resolveJson(root, segments);
  let node: unknown = root;
  let optional = false;
  for (const segment of segments) {
    if (avroNode(node, named).ambiguous) return { kind: "found", optional };
    const step = avroStep(node, segment, named);
    if (step === "missing" || step === "array") return step === "array" ? { kind: "array" } : { kind: "missing" };
    node = step.node;
    optional = optional || step.optional || avroNode(node, named).nullable;
  }
  {
    const r = avroNode(node, named);
    const type = r.ambiguous ? undefined : avroType(r.node);
    return { kind: "found", ...(type && type !== "null" && { type }), optional };
  }
}

function resolveJson(root: JsonObject, segments: string[]): PointerResult {
  let frontier: Array<{ node: unknown; optional: boolean }> = [{ node: root, optional: false }];
  let open = false;
  for (const segment of segments) {
    const next: typeof frontier = [];
    let hasProps = false;
    for (const f of frontier) {
      const l = jsonLookup(f.node, segment, root, new Set());
      if (l.array) return { kind: "array" };
      hasProps = hasProps || l.hasProps;
      open = open || l.open;
      next.push(...l.hits.map((h) => ({ node: h.node, optional: f.optional || h.optional })));
    }
    if (next.length === 0) {
      // Closed (declares properties, none open) = a typo; anything else may legitimately carry the field.
      return open || !hasProps ? { kind: "found", optional: false } : { kind: "missing" };
    }
    frontier = next;
  }
  const types = new Set(frontier.map((f) => jsonType(f.node, root)));
  const type = !open && types.size === 1 ? [...types][0] : undefined;
  return { kind: "found", ...(type && { type }), optional: frontier.every((f) => f.optional) };
}

/**
 * Check every `payload` source among a message variant's effective `sources` (keyed by emitted header name) against its payload
 * artifact. `headers` is the emitted effective headers schema (types and `required`); `pointer` is where it lands in the document.
 */
export function checkPayloadSources(input: { artifact: SchemaArtifact; sources: HeaderSources; headers?: JsonObject; pointer: string }): Diagnostic[] {
  const out: Diagnostic[] = [];
  const props = input.headers && isObject(input.headers.properties) ? input.headers.properties : {};
  const required = input.headers && Array.isArray(input.headers.required) ? input.headers.required : [];
  for (const [name, source] of Object.entries(input.sources)) {
    if (source.kind !== "payload") continue;
    const at = `${input.pointer}${jsonPointer("properties", name)}`;
    const result = resolvePayloadPointer(input.artifact, source.pointer);
    if (result.kind === "missing") {
      out.push(diagnostic("error", "HEADER_SOURCE_POINTER_MISSING", `Header "${name}" reads payload ${source.pointer}, which the payload schema does not have`, at));
    } else if (result.kind === "array") {
      out.push(diagnostic("error", "HEADER_SOURCE_POINTER_ARRAY", `Header "${name}" reads payload ${source.pointer}, which crosses an array`, at));
    } else {
      if (result.optional && required.includes(name)) {
        out.push(diagnostic("warning", "HEADER_SOURCE_OPTIONAL_FIELD", `Header "${name}" is required but payload ${source.pointer} is optional`, at));
      }
      const def = Object.prototype.hasOwnProperty.call(props, name) ? props[name] : undefined;
      const headerType = isObject(def) && typeof def.type === "string" ? def.type : undefined;
      if (result.type && headerType && headerType !== "string" && headerType !== result.type && !(headerType === "number" && result.type === "integer")) {
        out.push(diagnostic("warning", "HEADER_SOURCE_TYPE_MISMATCH", `Header "${name}" is ${headerType} but payload ${source.pointer} is ${result.type}`, at));
      }
    }
  }
  return out;
}
