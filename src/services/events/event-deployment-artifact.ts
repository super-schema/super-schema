import type { ServiceContext } from "@/types/service-context";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { digest, validateFiles } from "@/lib/deployments/artifact";
import { DeliveryError, type ArtifactBundle } from "@/lib/deployments/contracts";
import { prisma } from "@/lib/db";
import { eventExamplesFile, exampleFileName, kebabName, logicalSourceName, versionDir, type LayoutContext } from "@/lib/repository-layout";
import { loadLevelConfigs } from "../deployment-layout.service";
import { stringify } from "yaml";

/** The positional schema name of an event (kebab-case of its name), with a deployment-facing error. */
export function eventSchemaName(name: string): string {
  try { return kebabName(name); } catch (e) { throw new DeliveryError(`Rename this event before deploying: ${(e as Error).message}`); }
}

/**
 * The positional schema slug of an event for non-Git uses (artifacts, code generation packages): its kebab-case name, else a
 * stable id-based fallback for names that have none. Git delivery enforces the real name through {@link eventSchemaName}.
 */
export function eventSchemaSlug(event: { id: string; name: string }): string {
  try { return kebabName(event.name); } catch { return `event-${event.id.toLowerCase()}`; }
}

/** Versions that can be deployed or recorded: releases and the open snapshot (the release candidate). */
export async function deployableEventVersions(eventId: string, ctx: ServiceContext) {
  return ctx.prisma.eventSpecVersion.findMany({
    where: { eventSpecId: eventId, stage: { in: ["RELEASED", "SNAPSHOT"] } }, orderBy: { sequence: "desc" },
    select: { id: true, stage: true, major: true, minor: true, patch: true, sequence: true, publishedAt: true },
  });
}

/** Deploy the frozen published (release or snapshot) AsyncAPI, with current internal-attribute filtering, never the working draft. */
export async function freezeEventArtifact(
  event: { id: string; productId: string | null; name: string; tenant: { slug: string; eventAuthoring?: unknown }; domain: { slug: string } | null; product: { slug: string } | null },
  sequence: number, ctx: ServiceContext,
): Promise<ArtifactBundle> {
  if (!event.productId || !event.domain || !event.product) throw new DeliveryError("Assign this event to a product before deployment");
  const version = (await deployableEventVersions(event.id, ctx)).find((v) => v.sequence === sequence);
  if (!version) throw new DeliveryError("Choose a released or snapshot event version before deploying");
  const versionLabel = formatVersionLabel(version, version.stage);
  // Git needs the kebab-case name (enforced by eventLayoutContext); other deliveries keep a stable fallback for names without one.
  const schema = eventSchemaSlug(event);
  const authoring = event.tenant.eventAuthoring as { singleChannel?: unknown } | null | undefined;
  if (authoring?.singleChannel === true) {
    const stored = await ctx.prisma.eventSpecVersion.findFirst({ where: { eventSpecId: event.id, sequence }, select: { sourceDocument: true } });
    const channels = (stored?.sourceDocument as { channels?: unknown[] } | null)?.channels;
    if (Array.isArray(channels) && channels.length > 1) throw new DeliveryError(`This tenant allows one channel per event; ${event.name} declares ${channels.length}`);
  }
  const { emitEventStoredVersion } = await import("./event-emit.service");
  const emitted = await emitEventStoredVersion(event.id, event.productId, versionLabel, ctx);
  if (!emitted.success) throw new DeliveryError("The published event artifact could not be read");
  const files = [
    { path: "asyncapi.json", content: emitted.data.json },
    { path: "asyncapi.yaml", content: emitted.data.yaml },
  ];
  validateFiles(files);
  return {
    subjectKind: "event", versionLabel,
    entity: { id: event.id, name: event.name, tenant: event.tenant.slug, domain: event.domain.slug, product: event.product.slug, schema },
    format: "asyncapi", version: sequence, sourceEntityVersion: sequence, generatedAt: version.publishedAt.toISOString(),
    files, primaryFile: "asyncapi.yaml", contentHash: digest(files),
    // Published AsyncAPI embeds its frozen payload schemas; delivery does not resolve live entity drafts.
    referenceEntityIds: [],
  };
}

type StoredMessage = { key?: unknown; payload?: { entityId?: unknown; entityVersionId?: unknown }; examples?: { name?: string; summary?: string; headers?: unknown; payload?: unknown }[] };

/**
 * Git layout inputs of an event version: level configuration, the source document as its logical form
 * (`.superschema/<schema>.event-source.yaml`), message examples (`<schema>.example.yaml`) and each message's payload contract path.
 */
export async function eventLayoutContext(event: { id: string; name: string; tenantId: string; domainId: string | null; productId: string | null; tenant: { slug: string } }, sequence: number): Promise<LayoutContext> {
  if (!event.domainId || !event.productId) throw new DeliveryError("Assign this event to a product before deployment");
  const schema = eventSchemaName(event.name);
  const version = await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: event.id, sequence }, select: { id: true, sourceDocument: true } });
  if (!version) throw new DeliveryError("The selected event version was not found");
  const document = (version.sourceDocument ?? {}) as { messages?: StoredMessage[] };
  const messages = (Array.isArray(document.messages) ? document.messages : []).filter((m): m is StoredMessage & { key: string } => typeof m?.key === "string");
  // Pinned entity versions: the message's own pin, else the version the published event references for that entity.
  const refs = await prisma.schemaReference.findMany({ where: { fromKind: "EVENT_SPEC_VERSION", fromId: version.id, toKind: "ENTITY_VERSION" }, select: { toId: true } });
  const pinIds = messages.map((m) => (typeof m.payload?.entityVersionId === "string" ? m.payload.entityVersionId : undefined)).filter((id): id is string => !!id);
  const versions = await prisma.entityVersion.findMany({
    where: { id: { in: [...new Set([...pinIds, ...refs.map((r) => r.toId)])] } },
    select: { id: true, entityId: true, major: true, minor: true, patch: true, stage: true, entity: { select: { slug: true, domain: { select: { slug: true } }, product: { select: { slug: true } } } } },
  });
  const byId = new Map(versions.map((v) => [v.id, v]));
  const byEntity = new Map(versions.map((v) => [v.entityId, v]));
  const eventPins: Record<string, string> = {};
  for (const m of messages) {
    const pinned = typeof m.payload?.entityVersionId === "string" ? byId.get(m.payload.entityVersionId) : undefined;
    const v = pinned ?? (typeof m.payload?.entityId === "string" ? byEntity.get(m.payload.entityId) : undefined);
    if (!v?.entity.domain || !v.entity.product) continue;
    eventPins[m.key] = versionDir(undefined, { tenant: event.tenant.slug, domain: v.entity.domain.slug, product: v.entity.product.slug, schema: v.entity.slug }, formatVersionLabel(v, v.stage));
  }
  const examples = eventExamplesFile(messages);
  return {
    levels: await loadLevelConfigs({ tenantId: event.tenantId, domainId: event.domainId, productId: event.productId, kind: "Event", eventSpecId: event.id }),
    logical: [{ path: logicalSourceName(schema, "event-source"), content: stringify(version.sourceDocument, { lineWidth: 0 }) }],
    ...(examples ? { files: [{ path: exampleFileName(schema), content: examples }] } : {}),
    eventPins,
  };
}
