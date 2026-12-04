/**
 * Field Dictionary service: a tenant's canonical fields (name, aliases, type, classification, default x-* attribute values).
 *
 * Authorization (admin rights) is enforced by the calling layer; every query here is scoped by tenantId. Names are case-sensitive (field
 * names are not normalized); aliases are compared case-insensitively, as autocomplete matches them.
 */

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { builtinsAnd, tenantFirst } from "@/lib/taxonomy-scope";
import { CLASS_SCALE } from "@/lib/classification-scale";
import { dictionaryEntryFromField } from "@/lib/field-dictionary/from-field";
import {
  FIELD_LIST_DEFAULT_PAGE_SIZE,
  FIELD_LIST_MAX_PAGE_SIZE,
  FIELD_LIST_MAX_QUERY_LENGTH,
} from "@/lib/field-dictionary/list-query";
import { validateValue } from "@/lib/metadata-attributes/value-schema";
import { listMetadataAttributes } from "@/services/metadata-attribute.service";
import {
  FieldDictionaryEntrySchema,
  type DictionaryEntry,
  type FieldDictionaryEntryData,
} from "@/types/schemas/field-dictionary";
import { err, ok } from "@/types/result";
import type { Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";
import { isGitStorage, type ConfigDraft } from "@/services/deployments/config-in-git";
import { dictionaryEntry, draftDictionary, overlayDictionaryEntries, readDictionary, type DictionaryBody, type DictionaryFileEntry } from "@/services/governance/dictionary-in-git";

type Row = Awaited<ReturnType<typeof prisma.fieldDictionaryEntry.findFirstOrThrow>>;

function toEntry(row: Row): DictionaryEntry {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    aliases: row.aliases,
    type: row.type,
    description: row.description,
    classification: row.classification,
    attributes: (row.attributes as Record<string, unknown> | null) ?? {},
    conceptId: row.conceptId,
    precision: row.precision,
    scale: row.scale,
    maxLength: row.maxLength,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The entry as its file (draft or indexed) holds it; the row supplies identity and timestamps. */
async function entryFromFile(row: Row, e: DictionaryFileEntry): Promise<DictionaryEntry> {
  const concept = e.concept === undefined ? null : await prisma.businessConcept.findUnique({ where: { name: e.concept }, select: { id: true } });
  return {
    ...toEntry(row),
    aliases: e.aliases ?? [],
    type: e.type,
    description: e.description ?? "",
    classification: e.classification ?? null,
    attributes: (e.attributes as Record<string, unknown> | undefined) ?? {},
    conceptId: concept?.id ?? null,
    precision: e.precision ?? null,
    scale: e.scale ?? null,
    maxLength: e.maxLength ?? null,
  };
}

/** The stored entry an id names; a `draft:<name>` id (an entry only in the author's open draft) names the file entry, with placeholder identity. */
async function dictionaryRow(tenantId: string, id: string, file: DictionaryBody | undefined): Promise<Row | null> {
  if (!id.startsWith("draft:")) return prisma.fieldDictionaryEntry.findFirst({ where: { id, tenantId } });
  const name = id.slice("draft:".length);
  return file && name in file.entries ? ({ id, tenantId, name, createdAt: new Date(0), updatedAt: new Date(0) } as unknown as Row) : null;
}

function notFound() {
  return err({ code: "NOT_FOUND", message: "Dictionary entry not found", suggestedFix: "Refresh and try again." });
}

function duplicateName(name: string) {
  return err({
    code: "DUPLICATE_NAME",
    message: `Dictionary entry "${name}" already exists`,
    suggestedFix: "Choose a different name.",
  });
}

function aliasConflict(alias: string) {
  return err({
    code: "ALIAS_CONFLICT",
    message: `"${alias}" is already the name or an alias of another dictionary entry`,
    suggestedFix: "Remove or rename the alias.",
  });
}

function parseEntry(input: unknown): Result<FieldDictionaryEntryData> {
  const parsed = FieldDictionaryEntrySchema.safeParse(input);
  if (!parsed.success) {
    return err({ code: "VALIDATION_ERROR", message: parsed.error.issues[0].message, suggestedFix: "Check the dictionary entry fields." });
  }
  const { precision, scale } = parsed.data;
  if (scale != null && precision == null) {
    return err({ code: "VALIDATION_ERROR", message: "A scale needs a precision", suggestedFix: "Set the precision too, or remove the scale." });
  }
  if (precision != null && scale != null && scale > precision) {
    return err({ code: "VALIDATION_ERROR", message: "The scale cannot be greater than the precision", suggestedFix: "Check the precision and scale." });
  }
  return ok(parsed.data);
}

/** The full-type columns of a write: absent values are stored as null. */
function typeColumns(d: FieldDictionaryEntryData): { precision: number | null; scale: number | null; maxLength: number | null } {
  return { precision: d.precision ?? null, scale: d.scale ?? null, maxLength: d.maxLength ?? null };
}

/** Each default attribute is validated against its definition when one exists; an unknown x-* key is allowed. */
async function checkAttributes(tenantId: string, attributes: Record<string, unknown>): Promise<Result<true>> {
  const keys = Object.keys(attributes);
  if (keys.length === 0) return ok(true);
  const listed = await listMetadataAttributes(tenantId, "field");
  if (!listed.success) return listed;
  const byKey = new Map(listed.data.map((d) => [d.key, d]));
  for (const key of keys) {
    if (!/^x-/.test(key)) {
      return err({ code: "VALIDATION_ERROR", message: `Attribute "${key}" must start with "x-"`, suggestedFix: "Use x-* attribute keys." });
    }
    const def = byKey.get(key);
    if (!def) continue;
    const problems = validateValue(attributes[key], def.valueSchema);
    if (problems.length > 0) {
      const p = problems[0];
      return err({
        code: "INVALID_ATTRIBUTE_VALUE",
        message: `Attribute "${key}"${p.path} ${p.message}`,
        details: { key, problems },
        suggestedFix: `Provide a value matching the "${def.label}" definition.`,
      });
    }
  }
  return ok(true);
}

/** An alias (or the name) that is another entry's name or alias, compared case-insensitively. Null when there is no clash. */
async function findAliasConflict(tenantId: string, data: FieldDictionaryEntryData, selfId?: string): Promise<string | null> {
  return aliasClash(
    await prisma.fieldDictionaryEntry.findMany({
      where: { tenantId, ...(selfId ? { id: { not: selfId } } : {}) },
      select: { name: true, aliases: true },
    }),
    data,
  );
}

function aliasClash(others: { name: string; aliases: string[] }[], data: FieldDictionaryEntryData): string | null {
  const names = new Set(others.map((o) => o.name.toLowerCase()));
  const aliases = new Set(others.flatMap((o) => o.aliases.map((a) => a.toLowerCase())));
  for (const alias of data.aliases) {
    const k = alias.toLowerCase();
    if (names.has(k) || aliases.has(k)) return alias;
  }
  // The name must not shadow another entry's alias (an identical name is DUPLICATE_NAME, reported before).
  if (aliases.has(data.name.toLowerCase())) return data.name;
  return null;
}

/** Aliases deduplicated case-insensitively, without the entry's own name. */
function cleanAliases(data: FieldDictionaryEntryData): string[] {
  const seen = new Set<string>([data.name.toLowerCase()]);
  const out: string[] = [];
  for (const a of data.aliases) {
    const k = a.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(a);
  }
  return out;
}

export async function listFieldDictionary(tenantId: string): Promise<Result<DictionaryEntry[]>> {
  const rows = await prisma.fieldDictionaryEntry.findMany({ where: { tenantId }, orderBy: { name: "asc" } });
  return ok(rows.map(toEntry));
}

export interface FieldDictionaryPageQuery {
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface FieldDictionaryPage {
  items: DictionaryEntry[];
  /** Every entry matching the search (not just this page). */
  total: number;
  /** 1-based page, clamped to at least 1. A page past the last one has no items. */
  page: number;
  pageSize: number;
  /** The search text used (trimmed, cut to the maximum length). */
  q: string;
}

function boundedInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? Math.floor(value) : Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/**
 * The tenant's entries matching a search text: the name or the description contains it (case-insensitive), or an alias is exactly it
 * (Postgres array match, so aliases match whole and case-sensitively). An empty text matches every entry.
 */
export function fieldDictionarySearchWhere(tenantId: string, q: string | undefined): Prisma.FieldDictionaryEntryWhereInput {
  const term = (q ?? "").trim().slice(0, FIELD_LIST_MAX_QUERY_LENGTH);
  if (!term) return { tenantId };
  return {
    tenantId,
    OR: [
      { name: { contains: term, mode: "insensitive" } },
      { description: { contains: term, mode: "insensitive" } },
      { aliases: { has: term } },
    ],
  };
}

/** One page of the tenant's entries, in a stable order (name, then id), with the total for the pager. Database paging: skip and take. */
export async function listFieldDictionaryPage(tenantId: string, query: FieldDictionaryPageQuery = {}, author?: ServiceContext): Promise<Result<FieldDictionaryPage>> {
  const pageSize = boundedInt(query.pageSize, 1, FIELD_LIST_MAX_PAGE_SIZE, FIELD_LIST_DEFAULT_PAGE_SIZE);
  const page = boundedInt(query.page, 1, 1_000_000, 1);
  const q = (query.q ?? "").trim().slice(0, FIELD_LIST_MAX_QUERY_LENGTH);
  if (author) {
    // A Git-mode author with an open draft of dictionary.yaml pages and searches the draft's entries (in memory) instead of the rows.
    const drafted = await overlayDictionaryEntries(tenantId, author, async (names) => ({
      rows: (await prisma.fieldDictionaryEntry.findMany({ where: { tenantId } })).map(toEntry),
      conceptIds: new Map((await prisma.businessConcept.findMany({ where: { name: { in: names } }, select: { id: true, name: true } })).map((c) => [c.name, c.id])),
    }));
    if (drafted) {
      const term = q.toLowerCase();
      const matching = term ? drafted.filter((e) => e.name.toLowerCase().includes(term) || e.description.toLowerCase().includes(term) || e.aliases.includes(q)) : drafted;
      const served = Math.min(page, Math.max(1, Math.ceil(matching.length / pageSize)));
      return ok({ items: matching.slice((served - 1) * pageSize, served * pageSize), total: matching.length, page: served, pageSize, q });
    }
  }
  const where = fieldDictionarySearchWhere(tenantId, q);
  const total = await prisma.fieldDictionaryEntry.count({ where });
  // A page past the last one is served as the last page (as the template page is), so the page returned is the one whose items it holds.
  const served = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const rows = await prisma.fieldDictionaryEntry.findMany({
    where,
    orderBy: [{ name: "asc" }, { id: "asc" }],
    skip: (served - 1) * pageSize,
    take: pageSize,
  });
  return ok({ items: rows.map(toEntry), total, page: served, pageSize, q });
}

/** A Git-mode tenant's dictionary is `.config/dictionary.yaml`: its writes become drafts of that file. */
async function dictionaryFile(tenantId: string, ctx: ServiceContext | undefined): Promise<{ file: DictionaryBody; ctx: ServiceContext } | undefined> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { contentStorage: true } });
  if (!tenant || !isGitStorage(tenant)) return undefined;
  if (!ctx) throw new Error("A Git-mode tenant saves dictionary entries as drafts, which need the caller's service context");
  return { file: await readDictionary(tenantId, ctx), ctx };
}

