/** Client-safe default code generation of an event's Git delivery (no server-only imports). */
import { JAVA_CODEGEN_PAYLOAD_KINDS, type PayloadKind } from "@/lib/event-specs/schema-format";
import type { CodegenSelection } from "./settings";

/**
 * Every tenant-enabled, installed generator, each with its default options: code is generated on every event Git delivery unless the
 * deployer unticks it. The Code generator (ZenWave) writes Java from JSON Schema and Avro payloads, so it is left out for a version
 * published with Protobuf payloads only, where it would generate nothing (and refuse the preview). `payloadKinds`: the version's
 * payload formats; unknown means any.
 */
export function defaultCodegenSelection(generators: readonly { id: string; enabled: boolean; available: boolean; engine?: string }[], payloadKinds?: readonly PayloadKind[]): CodegenSelection {
  const javaPayloads = !payloadKinds?.length || payloadKinds.some((kind) => JAVA_CODEGEN_PAYLOAD_KINDS.has(kind));
  return generators.filter((g) => g.enabled && g.available && (javaPayloads || g.engine !== "zenwave")).map((g) => ({ generatorId: g.id, options: {} }));
}
