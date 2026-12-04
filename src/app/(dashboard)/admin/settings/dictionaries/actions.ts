"use server";

import { revalidatePath } from "next/cache";
import { contextOf, guardActiveTenant } from "@/lib/action-context";
import { withAudit } from "@/lib/audit";
import { METADATA_PACKS, getMetadataPack } from "@/lib/metadata-attributes/packs";
import {
  createFieldDictionaryEntry,
  deleteFieldDictionaryEntry,
  dictionaryFormOptions,
  dictionaryUsage,
  dictionaryUsageCounts,
  listFieldDictionaryPage,
  updateFieldDictionaryEntry,
  type DictionaryFormOptions,
  type DictionaryUsageRow,
  type FieldDictionaryPage,
} from "@/services/field-dictionary.service";
import {
  createMetadataAttribute,
  deleteMetadataAttribute,
  listMetadataAttributes,
  updateMetadataAttribute,
} from "@/services/metadata-attribute.service";
import { installMetadataPack, installedPacks, uninstallMetadataPack } from "@/services/metadata-pack.service";
import { rederiveTenant } from "@/services/metadata-rederive.service";
import { deleteTenantLibrary, listTenantLibraries, type TenantLibrarySummary } from "@/services/standard-library.service";
import type { MetadataAttributeRecord } from "@/types/schemas/metadata-attribute";
import type { Result } from "@/types/result";

/**
 * What the admin page shows besides the field list (which is paged and searched on its own, see `fieldDictionaryPageAction`): the metadata
 * attributes, the packs with whether each is installed, the Fields form options and the standard libraries.
 */
export interface DictionariesOverview {
  attributes: MetadataAttributeRecord[];
  packs: { id: string; name: string; description: string; keys: string[]; installed: boolean }[];
  /** The Fields form's choices (classification levels, custom type names); absent = the form falls back to the standard levels. */
  formOptions?: DictionaryFormOptions;
  /** The tenant's standard libraries (imported spreadsheets); absent = none listed. */
  libraries?: TenantLibrarySummary[];
}

export type DictionaryActionResult<T> = { data: T } | { error: string };

/** Thrown inside an audited write when the service refused it, so no audit entry is written for a change that did not happen. */
class Refused extends Error {
  constructor(readonly message: string) {
    super(message);
  }
}

/**
 * The guard of every action on this page, BEFORE anything is read or written: `tenant.admin`, a tenant administrator's act over the tenant in view
 * (the same right as the domain administration; a domain-scoped administrator does not reach it). The services take the tenant and nothing else,
 * so this is the only place that decides who may.
 */
async function gate() {
  const access = await guardActiveTenant("tenant.admin", { label: "Tenant" });
  if (!access.allowed) return { ok: false as const, error: access.refusal.error };
  const tenantId = access.resource.tenantId!;
  return { ok: true as const, tenantId, ctx: { ...contextOf(access.principal), tenantId } };
}

function fail(message: string): { error: string } {
  return { error: message };
}

/** Runs a dictionary write under the audit log: one entry on success, none when the service refuses. */
async function audited<T extends object>(
  g: { tenantId: string; ctx: { userId: string } },
  action: string,
  entityType: string,
  entityId: string,
  run: () => Promise<Result<T>>,
  beforeState?: object,
): Promise<DictionaryActionResult<T>> {
  try {
    const data = await withAudit({
      action,
      entityType,
      entityId,
      userId: g.ctx.userId,
      tenantId: g.tenantId,
      beforeState,
      fn: async () => {
        const result = await run();
        if (!result.success) throw new Refused(result.error.message);
        return result.data;
      },
    });
    return { data };
  } catch (e) {
    if (e instanceof Refused) return fail(e.message);
    // D2: an action never throws past its result (the page would show nothing). The cause is logged, never shown.
    console.error(`[dictionaries] ${action} ${entityType} ${entityId} failed`, e);
    return fail("The change could not be completed. Try again.");
  }
}

/**
 * Re-derives the tenant's field values after a definition change that is already stored (and audited). A failure is answered as an error
 * result, never thrown: the page shows it, and saving the definition again re-derives.
 */
async function rederiveAfterChange(tenantId: string): Promise<{ error: string } | undefined> {
  try {
    await rederiveTenant(tenantId);
    return undefined;
  } catch (e) {
    console.error(`[dictionaries] re-deriving the fields of tenant ${tenantId} failed`, e);
    return fail("The attribute was saved, but the derived attribute values could not be updated. Save it again to retry.");
  }
}

function refresh() {
  revalidatePath("/admin/settings/dictionaries");
  revalidatePath("/admin/tenant/dictionaries");
  revalidatePath("/admin/tenant/attributes");
  revalidatePath("/schemas", "layout");
}

export async function dictionariesOverviewAction(): Promise<DictionaryActionResult<DictionariesOverview>> {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const [attributes, installed, formOptions, libraries] = await Promise.all([
    listMetadataAttributes(g.tenantId, undefined, undefined, g.ctx),
    installedPacks(g.tenantId),
    dictionaryFormOptions(g.tenantId),
    listTenantLibraries(g.ctx),
  ]);
  if (!attributes.success) return fail(attributes.error.message);
  if (!libraries.success) return fail(libraries.error.message);
  return {
    data: {
      formOptions,
      libraries: libraries.data,
      attributes: attributes.data,
      // Retain installed pack management without advertising predefined packs to new tenants.
      packs: METADATA_PACKS.filter((p) => installed.includes(p.id)).map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        keys: p.definitions.map((d) => d.key),
        installed: installed.includes(p.id),
      })),
    },
  };
}

