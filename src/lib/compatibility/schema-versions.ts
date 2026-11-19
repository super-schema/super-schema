/**
 * Which stored schema versions a candidate is checked against, and their files as bundles. Pure and client-safe.
 *
 * Compatibility groups follow the entity MAJOR version (Confluent's `compatibilityGroup = major_version`): a schema version is
 * checked only against earlier published versions generated from an entity version with the same MAJOR, so a deliberate breaking
 * change ships as a new MAJOR entity version. A version whose MAJOR is unknown (its entity version row is gone, or it predates
 * entity versions) belongs to every group: checking too much is safer than checking nothing.
 */
import type { SchemaVersion } from "@/types/schema-version";
import type { SchemaBundle } from "./types";

/** The files of a stored schema version, or null when there is nothing checkable (a legacy bundled `output` without a file manifest). */
export function schemaVersionBundle(version: SchemaVersion, entityId: string): SchemaBundle | null {
  if (version.files?.length) {
    const files = version.files.map((f) => ({ path: f.path, content: f.content }));
    const primary = version.primaryFile ?? version.files.find((f) => f.entityId === entityId)?.path ?? files[0].path;
    return { files, primaryFile: primary };
  }
  if (!version.output || /^===== .+ =====$/m.test(version.output)) return null;
  return { files: [{ path: "schema", content: version.output }], primaryFile: "schema" };
}

/**
 * The published (or deployed) versions of one target the candidate is compared with, newest first, and the candidate's group.
 * `majors` maps an entity version sequence to its MAJOR number.
 */
export function previousInGroup(
  candidate: SchemaVersion,
  versions: readonly SchemaVersion[],
  majors: ReadonlyMap<number, number>
): { group: number | undefined; previous: SchemaVersion[] } {
  const group = majors.get(candidate.entityVersion);
  const previous = versions
    .filter((v) => v.version < candidate.version && (v.status === "published" || v.status === "deployed"))
    .filter((v) => {
      const major = majors.get(v.entityVersion);
      return group === undefined || major === undefined || major === group;
    })
    .toSorted((a, b) => b.version - a.version);
  return { group, previous };
}
