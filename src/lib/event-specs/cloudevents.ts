// src/lib/event-specs/cloudevents.ts
// The values the CloudEvents context attributes take by default for ONE message of an event, from what the event itself defines.
// One rule shared by the builder (what the UI shows) and the assembler (what `default:` emits), so the two never disagree.
import { contentTypeFor } from "@/lib/event-specs/schema-format";
import type { CloudEventsAttribute } from "@/lib/events/header-sources";
import { resolveRepresentations, type EntityFormats } from "@/lib/events/document/representation";
import type { DocMessage, EventDocument } from "@/lib/events/document/types";

export interface CloudEventsContext {
  tenantSlug: string;
  domainSlug: string;
  productSlug: string;
  /** Tenant-configured schema origin or path prefix; empty produces /schema/… links. */
  schemaBasePath?: string;
  /** Where each message's pinned payload entity lives, by message key; `versionLabel` is null when the payload is not pinned. */
  payloadLinks: ReadonlyMap<string, { href: string; versionLabel: string | null }>;
}

export const cloudEventsSegment = (s: string): string => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** `/tenant/domain/product`: what `source` is when the event does not set one; empty when the context carries no slugs. */
export function derivedCloudEventsSource(ctx: Pick<CloudEventsContext, "tenantSlug" | "domainSlug" | "productSlug">): string {
  const parts = [ctx.tenantSlug, ctx.domainSlug, ctx.productSlug].map(cloudEventsSegment);
  return parts.every(Boolean) ? `/${parts.join("/")}` : "";
}

export function cloudEventsDefaults(
  doc: EventDocument, message: DocMessage, ctx: CloudEventsContext, entityFormats?: EntityFormats,
): Partial<Record<CloudEventsAttribute, string>> {
  const out: Partial<Record<CloudEventsAttribute, string>> = {};
  const messageName = message.name?.trim() || message.key;
  const type = [ctx.tenantSlug, ctx.domainSlug, ctx.productSlug, messageName].map(cloudEventsSegment).filter(Boolean).join(".");
  if (derivedCloudEventsSource(ctx)) out.type = type;
  const source = doc.cloudEventsSource?.trim() || derivedCloudEventsSource(ctx);
  if (source) out.source = source;

  const effective = resolveRepresentations(doc, entityFormats ?? new Map()).get(message.key);
  const fromRepresentation = effective ? contentTypeFor({ format: effective.format, dialect: effective.dialect }) : undefined;
  const contentType = (message.representation && fromRepresentation) || message.contentType?.trim() || doc.defaultContentType?.trim() || fromRepresentation;
  if (contentType) out.datacontenttype = contentType;

  const link = ctx.payloadLinks.get(message.key);
  if (link) {
    const path = `${link.href.replace(/^\/schemas(?=\/)/, "/schema")}${link.versionLabel ? `?version=${encodeURIComponent(link.versionLabel)}` : ""}`;
    out.dataschema = `${(ctx.schemaBasePath ?? "").trim().replace(/\/+$/, "")}${path}`;
  }
  return out;
}
