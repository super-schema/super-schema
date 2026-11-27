// src/lib/codegen/avro-files.ts
// The Avro payloads of an AsyncAPI document as one `.avsc` per named type, for the Code generator's Avro models step (ZenWave's
// AvroSchemaGeneratorPlugin, the official Avro SpecificCompiler). The compiler refuses a type defined twice ("Can't redefine"), and two
// messages of one event often embed the same record (OrderPlaced's Order and OrderLineAdded both carry OrderLine), so every named type is
// written once, on its own, and each place that defined it inline refers to it by its full name instead.
// Java packages come from the Avro namespaces: a SpecificRecord must keep its schema's full name, or a deserializer that maps the writer's
// full name to a class finds none.
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { DeliveryError } from "@/lib/deployments/errors";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const AVRO_FORMAT = /^application\/vnd\.apache\.avro/i;
const PRIMITIVES = new Set(["null", "boolean", "int", "long", "float", "double", "bytes", "string"]);
const NAMED = new Set(["record", "error", "enum", "fixed"]);

/** The Avro payload schemas of a document's messages, by message key (a schema written as JSON text is parsed). Unparsable YAML: none. */
export function avroPayloads(asyncapiYaml: string): Array<{ message: string; schema: unknown }> {
  let doc: unknown;
  try { doc = parse(asyncapiYaml); } catch { return []; }
  const messages = isObj(doc) && isObj(doc.components) && isObj(doc.components.messages) ? doc.components.messages : {};
  const out: Array<{ message: string; schema: unknown }> = [];
  for (const [message, value] of Object.entries(messages)) {
    const payload = isObj(value) ? value.payload : undefined;
    if (!isObj(payload) || typeof payload.schemaFormat !== "string" || !AVRO_FORMAT.test(payload.schemaFormat)) continue;
    let schema = payload.schema;
    if (typeof schema === "string") {
      try { schema = JSON.parse(schema); } catch { throw new DeliveryError(`The Avro payload of message ${message} is not valid JSON`); }
    }
    out.push({ message, schema });
  }
  return out;
}

/** A definition without its `doc` texts: two copies of one type that differ only in documentation are the same type. */
function withoutDocs(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutDocs);
  if (!isObj(node)) return node;
  return Object.fromEntries(Object.entries(node).filter(([key]) => key !== "doc").map(([key, value]) => [key, withoutDocs(value)]));
}

/** How many `doc` texts a definition carries (the type's own and its fields'). */
function docCount(node: unknown): number {
  if (Array.isArray(node)) return node.reduce((n: number, item) => n + docCount(item), 0);
  if (!isObj(node)) return 0;
  return Object.entries(node).reduce((n, [key, value]) => n + (key === "doc" && typeof value === "string" ? 1 : docCount(value)), 0);
}

/**
 * One file per named type (record, enum, fixed) of `payloads`, keyed `<full name>.avsc`, with nested named types replaced by references
 * to their full names. A full name defined twice with different content is refused: Java holds one class per name (two versions of one
 * entity pinned by two messages, for instance). Copies that differ only in `doc` are one type; the documented copy is kept.
 */
export function avroNamedTypeFiles(payloads: ReadonlyArray<{ message: string; schema: unknown }>): Map<string, string> {
  const types = new Map<string, { definition: Obj; message: string }>();

  const fullName = (name: string, namespace: string | undefined) => (name.includes(".") || !namespace ? name : `${namespace}.${name}`);
  const namespaceOf = (full: string) => (full.includes(".") ? full.slice(0, full.lastIndexOf(".")) : undefined);

  function walk(node: unknown, namespace: string | undefined, message: string): unknown {
    if (typeof node === "string") return PRIMITIVES.has(node) ? node : fullName(node, namespace);
    if (Array.isArray(node)) return node.map((member) => walk(member, namespace, message));
    if (!isObj(node)) return node;
    const type = node.type;
    if (typeof type === "string" && NAMED.has(type) && typeof node.name === "string") {
      const full = fullName(node.name, typeof node.namespace === "string" && node.namespace ? node.namespace : namespace);
      const own = namespaceOf(full);
      const definition: Obj = { ...node, name: full.slice(full.lastIndexOf(".") + 1) };
      if (own) definition.namespace = own; else delete definition.namespace;
      if (Array.isArray(node.fields)) {
        definition.fields = node.fields.map((field) => (isObj(field) ? { ...field, type: walk(field.type, own, message) } : field));
      }
      const known = types.get(full);
      if (known && !isDeepStrictEqual(withoutDocs(known.definition), withoutDocs(definition))) {
        throw new DeliveryError(
          `The Avro type ${full} is defined differently by messages ${known.message} and ${message} (two versions of one entity?): Java code can hold one class per name. Pin the same version in both messages, or untick the Code generator for this PR`
        );
      }
      // The same type, documented in one place only (an embedded copy carries no `doc`): the documented copy is the one written.
      if (!known || docCount(definition) > docCount(known.definition)) types.set(full, { definition, message: known?.message ?? message });
      return full;
    }
    if (type === "array") return { ...node, items: walk(node.items, namespace, message) };
    if (type === "map") return { ...node, values: walk(node.values, namespace, message) };
    // `{ "type": { … } }`, `{ "type": [ … ] }` or a primitive with a logical type.
    return typeof type === "string" ? node : { ...node, type: walk(type, namespace, message) };
  }

  for (const { message, schema } of payloads) walk(schema, undefined, message);
  return new Map([...types].map(([full, { definition }]) => [`${full}.avsc`, `${JSON.stringify(definition, null, 2)}\n`]));
}