/**
 * Deletes a tenant standard library and its templates (`tenant.admin`, audited by the service). The enterprise attributes and domains that
 * the import created stay. Failures are answered, never thrown.
 */
export async function deleteTenantLibraryAction(id: string): Promise<DictionaryActionResult<{ id: string; name: string }>> {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  try {
    const result = await deleteTenantLibrary(g.ctx, id);
    if (!result.success) return fail(result.error.message);
    refresh();
    return { data: result.data };
  } catch (e) {
    console.error(`[dictionaries] deleting the standard library ${id} failed`, e);
    return fail("The change could not be completed. Try again.");
  }
}

/** One page of the field dictionary, searched by name, description or alias, with the linked-field count of each entry on it. */
export interface FieldDictionaryPageData extends FieldDictionaryPage {
  /** Linked-field count per entry id on this page (absent = 0). */
  usage: Record<string, number>;
}

/**
 * The field dictionary list for one page (`tenant.admin`, the same gate as the overview). Paged and searched in the database; the usage
 * counts are read for this page's entries only. Failures are answered, never thrown.
 */
export async function fieldDictionaryPageAction(query: { q?: string; page?: number; pageSize?: number }): Promise<DictionaryActionResult<FieldDictionaryPageData>> {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  try {
    const list = await listFieldDictionaryPage(g.tenantId, query, g.ctx);
    if (!list.success) return fail(list.error.message);
    const usage = await dictionaryUsageCounts(
      g.tenantId,
      list.data.items.map((e) => e.id),
    );
    return { data: { ...list.data, usage } };
  } catch (e) {
    // The page shows its error state with a retry; the cause is logged, not shown.
    console.error(`[dictionaries] reading the field dictionary page of tenant ${g.tenantId} failed`, e);
    return fail("The fields could not be loaded. Try again.");
  }
}

/** The fields linked to one entry, with how each differs from it. Read-only. */
export async function fieldEntryUsageAction(id: string): Promise<DictionaryActionResult<DictionaryUsageRow[]>> {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const usage = await dictionaryUsage(g.tenantId, id);
  if (!usage.success) return fail(usage.error.message);
  return { data: usage.data };
}

export async function createFieldEntryAction(input: unknown) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const answer = await audited(g, "CREATE", "FieldDictionaryEntry", "pending", () => createFieldDictionaryEntry(g.tenantId, input, g.ctx));
  if ("data" in answer) refresh();
  return answer;
}

export async function updateFieldEntryAction(id: string, patch: unknown) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const answer = await audited(
    g,
    "UPDATE",
    "FieldDictionaryEntry",
    id,
    () => updateFieldDictionaryEntry(g.tenantId, id, patch as Parameters<typeof updateFieldDictionaryEntry>[2], g.ctx),
    { id, tenantId: g.tenantId },
  );
  if ("data" in answer) refresh();
  return answer;
}

export async function deleteFieldEntryAction(id: string) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const answer = await audited(g, "DELETE", "FieldDictionaryEntry", id, () => deleteFieldDictionaryEntry(g.tenantId, id, g.ctx), { id, tenantId: g.tenantId });
  if ("data" in answer) refresh();
  return answer;
}

/** A definition changed: fields carrying its derived members are re-derived. A user-supplied `pack` is never passed on: only pack install sets it. */
function withoutPack(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const { pack: _pack, ...rest } = input as Record<string, unknown>;
  void _pack;
  return rest;
}

export async function createAttributeAction(input: unknown) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const answer = await audited(g, "CREATE", "MetadataAttributeDefinition", "pending", () =>
    createMetadataAttribute(g.tenantId, { ...(withoutPack(input) as object), pack: null }, g.ctx),
  );
  if (!("data" in answer)) return answer;
  refresh();
  // A Git draft changes no stored definition yet: the fields are re-derived when the merged file is synchronized.
  if ("draft" in answer.data) return answer;
  return (await rederiveAfterChange(g.tenantId)) ?? answer;
}

export async function updateAttributeAction(id: string, patch: unknown) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const answer = await audited(
    g,
    "UPDATE",
    "MetadataAttributeDefinition",
    id,
    () => updateMetadataAttribute(g.tenantId, id, withoutPack(patch) as Parameters<typeof updateMetadataAttribute>[2], g.ctx),
    { id, tenantId: g.tenantId },
  );
  if (!("data" in answer)) return answer;
  refresh();
  // A Git draft changes no stored definition yet: the fields are re-derived when the merged file is synchronized.
  if ("draft" in answer.data) return answer;
  return (await rederiveAfterChange(g.tenantId)) ?? answer;
}

export async function deleteAttributeAction(id: string) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  const answer = await audited(g, "DELETE", "MetadataAttributeDefinition", id, () => deleteMetadataAttribute(g.tenantId, id, g.ctx), { id, tenantId: g.tenantId });
  if ("data" in answer) refresh();
  return answer;
}

export async function installPackAction(packId: string) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  if (!getMetadataPack(packId)) return fail("Unknown pack");
  const answer = await audited(g, "INSTALL_PACK", "MetadataPack", packId, () => installMetadataPack(g.tenantId, packId, g.ctx));
  if ("data" in answer) refresh();
  return answer;
}

export async function uninstallPackAction(packId: string) {
  const g = await gate();
  if (!g.ok) return fail(g.error);
  if (!getMetadataPack(packId)) return fail("Unknown pack");
  const answer = await audited(g, "UNINSTALL_PACK", "MetadataPack", packId, () => uninstallMetadataPack(g.tenantId, packId, g.ctx), { id: packId, tenantId: g.tenantId });
  if ("data" in answer) refresh();
  return answer;
}
