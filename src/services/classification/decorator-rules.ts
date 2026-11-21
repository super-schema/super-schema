/**
 * Classification of the field facts stored in `decorators` (and, for an `enum` field, its symbols in `aliases`): enum values, validation
 * constraints, nested object properties, wire encoding and format, map keys and union members. A change that lets a consumer meet a value
 * it rejects, or rejects a value it used to accept, is breaking; the others are not. Pure, no I/O.
 */
import { constraintAppliesTo, type ConstraintKind } from "@/lib/compiler/constraint-targets";
import { legacyEnumSymbols } from "@/lib/field-attributes";
import { computeDiffResult } from "@/lib/diff/field-diff";
import type { DiffField, FieldSnapshot } from "@/services/version-history/version.types";
import type { ClassificationReason } from "./rules";

type Json = Record<string, unknown>;
type Evaluate = (field: DiffField) => ClassificationReason[];

const record = (value: unknown): Json => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const typespecPart = (field: FieldSnapshot, part: string): Json => record(record(record(field.decorators).typespec)[part]);

const breaking = (fieldName: string, reason: string, severity: ClassificationReason["severity"] = "high"): ClassificationReason => ({
  changeType: "breaking",
  severity,
  reason,
  fieldName,
});
const safe = (fieldName: string, reason: string): ClassificationReason => ({ changeType: "non-breaking", severity: "low", reason, fieldName });

/**
 * The symbols a field accepts: an `enum` field keeps them in `aliases` (older rows in a `A|B|C` validation pattern); an array or map of
 * enums keeps them in `decorators.enumValues`. Null when the field holds no enum.
 */
export function enumSymbolsOf(field: FieldSnapshot): string[] | null {
  if (field.type === "enum") {
    return field.aliases.length > 0 ? [...field.aliases] : legacyEnumSymbols(typespecPart(field, "validation").pattern as string | undefined);
  }
  const values = record(field.decorators).enumValues;
  return Array.isArray(values) ? strings(values) : null;
}

/** Added and removed enum symbols; nothing when either side holds no enum (a type change says that). */
export function enumReasons(field: DiffField): ClassificationReason[] {
  const before = field.versionA && enumSymbolsOf(field.versionA);
  const after = field.versionB && enumSymbolsOf(field.versionB);
  if (!before || !after) return [];
  const removed = before.filter((s) => !after.includes(s));
  const added = after.filter((s) => !before.includes(s));
  const list = (symbols: string[]) => symbols.map((s) => `"${s}"`).join(", ");
  return [
    ...(removed.length > 0
      ? [breaking(field.fieldName, `Removed enum value${removed.length > 1 ? "s" : ""} ${list(removed)} from "${field.fieldName}" — data or consumers using ${removed.length > 1 ? "them" : "it"} will be rejected`)]
      : []),
    ...(added.length > 0 ? [safe(field.fieldName, `Added enum value${added.length > 1 ? "s" : ""} ${list(added)} to "${field.fieldName}"`)] : []),
  ];
}

const UPPER_BOUNDS: ConstraintKind[] = ["maxLength", "maxValue", "maxValueExclusive", "maxItems"];
const LOWER_BOUNDS: ConstraintKind[] = ["minLength", "minValue", "minValueExclusive", "minItems"];
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function constraintReasons(fieldName: string, before: FieldSnapshot, after: FieldSnapshot): ClassificationReason[] {
  const was = typespecPart(before, "validation");
  const now = typespecPart(after, "validation");
  const applies = (kind: ConstraintKind) => constraintAppliesTo(after.type, kind) || constraintAppliesTo(before.type, kind);
  const reasons: ClassificationReason[] = [];
  const bound = (kind: ConstraintKind, upper: boolean) => {
    if (!applies(kind)) return;
    const b = num(was[kind]);
    const a = num(now[kind]);
    if (b === a) return;
    const tighter = a !== null && (b === null || (upper ? a < b : a > b));
    const shown = `${b === null ? "none" : b} to ${a === null ? "none" : a}`;
    reasons.push(
      tighter
        ? breaking(fieldName, `Tightened ${kind} of "${fieldName}" from ${shown} — values valid before are now rejected`)
        : safe(fieldName, `Relaxed ${kind} of "${fieldName}" from ${shown}`)
    );
  };
  for (const kind of UPPER_BOUNDS) bound(kind, true);
  for (const kind of LOWER_BOUNDS) bound(kind, false);
  if (applies("pattern")) {
    const b = typeof was.pattern === "string" && was.pattern !== "" ? was.pattern : null;
    const a = typeof now.pattern === "string" && now.pattern !== "" ? now.pattern : null;
    if (a !== b) {
      reasons.push(
        a === null
          ? safe(fieldName, `Removed the pattern of "${fieldName}"`)
          : breaking(fieldName, `${b === null ? "Added" : "Changed"} the pattern of "${fieldName}" — values valid before may be rejected`)
      );
    }
  }
  return reasons;
}

