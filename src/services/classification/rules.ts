/**
 * Classification Rules
 *
 * Pure functions that evaluate individual field changes and produce
 * classification reasons. No side effects, no database access.
 */

import { renameKeepsOldName } from "@/lib/field-renames";
import type { DiffField } from "@/services/version-history/version.types";
import type {
  ChangeType,
  Severity,
} from "@/types/schemas/classification";
import { decoratorReasons, enumReasons } from "./decorator-rules";

export interface ClassificationReason {
  changeType: ChangeType;
  severity: Severity;
  reason: string;
  fieldName: string;
  /** Which rule found a breaking change a compatibility mode can make safe (see src/lib/entity-versioning/bump-suggestion.ts). */
  rule?: "added-required" | "removed-optional" | "type-changed";
}

// ---------------------------------------------------------------------------
// Core Rule Evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate a single DiffField against all classification rules.
 * Returns all matching reasons.
 */
export function evaluateFieldChange(field: DiffField): ClassificationReason[] {
  const reasons: ClassificationReason[] = [];

  switch (field.changeType) {
    case "added":
      reasons.push(...evaluateAddedField(field));
      break;
    case "removed":
      reasons.push(...evaluateRemovedField(field));
      break;
    case "modified":
      reasons.push(...evaluateModifiedField(field));
      break;
    case "unchanged":
      // No classification needed
      break;
  }

  return reasons;
}

// ---------------------------------------------------------------------------
// Added Field Rules
// ---------------------------------------------------------------------------

function evaluateAddedField(field: DiffField): ClassificationReason[] {
  const snapshot = field.versionB;
  if (!snapshot) return [];

  if (snapshot.nullable) {
    return [
      {
        changeType: "non-breaking",
        severity: "low",
        reason: `Added optional (nullable) field "${field.fieldName}" — safe addition`,
        fieldName: field.fieldName,
      },
    ];
  }

  // Non-nullable field added = breaking (consumers must provide value)
  return [
    {
      changeType: "breaking",
      severity: "high",
      reason: `Added required (non-nullable) field "${field.fieldName}" — consumers must provide a value`,
      fieldName: field.fieldName,
      rule: "added-required",
    },
  ];
}

// ---------------------------------------------------------------------------
// Removed Field Rules
// ---------------------------------------------------------------------------

function evaluateRemovedField(field: DiffField): ClassificationReason[] {
  return [
    {
      changeType: "breaking",
      severity: "critical",
      reason: `Removed field "${field.fieldName}" — consumers depending on this field will break`,
      fieldName: field.fieldName,
      ...(field.versionA?.nullable ? { rule: "removed-optional" as const } : {}),
    },
  ];
}

// ---------------------------------------------------------------------------
// Modified Field Rules
// ---------------------------------------------------------------------------