const others = (file: DictionaryBody, exceptName?: string) =>
  Object.entries(file.entries).filter(([n]) => n !== exceptName).map(([name, e]) => ({ name, aliases: e.aliases ?? [] }));

/** The business concept's name for an entry's id; an id that names none is refused. */
async function conceptName(conceptId: string | null | undefined): Promise<Result<string | null>> {
  if (!conceptId) return ok(null);
  const concept = await prisma.businessConcept.findUnique({ where: { id: conceptId }, select: { name: true } });
  return concept ? ok(concept.name) : err({ code: "VALIDATION_ERROR", message: "Business concept not found", suggestedFix: "Choose an existing business concept." });
}

export async function createFieldDictionaryEntry(tenantId: string, input: unknown): Promise<Result<DictionaryEntry>>;
export async function createFieldDictionaryEntry(tenantId: string, input: unknown, ctx: ServiceContext): Promise<Result<DictionaryEntry | ConfigDraft>>;
export async function createFieldDictionaryEntry(tenantId: string, input: unknown, ctx?: ServiceContext): Promise<Result<DictionaryEntry | ConfigDraft>> {
  const parsed = parseEntry(input);
  if (!parsed.success) return parsed;
  const d = { ...parsed.data, aliases: cleanAliases(parsed.data) };
  const attrs = await checkAttributes(tenantId, d.attributes);
  if (!attrs.success) return attrs;
  const git = await dictionaryFile(tenantId, ctx);
  if (git) {
    if (d.name in git.file.entries) return duplicateName(d.name);
    const clash = aliasClash(others(git.file), d);
    if (clash) return aliasConflict(clash);
    const concept = await conceptName(d.conceptId);
    if (!concept.success) return concept;
    return ok(await draftDictionary(tenantId, { entries: { ...git.file.entries, [d.name]: dictionaryEntry(d, concept.data) } }, git.ctx));
  }
  const existing = await prisma.fieldDictionaryEntry.findUnique({ where: { tenantId_name: { tenantId, name: d.name } } });
  if (existing) return duplicateName(d.name);
  const clash = await findAliasConflict(tenantId, d);
  if (clash) return aliasConflict(clash);
  try {
    const row = await prisma.fieldDictionaryEntry.create({
      data: {
        tenantId,
        name: d.name,
        aliases: d.aliases,
        type: d.type,
        description: d.description,
        classification: d.classification ?? null,
        attributes: d.attributes as Prisma.InputJsonValue,
        conceptId: d.conceptId ?? null,
        ...typeColumns(d),
      },
    });
    return ok(toEntry(row));
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return duplicateName(d.name);
    throw e;
  }
}