/** A nested property as a field snapshot, so the field rules apply to it unchanged. */
function nestedSnapshot(parent: string, value: unknown, index: number): FieldSnapshot | null {
  const n = record(value);
  if (typeof n.name !== "string" || typeof n.type !== "string") return null;
  return {
    id: `${parent}.${n.name}`,
    name: n.name,
    type: n.type,
    precision: null,
    scale: null,
    nullable: n.nullable !== false,
    isKey: false,
    fieldNumber: null,
    description: typeof n.description === "string" ? n.description : "",
    classification: null,
    aliases: [],
    decorators: record(n.decorators),
    sortOrder: index,
  };
}

function nestedReasons(fieldName: string, before: FieldSnapshot, after: FieldSnapshot, evaluate: Evaluate): ClassificationReason[] {
  const was = record(before.decorators).nestedFields;
  const now = record(after.decorators).nestedFields;
  if (!Array.isArray(was) || !Array.isArray(now)) return [];
  const snapshots = (list: unknown[]) => list.map((v, i) => nestedSnapshot(fieldName, v, i)).filter((s): s is FieldSnapshot => s !== null);
  const diff = computeDiffResult(snapshots(was), snapshots(now), 0, 0);
  return diff.fields
    .filter((f) => f.changeType !== "unchanged")
    .flatMap((f) => evaluate({ ...f, fieldName: `${fieldName}.${f.fieldName}` }));
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function encodingReasons(fieldName: string, before: FieldSnapshot, after: FieldSnapshot): ClassificationReason[] {
  const reasons: ClassificationReason[] = [];
  const wasWire = typespecPart(before, "wireFormat");
  const nowWire = typespecPart(after, "wireFormat");
  if (!sameJson(wasWire.encode, nowWire.encode) || !sameJson(wasWire.encodeSubType, nowWire.encodeSubType)) {
    reasons.push(breaking(fieldName, `Changed the wire encoding of "${fieldName}" — existing data is written differently`));
  }
  if (!sameJson(wasWire.encodedNames, nowWire.encodedNames)) {
    reasons.push(breaking(fieldName, `Changed the encoded name of "${fieldName}" — readers look for the property under another name`));
  }
  const wasFormat = typespecPart(before, "identity").format;
  const nowFormat = typespecPart(after, "identity").format;
  if (!sameJson(wasFormat, nowFormat)) {
    reasons.push(
      nowFormat === null || nowFormat === undefined || nowFormat === ""
        ? safe(fieldName, `Removed the format of "${fieldName}"`)
        : breaking(fieldName, `${wasFormat ? "Changed" : "Added"} the format of "${fieldName}" — values valid before may be rejected`)
    );
  }
  const d1 = record(before.decorators);
  const d2 = record(after.decorators);
  if (typeof d1.mapKeyType === "string" && typeof d2.mapKeyType === "string" && d1.mapKeyType !== d2.mapKeyType) {
    reasons.push(breaking(fieldName, `Changed the key type of map "${fieldName}" from ${d1.mapKeyType} to ${d2.mapKeyType}`));
  }
  const u1 = strings(d1.unionMembers);
  const u2 = strings(d2.unionMembers);
  if (u1.length > 0 && u2.length > 0) {
    const removed = u1.filter((m) => !u2.includes(m));
    const added = u2.filter((m) => !u1.includes(m));
    if (removed.length > 0) reasons.push(breaking(fieldName, `Removed union member${removed.length > 1 ? "s" : ""} ${removed.join(", ")} from "${fieldName}"`));
    if (added.length > 0) reasons.push(safe(fieldName, `Added union member${added.length > 1 ? "s" : ""} ${added.join(", ")} to "${fieldName}"`));
  }
  return reasons;
}

/**
 * The reasons a `decorators` change carries beyond enum symbols (see {@link enumReasons}): constraints, nested properties, encoding,
 * format, map keys and union members. Empty when none of those changed (the caller then reports a plain decorators edit).
 */
export function decoratorReasons(field: DiffField, evaluate: Evaluate): ClassificationReason[] {
  const before = field.versionA;
  const after = field.versionB;
  if (!before || !after) return [];
  return [
    ...constraintReasons(field.fieldName, before, after),
    ...nestedReasons(field.fieldName, before, after, evaluate),
    ...encodingReasons(field.fieldName, before, after),
  ];
}
