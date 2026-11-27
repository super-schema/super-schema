import { prisma } from "@/lib/db";
import { loadEventAuthoringConfiguration } from "@/services/events/event-authoring.service";
import { describeCompatibility, isCompatibilityMode } from "@/lib/compatibility/policy";
import { entityPolicy } from "@/services/compatibility-policy.service";
import { resolveDefinitionsForDomain } from "@/lib/metadata-attributes/policy";
import type { PolicyTemplate } from "@/types/schemas/domain-policy";
import { can, readableWhere } from "@/lib/access";
import { entityCapabilities } from "@/lib/access/capabilities";
import { omitSchemaVersions } from "@/lib/access/schema-version-redaction";
import { getPrincipal } from "@/lib/access/principal";
import type { Prisma } from "@/generated/prisma/client";
import { domainLabel } from "@/lib/entity-placement";
import { toDraftVersionState } from "@/lib/entity-versioning/draft-label";
import type { ReferenceStaleness } from "@/lib/entity-versioning/referenced-versions";
import { loadReferenceStaleness } from "@/services/entity-version.service";
import { listMetadataAttributes } from "@/services/metadata-attribute.service";
import { listFieldDictionary } from "@/services/field-dictionary.service";
import { loadPickableEntities } from "@/lib/references/pickable-entities";
import type { ReplacementEntityLink } from "@/components/custom/DeprecationBanner";
import { OPERATION_DETAILS_INCLUDE, operationRecordFromRow } from "@/lib/api-operations/records";
import type { EntityWorkspaceProps } from "./entity-workspace";

const ENTITY_INCLUDE = {
  domain: true,
  product: { select: { slug: true, name: true, domainId: true } },
  latestVersion: { select: { major: true, minor: true, patch: true, stage: true } },
  // The open snapshot (at most one per entity): the header names it when there is one.
  versions: { where: { stage: "SNAPSHOT" as const }, select: { major: true, minor: true, patch: true }, take: 1 },
  fields: { orderBy: { sortOrder: "asc" as const } },
  services: {
    include: {
      operations: {
        include: OPERATION_DETAILS_INCLUDE,
        orderBy: { createdAt: "asc" as const },
      },
    },
  },
};

export interface EntityScope {
  slugOrId: string;
  /** The product the entity lives in, or `null` for a tenant-level (Enterprise) entity. */
  productId: string | null;
  tenantId: string;
}

/**
 * Find one entity by slug first (human-readable URL), then by cuid (backward-compatible /
 * legacy links), scoped to its placement. A product-level entity is scoped by `productId`
 * and `tenantId`; a tenant-level entity (`productId: null`) must also have `domainId: null`,
 * the same predicate the Enterprise list and reference-target queries use. Slugs repeat
 * across products and tenants, so every entity page resolves through this scoped lookup.
 */
export async function findEntityInScope<I extends Prisma.EntityInclude>(
  scope: EntityScope,
  include: I
) {
  const { slugOrId, productId, tenantId } = scope;
  const placement =
    productId === null
      ? { productId: null, domainId: null, tenantId }
      : { productId, tenantId };

  return (
    (await prisma.entity.findFirst({ where: { slug: slugOrId, ...placement }, include })) ??
    (await prisma.entity.findFirst({ where: { id: slugOrId, ...placement }, include }))
  );
}

/**
 * Resolve the entity a deprecated entity names as its replacement, within the same
 * tenant, so the banner can link it. Null when none is named, the entity is not
 * deprecated (no banner), or the named id matches nothing in the tenant.
 */
async function loadReplacementEntity(
  entity: { status: string; metadata: unknown },
  tenantId: string,
  readable: Prisma.EntityWhereInput
): Promise<ReplacementEntityLink | null> {
  if (entity.status !== "DEPRECATED") return null;
  const replacementId = (
    entity.metadata as { deprecation?: { replacementEntityId?: string | null } } | null
  )?.deprecation?.replacementEntityId;
  if (!replacementId) return null;

  // Only an entity the caller may read is named on the banner (its name is shown to them): one they may not is as good as none.
  const replacement = await prisma.entity.findFirst({
    where: { ...readable, id: replacementId, tenantId },
    select: {
      name: true,
      slug: true,
      domain: { select: { slug: true } },
      product: { select: { slug: true } },
    },
  });
  if (!replacement) return null;
  return {
    name: replacement.name,
    slug: replacement.slug,
    domainSlug: replacement.domain?.slug ?? null,
    productSlug: replacement.product?.slug ?? null,
  };
}

/**
 * The references of the entity's latest published version that have fallen behind (feeds the alerts). A lookup that fails is logged and
 * reads as none: an alert is never worth the entity page.
 */
async function loadStaleReferences(entityId: string): Promise<ReferenceStaleness[]> {
  try {
    const stale = await loadReferenceStaleness(prisma, entityId);
    return stale.success ? stale.data : [];
  } catch (e: unknown) {
    console.error("[loadEntityWorkspace] reference staleness lookup failed", e);
    return [];
  }
}

/** The tenant's attribute definitions (feeds the attribute alerts). A lookup that fails reads as none: an alert is never worth the entity page. */
async function loadFieldDictionary(tenantId: string) {
  try {
    const listed = await listFieldDictionary(tenantId);
    return listed.success ? listed.data : [];
  } catch (e: unknown) {
    console.error("[loadEntityWorkspace] field dictionary lookup failed", e);
    return [];
  }
}

