import { prisma } from "@/lib/db";
import { eventTitle } from "@/lib/events/identifier";
import type { EventAuthoringConfiguration } from "@/lib/events/authoring";
import { loadEventAuthoringConfiguration } from "@/services/events/event-authoring.service";
import { listMetadataAttributes } from "@/services/metadata-attribute.service";
import type { MetadataAttributeDefinition } from "@/types/schemas/metadata-attribute";
import { can, readableWhere } from "@/lib/access";
import { getPrincipal } from "@/lib/access/principal";
import { assetHref, normalizeBuilderSection, normalizeEventTab, type BuilderSection, type EventTab } from "@/lib/navigation/asset-href";
import { EVENT_SELECT, toEventDetail, type EventDetail } from "@/services/events/event.service";
import { describeCompatibility, isCompatibilityMode } from "@/lib/compatibility/policy";
import { eventPolicy } from "@/services/compatibility-policy.service";
import type { CompatibilityMode } from "@/lib/compatibility/types";
import { productCrumbs } from "@/features/events/crumbs";
import type { LibraryTraitOption } from "@/features/events/builder/EventBuilder";
import { loadEntityOptions, loadTraitOptions, type LibraryTraitSource } from "@/features/events/load-options";
import { resolveProductRoute } from "@/features/events/route-scope";
import type { Crumb } from "@/features/events/shared/EventBreadcrumb";
import type { EntityOption } from "@/features/events/shared/EntityPinPicker";
import { parseEventPlatform, type EventPlatform } from "@/types/schemas/event-platform";

export interface EventPageData {
  eventAuthoring?: EventAuthoringConfiguration;
  /** The domain's event platform (policy template): how a new channel's address and bindings are suggested. Absent = not set. */
  eventPlatform?: EventPlatform;
  event: EventDetail;
  /** The route's product (tenant-scoped): what every draft call passes as the owner. */
  productId: string;
  /** The route's domain and tenant: the entity picker starts on this product and widens to the domain or tenant. */
  domainId: string;
  tenantSlug: string;
  domainSlug: string;
  productSlug: string;
  /** Every entity of the tenant, for the payload / headers / key pins. */
  entityOptions: EntityOption[];
  /** The tenant's metadata attribute dictionary (empty when none, or when it cannot be read: the page works without it). */
  metadataAttributes?: MetadataAttributeDefinition[];
  /** The library traits the event may use (tenant level and the event's own domain), message traits first: what "Add from library" offers. */
  libraryTraits: LibraryTraitOption[];
  crumbs: Crumb[];
  /** The product's Events tab. */
  listHref: string;
  initialTab: EventTab;
  initialSection: BuilderSection;
  /** `?item=`: the key of the builder item to select; null = none. */
  initialItem: string | null;
  /** `?version=`: the published version the Versions tab opens on (a label like "1.1", not checked here); null = none. */
  initialVersion: string | null;
  /** The event's own compatibility mode (null = inherit) and what applies to it now; the Versions tab shows the control. */
  compatibility?: { own: CompatibilityMode | null; effective: string };
  /** The event a deprecation names as its replacement, when the caller may read it (name and link). */
  replacementEvent?: { id: string; name: string; href: string } | null;
}

/**
 * "Enterprise" for a tenant-level trait, "Domain · Payments" for one of the event's domain (`loadTraitOptions` labels the owner).
 * The stored definition travels with the option: `spec` (what the instant code emits), `bundled` (built in, read-only) and
 * `properties` (the table of its inline message properties).
 */
function libraryOption(option: LibraryTraitSource, kind: LibraryTraitOption["kind"]): LibraryTraitOption {
  return {
    id: option.id, name: option.name, kind, level: option.ownerLabel === "Enterprise" ? "Enterprise" : `Domain · ${option.ownerLabel}`,
    spec: option.spec, bundled: option.bundled, properties: option.properties, headersPinned: option.headersPinned,
  };
}

/** The tenant's attribute dictionary; an unreadable one is logged and the builder works without it. */
async function loadDictionary(tenantId: string): Promise<MetadataAttributeDefinition[]> {
  try {
    const listed = await listMetadataAttributes(tenantId);
    return listed.success ? listed.data : [];
  } catch (e: unknown) {
    console.error("[loadEventPage] metadata attribute lookup failed", e);
    return [];
  }
}

/**
 * `null` means 404, for every reason alike (unknown route, unknown id, another tenant's event, another product's event, a stored
 * document that is not v2), so the page cannot be used to probe what exists. `getEvent` reads by id and trusts the row, so the
 * event is looked up here inside the route's tenant AND product: an event of a sibling product (even of the same domain) is
 * not this page's. A stored v1 (catalog-id) document is only readable by the old services: it is a 404 here, logged once under
 * its id (never its name).
 */
