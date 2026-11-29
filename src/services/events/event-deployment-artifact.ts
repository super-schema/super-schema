import type { ServiceContext } from "@/types/service-context";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { requireTargetSpec } from "@/lib/schema-targets/spec-versions";
import { payloadKindOf, type PayloadKind } from "@/lib/event-specs/schema-format";
import { digest, validateFiles } from "@/lib/deployments/artifact";
import { DeliveryError, type ArtifactBundle } from "@/lib/deployments/contracts";
import { prisma } from "@/lib/db";
import { buildEventInputs, eventLogicalSources, layoutName, type EventEntityRef, type LayoutContext } from "@/lib/repository-layout";
import type { ResolvedEventSpec } from "@/lib/event-specs/types";
import { deepStripInternal } from "@/lib/metadata-attributes/deep-strip";
import { loadInternalKeys } from "../metadata-emission.service";
import { loadLevelConfigs } from "../deployment-layout.service";
import { eventRegistryNodes, type EventRegistryPlan } from "@/lib/deployments/event-registry";
import type { SubjectStrategy } from "@/lib/deployments/contracts";

/** The positional schema name of an event (its name, as written), with a deployment-facing error. */
export function eventSchemaName(name: string): string {
  try { return layoutName(name); } catch (e) { throw new DeliveryError(`Rename this event before deploying: ${(e as Error).message}`); }
}

/**
 * The positional schema slug of an event for non-Git uses (artifacts, code generation packages): its name as written, else a
 * stable id-based fallback for a name that is no usable file name. Git delivery enforces the real name through {@link eventSchemaName}.
 */
export function eventSchemaSlug(event: { id: string; name: string }): string {
  try { return layoutName(event.name); } catch { return `event-${event.id.toLowerCase()}`; }
}

/** Versions that can be deployed or recorded: releases and the open snapshot (the release candidate). */
export async function deployableEventVersions(eventId: string, ctx: ServiceContext) {
  return ctx.prisma.eventSpecVersion.findMany({
    where: { eventSpecId: eventId, stage: { in: ["RELEASED", "SNAPSHOT"] } }, orderBy: { sequence: "desc" },
    select: { id: true, stage: true, major: true, minor: true, patch: true, sequence: true, publishedAt: true },
  });
}

/**
 * "Avro 1.12.2", "JSON Schema 2020-12", "JSON Schema draft-07", "Protobuf proto3": the payload format a published AsyncAPI document
 * carries, with the version it is generated in (`spec-versions.ts`). Avro and Protobuf media types name AsyncAPI's identifiers (Avro
 * 1.9.0, Protobuf 3), not the generated version, so those two are labelled from the registry; JSON Schema names its dialect.
 */
export function payloadFormatLabel(schemaFormat: unknown): string {
  if (typeof schemaFormat !== "string") return "JSON Schema draft-07";
  if (schemaFormat.startsWith("application/vnd.apache.avro")) return requireTargetSpec("avro").label;
  if (schemaFormat.startsWith("application/vnd.google.protobuf")) return requireTargetSpec("protobuf").label;
  const version = /version=([^;]+)/.exec(schemaFormat)?.[1];
  return version ? `JSON Schema ${version}` : "JSON Schema";
}

/**
 * The payload format(s) each deployable version was published with, by version sequence: `labels` to show ("Avro 1.12.2",
 * "JSON Schema draft-07", ...; several joined with ", ") and `kinds` to decide with. The deploy panel shows the label next to the
 * version: delivery sends the published version, not the draft.
 */
export async function eventVersionPayloads(eventId: string, ctx: ServiceContext): Promise<{ labels: Record<string, string>; kinds: Record<string, PayloadKind[]> }> {
  const rows = await ctx.prisma.eventSpecVersion.findMany({ where: { eventSpecId: eventId, stage: { in: ["RELEASED", "SNAPSHOT"] } }, select: { sequence: true, document: true } });
  const labels: Record<string, string> = {}, kinds: Record<string, PayloadKind[]> = {};
  for (const r of rows) {
    const messages = (r.document as { components?: { messages?: Record<string, { payload?: { schemaFormat?: unknown } }> } } | null)?.components?.messages ?? {};
    const formats = Object.values(messages).filter((m) => m?.payload).map((m) => m.payload?.schemaFormat);
    if (!formats.length) continue;
    labels[String(r.sequence)] = [...new Set(formats.map(payloadFormatLabel))].join(", ");
    kinds[String(r.sequence)] = [...new Set(formats.map(payloadKindOf))];
  }
  return { labels, kinds };
}

