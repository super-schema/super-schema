/**
 * Metadata Attribute Dictionary service — tenant-scoped x-* attribute definitions.
 *
 * Authorization (admin rights) is enforced by the calling layer; every query
 * here is scoped by tenantId. Rows owned by a pack (`pack` set) are read-only.
 */

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { checkValueSchema } from "@/lib/metadata-attributes/value-schema";
import {
  MetadataAttributeDefinitionSchema,
  type MetadataAttributeDefinition,
  type MetadataAttributeRecord,
  type MetadataAttributeTarget,
} from "@/types/schemas/metadata-attribute";
import { err, ok } from "@/types/result";
import type { Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";
import { PROTOBUF_OPTION_RANGE } from "@/lib/gitops/config-validate";
import { isGitStorage, type ConfigDraft } from "@/services/deployments/config-in-git";
import { attributeEntry, definitionOf, draftAttributes, nextOptionNumber, overlayAttributeRecords, readAttributes, withoutAttribute } from "@/services/governance/attributes-in-git";

/** A Git-mode tenant's attribute definitions are `.config/attributes.yaml`: the write becomes a draft of that file. */
/**
 * The stored definition an id names. A `draft:<key>` id (an attribute that exists only in the author's open draft, see `overlayAttributeRecords`)
 * names the file entry instead: only its key, scope and pack are read for it.
 */
async function attributeRow(tenantId: string, id: string, file: { attributes: Record<string, { scope?: string; pack?: string }> } | undefined) {
  if (!id.startsWith("draft:")) return prisma.metadataAttributeDefinition.findFirst({ where: { id, tenantId } });
  const key = id.slice("draft:".length);
  const entry = file?.attributes[key];
  return entry ? ({ id, tenantId, key, scope: entry.scope ?? "schema", pack: entry.pack ?? null } as unknown as Row) : null;
}
const gitMode = async (tenantId: string) => isGitStorage((await prisma.tenant.findUnique({ where: { id: tenantId }, select: { contentStorage: true } })) ?? { contentStorage: null });

/** Git mode always has the caller's context: the draft is theirs. */
function requireCtx(ctx: ServiceContext | undefined): ServiceContext {
  if (!ctx) throw new Error("A Git-mode tenant saves metadata attributes as drafts, which need the caller's service context");
  return ctx;
}

type Row = Awaited<ReturnType<typeof prisma.metadataAttributeDefinition.findFirstOrThrow>>;

function toRecord(row: Row): MetadataAttributeRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    key: row.key,
    label: row.label,
    description: row.description,
    valueSchema: row.valueSchema as unknown as MetadataAttributeRecord["valueSchema"],
    targets: row.targets as MetadataAttributeRecord["targets"],
    scope: row.scope as MetadataAttributeRecord["scope"],
    placement: row.placement as MetadataAttributeRecord["placement"],
    derive: (row.derive as Record<string, string> | null) ?? null,
    requiredWhen: row.requiredWhen as MetadataAttributeRecord["requiredWhen"],
    pack: row.pack,
    protobufOptionNumber: row.protobufOptionNumber,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function invalidSchema(problems: string[]) {
  return err({
    code: "INVALID_VALUE_SCHEMA",
    message: problems[0],
    details: { problems },
    suggestedFix: "Use only type, enum, format, pattern, minimum, maximum, minLength, maxLength, items, properties and required.",
  });
}

function parseDefinition(input: unknown): Result<MetadataAttributeDefinition> {
  const vs = (input as { valueSchema?: unknown } | null)?.valueSchema;
  const problems = checkValueSchema(vs);
  if (problems.length > 0) return invalidSchema(problems);
  const parsed = MetadataAttributeDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0].message,
      suggestedFix: "Check the metadata attribute fields.",
    });
  }
  return ok(parsed.data);
}

export async function listMetadataAttributes(
  tenantId: string,
  target?: "field" | "entity",
  db: Pick<Prisma.TransactionClient, "metadataAttributeDefinition"> = prisma,
  /** A Git-mode author: their open draft of attributes.yaml is shown instead of the rows. */
  author?: ServiceContext,
): Promise<Result<MetadataAttributeRecord[]>> {
  const rows = await db.metadataAttributeDefinition.findMany({
    where: { tenantId, ...(target ? { targets: { has: target satisfies MetadataAttributeTarget } } : {}) },
    orderBy: { key: "asc" },
  });
  const records = rows.map(toRecord);
  if (!author) return ok(records);
  const shown = await overlayAttributeRecords(tenantId, author, records);
  return ok(target ? shown.filter((r) => r.targets.includes(target)) : shown);
}

