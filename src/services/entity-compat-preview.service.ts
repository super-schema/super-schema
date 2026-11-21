/**
 * Format-native compatibility of an entity's draft BEFORE it is published (gap report G3): the Avro, Protobuf and JSON Schema the draft
 * would generate, checked against the published schema versions of the entity's current MAJOR under its effective mode. Run when the
 * publish dialog opens and again by the publish itself, so the suggested bump and the stored version carry the verdict consumers'
 * registries will apply, instead of finding out at schema-version publish, after the entity version is already out.
 */
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { checkCompatibility, isCompatibilityFormat, type CompatibilityReport, type SchemaBundle } from "@/lib/compatibility";
import { previousInGroup, schemaVersionBundle } from "@/lib/compatibility/schema-versions";
import type { EffectiveCompatibility } from "@/lib/compatibility/policy";
import { emitClosureTarget } from "@/lib/emission/closure-generation";
import type { Closure } from "@/lib/typespec-official/closure-emit";
import type { SchemaVersion, SchemaVersionsMap } from "@/types/schema-version";

type Db = PrismaClient | Prisma.TransactionClient;

export interface DraftCompatibilityInput {
  entityId: string;
  /** The entity's metadata (its stored `schemaVersions`). */
  metadata: unknown;
  /** The closure the publish freezes: the draft at its saved rows, references at their published versions or pins. */
  closure: Closure;
  /** The latest release: its MAJOR is the group the draft is checked in, its sequence identifies it among the schema versions. */
  latestRelease: { major: number; sequence: number } | null;
  policy: EffectiveCompatibility;
}

export interface DraftCompatibility {
  /** The targets the entity is generated for (any schema version stored), for the bump heuristics. */
  targets: string[];
  /** Per Avro / Protobuf / JSON Schema target that has a published version in the current MAJOR. */
  reports: Record<string, CompatibilityReport>;
  /** Targets whose draft could not be generated: reported, never blocking (the schema tab says why). */
  notes: string[];
}

const published = (v: SchemaVersion) => v.status === "published" || v.status === "deployed";

/** The schema versions stored on the entity, per target. */
export function schemaVersionsOf(metadata: unknown): SchemaVersionsMap {
  const map = metadata && typeof metadata === "object" ? (metadata as { schemaVersions?: unknown }).schemaVersions : undefined;
  return map && typeof map === "object" ? (map as SchemaVersionsMap) : {};
}

export async function checkDraftCompatibility(db: Db, input: DraftCompatibilityInput): Promise<DraftCompatibility> {
  const versions = schemaVersionsOf(input.metadata);
  const targets = Object.keys(versions).filter((t) => (versions[t] ?? []).length > 0);
  const reports: Record<string, CompatibilityReport> = {};
  const notes: string[] = [];
  if (!input.latestRelease) return { targets, reports, notes };

  const candidatesTargets = targets.filter((t) => isCompatibilityFormat(t) && (versions[t] ?? []).some(published));
  if (candidatesTargets.length === 0) return { targets, reports, notes };

  const sequences = [...new Set(candidatesTargets.flatMap((t) => (versions[t] ?? []).map((v) => v.entityVersion)))].filter(Number.isInteger);
  const rows = sequences.length
    ? await db.entityVersion.findMany({ where: { entityId: input.entityId, sequence: { in: sequences } }, select: { sequence: true, major: true } })
    : [];
  const majors = new Map(rows.map((r) => [r.sequence, r.major]));
  // The draft would be the next version in the latest release's MAJOR (a MAJOR bump starts a new group, which nothing constrains).
  majors.set(Number.MAX_SAFE_INTEGER, input.latestRelease.major);

  for (const target of candidatesTargets) {
    if (!isCompatibilityFormat(target)) continue;
    const draft = { version: Number.MAX_SAFE_INTEGER, status: "draft", entityVersion: Number.MAX_SAFE_INTEGER, output: "", generatedAt: "" } as SchemaVersion;
    const { group, previous } = previousInGroup(draft, (versions[target] ?? []).filter(published), majors);
    const bundles = previous.flatMap((v) => {
      const b = schemaVersionBundle(v, input.entityId);
      return b ? [{ version: v.version, bundle: b }] : [];
    });
    if (bundles.length === 0) continue;
    const emitted = await emitClosureTarget(input.closure, target);
    if (emitted.validationStatus === "INVALID" || !emitted.files?.length) {
      notes.push(`${target}: the draft could not be generated, so its compatibility was not checked (${emitted.errors[0]?.message ?? "no output"}).`);
      continue;
    }
    const rootId = input.closure.root?.entityId ?? input.entityId;
    const candidate: SchemaBundle = {
      files: emitted.files.map((f) => ({ path: f.path, content: f.content })),
      primaryFile: emitted.primaryFile ?? emitted.files.find((f) => f.entityId === rootId)?.path ?? emitted.files[0].path,
    };
    reports[target] = checkCompatibility({
      format: target,
      mode: input.policy.mode ?? "BACKWARD",
      enforced: input.policy.mode !== null,
      candidate,
      previous: bundles,
      group,
    });
  }
  return { targets, reports, notes };
}
