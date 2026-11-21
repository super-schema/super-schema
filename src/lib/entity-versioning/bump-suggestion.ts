import { computeDiffResult } from "@/lib/diff/field-diff";
import { evaluateFieldChange, type ClassificationReason } from "@/services/classification/rules";
import { classifyForBigQuery } from "@/services/classification/target-classifiers/bigquery.classifier";
import { classifyForAvro } from "@/services/classification/target-classifiers/avro.classifier";
import { classifyForOpenAPI } from "@/services/classification/target-classifiers/openapi.classifier";
import type { CompatibilityMode } from "@/lib/compatibility/types";
import type { PerTargetClassification } from "@/types/schemas/classification";
import type { DiffField, DiffResult, FieldSnapshot } from "@/services/version-history/version.types";
import type { BumpKind } from "./types";

export interface BumpSuggestion {
  bump: BumpKind;
  /** Human-readable reasons: core field rules + any breaking per-target findings. */
  reasons: string[];
  summary: { added: number; removed: number; modified: number };
  /** The field-level diff the suggestion was made from (for the publish dialog). */
  diff: DiffResult;
}

/**
 * What the suggestion takes into account beyond the two field lists.
 * - `mode`: the entity's effective compatibility mode. A change the mode accepts is not breaking for message formats: under
 *   BACKWARD(_TRANSITIVE) removing an optional field and widening a number; under FORWARD(_TRANSITIVE) adding a required field. With a
 *   mode set, the Avro heuristics give way to it (the format-native check judges Avro, JSON Schema and Protobuf at publish).
 * - `targets`: the schema targets the entity is generated for. Only their heuristics apply (a BigQuery column rule does not make an
 *   entity that has no BigQuery table MAJOR). Absent: every heuristic, as before.
 */
export interface BumpOptions {
  mode?: CompatibilityMode | null;
  targets?: readonly string[];
}

/** Snapshot properties whose change is documentation only: it never alters the contract a consumer reads. */
const DOC_ONLY_PROPERTIES: ReadonlySet<string> = new Set(["description", "sortOrder"]);

/** No field added or removed, and every modified field changed only documentation-only properties (or nothing changed). */
export function isDocOnly(diff: DiffResult): boolean {
  if (diff.summary.added > 0 || diff.summary.removed > 0) return false;
  return diff.fields.every(
    // Fail closed: a modified field that does not say what changed is not documentation only.
    (field) => field.changeType !== "modified" || (field.changedProperties !== undefined && field.changedProperties.every((change) => DOC_ONLY_PROPERTIES.has(change.property)))
  );
}

/** Numeric types a reader of the wider one can read losslessly, narrow to wide. */
const WIDENING: ReadonlyArray<readonly string[]> = [
  ["int8", "int16", "int32", "int64"],
  ["uint8", "uint16", "uint32", "uint64"],
  ["float32", "float64"],
];

function widens(from: unknown, to: unknown): boolean {
  if (typeof from !== "string" || typeof to !== "string") return false;
  return WIDENING.some((chain) => chain.includes(from) && chain.includes(to) && chain.indexOf(to) > chain.indexOf(from));
}

const backward = (mode: CompatibilityMode | null | undefined) => mode === "BACKWARD" || mode === "BACKWARD_TRANSITIVE";
const forward = (mode: CompatibilityMode | null | undefined) => mode === "FORWARD" || mode === "FORWARD_TRANSITIVE";

/** The reason as the mode reads it: a breaking change the mode accepts becomes a compatible one, saying why. */
function underMode(reason: ClassificationReason, field: DiffField, mode: CompatibilityMode | null | undefined): ClassificationReason {
  if (reason.changeType !== "breaking" || !mode) return reason;
  const safe = (text: string): ClassificationReason => ({ ...reason, changeType: "non-breaking", severity: "low", reason: text });
  if (reason.rule === "added-required" && forward(mode)) {
    return safe(`Added required field "${field.fieldName}" — compatible under ${mode}: readers of earlier versions ignore it`);
  }
  if (reason.rule === "removed-optional" && backward(mode)) {
    return safe(`Removed optional field "${field.fieldName}" — compatible under ${mode}: readers of the new version do not need it`);
  }
  if (reason.rule === "type-changed" && backward(mode)) {
    const change = field.changedProperties?.find((p) => p.property === "type");
    if (change && widens(change.before, change.after)) {
      return safe(`Widened "${field.fieldName}" from ${change.before} to ${change.after} — compatible under ${mode}: the new type reads every earlier value`);
    }
  }
  return reason;
}

/** The per-target heuristics that apply (see {@link BumpOptions}). */
function targetHeuristics(changed: DiffField[], options: BumpOptions): PerTargetClassification[] {
  const uses = (target: string) => options.targets === undefined || options.targets.includes(target);
  return [
    ...(uses("bigquery") ? [classifyForBigQuery(changed)] : []),
    ...(uses("avro") && !options.mode ? [classifyForAvro(changed)] : []),
    ...(uses("openapi3") ? [classifyForOpenAPI(changed)] : []),
  ];
}

/**
 * MAJOR when the field rules or a target heuristic that applies call the change breaking; PATCH when the change is documentation only
 * (`description` / `sortOrder`, or no field change at all); else MINOR. The format-native checks at publish can raise it further
 * (src/services/entity-compat-preview.service.ts).
 */
export function suggestBump(previous: FieldSnapshot[], current: FieldSnapshot[], options: BumpOptions = {}): BumpSuggestion {
  const diff = computeDiffResult(previous, current, 0, 0);
  const core = diff.fields.flatMap((field) => evaluateFieldChange(field).map((reason) => underMode(reason, field, options.mode)));
  const perTarget = targetHeuristics(diff.fields.filter((f) => f.changeType !== "unchanged"), options);
  const breaking = core.some((r) => r.changeType === "breaking") || perTarget.some((t) => t.changeType === "breaking");
  return {
    bump: breaking ? "MAJOR" : isDocOnly(diff) ? "PATCH" : "MINOR",
    reasons: [...core.map((r) => r.reason), ...perTarget.filter((t) => t.changeType === "breaking").map((t) => `${t.target}: ${t.details}`)],
    summary: { added: diff.summary.added, removed: diff.summary.removed, modified: diff.summary.modified },
    diff,
  };
}