/** The Protobuf option numbers metadata attributes get: in the range protobuf reserves for an organization's own extensions. */
export const PROTOBUF_OPTION_NUMBER_MIN = PROTOBUF_OPTION_RANGE.min;
export const PROTOBUF_OPTION_NUMBER_MAX = PROTOBUF_OPTION_RANGE.max;

/** Thrown inside the insert's transaction (rolling it back) when the tenant has handed out every option number. */
export class ProtobufOptionNumbersExhausted extends Error {
  constructor(readonly tenantId: string) {
    super(`Tenant ${tenantId} has used every Protobuf option number up to ${PROTOBUF_OPTION_NUMBER_MAX}`);
  }
}

export function optionNumbersExhausted() {
  return err({
    code: "PROTOBUF_OPTION_NUMBERS_EXHAUSTED",
    message: `This tenant has used every Protobuf option number (${PROTOBUF_OPTION_NUMBER_MIN}–${PROTOBUF_OPTION_NUMBER_MAX}); numbers are never reused, so no more metadata attributes can be created`,
    suggestedFix: "Reuse an existing metadata attribute instead of creating a new one.",
  });
}

/**
 * The next Protobuf option number of `tenantId`, taken from its high-water mark (`metadata_attribute_counters`) in ONE statement: the
 * counter row is created on first use (starting past any number already held) or incremented, and its row lock serializes concurrent
 * creates until `tx` ends. Call it inside the transaction that inserts the attribute, so a rolled-back insert gives the number back and a
 * committed one never sees it again, not even after a delete. Throws {@link ProtobufOptionNumbersExhausted} past 99999.
 */
export async function takeProtobufOptionNumber(tx: Pick<Prisma.TransactionClient, "$queryRaw">, tenantId: string): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ taken: number }>>`
    INSERT INTO "metadata_attribute_counters" ("tenantId", "nextProtobufOption")
    VALUES (
      ${tenantId},
      GREATEST(
        ${PROTOBUF_OPTION_NUMBER_MIN}::integer,
        COALESCE((SELECT MAX("protobufOptionNumber") + 1 FROM "metadata_attribute_definitions" WHERE "tenantId" = ${tenantId}), 0)
      ) + 1
    )
    ON CONFLICT ("tenantId") DO UPDATE SET "nextProtobufOption" = "metadata_attribute_counters"."nextProtobufOption" + 1
    RETURNING "nextProtobufOption" - 1 AS "taken"`;
  const taken = Number(rows[0]?.taken);
  if (!Number.isInteger(taken) || taken > PROTOBUF_OPTION_NUMBER_MAX) throw new ProtobufOptionNumbersExhausted(tenantId);
  return taken;
}

/** Without a context a Git-mode tenant cannot draft (it throws); with one, a Git-mode tenant answers `{ draft }` instead of the record. */
export async function createMetadataAttribute(tenantId: string, input: unknown): Promise<Result<MetadataAttributeRecord>>;
export async function createMetadataAttribute(tenantId: string, input: unknown, ctx: ServiceContext): Promise<Result<MetadataAttributeRecord | ConfigDraft>>;
export async function createMetadataAttribute(
  tenantId: string,
  input: unknown,
  ctx?: ServiceContext,
): Promise<Result<MetadataAttributeRecord | ConfigDraft>> {
  const parsed = parseDefinition(input);
  if (!parsed.success) return parsed;
  const d = parsed.data;
  if (await gitMode(tenantId)) {
    const body = await readAttributes(tenantId, requireCtx(ctx));
    if (d.key in body.attributes) return duplicate(d.key);
    const number = nextOptionNumber(body);
    if (number === null) return optionNumbersExhausted();
    return ok(await draftAttributes(tenantId, { ...body, attributes: { ...body.attributes, [d.key]: attributeEntry(d, number) } }, requireCtx(ctx)));
  }
  const existing = await prisma.metadataAttributeDefinition.findUnique({ where: { tenantId_key: { tenantId, key: d.key } } });
  if (existing) return duplicate(d.key);
  try {
    const row = await prisma.$transaction(async (tx) => {
      const protobufOptionNumber = await takeProtobufOptionNumber(tx, tenantId);
      return tx.metadataAttributeDefinition.create({
        data: {
          tenantId,
          key: d.key,
          label: d.label,
          description: d.description,
          valueSchema: d.valueSchema as unknown as Prisma.InputJsonValue,
          targets: d.targets,
          scope: d.scope,
          placement: d.placement,
          derive: d.derive ? (d.derive as Prisma.InputJsonValue) : Prisma.DbNull,
          requiredWhen: d.requiredWhen,
          pack: d.pack ?? null,
          protobufOptionNumber,
        },
      });
    });
    return ok(toRecord(row));
  } catch (e) {
    if (e instanceof ProtobufOptionNumbersExhausted) return optionNumbersExhausted();
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return duplicate(d.key);
    throw e;
  }
}

