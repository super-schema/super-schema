/**
 * Protobuf field numbers are a field's identity on the wire: a number a released version used belongs to that field for good. Pure
 * functions over the field snapshots versions froze; the database assigns new numbers (`superschema_next_field_number`, migration
 * 20261120100000_protobuf_field_numbers).
 */
import { formatVersionLabel } from "./version-math";
import type { VersionNumber, VersionStage } from "./types";

/** A frozen version as these functions read it: its number and its field snapshot (any JSON). */
export interface FrozenFields extends VersionNumber {
  stage?: VersionStage;
  fieldSnapshot: unknown;
}

/** Field numbers and names a Protobuf message must declare `reserved`: used by an earlier version, held by no current field. */
export interface ProtobufReserved {
  numbers: number[];
  names: string[];
}

function frozenFields(snapshot: unknown): { id: string | null; name: string; fieldNumber: number | null }[] {
  if (!Array.isArray(snapshot)) return [];
  return snapshot.flatMap((f) => {
    if (!f || typeof f !== "object") return [];
    const { id, name, fieldNumber } = f as { id?: unknown; name?: unknown; fieldNumber?: unknown };
    if (typeof name !== "string") return [];
    return [{ id: typeof id === "string" ? id : null, name, fieldNumber: typeof fieldNumber === "number" && Number.isInteger(fieldNumber) ? fieldNumber : null }];
  });
}

/**
 * Who a frozen version gave `number` to, when that is another field: the field and the earliest version that used it. The same field
 * is the same row (`field.id`, so a renamed field keeps its number) or, for a field being added, the same name (re-adding a deleted
 * field with its old number restores it). Null when no version gave the number to another field.
 */
export function retiredNumberHolder(
  versions: readonly FrozenFields[],
  number: number,
  field: { id?: string; name: string }
): { fieldName: string; version: string } | null {
  const ordered = [...versions].sort((a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch);
  const same = (f: { id: string | null; name: string }) => (field.id !== undefined && f.id === field.id) || f.name === field.name;
  for (const v of ordered) {
    const holder = frozenFields(v.fieldSnapshot).find((f) => f.fieldNumber === number && !same(f));
    if (holder) return { fieldName: holder.name, version: formatVersionLabel(v, v.stage ?? "RELEASED") };
  }
  return null;
}

/** The refusal for a number a version gave to another field. */
export function retiredNumberMessage(number: number, holder: { fieldName: string; version: string }): string {
  return `Field number ${number} belonged to field '${holder.fieldName}' in version ${holder.version}. Reusing it makes old Protobuf data decode into this field; choose another number.`;
}

/**
 * The `reserved` declarations a message needs: every number and name an earlier version used that no current field holds. Sorted, so the
 * same history always generates the same schema.
 */
export function protobufReserved(versions: readonly FrozenFields[], current: ReadonlyArray<{ name: string; fieldNumber?: number | null }>): ProtobufReserved {
  const heldNumbers = new Set(current.map((f) => f.fieldNumber).filter((n): n is number => typeof n === "number"));
  const heldNames = new Set(current.map((f) => f.name));
  const numbers = new Set<number>();
  const names = new Set<string>();
  for (const v of versions) {
    for (const f of frozenFields(v.fieldSnapshot)) {
      if (f.fieldNumber !== null && !heldNumbers.has(f.fieldNumber)) numbers.add(f.fieldNumber);
      if (!heldNames.has(f.name)) names.add(f.name);
    }
  }
  return { numbers: [...numbers].sort((a, b) => a - b), names: [...names].sort() };
}

/**
 * Numbers for fields created together that have none: past the highest number given in the batch, in order, skipping 19000-19999.
 * A new entity has no history, so this matches what the database would assign one by one.
 */
export function numberNewFields<T extends { fieldNumber?: number | null }>(fields: readonly T[]): (T & { fieldNumber: number })[] {
  let next = Math.max(0, ...fields.map((f) => (typeof f.fieldNumber === "number" ? f.fieldNumber : 0))) + 1;
  return fields.map((f) => {
    if (typeof f.fieldNumber === "number") return { ...f, fieldNumber: f.fieldNumber };
    if (next >= 19000 && next <= 19999) next = 20000;
    return { ...f, fieldNumber: next++ };
  });
}