export async function loadEventPage(params: {
  domainSlug: string; productSlug: string; eventSlug: string; tab?: string; section?: string; item?: string; version?: string;
}): Promise<EventPageData | null> {
  const route = await resolveProductRoute(params.domainSlug, params.productSlug);
  if (!route) return null;
  // The route already says the caller's roles cover this product (a role over it, its domain, the tenant or the platform); who they are is asked again here for the event
  // itself and for what the page OFFERS beside it (the entity and trait pickers: only what they may read).
  const principal = await getPrincipal();
  if (!principal) return null;
  const assignments = principal.assignments;
  if (!can(assignments, "event.read", { tenantId: route.tenantId, domainId: route.domain.id, productId: route.product.id })) return null;
  const row = await prisma.eventSpec.findFirst({
    where: { slug: params.eventSlug, tenantId: route.tenantId, productId: route.product.id },
    select: { ...EVENT_SELECT, compatibilityMode: true },
  });
  if (!row) return null;

  const detail = toEventDetail(row);
  if (!detail.success) {
    console.error(`[loadEventPage] stored document of event "${row.id}" is unreadable (${detail.error.code})`);
    return null;
  }

  // A library trait is usable from an event when it is tenant-level or of the event's own domain (never product-level: the service
  // refuses those), so the scope handed to the loader is the domain's, without the product.
  const libraryScope = { tenantId: route.tenantId, domainId: route.domain.id, productId: null };
  const readTraits = {
    enterprise: can(assignments, "trait.read", { tenantId: route.tenantId }),
    domain: can(assignments, "trait.read", { tenantId: route.tenantId, domainId: route.domain.id }),
  };
  const [entityOptions, messageTraits, operationTraits, eventAuthoring, compatibilityPolicy, domainRow] = await Promise.all([
    loadEntityOptions(route.tenantId, readableWhere(assignments, "entity.read", route.tenantId)),
    loadTraitOptions(libraryScope, "MESSAGE", readTraits),
    loadTraitOptions(libraryScope, "OPERATION", readTraits),
    loadEventAuthoringConfiguration(route.tenantId),
    eventPolicy(prisma, row.id),
    prisma.domain.findUnique({ where: { id: route.domain.id }, select: { policyTemplate: true } }),
  ]);
  const policyTemplate = domainRow?.policyTemplate;
  const eventPlatform = policyTemplate !== null && typeof policyTemplate === "object" && !Array.isArray(policyTemplate)
    ? parseEventPlatform((policyTemplate as Record<string, unknown>).eventPlatform)
    : undefined;
  const metadataAttributes = await loadDictionary(route.tenantId);
  const libraryTraits = [
    ...messageTraits.map((t) => libraryOption(t, "MESSAGE")),
    ...operationTraits.map((t) => libraryOption(t, "OPERATION")),
  ];
  const listHref = assetHref({ kind: "events", domainSlug: route.domain.slug, productSlug: route.product.slug });
  // The replacement a deprecation names: shown by name and linked, only when the caller may read it (otherwise nothing is said of it).
  const replacementId = detail.data.deprecation?.replacementEventId;
  const replacementRow = replacementId
    ? await prisma.eventSpec.findFirst({
        where: { id: replacementId, tenantId: route.tenantId },
        select: { id: true, name: true, slug: true, domainId: true, productId: true, domain: { select: { slug: true } }, product: { select: { slug: true } } },
      })
    : null;
  const replacementEvent =
    replacementRow?.domain && replacementRow.product && can(assignments, "event.read", { tenantId: route.tenantId, domainId: replacementRow.domainId, productId: replacementRow.productId })
      ? { id: replacementRow.id, name: replacementRow.name, href: assetHref({ kind: "event", slug: replacementRow.slug, domainSlug: replacementRow.domain.slug, productSlug: replacementRow.product.slug }) }
      : null;
  return {
    event: detail.data,
    eventAuthoring,
    ...(eventPlatform ? { eventPlatform } : {}),
    productId: route.product.id,
    domainId: route.domain.id,
    tenantSlug: route.tenantSlug,
    domainSlug: route.domain.slug,
    productSlug: route.product.slug,
    entityOptions,
    libraryTraits,
    metadataAttributes,
    crumbs: productCrumbs(route, { label: "Events", href: listHref }, eventTitle(detail.data.document.info.title, row.name)),
    listHref,
    initialTab: normalizeEventTab(params.tab),
    initialSection: normalizeBuilderSection(params.section),
    initialItem: params.item ? params.item : null,
    initialVersion: params.version ? params.version : null,
    compatibility: {
      own: isCompatibilityMode(row.compatibilityMode) ? row.compatibilityMode : null,
      effective: describeCompatibility(compatibilityPolicy ?? { mode: null, source: null }),
    },
    replacementEvent,
  };
}
