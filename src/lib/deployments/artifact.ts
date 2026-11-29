import { createHash } from "node:crypto";
import type { SchemaVersion } from "@/types/schema-version";
import type { ArtifactBundle, ArtifactFile } from "./contracts";
import { schemaSegment, segment } from "./contracts";
import { LOGICAL_DIR, renderSchemaLayout, versionDir } from "@/lib/repository-layout";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v)]));
  return value;
}
// JSONB changes key order. A plan's identity must survive a database round trip.
export const digest = (value: unknown): string => `sha256:${createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex")}`;
export const payloadHash = (content: string): string => `sha256:${createHash("sha256").update(content).digest("hex")}`;
const EXTENSIONS: Record<string, string> = { avro: ".schema.avsc", "json-schema": ".schema.json", protobuf: ".proto", bigquery: ".sql", postgresql: ".sql", spanner: ".sql", openapi3: ".yaml", "java-pojo": ".java" };

export function safePath(raw: string): string {
  if (!raw || raw.length > 1000 || raw.includes("\\") || /[\x00-\x1f\x7f:]/.test(raw) || raw.startsWith("/") || raw.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git" || /[. ]$/.test(p))) {
    throw new Error("The artifact contains an unsafe file path");
  }
  return raw;
}

export type FileLimits = { maxFiles: number; maxBytes: number };
export const DELIVERY_LIMITS: FileLimits = { maxFiles: 500, maxBytes: 10 * 1024 * 1024 };
const sizeLabel = (bytes: number) => bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MB` : `${bytes} B`;

export function validateFiles(files: readonly ArtifactFile[], limits: FileLimits = DELIVERY_LIMITS): void {
  if (!files.length || files.length > limits.maxFiles) throw new Error(`A delivery requires 1–${limits.maxFiles} complete artifact files`);
  const seen = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    const key = safePath(file.path).toLowerCase();
    if (seen.has(key) || [...seen].some((p) => p.startsWith(`${key}/`) || key.startsWith(`${p}/`))) throw new Error("Artifact file paths collide");
    seen.add(key);
    if (typeof file.content !== "string" || file.content.includes("\0")) throw new Error("Artifact content must be text");
    bytes += Buffer.byteLength(file.content);
  }
  if (bytes > limits.maxBytes) throw new Error(`The artifact exceeds the ${sizeLabel(limits.maxBytes)} delivery limit`);
}

export function freezeArtifact(entity: ArtifactBundle["entity"], format: string, version: SchemaVersion): ArtifactBundle {
  if (version.status !== "published" && version.status !== "deployed") throw new Error("Publish this schema version before deploying it");
  if (version.redacted) throw new Error("Deployment requires access to every referenced artifact");
  if (version.resolution?.entities.some((entry) => entry.ref.entityId !== entity.id && entry.source === "draft")) throw new Error("Publish referenced entities and regenerate before deploying");
  for (const name of ["tenant", "domain", "product"] as const) segment.parse(entity[name]);
  schemaSegment.parse(entity.schema);
  const files: ArtifactFile[] = version.files?.length
    ? version.files.map((file) => ({ path: file.path, content: file.content, entityId: file.entityId }))
    : [{ path: `${entity.schema}${EXTENSIONS[format] ?? ".txt"}`, content: version.output, entityId: entity.id }];
  if (!version.files?.length && /^===== .+ =====$/m.test(version.output)) throw new Error("Regenerate this legacy bundled artifact before deploying; its file manifest is missing");
  validateFiles(files);
  const primary = (version.primaryFile ? files.find((file) => file.path === version.primaryFile) : undefined) ?? files.find((file) => file.entityId === entity.id) ?? (files.length === 1 ? files[0] : undefined);
  if (!primary) throw new Error("The artifact does not identify its root schema file");
  const ordered = files.toSorted((a, b) => a.path.localeCompare(b.path));
  return { entity, format, version: version.version, sourceEntityVersion: version.entityVersion, generatedAt: version.generatedAt, files: ordered, primaryFile: primary.path, contentHash: digest(ordered.map(({ path, content }) => ({ path, content }))), referenceEntityIds: [...new Set([...(version.resolution?.entities.map((r) => r.ref.entityId) ?? []), ...files.flatMap((f) => f.entityId ? [f.entityId] : [])])].filter((id): id is string => typeof id === "string" && id !== entity.id) };
}

/** Git layout root of one contract version: `<gitRoot>/<tenant>/<domain>/<product>/<schema>/<version>` (repository-layout spec). */
export function gitArtifactRoot(entity: ArtifactBundle["entity"], version: string, gitRoot?: string): string {
  return versionDir(gitRoot, { tenant: entity.tenant, domain: entity.domain, product: entity.product, schema: entity.schema }, version);
}
/** Each format keeps its own manifest so independent targets at one contract version never overwrite each other's bookkeeping. */
export const gitManifestPath = (root: string, format: string) => `${root}/${LOGICAL_DIR}/${segment.parse(format)}.manifest.json`;

/** The complete Git file set of a frozen artifact on the positional layout (see `renderSchemaLayout`). */
export function hierarchyFiles(bundle: ArtifactBundle, version: string, gitRoot?: string): ArtifactFile[] {
  const { files } = renderSchemaLayout(bundle, version, gitRoot);
  validateFiles(files);
  return files;
}
