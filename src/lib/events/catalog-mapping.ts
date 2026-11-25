import type { ResolvedTrait, SchemaArtifact, TraitKind } from "@/lib/event-specs/types";
import type { ArtifactSubject } from "@/services/events/artifact-renderer";
import { BUNDLED_MARKER_KEY } from "./bundled-traits";
import { splitHeaderSources } from "./header-sources";
import { isJsonObject } from "./inputs";
import type { FrozenTrait } from "./types";

/** A library trait row as read with `TRAIT_SELECT` (src/services/events/event-snapshot.ts): its owner's slugs label it. */
export interface TraitRow {
  id: string;
  name: string;
  kind: TraitKind;
  spec: unknown;
  headersEntityId: string | null;
  headersEntityVersionId: string | null;
  tenant: { slug: string };
  domain: { slug: string } | null;
  product: { slug: string } | null;
}

export function toFrozenTrait(row: TraitRow): FrozenTrait {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    ownerSlug: row.product?.slug ?? row.domain?.slug ?? row.tenant.slug,
    spec: isJsonObject(row.spec) ? row.spec : {},
    headersEntityId: row.headersEntityId,
    headersEntityVersionId: row.headersEntityVersionId,
  };
}

/**
 * What renders a trait's headers: the pinned entity version, or the entity's current draft when it is not pinned (null = no headers entity).
 * `tenantId` is the tenant the trait was read in (the event's): the headers entity is read inside it.
 */
export function traitHeadersSubject(t: FrozenTrait, tenantId: string): ArtifactSubject | null {
  if (!t.headersEntityId) return null;
  return t.headersEntityVersionId
    ? { kind: "version", entityVersionId: t.headersEntityVersionId, tenantId }
    : { kind: "draft", entityId: t.headersEntityId, tenantId };
}

export function toResolvedTrait(t: FrozenTrait, headers?: SchemaArtifact): ResolvedTrait {
  // `x-bundled` marks a built-in trait inside Super Schema (read-only in the UI and services). It is bookkeeping, not part of the
  // AsyncAPI the user hands to other teams, so it never reaches the emitted document.
  const bare = { ...t.spec };
  delete bare[BUNDLED_MARKER_KEY];
  // `x-header-sources` is bookkeeping too: the assembler reads it as `headerSources`, it never reaches the emitted trait. Parse
  // already reported a malformed value, so the problems are not repeated here.
  const { spec, sources } = splitHeaderSources(bare, "");
  const resolved: ResolvedTrait = { id: t.id, name: t.name, kind: t.kind, ownerSlug: t.ownerSlug, spec };
  if (Object.keys(sources).length > 0) resolved.headerSources = sources;
  if (headers) resolved.headers = headers;
  return resolved;
}
