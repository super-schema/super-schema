import { prisma } from "@/lib/db";
import { ctxCan } from "@/lib/access/context";
import { withAudit } from "@/lib/audit";
import { DeliveryError } from "@/lib/deployments/errors";
import { PACKAGE_LANGUAGES, packageFor, type PackageContext, type PackageLanguage } from "@/lib/codegen/packages";
import { parseTenantCodegen, type CodeGeneratorSettings, type DerivedPackages } from "@/lib/codegen/settings";
import type { ServiceContext } from "@/types/service-context";

/**
 * Packages of generated code. Every schema an event version uses (the event itself and each entity it reaches through its
 * pins) has a package per language: its own override, else the tenant pattern over its place in the hierarchy. Shared
 * entities therefore keep their owner's package in every PR.
 */
type Owner = { kind: "event" | "entity"; id: string; name: string; location: string; ctx: PackageContext; tenantId: string; domainId: string | null; productId: string | null; overrides: Partial<Record<PackageLanguage, string>> };
export type CodegenOwnerView = { kind: "event" | "entity"; id: string; name: string; location: string; canEdit: boolean; packages: Record<PackageLanguage, { value: string; overridden: boolean }> };
export type EventCodegenPackages = { owners: CodegenOwnerView[]; payloadOwnerId: string | null };

const asError = (message: string): never => { throw new DeliveryError(message); };
/** "OrderPlaced" → "order-placed", the slug form package segments are built from. */
const kebab = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "event";

async function ownedEvent(eventId: string, productId: string, ctx: ServiceContext, action: "deploy.read" | "deploy.run") {
  const event = await prisma.eventSpec.findUnique({ where: { id: eventId }, include: { tenant: true, domain: true, product: true } });
  if (!event || event.productId !== productId || !ctxCan(ctx, action, event)) return asError("Event not found or deployment access denied");
  return event;
}

type MessagePin = { key?: unknown; payload?: { entityId?: unknown } };
async function ownersOf(event: Awaited<ReturnType<typeof ownedEvent>>, sequence: number): Promise<{ owners: Owner[]; payloadEntityByMessage: Record<string, string> }> {
  const version = await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: event.id, sequence }, select: { id: true, sourceDocument: true } });
  if (!version) return asError("The selected event version was not found");
  // Every entity version reachable from the event version (payloads, headers, keys and their nested references).
  const seen = new Set<string>();
  let frontier = (await prisma.schemaReference.findMany({ where: { fromKind: "EVENT_SPEC_VERSION", fromId: version.id, toKind: "ENTITY_VERSION" }, select: { toId: true } })).map((r) => r.toId);
  while (frontier.length) {
    frontier = frontier.filter((id) => !seen.has(id));
    frontier.forEach((id) => seen.add(id));
    if (!frontier.length) break;
    frontier = (await prisma.schemaReference.findMany({ where: { fromKind: "ENTITY_VERSION", fromId: { in: frontier }, toKind: "ENTITY_VERSION" }, select: { toId: true } })).map((r) => r.toId);
  }
  const versions = await prisma.entityVersion.findMany({ where: { id: { in: [...seen] } }, select: { entity: { select: { id: true, name: true, slug: true, tenantId: true, domainId: true, productId: true, domain: { select: { slug: true, name: true } }, product: { select: { slug: true, name: true } } } } } });
  const entities = [...new Map(versions.map((v) => [v.entity.id, v.entity])).values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const ids = [event.id, ...entities.map((e) => e.id)];
  const overrides = await prisma.codegenPackageOverride.findMany({ where: { OR: [{ eventSpecId: event.id }, { entityId: { in: ids } }] } });
  const overridesFor = (kind: "event" | "entity", id: string) => Object.fromEntries(overrides.filter((o) => (kind === "event" ? o.eventSpecId : o.entityId) === id).map((o) => [o.language, o.packageName]));
  const tenant = event.tenant.slug;
  const eventOwner: Owner = {
    kind: "event", id: event.id, name: event.name, location: [event.domain?.name, event.product?.name].filter(Boolean).join(" / "),
    ctx: { tenant, domain: event.domain?.slug ?? "shared", product: event.product?.slug ?? "shared", schema: kebab(event.name) },
    tenantId: event.tenantId, domainId: event.domainId, productId: event.productId, overrides: overridesFor("event", event.id),
  };
  const entityOwners: Owner[] = entities.map((e) => ({
    kind: "entity", id: e.id, name: e.name, location: [e.domain?.name, e.product?.name].filter(Boolean).join(" / ") || "Shared",
    ctx: { tenant, domain: e.domain?.slug ?? "shared", product: e.product?.slug ?? "shared", schema: e.slug },
    tenantId: e.tenantId, domainId: e.domainId, productId: e.productId, overrides: overridesFor("entity", e.id),
  }));
  const messages = Array.isArray((version.sourceDocument as { messages?: unknown })?.messages) ? (version.sourceDocument as { messages: MessagePin[] }).messages : [];
  const payloadEntityByMessage = Object.fromEntries(messages.flatMap((m) => (typeof m.key === "string" && typeof m.payload?.entityId === "string" ? [[m.key, m.payload.entityId]] : [])));
  return { owners: [eventOwner, ...entityOwners], payloadEntityByMessage };
}

const packagesOf = (owner: Owner, settings: CodeGeneratorSettings) => Object.fromEntries(PACKAGE_LANGUAGES.map((lang) => [lang, packageFor(lang, owner.ctx, { pattern: settings.packagePattern, override: owner.overrides[lang] })])) as Record<PackageLanguage, string>;

