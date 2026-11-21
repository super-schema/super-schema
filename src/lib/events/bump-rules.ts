import type { BumpKind } from "@/lib/entity-versioning/types";
import { compareVersions, parseVersionLabel } from "@/lib/entity-versioning/version-math";
import type { ResolvedPin } from "./types";

export interface BumpDecision {
  bump: BumpKind;
  reasons: string[];
}

/** Key-order independent JSON (undefined members dropped) for structural equality. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * MAJOR when any breaking reason exists, else MINOR when any minor reason exists, else PATCH (documentation-only reasons, or none).
 * Reasons list every finding, most severe first: major, then minor, then patch.
 */
export const decide = (major: string[], minor: string[], patch: string[] = []): BumpDecision => {
  if (major.length > 0) return { bump: "MAJOR", reasons: [...major, ...minor, ...patch] };
  if (minor.length > 0) return { bump: "MINOR", reasons: [...minor, ...patch] };
  return { bump: "PATCH", reasons: [...patch] };
};

export function comparePin(role: string, prev: ResolvedPin | null, next: ResolvedPin | null, major: string[], minor: string[]): void {
  if (!prev && !next) return;
  if (prev && !next) {
    major.push(`${role} removed (was ${prev.entityName} v${prev.label})`);
    return;
  }
  if (!prev && next) {
    minor.push(`${role} added: ${next.entityName} v${next.label}`);
    return;
  }
  const p = prev as ResolvedPin;
  const n = next as ResolvedPin;
  if (p.entityId !== n.entityId) major.push(`${role} now references ${n.entityName} instead of ${p.entityName}`);
  else if (p.major !== n.major) major.push(`${role} pin moved from ${p.entityName} v${p.label} to v${n.label} (new major)`);
  else if (p.entityVersionId !== n.entityVersionId) {
    if (movedBack(p.label, n.label)) major.push(`${role} pin moved back from ${p.entityName} v${p.label} to v${n.label} (${OLDER})`);
    else minor.push(`${role} pin moved from v${p.label} to v${n.label}`);
  }
}

const OLDER = "an older version may lack what consumers read";

/**
 * Whether a pin within one MAJOR now names an older version: a newer one evolved compatibly (its own bump says so), an older one can
 * drop fields or values consumers already read. Labels that do not parse are not provably older.
 */
function movedBack(prevLabel: string | null, nextLabel: string | null): boolean {
  if (!prevLabel || !nextLabel) return false;
  const p = parseVersionLabel(prevLabel);
  const n = parseVersionLabel(nextLabel);
  return p.success && n.success && compareVersions(n.data, p.data) < 0;
}

/**
 * What a trait's headers pin identifies: the entity and the pinned version's major (R78). `major` / `label` are null for an
 * unpinned trait or a version row that no longer resolves: "unknown", never a MAJOR on its own.
 */
export interface BumpTraitHeadersPin {
  entityId: string;
  entityName?: string;
  entityVersionId: string | null;
  major: number | null;
  label: string | null;
}

const pinText = (pin: BumpTraitHeadersPin) => `${pin.entityName ?? pin.entityId}${pin.label ? ` v${pin.label}` : ""}`;
const versionText = (label: string | null) => (label ? `v${label}` : "(unpinned)");

/** R78: a trait's headers pin is part of every message that carries the trait, so moving it to another major is breaking. */
export function compareTraitHeaders(trait: string, prev: BumpTraitHeadersPin | null, next: BumpTraitHeadersPin | null, major: string[], minor: string[]): void {
  if (!prev && !next) return;
  if (!prev && next) {
    major.push(`Trait ${trait}: headers entity added (${pinText(next)})`);
    return;
  }
  if (prev && !next) {
    major.push(`Trait ${trait}: headers entity removed (was ${pinText(prev)})`);
    return;
  }
  const p = prev as BumpTraitHeadersPin;
  const n = next as BumpTraitHeadersPin;
  if (p.entityId !== n.entityId) {
    major.push(`Trait ${trait}: headers now reference ${n.entityName ?? n.entityId} instead of ${p.entityName ?? p.entityId}`);
  } else if (p.major !== null && n.major !== null && p.major !== n.major) {
    major.push(`Trait ${trait}: headers pin moved from ${pinText(p)} to ${versionText(n.label)} (new major)`);
  } else if (p.entityVersionId !== n.entityVersionId && movedBack(p.label, n.label)) {
    major.push(`Trait ${trait}: headers pin moved back from ${pinText(p)} to ${versionText(n.label)} (${OLDER})`);
  } else if (p.entityVersionId !== n.entityVersionId) {
    // Same major (newer), or a side whose major is unknown: not provably breaking.
    minor.push(`Trait ${trait}: headers pin moved from ${versionText(p.label)} to ${versionText(n.label)}`);
  }
}
