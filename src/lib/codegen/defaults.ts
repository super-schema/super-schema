/** Client-safe default code generation of an event's Git delivery (no server-only imports). */
import { JAVA_CODEGEN_PAYLOAD_KINDS, type PayloadKind } from "@/lib/event-specs/schema-format";
import type { CodegenSelection } from "./settings";

/** The language code generation starts with: the deployer picks others in the delivery's language selector. */
export const DEFAULT_CODEGEN_LANGUAGE = "Java";

/**
 * The tenant-enabled, installed generators of the default language (Java), each with its default options: code is generated on every
 * event Git delivery unless the deployer unticks it or picks another language. The Code generator (ZenWave) writes Java from JSON Schema
 * and Avro payloads, so it is left out for a version published with Protobuf payloads only, where it would generate nothing (and refuse
 * the preview). `payloadKinds`: the version's payload formats; unknown means any. A generator without a language counts as the default.
 */
export function defaultCodegenSelection(generators: readonly { id: string; enabled: boolean; available: boolean; engine?: string; language?: string }[], payloadKinds?: readonly PayloadKind[]): CodegenSelection {
  const javaPayloads = !payloadKinds?.length || payloadKinds.some((kind) => JAVA_CODEGEN_PAYLOAD_KINDS.has(kind));
  return generators
    .filter((g) => g.enabled && g.available && (g.language ?? DEFAULT_CODEGEN_LANGUAGE) === DEFAULT_CODEGEN_LANGUAGE && (javaPayloads || g.engine !== "zenwave"))
    .map((g) => ({ generatorId: g.id, options: {} }));
}