function evaluateModifiedField(field: DiffField): ClassificationReason[] {
  const reasons: ClassificationReason[] = [];
  const changedProps = field.changedProperties ?? [];
  const before = field.versionA;
  const after = field.versionB;

  if (!before || !after) return reasons;
  // An enum field keeps its symbols in `aliases` (and older rows in a validation pattern): the enum rule reads them, not the alias rule.
  const enumField = before.type === "enum" && after.type === "enum";
  const enumChanges = enumReasons(field);

  for (const prop of changedProps) {
    switch (prop.property) {
      case "type":
        reasons.push({
          changeType: "breaking",
          severity: "high",
          reason: `Changed type of field "${field.fieldName}" from "${prop.before}" to "${prop.after}"`,
          fieldName: field.fieldName,
          rule: "type-changed",
        });
        break;

      case "nullable":
        if (prop.before === true && prop.after === false) {
          // Making nullable → non-nullable = breaking
          reasons.push({
            changeType: "breaking",
            severity: "high",
            reason: `Made field "${field.fieldName}" non-nullable (was nullable) — existing null values will cause errors`,
            fieldName: field.fieldName,
          });
        } else {
          // Making non-nullable → nullable = non-breaking
          reasons.push({
            changeType: "non-breaking",
            severity: "low",
            reason: `Made field "${field.fieldName}" nullable (was required) — relaxes constraint`,
            fieldName: field.fieldName,
          });
        }
        break;

      case "name":
        if (renameKeepsOldName(before, after)) {
          reasons.push({
            changeType: "non-breaking",
            severity: "low",
            reason: `Renamed field "${prop.before}" to "${prop.after}" with alias "${prop.before}" — compatible: Avro readers by the old name are served by the alias and Protobuf keeps the field number, but JSON Schema readers by name still break`,
            fieldName: field.fieldName,
          });
        } else {
          reasons.push({
            changeType: "breaking",
            severity: "high",
            reason: `Renamed field "${prop.before}" to "${prop.after}" without alias — consumers using old name will break`,
            fieldName: field.fieldName,
          });
        }
        break;

      case "precision":
      case "scale": {
        const beforeVal = prop.before as number | null;
        const afterVal = prop.after as number | null;
        if (
          beforeVal !== null &&
          afterVal !== null &&
          afterVal < beforeVal
        ) {
          reasons.push({
            changeType: "breaking",
            severity: "medium",
            reason: `Reduced ${prop.property} of field "${field.fieldName}" from ${beforeVal} to ${afterVal} — possible data loss`,
            fieldName: field.fieldName,
          });
        } else {
          reasons.push({
            changeType: "non-breaking",
            severity: "low",
            reason: `Increased ${prop.property} of field "${field.fieldName}" — safe expansion`,
            fieldName: field.fieldName,
          });
        }
        break;
      }

      case "classification":
        reasons.push({
          changeType: "classification-change",
          severity: "medium",
          reason: `Changed classification of field "${field.fieldName}" from "${prop.before ?? "none"}" to "${prop.after ?? "none"}" — may require governance review`,
          fieldName: field.fieldName,
        });
        break;

      case "description":
        reasons.push({
          changeType: "non-breaking",
          severity: "low",
          reason: `Modified description of field "${field.fieldName}"`,
          fieldName: field.fieldName,
        });
        break;

      case "referenceTarget":
        // Another entity: consumers and the generated schemas type the field by a different model.
        reasons.push({
          changeType: "breaking",
          severity: "high",
          reason: `Re-pointed reference "${field.fieldName}" from "${prop.before ?? "none"}" to "${prop.after ?? "none"}" — consumers and generated schemas now type it as another entity`,
          fieldName: field.fieldName,
        });
        break;

      case "decorators": {
        const specific = decoratorReasons(field, evaluateFieldChange);
        reasons.push(...specific);
        if (specific.length === 0 && enumChanges.length === 0) {
          reasons.push({
            changeType: "non-breaking",
            severity: "low",
            reason: `Modified decorators on field "${field.fieldName}"`,
            fieldName: field.fieldName,
          });
        }
        break;
      }

      case "fieldNumber":
        // Protobuf identifies a field by its number: a new number makes old data decode into another field (or none).
        reasons.push({
          changeType: "breaking",
          severity: "critical",
          reason: `Changed the Protobuf field number of "${field.fieldName}" from ${prop.before ?? "none"} to ${prop.after ?? "none"} — data written with the old number decodes into another field`,
          fieldName: field.fieldName,
        });
        break;

      case "isKey":
        // The key decides the table's primary key and the message key a topic partitions by.
        reasons.push({
          changeType: "breaking",
          severity: "high",
          reason: `${prop.after ? "Made" : "Removed"} "${field.fieldName}" ${prop.after ? "part of" : "from"} the key — primary keys and message keys change`,
          fieldName: field.fieldName,
        });
        break;

      case "aliases":
        if (enumField) break;
        reasons.push({
          changeType: "non-breaking",
          severity: "low",
          reason: `Modified aliases on field "${field.fieldName}"`,
          fieldName: field.fieldName,
        });
        break;

      default:
        // Other metadata changes are non-breaking
        reasons.push({
          changeType: "non-breaking",
          severity: "low",
          reason: `Modified ${prop.property} on field "${field.fieldName}"`,
          fieldName: field.fieldName,
        });
        break;
    }
  }

  reasons.push(...enumChanges);
  return reasons;
}

// ---------------------------------------------------------------------------
// Severity Rollup
// ---------------------------------------------------------------------------

const SEVERITY_ORDER: Record<Severity, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

/**
 * Compute the maximum severity from a list of reasons.
 */
export function maxSeverity(reasons: ClassificationReason[]): Severity {
  if (reasons.length === 0) return "low";
  return reasons.reduce<Severity>((max, r) => {
    return SEVERITY_ORDER[r.severity] > SEVERITY_ORDER[max]
      ? r.severity
      : max;
  }, "low");
}

/**
 * Compute overall change type from a list of reasons.
 * If any reason is "breaking" → overall is "breaking".
 * Else if any is "classification-change" → overall is "classification-change".
 * Else "non-breaking".
 */
export function aggregateChangeType(
  reasons: ClassificationReason[]
): ChangeType {
  if (reasons.some((r) => r.changeType === "breaking")) return "breaking";
  if (reasons.some((r) => r.changeType === "classification-change"))
    return "classification-change";
  return "non-breaking";
}