/** Deploy the frozen published (release or snapshot) AsyncAPI, with current internal-attribute filtering, never the working draft. */
export async function freezeEventArtifact(
  event: { id: string; productId: string | null; name: string; tenant: { slug: string }; domain: { slug: string } | null; product: { slug: string } | null },
  sequence: number, ctx: ServiceContext,
): Promise<ArtifactBundle> {
  if (!event.productId || !event.domain || !event.product) throw new DeliveryError("Assign this event to a product before deployment");
  const version = (await deployableEventVersions(event.id, ctx)).find((v) => v.sequence === sequence);
  if (!version) throw new DeliveryError("Choose a released or snapshot event version before deploying");
  const versionLabel = formatVersionLabel(version, version.stage);
  // Git needs a usable name (enforced by eventLayoutContext); other deliveries keep a stable fallback for names without one.
  const schema = eventSchemaSlug(event);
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

type StoredMessage = { key?: unknown; payload?: { entityId?: unknown; entityVersionId?: unknown } };

/**
 * Git layout inputs of an event version (spec 2026-11-18-event-version-inputs-design.md): level configuration, the logical schema
 * (`.superschema/<event>.tsp`, or `.superschema/<event>.<message>.tsp` for each of several messages: the TypeSpec source, with its
 * metadata decorators, of the payload entity version the message is pinned to), and the event's input files — payload, headers and
 * key schema per message, the CloudEvents envelope `<event>.metadata.yaml`, one example per message — plus the annotated
 * `generated/asyncapi/<event>.event.yaml`. Built from the published `resolvedSpec`, never re-rendered. `yaml` is the published AsyncAPI.
 */
export async function eventLayoutContext(event: { id: string; name: string; tenantId: string; domainId: string | null; productId: string | null; tenant: { slug: string } }, sequence: number, yaml: string): Promise<LayoutContext> {
  if (!event.domainId || !event.productId) throw new DeliveryError("Assign this event to a product before deployment");
  const schema = eventSchemaName(event.name);
  const version = await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: event.id, sequence }, select: { id: true, sourceDocument: true, resolvedSpec: true, major: true, minor: true, patch: true, stage: true } });
  if (!version) throw new DeliveryError("The selected event version was not found");
  if (!version.resolvedSpec) throw new DeliveryError("Republish this event version to deploy it to Git");
  const document = (version.sourceDocument ?? {}) as { messages?: StoredMessage[] };
  const messages = (Array.isArray(document.messages) ? document.messages : []).filter((m): m is StoredMessage & { key: string } => typeof m?.key === "string");
  // Pinned entity versions: the message's own pin, else the version the published event references for that entity.
  const refs = await prisma.schemaReference.findMany({ where: { fromKind: "EVENT_SPEC_VERSION", fromId: version.id, toKind: "ENTITY_VERSION" }, select: { toId: true } });
  const pinIds = messages.map((m) => (typeof m.payload?.entityVersionId === "string" ? m.payload.entityVersionId : undefined)).filter((id): id is string => !!id);
  const versions = await prisma.entityVersion.findMany({
    where: { id: { in: [...new Set([...pinIds, ...refs.map((r) => r.toId)])] } },
    select: { id: true, entityId: true, major: true, minor: true, patch: true, stage: true, resolvedSource: true, entity: { select: { name: true } } },
  });
  const byId = new Map(versions.map((v) => [v.id, v]));
  const byEntity = new Map(versions.map((v) => [v.entityId, v]));
  const entities: Record<string, EventEntityRef> = {};
  const sources: Record<string, string> = {};
  for (const m of messages) {
    const pinned = typeof m.payload?.entityVersionId === "string" ? byId.get(m.payload.entityVersionId) : undefined;
    const v = pinned ?? (typeof m.payload?.entityId === "string" ? byEntity.get(m.payload.entityId) : undefined);
    if (!v) {
      if (typeof m.payload?.entityId === "string") throw new DeliveryError(`The payload entity of message ${m.key} is not pinned to a published version; republish this event version`);
      continue;
    }
    entities[m.key] = { id: v.entityId, name: v.entity.name, version: formatVersionLabel(v, v.stage) };
    if (v.resolvedSource) sources[m.key] = v.resolvedSource.endsWith("\n") ? v.resolvedSource : `${v.resolvedSource}\n`;
  }
  const internalKeys = await loadInternalKeys(event.tenantId);
  let inputs: ReturnType<typeof buildEventInputs>;
  try {
    inputs = buildEventInputs({
      event: schema, yaml, resolved: version.resolvedSpec as unknown as ResolvedEventSpec, entities,
      stripInternal: (value) => deepStripInternal(value, internalKeys),
    });
  } catch (e) {
    // Delivery reads the published version, not the draft: say which one, so a draft edited since (another representation) is not blamed.
    if (e instanceof DeliveryError) throw new DeliveryError(`Event version ${formatVersionLabel(version, version.stage)}: ${e.message}`);
    throw e;
  }
  const notes = [...inputs.notes];
  if (event.tenant.slug === "default") notes.push("The tenant slug is \"default\"; rename the tenant (Admin › Tenant › Details) before delivering to a shared catalog");
  return {
    levels: await loadLevelConfigs({ tenantId: event.tenantId, domainId: event.domainId, productId: event.productId, kind: "Event", eventSpecId: event.id }),
    logical: eventLogicalSources(schema, inputs.messages.map((m) => m.key), sources),
    files: inputs.files,
    notes,
  };
}

/**
 * Schema registry nodes of an event version: every message's value (and key) schema from the published `resolvedSpec`, with the
 * tenant's internal metadata keys removed as the published document has them, under subjects the strategy derives.
 */
export async function eventRegistryPlan(event: { id: string; tenantId: string }, sequence: number, strategy: SubjectStrategy): Promise<EventRegistryPlan> {
  const version = await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: event.id, sequence }, select: { resolvedSpec: true } });
  if (!version) throw new DeliveryError("The selected event version was not found");
  if (!version.resolvedSpec) throw new DeliveryError("Republish this event version to register its schemas");
  const internalKeys = await loadInternalKeys(event.tenantId);
  return eventRegistryNodes(version.resolvedSpec as unknown as ResolvedEventSpec, strategy, (value) => deepStripInternal(value, internalKeys));
}
