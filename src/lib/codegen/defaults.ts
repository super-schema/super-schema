/** Client-safe default code generation of an event's Git delivery (no server-only imports). */
import type { CodegenSelection } from "./settings";

/**
 * Every tenant-enabled, installed generator, each with its default options: code is generated on every event Git delivery unless the
 * deployer unticks it. The Code generator (ZenWave) writes Java from JSON Schema and Avro payloads, so it is left out for a version
 * published with Protobuf payloads only, where it would generate nothing (and refuse the preview). `payloadLabel` lists the version's
 * payload formats ("Avro 1.12.2", "JSON Schema 2020-12", joined with ", "); unknown means any.
 */
export function defaultCodegenSelection(generators: readonly { id: string; enabled: boolean; available: boolean; engine?: string }[], payloadLabel?: string): CodegenSelection {
  const javaPayloads = !payloadLabel || payloadLabel.split(", ").some((label) => label.startsWith("JSON Schema") || label.startsWith("Avro"));
  return generators.filter((g) => g.enabled && g.available && (javaPayloads || g.engine !== "zenwave")).map((g) => ({ generatorId: g.id, options: {} }));
}
