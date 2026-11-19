import "server-only";
import { prisma } from "@/lib/db";
import { parseTenantCodegen } from "@/lib/codegen/settings";
import { kebabName, logicalSourceName, type LayoutContext, type LevelConfigs, type ReferenceContext, type CodegenGeneratorLevel } from "@/lib/repository-layout";
import type { ArtifactFile } from "@/lib/deployments/contracts";
import type { SchemaVersionResolution } from "@/types/schema-version";
import { formatVersionLabel, parseVersionLabel } from "@/lib/entity-versioning/version-math";
import { DeliveryError } from "@/lib/deployments/contracts";

const object = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** Level configuration of a deployed schema: what a user set at each level of the hierarchy in Super Schema (layout spec). */
export async function loadLevelConfigs(subject: { tenantId: string; domainId: string; productId: string; kind: "Entity" | "Event"; entityId?: string; eventSpecId?: string }): Promise<LevelConfigs> {
  const [tenant, domain, product, overrides] = await Promise.all([
    prisma.tenant.findUniqueOrThrow({ where: { id: subject.tenantId }, select: { name: true, description: true, eventAuthoring: true, deploymentCodeGenerators: true } }),
    prisma.domain.findUniqueOrThrow({ where: { id: subject.domainId }, select: { name: true, description: true, policyTemplate: true } }),
    prisma.product.findUniqueOrThrow({ where: { id: subject.productId }, select: { name: true, description: true, ownerTeam: true, engineeringLead: true, manager: true, tier: { select: { name: true } } } }),
    prisma.codegenPackageOverride.findMany({ where: subject.eventSpecId ? { eventSpecId: subject.eventSpecId } : { entityId: subject.entityId ?? "" }, select: { language: true, packageName: true }, orderBy: { language: "asc" } }),
  ]);
  const codegen = parseTenantCodegen(tenant.deploymentCodeGenerators);
  const ids = [...new Set([...Object.keys(codegen.enabled), ...Object.keys(codegen.defaults), ...Object.keys(codegen.locked)])].sort();
  const generators: Record<string, CodegenGeneratorLevel> = Object.fromEntries(ids.map((id) => [id, { enabled: codegen.enabled[id], defaults: codegen.defaults[id], locked: codegen.locked[id] }]));
  return {
    tenant: { name: tenant.name, description: tenant.description, eventAuthoring: object(tenant.eventAuthoring), codegen: { packagePattern: codegen.packagePattern, generators } },
    domain: { name: domain.name, description: domain.description, policyTemplate: domain.policyTemplate ?? undefined },
    product: { name: product.name, description: product.description, owners: { team: product.ownerTeam, engineeringLead: product.engineeringLead, manager: product.manager }, tier: product.tier?.name },
    schema: { kind: subject.kind, codegen: { packages: Object.fromEntries(overrides.map((o) => [o.language, o.packageName])) } },
  };
}

/** `.superschema/<schema>.tsp`: the TypeSpec source of the entity version an artifact was generated from. */
async function entitySource(entityId: string, where: { sequence: number } | { label: string }, schema: string): Promise<ArtifactFile[]> {
  let version;
  if ("sequence" in where) version = await prisma.entityVersion.findUnique({ where: { entityId_sequence: { entityId, sequence: where.sequence } }, select: { resolvedSource: true } });
  else {
    const parsed = parseVersionLabel(where.label);
    if (!parsed.success) return [];
    const { major, minor, patch } = parsed.data;
    version = await prisma.entityVersion.findUnique({ where: { entityId_major_minor_patch: { entityId, major, minor, patch: patch ?? 0 } }, select: { resolvedSource: true } });
  }
  return version?.resolvedSource ? [{ path: logicalSourceName(schema, "tsp"), content: version.resolvedSource.endsWith("\n") ? version.resolvedSource : `${version.resolvedSource}\n` }] : [];
}

/** Identity (slugs), version and logical source of every entity an artifact references, from its frozen resolution. */
export async function referenceContexts(rootId: string, tenantSlug: string, entries: readonly { entityId: string; version?: string }[]): Promise<ReferenceContext[]> {
  const wanted = entries.filter((e) => e.entityId !== rootId && e.version);
  if (!wanted.length) return [];
  const rows = await prisma.entity.findMany({ where: { id: { in: wanted.map((e) => e.entityId) } }, select: { id: true, slug: true, domain: { select: { slug: true } }, product: { select: { slug: true } } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const found = await Promise.all(wanted.map(async (entry): Promise<ReferenceContext | null> => {
    const row = byId.get(entry.entityId);
    if (!row?.domain || !row.product) return null;
    return { entityId: row.id, identity: { tenant: tenantSlug, domain: row.domain.slug, product: row.product.slug, schema: row.slug }, version: entry.version!, logical: await entitySource(row.id, { label: entry.version! }, row.slug) };
  }));
  return found.filter((c): c is ReferenceContext => c !== null).toSorted((a, b) => a.entityId.localeCompare(b.entityId));
}

/** Everything the Git layout of an entity artifact needs besides its frozen files. */
export async function entityLayoutContext(entity: { id: string; slug: string; tenantId: string; domainId: string; productId: string; tenant: { slug: string } }, entityVersion: number, resolution: SchemaVersionResolution | undefined): Promise<LayoutContext> {
  const refs = (resolution?.entities ?? []).flatMap((e) => (e.ref.entityId ? [{ entityId: e.ref.entityId, version: e.version }] : []));
  const [levels, logical, references] = await Promise.all([
    loadLevelConfigs({ tenantId: entity.tenantId, domainId: entity.domainId, productId: entity.productId, kind: "Entity", entityId: entity.id }),
    entitySource(entity.id, { sequence: entityVersion }, entity.slug),
    referenceContexts(entity.id, entity.tenant.slug, refs),
  ]);
  return { levels, logical, references };
}

/**
 * One object per schema directory: `<product>/<schema>/` belongs to the entity with that slug or the event whose name has that
 * kebab-case form. A second object resolving to it would interleave versions and flip `<schema>.yaml`.
 */
export async function assertSchemaDirectoryAvailable(productId: string, schema: string, self: { kind: "entity" | "event"; id: string }): Promise<void> {
  const entity = await prisma.entity.findFirst({ where: { productId, slug: schema, ...(self.kind === "entity" ? { id: { not: self.id } } : {}) }, select: { name: true } });
  if (entity) throw new DeliveryError(`${entity.name} already uses the schema directory ${schema}/; rename one of them`);
  const events = await prisma.eventSpec.findMany({ where: { productId, ...(self.kind === "event" ? { id: { not: self.id } } : {}) }, select: { name: true } });
  const event = events.find((e) => { try { return kebabName(e.name) === schema; } catch { return false; } });
  if (event) throw new DeliveryError(`${event.name} already uses the schema directory ${schema}/; rename one of them`);
}

/** The label of the entity version an artifact was generated from ("1.0.0", "1.1.0_snapshot"); undefined for legacy artifacts. */
export async function entityVersionLabel(entityId: string, sequence: number): Promise<string | undefined> {
  const v = await prisma.entityVersion.findUnique({ where: { entityId_sequence: { entityId, sequence } }, select: { major: true, minor: true, patch: true, stage: true } });
  return v ? formatVersionLabel(v, v.stage) : undefined;
}