export async function updateFieldDictionaryEntry(tenantId: string, id: string, patch: Partial<FieldDictionaryEntryData>): Promise<Result<DictionaryEntry>>;
export async function updateFieldDictionaryEntry(tenantId: string, id: string, patch: Partial<FieldDictionaryEntryData>, ctx: ServiceContext): Promise<Result<DictionaryEntry | ConfigDraft>>;
export async function updateFieldDictionaryEntry(
  tenantId: string,
  id: string,
  patch: Partial<FieldDictionaryEntryData>,
  ctx?: ServiceContext,
): Promise<Result<DictionaryEntry | ConfigDraft>> {
  const git = await dictionaryFile(tenantId, ctx);
  const row = await dictionaryRow(tenantId, id, git?.file);
  if (!row) return notFound();
  const fileEntry = git?.file.entries[row.name];
  // In Git mode the file (or the author's draft of it) is the entry; one the draft already removed is gone.
  if (git && !fileEntry) return notFound();
  const current = fileEntry ? await entryFromFile(row, fileEntry) : toEntry(row);
  const parsed = parseEntry({
    name: current.name,
    aliases: current.aliases,
    type: current.type,
    description: current.description,
    classification: current.classification,
    attributes: current.attributes,
    conceptId: current.conceptId,
    precision: current.precision,
    scale: current.scale,
    maxLength: current.maxLength,
    ...patch,
  });
  if (!parsed.success) return parsed;
  const d = { ...parsed.data, aliases: cleanAliases(parsed.data) };
  const attrs = await checkAttributes(tenantId, d.attributes);
  if (!attrs.success) return attrs;
  if (git) {
    if (d.name !== row.name && d.name in git.file.entries) return duplicateName(d.name);
    const clash = aliasClash(others(git.file, row.name), d);
    if (clash) return aliasConflict(clash);
    const concept = await conceptName(d.conceptId);
    if (!concept.success) return concept;
    const { [row.name]: _old, ...rest } = git.file.entries;
    return ok(await draftDictionary(tenantId, { entries: { ...rest, [d.name]: dictionaryEntry(d, concept.data) } }, git.ctx));
  }
  if (d.name !== row.name) {
    const clash = await prisma.fieldDictionaryEntry.findUnique({ where: { tenantId_name: { tenantId, name: d.name } } });
    if (clash) return duplicateName(d.name);
  }
  const conflict = await findAliasConflict(tenantId, d, id);
  if (conflict) return aliasConflict(conflict);
  const updated = await prisma.fieldDictionaryEntry.update({
    where: { id },
    data: {
      name: d.name,
      aliases: d.aliases,
      type: d.type,
      description: d.description,
      classification: d.classification ?? null,
      attributes: d.attributes as Prisma.InputJsonValue,
      conceptId: d.conceptId ?? null,
      ...typeColumns(d),
    },
  });
  return ok(toEntry(updated));
}

