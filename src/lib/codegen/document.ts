import { isDeepStrictEqual } from "node:util";
import { parse, stringify } from "yaml";
import { DeliveryError } from "@/lib/deployments/errors";

type Json = unknown;
type Obj = Record<string, Json>;
const isObj = (v: Json): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const JSON_SCHEMA_FORMAT = /schema\+json|vnd\.aai\.asyncapi/i;

/** A Java class name for a schema name (jsonschema2pojo's own naming for the same key). */
export function javaClassName(name: string): string {
  const s = name.replace(/[^A-Za-z0-9_]/g, "");
  const safe = /^[A-Za-z_]/.test(s) ? s : `_${s}`;
  return safe[0].toUpperCase() + safe.slice(1);
}

/** A malformed percent-escape in a contract's `$ref` is the contract's error: a delivery error, not a crash. */
function decodeRefName(raw: string): string {
  try { return decodeURIComponent(raw); }
  catch { throw new DeliveryError(`The contract has a $ref that cannot be read: ${raw}`); }
}

/**
 * A ref to a definition of a payload schema: `#/$defs/X` as a schema is written on its own, or `#/components/messages/<m>/payload[/schema]/$defs/X`
 * as the published contract has it (a message payload's local refs are rebased onto the message when the document is assembled).
 */
const DEFINITION_REF = /^#\/(?:components\/messages\/[^/]+\/payload(?:\/schema)?\/)?(?:\$defs|definitions)\/([^/]+)$/;

/** A ref to the payload schema itself (a recursive root): `#`, or `#/components/messages/<m>/payload[/schema]` once rebased. */
const rootRef = (ref: string, message: string) => ref === "#" || ref === `#/components/messages/${message}/payload` || ref === `#/components/messages/${message}/payload/schema`;

/** `root`: the message whose payload is being hoisted, and where its schema goes, so a ref back to the root follows it. */
function rewriteRefs(node: Json, target: (name: string) => string, root?: { message: string; ref: string }): Json {
  if (Array.isArray(node)) return node.map((n) => rewriteRefs(n, target, root));
  if (!isObj(node)) return node;
  const out: Obj = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "$ref" && typeof v === "string" && root && rootRef(v, root.message)) { out[k] = root.ref; continue; }
    const m = k === "$ref" && typeof v === "string" ? DEFINITION_REF.exec(v) : null;
    out[k] = m ? target(decodeRefName(m[1])) : rewriteRefs(v, target, root);
  }
  return out;
}

/**
 * The AsyncAPI document code generators receive (ZenWave). Equivalent to the published contract, reshaped the way generators
 * expect: each JSON Schema message payload and its `$defs` become named `components.schemas` (generators cannot name inline
 * multi-format payloads), and an owned schema gets `javaType` = its owner's package + class, so shared entities are generated
 * in their owner's package. Non-JSON-Schema payloads (Avro, Protobuf) are left as published: an Avro record's namespace already is its
 * entity's Java package (artifact-renderer), so its class keeps the published full name.
 */
export function prepareCodegenDocument(yaml: string, opts: { payloadNames?: Record<string, string>; javaPackages?: Record<string, string> }): { yaml: string; payloadSchemas: Record<string, string> } {
  const doc = parse(yaml) as Obj;
  const components = (isObj(doc.components) ? doc.components : (doc.components = {})) as Obj;
  const schemas = (isObj(components.schemas) ? components.schemas : {}) as Obj;
  const messages = isObj(components.messages) ? components.messages : {};
  const payloadSchemas: Record<string, string> = {};

  for (const [key, message] of Object.entries(messages)) {
    if (!isObj(message) || !isObj(message.payload) || "$ref" in message.payload) continue;
    const payload = message.payload;
    const schema = "schemaFormat" in payload ? (typeof payload.schemaFormat === "string" && JSON_SCHEMA_FORMAT.test(payload.schemaFormat) && isObj(payload.schema) ? payload.schema : null) : payload;
    if (!schema) continue;

    const base = javaClassName(opts.payloadNames?.[key] ?? (typeof schema.title === "string" ? schema.title : key));
    let name = base;
    for (let i = 2; name in schemas && !isDeepStrictEqual(schemas[name], schema); i++) name = `${base}${i}`;

    const root: Obj = { ...schema };
    const defs = { ...(isObj(root.$defs) ? root.$defs : {}), ...(isObj(root.definitions) ? root.definitions : {}) };
    delete root.$defs; delete root.definitions;
    const hoisted = new Set<string>(), kept: Obj = {};
    for (const [def, value] of Object.entries(defs)) {
      // Compared in hoisted form, so the same entity referenced by two messages is hoisted once.
      if (!(def in schemas) || isDeepStrictEqual(schemas[def], rewriteRefs(value, (d) => `#/components/schemas/${d}`))) hoisted.add(def);
      else kept[def] = value;
    }
    const target = (def: string) => (hoisted.has(def) ? `#/components/schemas/${def}` : `#/components/schemas/${name}/$defs/${def}`);
    const self = { message: key, ref: `#/components/schemas/${name}` };
    for (const def of hoisted) schemas[def] = rewriteRefs(defs[def], target, self);
    const rewritten = rewriteRefs(root, target, self) as Obj;
    if (Object.keys(kept).length) rewritten.$defs = rewriteRefs(kept, target, self);
    schemas[name] = rewritten;
    message.payload = { $ref: `#/components/schemas/${name}` };
    payloadSchemas[key] = name;
  }

  for (const [name, pkg] of Object.entries(opts.javaPackages ?? {})) {
    const schema = schemas[name];
    if (isObj(schema) && pkg) schema.javaType = `${pkg}.${javaClassName(name)}`;
  }
  if (Object.keys(schemas).length) components.schemas = schemas;
  return { yaml: stringify(doc), payloadSchemas };
}

/**
 * The document one engine reads in a preview, when it is not the published YAML: ZenWave gets every shared entity in its owner's
 * package (`javaType`), Modelina gets payloads as named schemas (inline ones would be named anonymous_schema1). Templates read the published YAML.
 */
export function codegenInputFor(engine: string, published: string, opts: { payloadNames?: Record<string, string>; javaPackages?: Record<string, string> }): string | undefined {
  if (engine === "zenwave") return prepareCodegenDocument(published, opts).yaml;
  if (engine === "modelina") {
    // Modelina 5.10 reads AsyncAPI up to 3.0.0 and silently finds nothing in a 3.1.0 document; 3.1 only adds to 3.0, payloads are unchanged.
    const doc = parse(prepareCodegenDocument(published, { payloadNames: opts.payloadNames }).yaml) as Obj;
    if (typeof doc.asyncapi === "string" && /^3\.[1-9]\d*\./.test(doc.asyncapi)) doc.asyncapi = "3.0.0";
    return stringify(doc);
  }
  return undefined;
}
