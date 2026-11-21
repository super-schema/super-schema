/**
 * Protobuf compatibility by wire rules. Messages are matched by full name and fields by number; the rules are the same in both
 * directions (a reader decodes by field number and wire type), so the direction only names who reads whom.
 */
import { parse, Root, Type, Enum, Namespace, MapField, type ReflectionObject, type Field } from "protobufjs";
import type { RuleFinding, SchemaBundle } from "./types";

/** Scalars sharing a wire encoding: changing between them keeps old bytes decodable. */
const WIRE_GROUPS: ReadonlyArray<ReadonlySet<string>> = [
  new Set(["int32", "uint32", "int64", "uint64", "bool", "enum"]),
  new Set(["sint32", "sint64"]),
  new Set(["fixed32", "sfixed32"]),
  new Set(["fixed64", "sfixed64"]),
  new Set(["string", "bytes"]),
  new Set(["double"]),
  new Set(["float"]),
];
const SCALARS = new Set([...WIRE_GROUPS.flatMap((g) => [...g])].filter((s) => s !== "enum"));

interface Model {
  messages: Map<string, Type>;
  enums: Map<string, Enum>;
}

function strip(name: string): string {
  return name.startsWith(".") ? name.slice(1) : name;
}

export function protobufModel(bundle: SchemaBundle): Model {
  const root = new Root();
  for (const file of bundle.files) {
    try {
      parse(file.content, root, { keepCase: true });
    } catch (e) {
      throw new Error(`${file.path} is not valid Protobuf: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const messages = new Map<string, Type>();
  const enums = new Map<string, Enum>();
  const walk = (ns: ReflectionObject) => {
    if (ns instanceof Type) messages.set(strip(ns.fullName), ns);
    if (ns instanceof Enum) enums.set(strip(ns.fullName), ns);
    if (ns instanceof Namespace) for (const child of ns.nestedArray) walk(child);
  };
  walk(root);
  return { messages, enums };
}

/** `scalar:<type>`, `enum`, or `message:<full name>`, resolved against the field's scope without resolving the whole root. */
function kindOf(field: Field): string {
  if (SCALARS.has(field.type)) return `scalar:${field.type}`;
  try {
    const target = field.parent?.lookupTypeOrEnum(field.type);
    if (target instanceof Enum) return "enum";
    if (target) return `message:${strip(target.fullName)}`;
  } catch {
    // An unresolvable name (an imported file outside the bundle) is compared by its written name.
  }
  return `message:${strip(field.type)}`;
}

function wireCompatible(before: string, after: string): boolean {
  if (before === after) return true;
  const unwrap = (k: string) => (k === "enum" ? "enum" : k.startsWith("scalar:") ? k.slice(7) : null);
  const a = unwrap(before);
  const b = unwrap(after);
  if (!a || !b) return false;
  return WIRE_GROUPS.some((g) => g.has(a) && g.has(b));
}

const describeKind = (k: string) => (k.startsWith("scalar:") ? k.slice(7) : k.startsWith("message:") ? k.slice(8) : "an enum");

function oneofSize(field: Field): number {
  return field.partOf ? field.partOf.oneof.length : 0;
}

function compareFields(path: string, before: Field, after: Field, findings: RuleFinding[]) {
  const where = `${path}.${after.name}`;
  if (before.name !== after.name) {
    findings.push({ path: where, severity: "warning", message: `Field ${before.id} was renamed from ${before.name} to ${after.name}: the binary encoding is unchanged, but the JSON mapping and generated code change.` });
  }
  if (before.repeated !== after.repeated || before instanceof MapField !== after instanceof MapField) {
    findings.push({ path: where, severity: "breaking", message: `Field ${after.id} changed between singular, repeated and map.` });
    return;
  }
  if (before.required !== after.required) {
    findings.push({ path: where, severity: "breaking", message: `Field ${after.id} ${after.required ? "became" : "is no longer"} required (proto2).` });
  }
  if (before instanceof MapField && after instanceof MapField && before.keyType !== after.keyType && !wireCompatible(`scalar:${before.keyType}`, `scalar:${after.keyType}`)) {
    findings.push({ path: where, severity: "breaking", message: `Map field ${after.id} changed its key type from ${before.keyType} to ${after.keyType}.` });
  }
  const k1 = kindOf(before);
  const k2 = kindOf(after);
  if (!wireCompatible(k1, k2)) {
    findings.push({ path: where, severity: "breaking", message: `Field ${after.id} changed type from ${describeKind(k1)} to ${describeKind(k2)}, which is not wire compatible.` });
  }
  const o1 = before.partOf?.name ?? null;
  const o2 = after.partOf?.name ?? null;
  if (o1 !== o2 && !(o1 === null && oneofSize(after) === 1)) {
    findings.push({ path: where, severity: "breaking", message: o2 ? `Field ${after.id} moved into oneof ${o2}.` : `Field ${after.id} moved out of oneof ${o1}.` });
  }
}

/** Findings of `candidate` against `previous`. Wire rules are symmetric, so one comparison serves both directions. */
export function compareProtobuf(candidate: SchemaBundle, previous: SchemaBundle): RuleFinding[] {
  const next = protobufModel(candidate);
  const prior = protobufModel(previous);
  const findings: RuleFinding[] = [];
  for (const [name, before] of prior.messages) {
    const after = next.messages.get(name);
    if (!after) {
      findings.push({ path: name, severity: "breaking", message: `Message ${name} was removed or renamed (a package change renames every message).` });
      continue;
    }
    for (const field of before.fieldsArray) {
      // A field kept under its name but given another number: old bytes of that number decode into whatever field holds it now
      // (positional numbering after a reorder or a deletion does exactly this, and same-type swaps decode without an error).
      const moved = after.fieldsArray.find((f) => f.name === field.name && f.id !== field.id);
      if (moved) {
        findings.push({
          path: `${name}.${field.name}`,
          severity: "breaking",
          message: `Field ${field.name} moved from number ${field.id} to ${moved.id}: data written with one version decodes into the wrong field of the other. Keep the number, or reserve the old one and treat this as a new field.`,
        });
      }
      const match = after.fieldsArray.find((f) => f.id === field.id);
      if (match) {
        compareFields(name, field, match, findings);
      } else if (!after.isReservedId(field.id)) {
        findings.push({ path: `${name}.${field.name}`, severity: "warning", message: `Field ${field.id} (${field.name}) was removed without reserving its number; reusing the number later would break old data.` });
      }
    }
  }
  for (const [name, after] of next.messages) {
    const before = prior.messages.get(name);
    if (!before) continue;
    for (const field of after.fieldsArray) {
      if (before.isReservedId(field.id)) {
        findings.push({
          path: `${name}.${field.name}`,
          severity: "breaking",
          message: `Field ${field.name} uses number ${field.id}, which the previous version reserved: old data written with that number decodes into it.`,
        });
      } else if (before.isReservedName(field.name)) {
        findings.push({ path: `${name}.${field.name}`, severity: "warning", message: `Field name ${field.name} was reserved by the previous version; the JSON mapping of old data may collide with it.` });
      }
    }
  }
  for (const [name, before] of prior.enums) {
    const after = next.enums.get(name);
    if (!after) continue;
    const kept = new Set(Object.values(after.values));
    for (const [value, number] of Object.entries(before.values)) {
      if (!kept.has(number)) findings.push({ path: `${name}.${value}`, severity: "warning", message: `Enum value ${value} = ${number} was removed; readers see old data as an unknown value.` });
    }
  }
  return findings;
}
