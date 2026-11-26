import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import type { LevelScope } from "@/lib/levels";
import { isBundledTrait, propertySummary, type PropertySummaryRow } from "@/lib/events/bundled-traits";
import { entitySourceFormat } from "@/lib/events/document/representation";
import { isJsonObject } from "@/lib/events/inputs";
import type { JsonObject, TraitKind } from "@/lib/events/types";
import { assetHref } from "@/lib/navigation/asset-href";
import { loadPublishedTargets } from "@/services/schema-versions.store";
import type { PayloadFormat } from "@/lib/event-specs/types";
import type { EntityOption, VersionOption } from "./shared/EntityPinPicker";

/**
 * Server-side option loaders for the event pickers. Every loader takes the tenant derived from the
 * server context (`resolveProductRoute` / `resolveLevelRoute`) — never an id from the client — and
 * filters every query by it, so a forged product id can never surface another tenant's records.
 */

const OWNER_SELECT = { domain: { select: { name: true } }, product: { select: { name: true } } } as const;
type OwnerRow = { domain: { name: string } | null; product: { name: string } | null };

export function ownerLabel(row: OwnerRow): string {
  if (row.domain && row.product) return `${row.domain.name} / ${row.product.name}`;
  return row.domain ? row.domain.name : "Enterprise";
}

/** The generated-schema targets that are message payload representations (the target key is the format). */
const PAYLOAD_TARGETS: readonly PayloadFormat[] = ["avro", "json-schema", "protobuf"];

export async function loadEntityOptions(tenantId: string, readable: Prisma.EntityWhereInput = {}): Promise<EntityOption[]> {
  // `readable` restricts the options to the entities the CALLER may read (readableWhere(assignments, "entity.read", tenantId)): a role scoped to one domain is not
  // offered another domain's entity names. Left out, every entity of the tenant is offered (a caller that has already decided).
  const rows = await prisma.entity.findMany({
    where: { ...readable, tenantId },
    orderBy: { name: "asc" },
    select: {
      id: true, name: true, slug: true, latestVersionId: true, metadata: true, latestVersion: { select: { major: true, minor: true, patch: true, stage: true } },
      versions: { select: { id: true, sequence: true, major: true, minor: true, patch: true, stage: true } },
      domainId: true, productId: true,
      domain: { select: { name: true, slug: true } }, product: { select: { name: true, slug: true } },
    },
  });
  const published = await loadPublishedTargets(prisma, rows.map((r) => r.id));
  return rows.map((r) => {
    const sourceFormat = entitySourceFormat(r.metadata);
    return {
      id: r.id, name: r.name, ownerLabel: ownerLabel(r), latestVersionId: r.latestVersionId, domainId: r.domainId, productId: r.productId,
      latestVersionLabel: r.latestVersion ? formatVersionLabel(r.latestVersion, r.latestVersion.stage) : null,
      versionLabels: Object.fromEntries(r.versions.map((v) => [v.id, formatVersionLabel(v, v.stage)])),
      href: assetHref({ kind: "entity", slug: r.slug, domainSlug: r.domain?.slug ?? null, productSlug: r.product?.slug ?? null }),
      generatedFormats: Object.fromEntries(r.versions.map((v) => [v.id, PAYLOAD_TARGETS.filter((f) => published.get(r.id)?.get(v.sequence)?.has(f))])),
      ...(sourceFormat && { sourceFormat }),
    };
  });
}

/**
 * Published versions of one entity, newest first, for the pin picker's version list. The entity id comes
 * from the client, so it is only honoured inside `tenantId`: an entity of another tenant (or an unknown
 * id) yields `null`, indistinguishable from "does not exist". Every stored version is pinnable: the releases
 * (immutable) and the entity's open snapshot, labelled `x.y.z_snapshot` (a release may not pin it: promote refuses
 * until the entity is promoted) — drafts are never versions.
 */
export async function loadPinnableVersions(tenantId: string, entityId: string): Promise<VersionOption[] | null> {
  if (typeof entityId !== "string" || entityId.length === 0) return null;
  const entity = await prisma.entity.findFirst({
    where: { id: entityId, tenantId },
    select: { versions: { orderBy: { sequence: "desc" }, select: { id: true, major: true, minor: true, patch: true, stage: true } } },
  });
  if (!entity) return null;
  return entity.versions.map((v) => ({ id: v.id, label: formatVersionLabel(v, v.stage) }));
}

export interface TraitOption {
  id: string;
  name: string;
  ownerLabel: string;
}

/** A trait option as `loadTraitOptions` returns it: the picker fields plus what the builder needs to SHOW the trait's message properties. */
export interface LibraryTraitSource extends TraitOption {
  /** The stored AsyncAPI trait object (inline `headers` included), so the instant code can emit the real definition. */
  spec: JsonObject;
  /** Built in (`x-bundled`): read-only everywhere, shown locked. */
  bundled: boolean;
  /** The trait's inline headers as table rows (`propertySummary`); empty for a trait without inline properties. */
  properties: PropertySummaryRow[];
  /** The trait pins a headers entity (`headersEntityVersionId`): its headers are not (all) in `spec`. */
  headersPinned: boolean;
}

/**
 * Traits visible from a level: Enterprise + that domain (product-level traits no longer exist; spec §4.3 line). `read` says which of the two the CALLER may read
 * (trait.read over the tenant / over the domain): a list they may not read is not queried, so a role at one domain is offered that domain's traits and not the
 * Enterprise ones, and a role at one product neither. Default: both (a caller that has already decided).
 */
export async function loadTraitOptions(scope: LevelScope, kind: TraitKind, read: { enterprise: boolean; domain: boolean } = { enterprise: true, domain: true }): Promise<LibraryTraitSource[]> {
  const levels = [
    ...(read.enterprise ? [{ domainId: null }] : []),
    ...(scope.domainId && read.domain ? [{ domainId: scope.domainId, productId: null }] : []),
  ];
  if (levels.length === 0) return [];
  const rows = await prisma.trait.findMany({
    where: {
      tenantId: scope.tenantId,
      kind,
      OR: levels,
    },
    orderBy: { name: "asc" },
    select: { id: true, name: true, spec: true, headersEntityVersionId: true, ...OWNER_SELECT },
  });
  return rows.map((r) => {
    const spec = isJsonObject(r.spec) ? r.spec : {};
    return { id: r.id, name: r.name, ownerLabel: ownerLabel(r), spec, bundled: isBundledTrait(spec), properties: propertySummary(spec), headersPinned: r.headersEntityVersionId !== null };
  });
}