/** Deletes the entry; fields created from it keep their values and lose only the link (`dictionaryEntryId` set null by the foreign key). */
export async function deleteFieldDictionaryEntry(tenantId: string, id: string): Promise<Result<{ id: string }>>;
export async function deleteFieldDictionaryEntry(tenantId: string, id: string, ctx: ServiceContext): Promise<Result<{ id: string } | ConfigDraft>>;
export async function deleteFieldDictionaryEntry(tenantId: string, id: string, ctx?: ServiceContext): Promise<Result<{ id: string } | ConfigDraft>> {
  const git = await dictionaryFile(tenantId, ctx);
  const row = await dictionaryRow(tenantId, id, git?.file);
  if (!row) return notFound();
  if (git) {
    if (!(row.name in git.file.entries)) return notFound();
    const { [row.name]: _removed, ...rest } = git.file.entries;
    return ok(await draftDictionary(tenantId, { entries: rest }, git.ctx));
  }
  await prisma.fieldDictionaryEntry.delete({ where: { id } });
  return ok({ id });
}

/**
 * How many fields are linked to each of the tenant's entries (entries with none are absent). With `entryIds`, only those entries are counted,
 * so a page of the list costs one query for its rows only.
 */
export async function dictionaryUsageCounts(tenantId: string, entryIds?: readonly string[]): Promise<Record<string, number>> {
  if (entryIds && entryIds.length === 0) return {};
  const groups = await prisma.field.groupBy({
    by: ["dictionaryEntryId"],
    where: {
      dictionaryEntryId: entryIds ? { in: [...entryIds] } : { not: null },
      entity: { tenantId },
    },
    _count: { _all: true },
  });
  return Object.fromEntries(groups.flatMap((g) => (g.dictionaryEntryId ? [[g.dictionaryEntryId, g._count._all]] : [])));
}

