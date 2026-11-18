import type { ServiceContext } from "@/types/service-context";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { digest, validateFiles } from "@/lib/deployments/artifact";
import { DeliveryError, type ArtifactBundle } from "@/lib/deployments/contracts";

/** Versions that can be deployed or recorded: releases and the open snapshot (the release candidate). */
export async function deployableEventVersions(eventId: string, ctx: ServiceContext) {
  return ctx.prisma.eventSpecVersion.findMany({
    where: { eventSpecId: eventId, stage: { in: ["RELEASED", "SNAPSHOT"] } }, orderBy: { sequence: "desc" },
    select: { id: true, stage: true, major: true, minor: true, patch: true, sequence: true, publishedAt: true },
  });
}

/** Deploy the frozen published (release or snapshot) AsyncAPI, with current internal-attribute filtering, never the working draft. */
export async function freezeEventArtifact(
  event: { id: string; productId: string | null; name: string; slug: string; tenant: { slug: string }; domain: { slug: string } | null; product: { slug: string } | null },
  sequence: number, ctx: ServiceContext,
): Promise<ArtifactBundle> {
  if (!event.productId || !event.domain || !event.product) throw new DeliveryError("Assign this event to a product before deployment");
  const version = (await deployableEventVersions(event.id, ctx)).find((v) => v.sequence === sequence);
  if (!version) throw new DeliveryError("Choose a released or snapshot event version before deploying");
  const versionLabel = formatVersionLabel(version, version.stage);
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
    entity: { id: event.id, name: event.name, tenant: event.tenant.slug, domain: event.domain.slug, product: event.product.slug, schema: event.slug },
    format: "asyncapi", version: sequence, sourceEntityVersion: sequence, generatedAt: version.publishedAt.toISOString(),
    files, primaryFile: "asyncapi.yaml", contentHash: digest(files),
    // Published AsyncAPI embeds its frozen payload schemas; delivery does not resolve live entity drafts.
    referenceEntityIds: [],
  };
}