export async function getEventCodegenPackages(eventId: string, productId: string, sequence: number, ctx: ServiceContext): Promise<EventCodegenPackages> {
  const event = await ownedEvent(eventId, productId, ctx, "deploy.read");
  const { owners, payloadEntityByMessage } = await ownersOf(event, sequence);
  const settings = parseTenantCodegen(event.tenant.deploymentCodeGenerators);
  return {
    owners: owners.map((o) => {
      const packages = packagesOf(o, settings);
      return { kind: o.kind, id: o.id, name: o.name, location: o.location, canEdit: ctxCan(ctx, "deploy.run", { tenantId: o.tenantId, domainId: o.domainId, productId: o.productId }), packages: Object.fromEntries(PACKAGE_LANGUAGES.map((l) => [l, { value: packages[l], overridden: !!o.overrides[l] }])) as CodegenOwnerView["packages"] };
    }),
    payloadOwnerId: Object.values(payloadEntityByMessage)[0] ?? null,
  };
}

const PACKAGE_NAME: Record<PackageLanguage, { re: RegExp; message: string }> = {
  java: { re: /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*$/i, message: "Use a dotted package name like com.acme.events" },
  kotlin: { re: /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*$/i, message: "Use a dotted package name like com.acme.events" },
  csharp: { re: /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/, message: "Use a dotted namespace like Acme.Events" },
  php: { re: /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/, message: "Use a dotted namespace like Acme.Events" },
  go: { re: /^[a-z_][a-z0-9_]*$/, message: "A Go package is a single identifier like events" },
};

/** Set (or clear, with null) the package one schema the event uses gets in one language. Requires deploy.run on that schema's product. */
export async function saveCodegenPackageOverride(input: { eventId: string; productId: string; subject: { kind: "event" | "entity"; id: string }; language: string; packageName: string | null }, ctx: ServiceContext): Promise<{ saved: true }> {
  if (!(PACKAGE_LANGUAGES as readonly string[]).includes(input.language)) return asError("Choose a language with packages");
  const language = input.language as PackageLanguage;
  const packageName = input.packageName?.trim() || null;
  if (packageName && !PACKAGE_NAME[language].re.test(packageName)) return asError(PACKAGE_NAME[language].message);
  const event = await ownedEvent(input.eventId, input.productId, ctx, "deploy.read");
  const latest = await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: event.id }, orderBy: { sequence: "desc" }, select: { sequence: true } });
  const owner = latest ? (await ownersOf(event, latest.sequence)).owners.find((o) => o.kind === input.subject.kind && o.id === input.subject.id) : input.subject.kind === "event" && input.subject.id === event.id ? { tenantId: event.tenantId, domainId: event.domainId, productId: event.productId } : undefined;
  if (!owner) return asError("This schema is not used by the event");
  if (!ctxCan(ctx, "deploy.run", { tenantId: owner.tenantId, domainId: owner.domainId, productId: owner.productId })) return asError("Deployment access to the schema's product is required to change its package");
  const where = input.subject.kind === "event" ? { eventSpecId_language: { eventSpecId: input.subject.id, language } } : { entityId_language: { entityId: input.subject.id, language } };
  return withAudit({ action: "UPDATE", entityType: "CodegenPackageOverride", entityId: input.subject.id, tenantId: event.tenantId, userId: ctx.userId, fn: async () => {
    if (!packageName) await prisma.codegenPackageOverride.deleteMany({ where: input.subject.kind === "event" ? { eventSpecId: input.subject.id, language } : { entityId: input.subject.id, language } });
    else await prisma.codegenPackageOverride.upsert({
      where,
      create: { tenantId: event.tenantId, language, packageName, updatedBy: ctx.userId, ...(input.subject.kind === "event" ? { eventSpecId: input.subject.id } : { entityId: input.subject.id }) },
      update: { packageName, updatedBy: ctx.userId },
    });
    return { saved: true as const };
  } });
}

/** What a preview needs: derived packages for generator options, owner packages for Java types, and payload schema names. */
export async function eventCodegenPlanInputs(subject: { id: string; productId: string | null }, sequence: number, settings: CodeGeneratorSettings): Promise<{ derived: DerivedPackages; javaPackages: Record<string, string>; payloadNames: Record<string, string> }> {
  const event = await prisma.eventSpec.findUniqueOrThrow({ where: { id: subject.id }, include: { tenant: true, domain: true, product: true } });
  const { owners, payloadEntityByMessage } = await ownersOf(event, sequence);
  const eventOwner = owners[0];
  const byId = new Map(owners.filter((o) => o.kind === "entity").map((o) => [o.id, o]));
  const payloadOwner = byId.get(Object.values(payloadEntityByMessage)[0] ?? "") ?? eventOwner;
  // Schema names in the codegen document are entity names; a name shared by two reached entities stays unannotated (ambiguous).
  const counts = new Map<string, number>();
  for (const o of byId.values()) counts.set(o.name, (counts.get(o.name) ?? 0) + 1);
  return {
    derived: { event: packagesOf(eventOwner, settings), payload: packagesOf(payloadOwner, settings) },
    javaPackages: Object.fromEntries([...byId.values()].filter((o) => counts.get(o.name) === 1).map((o) => [o.name, packagesOf(o, settings).java])),
    payloadNames: Object.fromEntries(Object.entries(payloadEntityByMessage).flatMap(([key, id]) => (byId.get(id) ? [[key, byId.get(id)!.name]] : []))),
  };
}