/** What the admin Fields form offers: every classification level with its class, and the tenant's custom scalar and shared enum names. */
export interface DictionaryFormOptions {
  levels: { name: string; classNumber: number }[];
  customTypes: string[];
}

/**
 * The options of the admin Fields form (U9). Levels are the standard 1-5 scale plus the stored levels (custom ones included), once per name,
 * ordered by class then name. Custom types are the tenant's scalar, enum and union names (any domain), once per name, sorted.
 */
export async function dictionaryFormOptions(tenantId: string): Promise<DictionaryFormOptions> {
  const [rows, scalars, enums, unions] = await Promise.all([
    prisma.classificationLevel.findMany({ where: builtinsAnd(tenantId), select: { name: true, classNumber: true, tenantId: true } }),
    prisma.customScalar.findMany({ where: { tenantId }, select: { name: true } }),
    prisma.sharedEnum.findMany({ where: { tenantId }, select: { name: true } }),
    prisma.unionType.findMany({ where: { tenantId }, select: { name: true } }),
  ]);
  const levels = new Map<string, number>(CLASS_SCALE.map((c) => [c.level, c.classNumber]));
  for (const r of tenantFirst(rows)) if (!levels.has(r.name.toUpperCase())) levels.set(r.name, r.classNumber);
  return {
    levels: [...levels]
      .map(([name, classNumber]) => ({ name, classNumber }))
      .sort((a, b) => a.classNumber - b.classNumber || a.name.localeCompare(b.name)),
    customTypes: [...new Set([...scalars, ...enums, ...unions].map((t) => t.name))].sort((a, b) => a.localeCompare(b)),
  };
}

