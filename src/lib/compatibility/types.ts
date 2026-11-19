/**
 * Format-native schema compatibility (spec docs/superpowers/specs/2026-11-18-format-native-compatibility-and-subject-naming-design.md).
 * Pure types, client-safe.
 */

/** Confluent's compatibility modes, with the same meaning. */
export const COMPATIBILITY_MODES = [
  "NONE",
  "BACKWARD",
  "BACKWARD_TRANSITIVE",
  "FORWARD",
  "FORWARD_TRANSITIVE",
  "FULL",
  "FULL_TRANSITIVE",
] as const;
export type CompatibilityMode = (typeof COMPATIBILITY_MODES)[number];

/** The targets whose generated artifacts have format-native rules. */
export const COMPATIBILITY_FORMATS = ["avro", "protobuf", "json-schema"] as const;
export type CompatibilityFormat = (typeof COMPATIBILITY_FORMATS)[number];

export function isCompatibilityFormat(target: string): target is CompatibilityFormat {
  return (COMPATIBILITY_FORMATS as readonly string[]).includes(target);
}

/**
 * `backward`: the new schema reads data written with the previous one (consumers upgrade first).
 * `forward`: the previous schema reads data written with the new one (producers upgrade first).
 */
export type CompatibilityDirection = "backward" | "forward";

/** The files of one generated schema version; `primaryFile` is the root schema. */
export interface SchemaBundle {
  files: ReadonlyArray<{ path: string; content: string }>;
  primaryFile: string;
}

/** What one rule found. Only `breaking` findings make a version incompatible. */
export interface RuleFinding {
  /** Where in the schema: `$.address.city` (JSON Schema), `Account.email` (Protobuf), `$` (Avro, whole record). */
  path: string;
  message: string;
  severity: "breaking" | "warning";
}

export interface CompatibilityFinding extends RuleFinding {
  /** The previous schema version this finding is against. */
  against: number;
  direction: CompatibilityDirection;
}

/** Stored on a published schema version (`SchemaVersion.compatibility`) and returned with an `INCOMPATIBLE_SCHEMA` refusal. */
export interface CompatibilityReport {
  /** The mode applied. Advisory checks (no domain mode) apply BACKWARD. */
  mode: CompatibilityMode;
  /** True when the domain configured the mode: an incompatible version is refused. False: advisory, never refused. */
  enforced: boolean;
  compatible: boolean;
  /** The previous schema versions checked, newest first. Empty for NONE or a first version in its MAJOR group. */
  checkedAgainst: number[];
  findings: CompatibilityFinding[];
  /** The entity MAJOR version whose earlier schema versions were compared (absent when unknown). */
  group?: number;
  checkedAt: string;
}

export function modeDirections(mode: CompatibilityMode): CompatibilityDirection[] {
  if (mode === "NONE") return [];
  if (mode.startsWith("BACKWARD")) return ["backward"];
  if (mode.startsWith("FORWARD")) return ["forward"];
  return ["backward", "forward"];
}

export function isTransitive(mode: CompatibilityMode): boolean {
  return mode.endsWith("_TRANSITIVE");
}