function duplicate(key: string) {
  return err({
    code: "DUPLICATE_KEY",
    message: `Metadata attribute "${key}" already exists`,
    suggestedFix: "Choose a different key.",
  });
}

function notFound() {
  return err({ code: "NOT_FOUND", message: "Metadata attribute not found", suggestedFix: "Refresh and try again." });
}

function packOwned(pack: string) {
  return err({
    code: "PACK_OWNED",
    message: `This attribute is owned by the "${pack}" pack and cannot be changed`,
    suggestedFix: "Uninstall the pack to remove it.",
  });
}

/**
 * How many items of `tenantId` still hold a value for `key`: fields (`decorators.typespec.extensions.openapi`), entities
 * (`metadata.custom.extensions`), API operations (`decorators.extensions`), the channels / messages / operations of event drafts
 * (`document.<list>[].extensions`) and message / operation traits (top-level `x-` keys of `spec`). The JSON columns are searched directly.
 * A value nested inside another attribute's value is not counted (N2: out of scope, documented in docs/dictionaries.md).
 */
export async function countStoredAttributeValues(
  tenantId: string,
  key: string,
  db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma,
): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: bigint | number }>>`
    SELECT (
      (SELECT COUNT(*) FROM "fields" f JOIN "entities" e ON e."id" = f."entityId"
        WHERE e."tenantId" = ${tenantId} AND (f."decorators" #> '{typespec,extensions,openapi}') -> ${key} IS NOT NULL)
    + (SELECT COUNT(*) FROM "entities" e
        WHERE e."tenantId" = ${tenantId} AND (e."metadata" #> '{custom,extensions}') -> ${key} IS NOT NULL)
    + (SELECT COUNT(*) FROM "operations" o JOIN "service_definitions" s ON s."id" = o."serviceId"
        WHERE s."tenantId" = ${tenantId} AND (o."decorators" -> 'extensions') -> ${key} IS NOT NULL)
    + (SELECT COUNT(*) FROM "event_specs" ev,
          LATERAL jsonb_array_elements(
            (CASE WHEN jsonb_typeof(ev."document" -> 'channels') = 'array' THEN ev."document" -> 'channels' ELSE '[]'::jsonb END)
            || (CASE WHEN jsonb_typeof(ev."document" -> 'messages') = 'array' THEN ev."document" -> 'messages' ELSE '[]'::jsonb END)
            || (CASE WHEN jsonb_typeof(ev."document" -> 'operations') = 'array' THEN ev."document" -> 'operations' ELSE '[]'::jsonb END)
          ) AS item
        WHERE ev."tenantId" = ${tenantId} AND jsonb_typeof(item) = 'object' AND (item -> 'extensions') -> ${key} IS NOT NULL)
    + (SELECT COUNT(*) FROM "traits" t
        WHERE t."tenantId" = ${tenantId} AND jsonb_typeof(t."spec") = 'object' AND t."spec" -> ${key} IS NOT NULL)
    ) AS n`;
  return Number(rows[0]?.n ?? 0);
}

/** Refuses a change that would turn the stored values of an `internal` attribute into ordinary (emitted) extensions. */
async function internalValuesGuard(tenantId: string, row: { key: string; scope: string }) {
  if (row.scope !== "internal") return undefined;
  const count = await countStoredAttributeValues(tenantId, row.key);
  if (count === 0) return undefined;
  return err({
    code: "INTERNAL_VALUES_EXIST",
    message: `${count} item(s) still hold a value for the internal attribute "${row.key}". Remove the stored values first; deleting this definition would publish them.`,
    details: { count, key: row.key },
    suggestedFix: "Remove the stored values first; deleting this definition would publish them.",
  });
}

