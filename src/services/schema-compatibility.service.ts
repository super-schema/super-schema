/**
 * Format-native compatibility of a schema version about to be published (spec
 * docs/superpowers/specs/2026-11-18-format-native-compatibility-and-subject-naming-design.md, part 1).
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { checkCompatibility, isCompatibilityFormat, type CompatibilityMode, type CompatibilityReport } from "@/lib/compatibility";
import { previousInGroup, schemaVersionBundle } from "@/lib/compatibility/schema-versions";
import { PolicyTemplateSchema } from "@/types/schemas/domain-policy";
import { entityPolicy } from "@/services/compatibility-policy.service";
import type { SchemaVersion } from "@/types/schema-version";

type Db = Pick<PrismaClient, "entity" | "entityVersion">;

/** The domain's configured mode, or null (advisory). Tolerant of malformed stored policy (read as none). */
export function domainCompatibilityMode(policyTemplate: unknown): CompatibilityMode | null {
  const parsed = PolicyTemplateSchema.safeParse(policyTemplate ?? {});
  return parsed.success ? parsed.data.compatibility ?? null : null;
}

/**
 * The report for publishing `candidate` among `versions` (all stored versions of `target`), or null when the target has no
 * format-native rules or the candidate has no checkable files. Without an effective mode (entity, product, domain or tenant) the check
 * is advisory (BACKWARD, never enforced). An enforced, incompatible report means the publish must be refused.
 */
export async function evaluateSchemaVersionCompatibility(
  db: Db,
  input: { entityId: string; target: string; candidate: SchemaVersion; versions: readonly SchemaVersion[] }
): Promise<CompatibilityReport | null> {
  const { entityId, target, candidate, versions } = input;
  if (!isCompatibilityFormat(target)) return null;
  const bundle = schemaVersionBundle(candidate, entityId);
  if (!bundle) return null;
  // The effective mode: the entity's own, else its product's, domain's or tenant's (src/lib/compatibility/policy.ts).
  const configured = (await entityPolicy(db as PrismaClient, entityId))?.mode ?? null;
  const sequences = [...new Set([candidate.entityVersion, ...versions.map((v) => v.entityVersion)])].filter((n) => Number.isInteger(n));
  const rows = sequences.length
    ? await db.entityVersion.findMany({ where: { entityId, sequence: { in: sequences } }, select: { sequence: true, major: true } })
    : [];
  const { group, previous } = previousInGroup(candidate, versions, new Map(rows.map((r) => [r.sequence, r.major])));
  return checkCompatibility({
    format: target,
    mode: configured ?? "BACKWARD",
    enforced: configured !== null,
    candidate: bundle,
    previous: previous.flatMap((v) => {
      const b = schemaVersionBundle(v, entityId);
      return b ? [{ version: v.version, bundle: b }] : [];
    }),
    group,
  });
}
