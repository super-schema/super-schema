// src/services/events/event.service.ts
// Self-contained Event (spec 2026-10-15-events-self-contained-design): create / update document / rename / delete / get over the v2
// document. The table is still `event_specs` (E5); the old catalog-id (version 1) documents and their service are gone.
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { ctxCan } from "@/lib/access/context";
import { entityReader } from "@/lib/access/entity-reader";
import type { ScopeTarget } from "@/lib/asset-scope";
import { MAX_DOCUMENT_DEPTH, documentSizeProblem } from "@/lib/event-specs/serialize";
import type { JsonObject } from "@/lib/event-specs/types";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { collectDocumentEdges, collectDocumentRefs } from "@/lib/events/document/edges";
import { parseEventDocument } from "@/lib/events/document/parse";
import { emptyEventDocument, isLibraryTrait, type DocumentProblem, type EventDocument } from "@/lib/events/document/types";
import { propertiesNoun, propertiesSet } from "@/lib/events/document/wording";
import { referenceableItems } from "@/lib/events/external-refs";
import { toIdentifier } from "@/lib/events/identifier";
import { normalizeEventIdentifier } from "@/lib/events/inputs";
import { parseDeprecation, type EventDeprecation, type EventLifecycleStatus } from "@/lib/events/lifecycle";
import type { LevelScope } from "@/lib/levels";
import { eventSlug } from "@/lib/slug";
import { createInScope, ServiceErrorRejection, writeWithUniqueName } from "@/services/scoped-create.service";
import { auditedWrite } from "@/services/events/audited";
import { eventsInUseError, findEventVersionReferrers } from "@/services/events/event-guards";
import { validatePinRefs } from "@/services/events/pin-refs";
import { deleteReferencesFrom, replaceReferences } from "@/services/events/schema-references";
import { guardRead, loadOwnedRow, optionalString, requireId } from "@/services/events/service-guards";
import { compatibilityModeInput } from "@/services/compatibility-policy.service";
import { GITOPS_AUTHORING_MESSAGE, isTenantGitWriteError } from "@/lib/gitops/tenant-mode";
import { ok, err, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";

export interface EventDetail {
  id: string;
  name: string;
  /** URL name of the event page (`assetHref({ kind: "event", slug })`). */
  slug: string;
  specType: string;
  document: EventDocument;
  latestVersionLabel: string | null;
  hasUnpublishedChanges: boolean;
  /** The lifecycle (G11): ACTIVE unless deprecated or retired; `deprecation` is set while it is not ACTIVE. */
  status: EventLifecycleStatus;
  deprecation: EventDeprecation | null;
  tenantId: string;
  domainId: string | null;
  productId: string | null;
}

export interface CreateEventInput {
  /** The identifier; generated from `title` when absent or blank. */
  name?: string;
  /** What people read; the identifier when absent. Written to the document's `info.title`. */
  title?: string;
  description?: string;
}

export const EVENT_SELECT = {
  id: true, name: true, slug: true, specType: true, document: true, hasUnpublishedChanges: true, status: true, deprecation: true,
  tenantId: true, domainId: true, productId: true, latestVersion: { select: { major: true, minor: true, patch: true, stage: true } },
} satisfies Prisma.EventSpecSelect;
type EventRow = Prisma.EventSpecGetPayload<{ select: typeof EVENT_SELECT }>;

/**
 * A stored document that is not a valid v2 document — including every v1 (catalog-id) document, which only the old services
 * read — is DATA_CORRUPT. The message names the row by id, never by name: `getEvent` has no ownership check.
 */
function toDetail(row: EventRow): Result<EventDetail> {
  const document = parseEventDocument(row.document);
  if (!document.success) {
    return err({ code: "DATA_CORRUPT", message: `Stored document of event "${row.id}" is not a valid event document (v2)`, details: document.error.details });
  }
  return ok({
    id: row.id, name: row.name, slug: row.slug, specType: row.specType, document: document.data,
    latestVersionLabel: row.latestVersion ? formatVersionLabel(row.latestVersion, row.latestVersion.stage) : null,
    hasUnpublishedChanges: row.hasUnpublishedChanges,
    status: row.status,
    deprecation: parseDeprecation(row.deprecation),
    tenantId: row.tenantId, domainId: row.domainId, productId: row.productId,
  });
}

/** For use inside a transaction callback: an unreadable row rolls the write back and surfaces as its DATA_CORRUPT error through `auditedWrite`. */
function detailOrRollback(row: EventRow): EventDetail {
  const d = toDetail(row);
  if (!d.success) throw new ServiceErrorRejection(d.error);
  return d.data;
}

/** Ownership read (spec §10) through the shared guard: FORBIDDEN / NOT_FOUND text is labelled by the caller's own id, never `row.name`. */
function loadOwned(ctx: ServiceContext, id: string, owner: ScopeTarget): Promise<Result<{ row: EventRow; scope: LevelScope }>> {
  return loadOwnedRow(ctx.prisma, {
    kind: "Event", id, owner,
    load: (eventId) => ctx.prisma.eventSpec.findUnique({ where: { id: eventId }, select: EVENT_SELECT }),
  });
}

// ── reference validation ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Everything the document points at must exist where the spec says it may (§4 / §10), reported all at once, in this order:
 * pins, library traits, external refs. Four batched reads however large the document is; every lookup is tenant-filtered, so
 * another tenant's entity / trait / event version reads exactly like a missing one (no name or kind leaks).
 *  - Pins (`validatePinRefs`, the rule a preview applies as well): the entity is in this tenant; a non-null version belongs to that entity.
 *  - Library traits: same tenant, level tenant or this event's own domain (never product-level, never another domain), same kind.
 *  - External refs: a published `EventSpecVersion` (the row exists only once published) of this tenant, not of this event, whose
 *    stored `resolvedSpec` is non-null and holds a referenceable item (`isReferenceableItem`: the `channels[]` / `messages[]` entry
 *    whose `id` is the ref's `itemKey`, with the shape the assembler needs).
 */
export async function validateDocumentRefs(ctx: Pick<ServiceContext, "assignments"> & { prisma: PrismaClient | Prisma.TransactionClient }, scope: LevelScope, eventId: string, doc: EventDocument): Promise<DocumentProblem[]> {
  const refs = collectDocumentRefs(doc);
  const { tenantId } = scope;
  const [pinProblems, traits, externals] = await Promise.all([
    validatePinRefs(ctx.prisma, tenantId, doc, entityReader(ctx.assignments)),
    refs.libraryTraitIds.length === 0 ? [] : ctx.prisma.trait.findMany({ where: { id: { in: refs.libraryTraitIds }, tenantId }, select: { id: true, name: true, kind: true, domainId: true, productId: true } }),
    refs.externalVersionIds.length === 0
      ? []
      : ctx.prisma.eventSpecVersion.findMany({
          where: { id: { in: refs.externalVersionIds }, eventSpec: { tenantId } },
          select: { id: true, eventSpecId: true, major: true, minor: true, patch: true, stage: true, resolvedSpec: true, eventSpec: { select: { name: true, tenantId: true, domainId: true, productId: true } } },
        }),
  ]);
  const traitById = new Map(traits.map((t) => [t.id, t]));
  const externalById = new Map(externals.map((v) => [v.id, v]));

  const problems: DocumentProblem[] = [...pinProblems];
  doc.traits.forEach((t, i) => {
    if (!isLibraryTrait(t)) return;
    const pointer = `/traits/${i}/libraryTraitId`;
    const library = traitById.get(t.libraryTraitId);
    const sets = propertiesNoun(t.kind); // the user's words for a trait: "message properties" / "operation properties"
    if (!library || !ctxCan(ctx, "trait.read", { tenantId, domainId: library.domainId, productId: library.productId })) problems.push({ pointer, message: `Library ${sets} "${t.libraryTraitId}" not found` });
    else if (library.productId !== null || (library.domainId !== null && library.domainId !== scope.domainId)) {
      problems.push({ pointer, message: `Library ${sets} "${library.name}" are not available to this event: only tenant-level ${sets} and ${sets} of the event's own domain can be used` });
    } else if (library.kind !== t.kind) {
      problems.push({ pointer, message: `Library "${library.name}" is a ${propertiesSet(library.kind)}, but "${t.key}" is declared as a ${propertiesSet(t.kind)}` });
    }
  });

  doc.externalRefs.forEach((r, i) => {
    const pointer = `/externalRefs/${i}`;
    const version = externalById.get(r.eventVersionId);
    if (!version || !ctxCan(ctx, "event.read", version.eventSpec)) {
      problems.push({ pointer: `${pointer}/eventVersionId`, message: `Event version "${r.eventVersionId}" not found` });
      return;
    }
    if (version.eventSpecId === eventId) {
      problems.push({ pointer: `${pointer}/eventVersionId`, message: "An event cannot reference its own version" });
      return;
    }
    const label = `Version ${formatVersionLabel(version, version.stage)} of "${version.eventSpec.name}"`;
    const items = referenceableItems(version.resolvedSpec, r.kind);
    if (items === null) {
      problems.push({ pointer, message: `${label} cannot be referenced: it has no resolved spec (published before event documents v2)` });
    } else if (!items.has(r.itemKey)) {
      problems.push({ pointer: `${pointer}/itemKey`, message: `${label} has no ${r.kind} "${r.itemKey}"` });
    }
  });
  return problems;
}

/**
 * The event's URL name in its product: `eventSlug(name)` (the name as written), or that with `-2`, `-3`… when another event of the product
 * holds it (names are unique case-insensitively, so only a slug no rename has refreshed yet can clash). Runs inside the name-registry lock, so two writers cannot pick
 * the same one; `exclude` is the event being renamed.
 */
async function uniqueEventSlug(tx: Prisma.TransactionClient, productId: string | null, name: string, exclude?: string): Promise<string> {
  const base = eventSlug(name);
  const rows = await tx.eventSpec.findMany({
    where: { productId, slug: { startsWith: base }, ...(exclude ? { id: { not: exclude } } : {}) },
    select: { slug: true },
  });
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

// ── create / update / rename ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Input arrives from the client at runtime: `productId` must be a non-empty string and `input` an object whose `name` is a
 * string and whose optional `title` / `description` are strings. Anything else is a VALIDATION_ERROR before any query or
 * string method runs; an unknown (but well-formed) product id is NOT_FOUND from the scope resolution.
 */
export async function createEvent(productId: string, input: CreateEventInput, ctx: ServiceContext): Promise<Result<EventDetail>> {
  const product = requireId(productId, "productId");
  if (!product.success) return product;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return err({ code: "VALIDATION_ERROR", message: "Event input must be an object" });
  }
  const raw = input as unknown as Record<string, unknown>;
  const title = optionalString(raw.title, "Title");
  if (!title.success) return title;
  // The identifier is the name given, or (none given) the one the title generates.
  const given = raw.name === undefined || raw.name === null || (typeof raw.name === "string" && raw.name.trim() === "") ? toIdentifier(title.data ?? "") : raw.name;
  const name = normalizeEventIdentifier(given);
  if (!name.success) return name;
  const description = optionalString(raw.description, "Description");
  if (!description.success) return description;
  const document = emptyEventDocument(title.data?.trim() || name.data, description.data?.trim() || undefined);
  return auditedWrite({
    action: "CREATE", entityType: "EventSpec", entityId: "pending", userId: ctx.userId,
    run: () =>
      createInScope(ctx.prisma, {
        kind: "eventSpec",
        target: { level: "PRODUCT", productId: product.data },
        name: name.data,
        write: async (tx, s) => detailOrRollback(await tx.eventSpec.create({
          data: { name: name.data, slug: await uniqueEventSlug(tx, s.productId, name.data), document: document as unknown as Prisma.InputJsonValue, ...s },
          select: EVENT_SELECT,
        })),
      }),
  });
}

/**
 * The size a saved document may have: its user JSON (bindings, examples, trait specs) counted against the emission bounds, so a document
 * refused here is one no emission could serialize. The assembler places a message's bindings and examples one level deeper (under
 * `components`), hence the depth bound one lower. The rendered payload schemas are added at emission, which checks the whole document again,
 * so a saved document can still be refused there (a shape the save cannot see until its payloads are rendered).
 */
export function documentSaveProblem(document: EventDocument): string | null {
  return documentSizeProblem(document as unknown as JsonObject, MAX_DOCUMENT_DEPTH - 1);
}

/**
 * Save the draft document. Parse problems are returned as they are, and so is a document too large to emit (see `documentSaveProblem`; it is
 * checked before the event is read, so the answer does not depend on whether the event exists). Reference problems (pins, library traits,
 * external refs) come back together as one VALIDATION_ERROR. A save always marks the event as having unpublished changes and replaces the
 * event's draft edges from the document in the SAME transaction (the event row is updated first, so it is locked before any
 * edge is touched — the lock order publish expects: `event_specs`, then entities).
 */
export async function updateEventDocument(id: string, document: unknown, owner: ScopeTarget, ctx: ServiceContext): Promise<Result<EventDetail>> {
  const parsed = parseEventDocument(document);
  if (!parsed.success) return parsed;
  const tooLarge = documentSaveProblem(parsed.data);
  if (tooLarge !== null) {
    return err({ code: "VALIDATION_ERROR", message: `The event document cannot be saved: ${tooLarge}. Shorten the bindings, examples or trait specs.` });
  }
  const owned = await loadOwned(ctx, id, owner);
  if (!owned.success) return owned;
  const checked = await guardRead(async () => ok(await validateDocumentRefs(ctx, owned.data.scope, id, parsed.data)));
  if (!checked.success) return checked;
  if (checked.data.length > 0) {
    return err({ code: "VALIDATION_ERROR", message: `The event references ${checked.data.length} unknown or invalid item(s)`, details: { problems: checked.data } });
  }
  return auditedWrite({
    action: "UPDATE", entityType: "EventSpec", entityId: id, userId: ctx.userId, beforeState: { document: owned.data.row.document },
    run: async () => {
      const detail = await ctx.prisma.$transaction(async (tx) => {
        const updated = await tx.eventSpec.update({
          where: { id },
          data: { document: parsed.data as unknown as Prisma.InputJsonValue, hasUnpublishedChanges: true },
          select: EVENT_SELECT,
        });
        await replaceReferences(tx, { kind: "EVENT_SPEC", id }, collectDocumentEdges(parsed.data), true);
        return detailOrRollback(updated);
      });
      return ok(detail);
    },
  });
}

export async function renameEvent(id: string, rawName: unknown, owner: ScopeTarget, ctx: ServiceContext): Promise<Result<EventDetail>> {
  const name = normalizeEventIdentifier(rawName);
  if (!name.success) return name;
  const owned = await loadOwned(ctx, id, owner);
  if (!owned.success) return owned;
  return auditedWrite({
    action: "UPDATE", entityType: "EventSpec", entityId: id, userId: ctx.userId, beforeState: { name: owned.data.row.name },
    run: () =>
      writeWithUniqueName(ctx.prisma, {
        scope: owned.data.scope,
        name: name.data,
        exclude: { kind: "eventSpec", id },
        write: async (tx) => detailOrRollback(await tx.eventSpec.update({
          where: { id },
          data: { name: name.data, slug: await uniqueEventSlug(tx, owned.data.row.productId, name.data, id) },
          select: EVENT_SELECT,
        })),
      }),
  });
}

/**
 * The event's own schema compatibility mode (`event_specs.compatibilityMode`); `null` inherits from the product, domain or tenant. Not a
 * draft change: the mode is checked at publish, it does not alter the document. A Git-stored tenant refuses the write (GitOps authoring).
 */
export async function updateEventCompatibility(id: string, mode: unknown, owner: ScopeTarget, ctx: ServiceContext): Promise<Result<EventDetail>> {
  const chosen = compatibilityModeInput(mode);
  if (!chosen.success) return chosen;
  const owned = await loadOwned(ctx, id, owner);
  if (!owned.success) return owned;
  return auditedWrite({
    action: "UPDATE", entityType: "EventSpec", entityId: id, userId: ctx.userId,
    run: async () => {
      try {
        const updated = await ctx.prisma.eventSpec.update({ where: { id }, data: { compatibilityMode: chosen.data }, select: EVENT_SELECT });
        return toDetail(updated);
      } catch (e: unknown) {
        if (isTenantGitWriteError(e)) return err({ code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS_AUTHORING_MESSAGE });
        throw e;
      }
    },
  });
}

// ── delete ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Blocked (IN_USE) while any other event references one of its published versions. The check runs in the delete's own
 * transaction, right before the writes; the edges from the event and from its versions go with the row.
 */
export async function deleteEvent(id: string, owner: ScopeTarget, ctx: ServiceContext): Promise<Result<{ id: string }>> {
  const owned = await loadOwned(ctx, id, owner);
  if (!owned.success) return owned;
  const { row } = owned.data;
  return auditedWrite({
    action: "DELETE", entityType: "EventSpec", entityId: id, userId: ctx.userId, beforeState: { name: row.name },
    run: async () => {
      await ctx.prisma.$transaction(async (tx) => {
        const versions = await tx.eventSpecVersion.findMany({ where: { eventSpecId: id }, select: { id: true } });
        const blocked = eventsInUseError("Event", row.name, await findEventVersionReferrers(tx, id));
        if (blocked) throw new ServiceErrorRejection(blocked);
        await deleteReferencesFrom(tx, "EVENT_SPEC", [id]);
        await deleteReferencesFrom(tx, "EVENT_SPEC_VERSION", versions.map((v) => v.id));
        await tx.eventSpec.delete({ where: { id } });
      });
      return ok({ id });
    },
  });
}

// ── read ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Read by id (no ownership check — callers that need one use the write functions' `owner`); a DB throw becomes DB_ERROR. */
export async function getEvent(id: string, ctx: ServiceContext): Promise<Result<EventDetail>> {
  const eventId = requireId(id, "id");
  if (!eventId.success) return eventId;
  return guardRead(async () => {
    const row = await ctx.prisma.eventSpec.findUnique({ where: { id: eventId.data }, select: EVENT_SELECT });
    return row ? toDetail(row) : err({ code: "NOT_FOUND", message: `Event "${eventId.data}" not found` });
  });
}

/** Read-side reuse by later phases (page loader, snapshot): the same select and mapping the service itself uses. */
export { toDetail as toEventDetail };