export async function updateMetadataAttribute(tenantId: string, id: string, patch: Partial<MetadataAttributeDefinition>): Promise<Result<MetadataAttributeRecord>>;
export async function updateMetadataAttribute(tenantId: string, id: string, patch: Partial<MetadataAttributeDefinition>, ctx: ServiceContext): Promise<Result<MetadataAttributeRecord | ConfigDraft>>;
export async function updateMetadataAttribute(
  tenantId: string,
  id: string,
  patch: Partial<MetadataAttributeDefinition>,
  ctx?: ServiceContext,
): Promise<Result<MetadataAttributeRecord | ConfigDraft>> {
  const file = (await gitMode(tenantId)) ? await readAttributes(tenantId, requireCtx(ctx)) : undefined;
  const row = await attributeRow(tenantId, id, file);
  if (!row) return notFound();
  const entry = file?.attributes[row.key];
  // In Git mode the file (or the author's draft of it) is the definition; a row the draft already removed is gone.
  if (file && !entry) return notFound();
  const pack = entry ? entry.pack : row.pack;
  if (pack) return packOwned(pack);
  const current = entry ? (definitionOf(row.key, entry) as unknown as MetadataAttributeRecord) : toRecord(row);
  const merged = {
    key: current.key,
    label: current.label,
    description: current.description,
    valueSchema: current.valueSchema,
    targets: current.targets,
    scope: current.scope,
    placement: current.placement,
    derive: current.derive,
    requiredWhen: current.requiredWhen,
    pack: current.pack,
    ...patch,
  };
  const parsed = parseDefinition(merged);
  if (!parsed.success) return parsed;
  const d = parsed.data;
  if (d.key !== row.key) {
    // The values stored under the old key would no longer be known as internal: they would be emitted.
    const refused = await internalValuesGuard(tenantId, row);
    if (refused) return refused;
    const clash = file ? d.key in file.attributes : await prisma.metadataAttributeDefinition.findUnique({ where: { tenantId_key: { tenantId, key: d.key } } });
    if (clash) return duplicate(d.key);
  }
  if (file && entry) {
    const { [row.key]: _old, ...rest } = file.attributes;
    return ok(await draftAttributes(tenantId, { ...file, attributes: { ...rest, [d.key]: attributeEntry(d, entry.protobufOptionNumber ?? nextOptionNumber(file) ?? 0) } }, requireCtx(ctx)));
  }
  const updated = await prisma.metadataAttributeDefinition.update({
    where: { id },
    data: {
      key: d.key,
      label: d.label,
      description: d.description,
      valueSchema: d.valueSchema as unknown as Prisma.InputJsonValue,
      targets: d.targets,
      scope: d.scope,
      placement: d.placement,
      derive: d.derive ? (d.derive as Prisma.InputJsonValue) : Prisma.DbNull,
      requiredWhen: d.requiredWhen,
    },
  });
  return ok(toRecord(updated));
}

export async function deleteMetadataAttribute(tenantId: string, id: string): Promise<Result<{ id: string }>>;
export async function deleteMetadataAttribute(tenantId: string, id: string, ctx: ServiceContext): Promise<Result<{ id: string } | ConfigDraft>>;
export async function deleteMetadataAttribute(tenantId: string, id: string, ctx?: ServiceContext): Promise<Result<{ id: string } | ConfigDraft>> {
  const file = (await gitMode(tenantId)) ? await readAttributes(tenantId, requireCtx(ctx)) : undefined;
  const row = await attributeRow(tenantId, id, file);
  if (!row) return notFound();
  const entry = file?.attributes[row.key];
  if (file && !entry) return notFound();
  const pack = entry ? entry.pack : row.pack;
  if (pack) return packOwned(pack);
  const refused = await internalValuesGuard(tenantId, entry ? { key: row.key, scope: entry.scope ?? "schema" } : row);
  if (refused) return refused;
  // The number moves to `reserved`: it is never handed out again, as the counter guarantees for rows.
  if (file) return ok(await draftAttributes(tenantId, withoutAttribute(file, row.key), requireCtx(ctx)));
  await prisma.metadataAttributeDefinition.delete({ where: { id } });
  return ok({ id });
}