export type DictionaryDrift = "type" | "description" | "classification" | "attributes";

export interface DictionaryUsageRow {
  fieldId: string;
  fieldName: string;
  entityId: string;
  entityName: string;
  entitySlug: string;
  /** Slugs of the entity's domain and product; null for a tenant-level (Enterprise) entity. */
  domainSlug: string | null;
  productSlug: string | null;
  /** Which properties of the field differ from the entry (the entry is the reference). Empty when the field matches. */
  drift: DictionaryDrift[];
}

/** Key-order-independent JSON, so two attribute maps compare by content. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * The fields linked to an entry (`Field.dictionaryEntryId`), each with the properties that differ from the entry. Read-only: nothing is synced.
 * Both sides go through `dictionaryEntryFromField`, so attributes compare the way "save to dictionary" builds them (schema-scope values, derived
 * members removed): a derived member that differs is not drift.
 */
export async function dictionaryUsage(tenantId: string, entryId: string): Promise<Result<DictionaryUsageRow[]>> {
  const entry = await prisma.fieldDictionaryEntry.findFirst({ where: { id: entryId, tenantId } });
  if (!entry) return notFound();
  const listed = await listMetadataAttributes(tenantId, "field");
  if (!listed.success) return listed;
  const defs = listed.data;
  const ref = toEntry(entry);
  const refShape = dictionaryEntryFromField(
    {
      name: ref.name,
      type: ref.type,
      description: ref.description,
      classification: ref.classification,
      decorators: { typespec: { extensions: { openapi: ref.attributes } } },
    },
    defs,
  );
  const rows = await prisma.field.findMany({
    where: { dictionaryEntryId: entryId, entity: { tenantId } },
    include: { entity: { select: { id: true, name: true, slug: true, domain: { select: { slug: true } }, product: { select: { slug: true } } } } },
    orderBy: [{ entity: { name: "asc" } }, { name: "asc" }],
  });
  return ok(
    rows.map((f) => {
      const shape = dictionaryEntryFromField(f, defs);
      const drift: DictionaryDrift[] = [];
      if (shape.type !== refShape.type) drift.push("type");
      if (shape.description !== refShape.description) drift.push("description");
      if (shape.classification !== refShape.classification) drift.push("classification");
      if (canonical(shape.attributes) !== canonical(refShape.attributes)) drift.push("attributes");
      return {
        fieldId: f.id,
        fieldName: f.name,
        entityId: f.entity.id,
        entityName: f.entity.name,
        entitySlug: f.entity.slug,
        domainSlug: f.entity.domain?.slug ?? null,
        productSlug: f.entity.product?.slug ?? null,
        drift,
      };
    }),
  );
}
