import { compareAvro } from "./avro";
import { compareJsonSchema } from "./json-schema";
import { compareProtobuf } from "./protobuf";
import {
  isTransitive,
  modeDirections,
  type CompatibilityDirection,
  type CompatibilityFinding,
  type CompatibilityFormat,
  type CompatibilityMode,
  type CompatibilityReport,
  type RuleFinding,
  type SchemaBundle,
} from "./types";

export interface CompatibilityCheckInput {
  format: CompatibilityFormat;
  mode: CompatibilityMode;
  enforced: boolean;
  candidate: SchemaBundle;
  /** Earlier versions in the candidate's MAJOR group, newest first. */
  previous: ReadonlyArray<{ version: number; bundle: SchemaBundle }>;
  group?: number;
  now?: Date;
}

function rules(format: CompatibilityFormat, candidate: SchemaBundle, previous: SchemaBundle, direction: CompatibilityDirection): RuleFinding[] {
  if (format === "avro") return compareAvro(candidate, previous, direction);
  if (format === "json-schema") return compareJsonSchema(candidate, previous, direction);
  return compareProtobuf(candidate, previous);
}

/**
 * Checks `candidate` against the previous versions the mode selects (the latest, or all of them for `_TRANSITIVE`) in the
 * directions it requires. A schema that cannot be parsed is reported as a warning (it cannot be verified), never as breaking:
 * a malformed legacy artifact must not block a publish.
 */
export function checkCompatibility(input: CompatibilityCheckInput): CompatibilityReport {
  const directions = modeDirections(input.mode);
  const against = directions.length === 0 ? [] : isTransitive(input.mode) ? input.previous : input.previous.slice(0, 1);
  const findings: CompatibilityFinding[] = [];
  const seen = new Set<string>();
  for (const prior of against) {
    for (const direction of directions) {
      let found: RuleFinding[];
      try {
        found = rules(input.format, input.candidate, prior.bundle, direction);
      } catch (e) {
        found = [{ path: "$", severity: "warning", message: `Compatibility with version ${prior.version} could not be verified: ${e instanceof Error ? e.message : String(e)}` }];
      }
      for (const f of found) {
        // Protobuf's rules are symmetric: FULL would report each finding twice.
        const key = `${prior.version}|${f.path}|${f.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({ ...f, against: prior.version, direction });
      }
    }
  }
  return {
    mode: input.mode,
    enforced: input.enforced,
    compatible: !findings.some((f) => f.severity === "breaking"),
    checkedAgainst: against.map((p) => p.version),
    findings,
    ...(input.group !== undefined ? { group: input.group } : {}),
    checkedAt: (input.now ?? new Date()).toISOString(),
  };
}

const MAX_LISTED = 5;

/** The refusal message for an enforced, incompatible report. */
export function incompatibilityMessage(report: CompatibilityReport): string {
  const breaking = report.findings.filter((f) => f.severity === "breaking");
  const listed = breaking.slice(0, MAX_LISTED).map((f) => `version ${f.against} (${f.direction}) at ${f.path}: ${f.message}`);
  const more = breaking.length > MAX_LISTED ? ` (+${breaking.length - MAX_LISTED} more)` : "";
  return `This schema version breaks the domain's ${report.mode} compatibility policy: ${listed.join("; ")}${more}. Make the change compatible, or publish the entity as a new MAJOR version to start a new compatibility group.`;
}
