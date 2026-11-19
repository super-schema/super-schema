/**
 * Avro compatibility by Avro schema resolution: a reader can read a writer's data exactly when `reader.createResolver(writer)`
 * succeeds (field defaults, aliases, type promotions, enum defaults and union branches all follow the Avro specification).
 */
import { Type } from "avsc";
import type { CompatibilityDirection, RuleFinding, SchemaBundle } from "./types";

const MAX_MESSAGE = 400;

function parseJson(path: string, content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    throw new Error(`${path} is not valid Avro JSON`);
  }
}

function forSchema(schema: unknown, registry: Record<string, Type>): Type {
  // Logical types resolve as their underlying type, which is what decides wire compatibility.
  return Type.forSchema(schema as Parameters<typeof Type.forSchema>[0], { registry });
}

/**
 * The root type of a bundle. A self-contained root parses alone. A root that names types defined in other bundle files gets
 * those files first, in an order where each one's own references are already defined.
 */
export function avroRootType(bundle: SchemaBundle): Type {
  const primary = bundle.files.find((f) => f.path === bundle.primaryFile);
  if (!primary) throw new Error(`The root schema file ${bundle.primaryFile} is missing`);
  const root = parseJson(primary.path, primary.content);
  try {
    return forSchema(root, {});
  } catch (alone) {
    const others = bundle.files.filter((f) => f !== primary).map((f) => parseJson(f.path, f.content));
    const parsed: unknown[] = [];
    let pending = others;
    for (let progress = true; progress && pending.length; ) {
      progress = false;
      const next: unknown[] = [];
      for (const schema of pending) {
        try {
          const registry: Record<string, Type> = {};
          for (const done of parsed) forSchema(done, registry);
          forSchema(schema, registry);
          parsed.push(schema);
          progress = true;
        } catch {
          next.push(schema);
        }
      }
      pending = next;
    }
    const registry: Record<string, Type> = {};
    for (const done of parsed) forSchema(done, registry);
    try {
      return forSchema(root, registry);
    } catch {
      throw alone instanceof Error ? alone : new Error(String(alone));
    }
  }
}

function shorten(message: string): string {
  return message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message;
}

/** Findings for one direction: `backward` reads previous data with the candidate, `forward` reads candidate data with the previous. */
export function compareAvro(candidate: SchemaBundle, previous: SchemaBundle, direction: CompatibilityDirection): RuleFinding[] {
  const next = avroRootType(candidate);
  const prior = avroRootType(previous);
  const [reader, writer, readerName, writerName] =
    direction === "backward" ? [next, prior, "the new schema", "the previous version"] : [prior, next, "the previous version", "the new schema"];
  try {
    reader.createResolver(writer);
    return [];
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return [
      {
        path: "$",
        severity: "breaking",
        message: shorten(
          `Avro schema resolution fails: ${readerName} cannot read data written with ${writerName} (${detail}). ` +
            "Give added fields a default, keep removed fields' defaults, rename with an alias, and give enums a default before adding symbols."
        ),
      },
    ];
  }
}