async function loadMetadataAttributes(tenantId: string) {
  try {
    const listed = await listMetadataAttributes(tenantId);
    return listed.success ? listed.data : [];
  } catch (e: unknown) {
    console.error("[loadEntityWorkspace] metadata attribute lookup failed", e);
    return [];
  }
}

/**
 * Load everything EntityWorkspace renders for one entity, resolved through
 * `findEntityInScope`. Returns `null` when nothing matches, so callers decide how to 404.
 */
export async function loadEntityWorkspace(where: EntityScope): Promise<{ props: EntityWorkspaceProps } | null> {
  const { productId } = where;

  const entity = await findEntityInScope(where, ENTITY_INCLUDE);

  if (!entity) return null;

  // The caller must be able to READ this entity (a role covering its tenant, domain and product): an entity they cannot see is a missing one
  // (the page answers 404), and the same decision gives the workspace what its controls may offer. Decided before anything else is loaded.
  const principal = await getPrincipal();
  const place = { tenantId: entity.tenantId, domainId: entity.domainId ?? entity.product?.domainId ?? null, productId: entity.productId };
  if (!principal || !can(principal.assignments, "entity.read", place)) return null;

  // Tenant-level entities have no domain and therefore no domain policy.
  const domainPolicy =
    (entity.domain as { policyTemplate?: Record<string, unknown> } | null)
      ?.policyTemplate ?? null;

  const readable = readableWhere(principal.assignments, "entity.read", where.tenantId);
  const replacementEntity = await loadReplacementEntity(entity, where.tenantId, readable);
  const referenceStaleness = await loadStaleReferences(entity.id);
  // Per target, the entity version its newest generated schema was made from (numbers only: the files stay out of the page, KD-046).
  const latestGenerated: Record<string, number> = {};
  for (const row of await prisma.schemaVersionRecord.findMany({ where: { entityId: entity.id }, select: { target: true, entityVersion: true }, orderBy: { version: "desc" } })) {
    latestGenerated[row.target] ??= row.entityVersion;
  }
  // Definitions as this entity's domain resolves them (its `requiredWhen` overrides), so the alerts follow the domain policy.
  const metadataAttributes = resolveDefinitionsForDomain(await loadMetadataAttributes(where.tenantId), domainPolicy as PolicyTemplate | null);
  const [fieldDictionary, authoring, compatibilityPolicy] = await Promise.all([
    loadFieldDictionary(where.tenantId),
    loadEventAuthoringConfiguration(where.tenantId),
    entityPolicy(prisma, entity.id),
  ]);
  // The entity's own mode (null = inherit), and what applies to it now with the level it comes from.
  const ownMode = (entity.metadata as { compatibility?: unknown } | null)?.compatibility;
  // The entities of THIS tenant (the scope's tenant, never the client's) a reference field can be pointed at, for the type picker.
  // ... and only those the caller may read.
  const referenceTargets = await loadPickableEntities(prisma, where.tenantId, readable);

  return {
    props: {
      apisEnabled: authoring.apis === true,
      compatibility: {
        own: isCompatibilityMode(ownMode) ? ownMode : null,
        effective: describeCompatibility(compatibilityPolicy ?? { mode: null, source: null }),
      },
      referenceStaleness,
      latestGenerated,
      metadataAttributes,
      fieldDictionary,
      referenceTargets,
      capabilities: entityCapabilities(principal.assignments, place),
      level: productId === null ? "TENANT" : "PRODUCT",
      entity: {
        id: entity.id,
        name: entity.name,
        slug: entity.slug,
        description: entity.description,
        status: entity.status,
        version: entity.version,
        domainId: entity.domainId,
        domainName: domainLabel(entity.domain),
        domainSlug: entity.domain?.slug ?? null,
        productSlug: entity.product?.slug ?? null,
        productName: entity.product?.name ?? null,
        // The stored generated schemas are not part of the page (the Schemas tab asks for them through `getSchemaVersionsAction`, which redacts them for
        // the reader): they would put the files of every entity of a closure, a wider role's included, into the page a reader of this entity receives (KD-046).
        metadata: omitSchemaVersions(entity.metadata) as Record<string, unknown> | null,
        ...toDraftVersionState({ hasUnpublishedChanges: entity.hasUnpublishedChanges, latestVersion: entity.latestVersion, openSnapshot: entity.versions[0] ?? null }),
      },
      domainPolicy: domainPolicy as Record<string, unknown> | null,
      fields: entity.fields.map((f) => ({
        id: f.id,
        slug: f.slug,
        name: f.name,
        type: f.type,
        precision: f.precision,
        scale: f.scale,
        nullable: f.nullable,
        isKey: f.isKey,
        fieldNumber: f.fieldNumber,
        description: f.description,
        classification: f.classification,
        aliases: f.aliases,
        decorators: f.decorators as Record<string, unknown>,
        sortOrder: f.sortOrder,
      })),
      replacementEntity,
      apiServiceId: entity.services[0]?.id ?? null,
      apiService: entity.services[0]
        ? { id: entity.services[0].id, name: entity.services[0].name, basePath: entity.services[0].basePath }
        : null,
      apiOperations: entity.services.flatMap((service) =>
        service.operations.map((op) => operationRecordFromRow({ ...op, serviceId: service.id }))
      ),
    },
  };
}
