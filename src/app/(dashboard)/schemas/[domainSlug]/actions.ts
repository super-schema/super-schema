"use server";

import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { AuditUserMissingError, withAudit } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { generateSlug } from "@/lib/slug";
import { entityNameMessage } from "@/lib/entity-name";
import { builtInRenamedMessage, firstReservedFieldNameMessage, renameReservedFields, renameReservedNames, reservedFieldNameMessage, reservedFieldRenamedMessage, reservedNameRenamedMessage } from "@/lib/reserved-field-names";
import { ensureDefaultProductId } from "@/lib/org-defaults";
import { getActiveTenantId } from "@/lib/active-tenant";
import type { ActionId } from "@/lib/access";
import { authorizeSubject, guardSubject, guardTarget, unexpectedFailure } from "@/lib/action-context";
import { FOREIGN_REFERENCE_MESSAGE, fieldsReferenceAllowed } from "@/lib/references/foreign-reference-guard";
import {
  isBoolean, isPlainObject, isString, isStringArray, isStringOrNull, optional, pickEditable, readFields,
} from "@/lib/editable-fields";
import { parseScopeTarget, requireId } from "@/services/events/service-guards";
import { STALE_SESSION_ENTITY_ERROR } from "@/lib/current-user";
import { deleteEntityGuarded, entityDeleteFailure } from "@/services/events/entity-pin-usage";
import { firstInvalidDecimalFactMessage } from "@/lib/entity-field-input";
import { dictionaryLinkedFieldCreates } from "@/services/field-dictionary-links";
import { resolveScope, type ScopeTarget } from "@/lib/asset-scope";
import { validateScope, type LevelScope } from "@/lib/levels";
import { assertNameAvailable, type NamedAsset, type RegistryKind } from "@/services/name-registry.service";
import { createImportedEntities, entityExtensionsMetadata, existingEntityNames, IMPORT_TRANSACTION_OPTIONS } from "@/services/imported-entities";
import { cascadeEnumToFields, cascadeScalarToFields, cascadeTenantEnumToFields, EXTENDS_METADATA_KEY, linkImportedEntity, readValueDescriptions, relinkDanglingFields, relinkDanglingFieldsToEnum, relinkDanglingFieldsToScalar } from "@/services/imported-links";
import { readScalarConstraints, SCALAR_CONSTRAINT_KEYS, type ScalarConstraints } from "@/lib/importers/scalar-asset";
import { builtInNameConflict } from "@/lib/compiler/built-in-names";
import { renameBuiltInPayload } from "@/lib/builtin-entity-renames";
import { createInScope, ServiceErrorRejection, writeWithUniqueName } from "@/services/scoped-create.service";
import { actionErrorText, isOpaqueErrorCode } from "@/types/action-result";
import { err, ok } from "@/types/result";
import type { Result, ServiceError } from "@/types/result";
import type { z } from "zod";
import {
  LEGACY_BODY_LOCATION,
  type apiParameterSchema,
  type apiResponseSchema,
  type ApiOperation,
  type ApiOperationInput,
  type ApiParameter,
} from "@/types/schemas/api-operation";
import { checkApiOperation, formatIssues, parseApiOperation, validateApiOperation, type ApiOperationIssue } from "@/lib/api-operations/validate";
import { OPERATION_DETAILS_INCLUDE, operationChildRows, operationColumns, operationFromRecord, operationRecordFromRow } from "@/lib/api-operations/records";

const STALE_SESSION_IMPORT_ERROR =
  "Your session is stale. Sign out and sign in again, then retry the import.";

/**
 * `validateScope("api", …)` guarantees an API carries a domain; this narrows the
 * type for ServiceDefinition's required `domainId` column.
 */
function requireApiPlacement(scope: LevelScope) {
  if (!scope.domainId) throw new Error("An API must belong to a domain.");
  return { tenantId: scope.tenantId, domainId: scope.domainId, productId: scope.productId };
}

/**
 * An entity-scoped API always lives at its owning entity's product scope; a
 * tenant-level (Enterprise) entity cannot own one.
 */
async function resolveEntityApiTarget(
  entityId: unknown
): Promise<{ target: ScopeTarget } | { error: string }> {
  if (typeof entityId !== "string" || !entityId) return { error: "Select an entity for an entity-scoped API" };
  // An API lives at its entity's own place: the entity must be in the active tenant and the caller's role must reach `asset.write` over it. An
  // entity of another tenant, or one the caller's roles do not cover, reads exactly like a missing one (same answer, nothing derived from it).
  const access = await guardSubject("asset.write", { kind: "entity", id: entityId }, { label: "Entity" });
  if (!access.allowed) return { error: access.refusal.error };
  const entity = await prisma.entity.findUnique({
    where: { id: entityId },
    select: { id: true, productId: true },
  });
  if (!entity) return { error: "Entity not found" };
  if (!entity.productId) return { error: "Enterprise entities cannot own APIs" };
  return { target: { level: "PRODUCT", productId: entity.productId } };
}

const DATA_TYPE_TARGET_REQUIRED = "A domain or scope target is required";

/**
 * Data types are created at an explicit `target`; the original call shape passes
 * only a domain. Enterprise (TENANT) callers have no domain and always pass a target,
 * but the tenant is never taken from the client: a TENANT target is created under the
 * server-resolved active tenant, whatever `tenantId` the caller supplied.
 *
 * Both arguments arrive from the browser untyped: a target that is not a well-formed scope target (unknown level, missing /
 * non-string id) or a `domainId` that is neither null nor a string is a VALIDATION_ERROR here, before any query, instead of
 * a Prisma validation message further down.
 */
async function dataTypeTarget(domainId: unknown, target: unknown): Promise<Result<ScopeTarget>> {
  if (target !== undefined && target !== null) {
    if (isPlainObject(target) && (target as { level?: unknown }).level === "TENANT") {
      return ok({ level: "TENANT", tenantId: await getActiveTenantId() });
    }
    return parseScopeTarget(target);
  }
  if (domainId === null || domainId === undefined || domainId === "") {
    return err({ code: "VALIDATION_ERROR", message: DATA_TYPE_TARGET_REQUIRED });
  }
  const id = requireId(domainId, "domainId");
  return id.success ? ok({ level: "DOMAIN", domainId: id.data }) : id;
}

/**
 * A create's target (data type, API, bulk import) carries a domain / product id from the client: it must lie in the active tenant AND the
 * caller's roles must reach `action` over it (a domain-scoped author only inside their domain). Null when it does; otherwise the very `{ error }`
 * a missing target gets (`resolveScope`'s NOT_FOUND text; a generic refusal for too low a role), so a foreign one reveals nothing.
 */
async function guardedTarget(action: ActionId, target: ScopeTarget): Promise<{ error: string } | null> {
  const access = await guardTarget(action, target);
  return access.allowed ? null : { error: access.refusal.error };
}

/** May the caller READ the entity `id`? What an entity id written inside a field's decorators (a reference) must satisfy. */
async function readableEntity(id: string): Promise<boolean> {
  return (await authorizeSubject("entity.read", { kind: "entity", id })).success;
}

/** What the older asset actions answer: `{ success: true }`, or a failure `{ error }` with its code where there is one. */
type AssetOutcome =
  | {
      success: true; error?: undefined; code?: undefined; /** Fields re-derived from an edited shared enum / scalar. */ updatedFields?: number;
      /** Symbols an enum edit removed: a breaking change for every entity whose fields use the enum (their next publish needs a MAJOR). */
      removedValues?: string[];
      /** Entities whose fields an enum edit changed. */
      affectedEntities?: number;
    }
  | { success?: undefined; error: string; code?: string; updatedFields?: undefined; removedValues?: undefined; affectedEntities?: undefined };

/** The wire shape of the older (non-Result) actions: `{ error }` plus the failure code where there is one. */
const failure = (error: ServiceError) => ({ error: error.message, code: error.code });

/** A required, non-blank name, trimmed: the name registry compares trimmed names, so the stored name must be trimmed too. */
function trimmedName(value: unknown, label: string): Result<string> {
  if (typeof value !== "string" || value.trim() === "") {
    return err({ code: "VALIDATION_ERROR", message: `${label} name is required` });
  }
  return ok(value.trim());
}

export interface CreateFieldInput {
  name: string;
  type: string;
  nullable: boolean;
  isKey: boolean;
  description: string;
  classification: string | null;
  precision: number | null;
  scale: number | null;
  aliases?: string[];
  /** Human-readable name kept apart from the field name (a library field's sheet spelling). */
  displayName?: string | null;
  decorators?: Record<string, unknown>;
  /** Protobuf field number, preserved by schema imports (Field.fieldNumber). */
  fieldNumber?: number | null;
  /**
   * The tenant enterprise attribute (field dictionary entry) this field comes from, by name (a tenant library template). Resolved inside
   * the caller's tenant at create; an unknown name creates the field unlinked. A client id is never read.
   */
  dictionaryEntryName?: string | null;
}

/**
 * Create an entity at product level through the shared scoped-create pattern
 * (placement matrix + line-unique name registry under the tenant lock), audited.
 * Returns `{ error }` for placement/registry rejections; other failures (stale
 * session, DB unique-index hits) propagate to the caller's catch.
 */
async function createProductEntity(params: {
  userId: string;
  domainId: string;
  productId?: string;
  name: string;
  description: string;
  fields?: CreateFieldInput[];
  /** Entity-level vendor extensions of an import (`metadata.custom.extensions`); sanitised here. */
  extensions?: unknown;
  /** The base an import names (`allOf` of another file): its parent when the product has an entity of that name. */
  extends?: string;
}): Promise<{ entityId: string } | { error: string }> {
  const { userId, domainId, description, fields } = params;
  const name = params.name.trim();

  const reservedMsg = entityNameMessage(name);
  if (reservedMsg) {
    return { error: reservedMsg };
  }
  // The URL name is the name's slug: a name with no letter or digit has none, and the entity could not be opened.
  if (generateSlug(name) === "") {
    return { error: "Entity name must contain at least one letter or digit" };
  }

  const productId = params.productId ?? (await ensureDefaultProductId(domainId));

  try {
    const entity = await withAudit({
      action: "CREATE",
      entityType: "Entity",
      entityId: "pending",
      userId,
      fn: async () => {
        const created = await createInScope(prisma, {
          kind: "entity",
          target: { level: "PRODUCT", productId },
          name,
          precondition: (scope) =>
            scope.domainId === domainId
              ? ok(undefined)
              : err({ code: "INVALID_SCOPE", message: "Product does not belong to this domain" }),
          write: async (tx, scope) => {
            // Another file of the same folder, imported earlier: a dangling `$ref` / a base that the product has an entity for is linked.
            const linked = fields ? await linkImportedEntity(tx, { productId, fields }) : undefined;
            const row = await tx.entity.create({
              data: {
                name,
                slug: generateSlug(name),
                ...scope,
                description,
                ownerId: userId,
                ...(params.extends
                  ? { metadata: { ...(entityExtensionsMetadata(params.extensions).metadata ?? {}), [EXTENDS_METADATA_KEY]: params.extends } }
                  : entityExtensionsMetadata(params.extensions)),
                ...(linked && { fields: { create: await dictionaryLinkedFieldCreates(tx, scope.tenantId, linked.fields) } }),
              },
            });
            await relinkDanglingFields(tx, { productId, entity: { id: row.id, name }, actor: { userId, tenantId: scope.tenantId } });
            return row;
          },
        });
        if (!created.success) throw new ServiceErrorRejection(created.error);
        return created.data;
      },
    });
    return { entityId: entity.id };
  } catch (e: unknown) {
    if (e instanceof ServiceErrorRejection) return { error: e.message };
    throw e;
  }
}

export async function createEntityWithFieldsAction(
  domainId: string,
  data: { name: string; description: string; fields: CreateFieldInput[]; extensions?: Record<string, unknown>; extends?: string },
  productId?: string
) {

  // The details arrive from the browser untyped: a payload that is not an object, or whose name is not a string, is a
  // validation failure here instead of a TypeError further down.
  if (!isPlainObject(data)) return { error: "Entity details are required", code: "VALIDATION_ERROR" };
  const { name, description, fields, extensions } = data;
  const baseName = typeof data.extends === "string" && data.extends.trim() !== "" ? data.extends.trim() : undefined;

  if (typeof name !== "string" || name.trim().length === 0) {
    return { error: "Entity name is required" };
  }

  if (name.length > 128) {
    return { error: "Entity name must be 128 characters or less" };
  }

  // A field named like a key the AsyncAPI parser cannot read is refused by name, before anything is created.
  const reservedField = firstReservedFieldNameMessage(fields);
  if (reservedField !== null) return { error: reservedField, code: "VALIDATION_ERROR" };

  // A precision or scale the database cannot hold is said by name here, not an unexpected failure of the create.
  const badDecimalFact = firstInvalidDecimalFactMessage(fields);
  if (badDecimalFact !== null) return { error: badDecimalFact, code: "VALIDATION_ERROR" };

  try {
    // The entity is created in a product (the named one, else the domain's default): judged at that place (`entity.write`), in the ACTIVE tenant.
    const access = await guardSubject("entity.write", productId ? { kind: "product", id: productId } : { kind: "domain", id: domainId }, { label: "Domain", unauthenticated: "You must be logged in" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };

    // An entity id inside a field's decorators is what publish pins and the renderers load: it must be an entity of the active tenant.
    if (!(await fieldsReferenceAllowed(fields, readableEntity))) {
      return { error: FOREIGN_REFERENCE_MESSAGE, code: "VALIDATION_ERROR" as const };
    }

    const currentUserId = access.principal.userId;

    const created = await createProductEntity({
      userId: currentUserId,
      domainId,
      productId,
      name,
      description,
      fields,
      extensions,
      extends: baseName,
    });
    if ("error" in created) return { error: created.error };

    revalidatePath("/schemas");
    return { success: true, entityId: created.entityId };
  } catch (e: unknown) {
    if (e instanceof AuditUserMissingError) {
      return { error: STALE_SESSION_ENTITY_ERROR };
    }
    if (e instanceof Error && e.message.includes("Unique constraint")) {
      return { error: `An entity named "${name}" already exists in this domain` };
    }
    return { ...unexpectedFailure("createEntityWithFieldsAction", e) };
  }
}

export async function createEntityAction(domainId: string, formData: FormData) {

  const name = formData instanceof FormData ? formData.get("name") : null;
  const rawDescription = formData instanceof FormData ? formData.get("description") : null;
  const description = typeof rawDescription === "string" ? rawDescription : "";

  if (typeof name !== "string" || name.trim().length === 0) {
    return { error: "Entity name is required" };
  }

  if (name.length > 128) {
    return { error: "Entity name must be 128 characters or less" };
  }

  try {
    // The entity is created in the domain's default product: judged at the domain (`entity.write`), in the ACTIVE tenant.
    const access = await guardSubject("entity.write", { kind: "domain", id: domainId }, { label: "Domain", unauthenticated: "You must be logged in" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };

    const currentUserId = access.principal.userId;

    const created = await createProductEntity({
      userId: currentUserId,
      domainId,
      name,
      description,
    });
    if ("error" in created) return { error: created.error };

    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    if (e instanceof AuditUserMissingError) {
      return { error: STALE_SESSION_ENTITY_ERROR };
    }
    if (e instanceof Error && e.message.includes("Unique constraint")) {
      return { error: `An entity named "${name}" already exists in this domain` };
    }
    return { ...unexpectedFailure("createEntityAction", e) };
  }
}

// ---------------------------------------------------------------------------
// Model field CRUD
// ---------------------------------------------------------------------------

export async function addModelFieldAction(
  modelId: string,
  data: { name: string; type: string; nullable?: boolean; isKey?: boolean; description?: string }
): Promise<AssetOutcome> {

  const id = requireId(modelId, "Model id");
  if (!id.success) return failure(id.error);
  const input = readFields(
    data,
    { name: isString, type: isString, nullable: optional(isBoolean), isKey: optional(isBoolean), description: optional(isString) },
    "a model field"
  );
  if (!input.success) return failure(input.error);
  const name = trimmedName(input.data.name, "Field");
  if (!name.success) return failure(name.error);
  // A field named like a key the AsyncAPI parser cannot read is refused (a model spread into an entity carries its fields into the payload).
  const reservedField = reservedFieldNameMessage(name.data);
  if (reservedField !== null) return { error: reservedField, code: "VALIDATION_ERROR" };

  try {
    // The PARENT is a model of a domain: judged at that domain (`asset.write`), in the active tenant, before anything of it is read.
    const access = await guardSubject("asset.write", { kind: "model", id: id.data }, { label: "Model" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const model = await prisma.modelDefinition.findUnique({ where: { id: id.data }, select: { _count: { select: { fields: true } } } });
    if (!model) return { error: "Model not found", code: "NOT_FOUND" as const };

    await prisma.modelFieldDefinition.create({
      data: {
        modelId: id.data,
        name: name.data,
        type: input.data.type as string,
        nullable: (input.data.nullable as boolean | undefined) ?? true,
        isKey: (input.data.isKey as boolean | undefined) ?? false,
        description: (input.data.description as string | undefined) ?? "",
        sortOrder: model._count.fields,
      },
    });

    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    if (e instanceof Error && e.message.includes("Unique constraint")) {
      return { error: `Field "${name.data}" already exists`, code: "NAME_CONFLICT" };
    }
    return { ...unexpectedFailure("addModelFieldAction", e) };
  }
}

/**
 * Editable columns of a model field. `modelId` (the move-to-another-model column), `sortOrder` and every other column are
 * deliberately absent: an update that names anything else is rejected with VALIDATION_ERROR.
 */
const MODEL_FIELD_EDITABLE = {
  name: isString, type: isString, nullable: isBoolean, isKey: isBoolean, description: isString,
};

export async function updateModelFieldAction(
  fieldId: string,
  data: { name?: string; type?: string; nullable?: boolean; isKey?: boolean; description?: string }
): Promise<AssetOutcome> {

  const id = requireId(fieldId, "Field id");
  if (!id.success) return failure(id.error);
  const picked = pickEditable(data, MODEL_FIELD_EDITABLE, "a model field");
  if (!picked.success) return failure(picked.error);
  if (picked.data.name !== undefined) {
    const name = trimmedName(picked.data.name, "Field");
    if (!name.success) return failure(name.error);
    picked.data.name = name.data;
  }

  try {
    // The field's place (its model's domain) is judged BEFORE anything of it is read: the active tenant and `asset.write`.
    const access = await guardSubject("asset.write", { kind: "modelField", id: id.data }, { label: "Field" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const row = await prisma.modelFieldDefinition.findUnique({ where: { id: id.data }, select: { name: true } });
    if (!row) return { error: "Field not found", code: "NOT_FOUND" as const };

    // A RENAME to a name the AsyncAPI parser cannot read is refused; a name that does not change is not looked at (an old field stays editable).
    if (typeof picked.data.name === "string" && picked.data.name !== row.name) {
      const reservedField = reservedFieldNameMessage(picked.data.name);
      if (reservedField !== null) return { error: reservedField, code: "VALIDATION_ERROR" };
    }

    await prisma.modelFieldDefinition.update({ where: { id: id.data }, data: picked.data as Prisma.ModelFieldDefinitionUpdateInput });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    if (e instanceof Error && e.message.includes("Unique constraint")) {
      return { error: `Field "${picked.data.name}" already exists`, code: "NAME_CONFLICT" };
    }
    return { ...unexpectedFailure("updateModelFieldAction", e) };
  }
}

export async function deleteModelFieldAction(fieldId: string): Promise<AssetOutcome> {

  const id = requireId(fieldId, "Field id");
  if (!id.success) return failure(id.error);

  try {
    const access = await guardSubject("asset.write", { kind: "modelField", id: id.data }, { label: "Field" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    await prisma.modelFieldDefinition.delete({ where: { id: id.data } });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("deleteModelFieldAction", e) };
  }
}

// ---------------------------------------------------------------------------
// Entity delete
// ---------------------------------------------------------------------------

/** What the delete toast shows for a blocked entity: the service message plus its one-line remedy. */
const inUseText = (e: ServiceError) => actionErrorText({ error: e.message, suggestedFix: e.suggestedFix });

export async function deleteEntityAction(entityId: string) {
  // Declared outside the try: the catch explains a P2003 for this very entity.
  let entity: { id: string; name: string; tenantId: string } | null = null;
  try {
    // Deleting an entity is an edit of it (`entity.write` over ITS place, in the active tenant): judged before anything is read or deleted.
    const access = await guardSubject("entity.write", { kind: "entity", id: entityId }, { label: "Entity" });
    if (!access.allowed) return { error: access.refusal.error };
    const currentUserId = access.principal.userId;

    // Verify the entity exists before attempting delete
    entity = await prisma.entity.findUnique({
      where: { id: entityId },
      select: { id: true, name: true, tenantId: true },
    });
    if (!entity) return { error: "Entity not found" };
    const target = entity;

    // The guards (library traits that pin it, other entities whose published versions reference one of its versions, events —
    // drafts and published versions, pinned or unpinned — that name it: none of them has a foreign key that would stop the
    // delete) and the delete itself run in ONE transaction under the entity row's lock: an event publish can no longer slip a
    // published pin onto it between the check and the delete. A blocked delete aborts before the audit row.
    await withAudit({
      action: "DELETE",
      entityType: "Entity",
      entityId,
      userId: currentUserId,
      fn: async () => {
        const blocked = await deleteEntityGuarded(prisma, target);
        if (blocked) throw new ServiceErrorRejection(blocked);
        return { id: entityId };
      },
    });

    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    if (e instanceof AuditUserMissingError) {
      return { error: "Your session is stale. Sign out and sign in again, then retry." };
    }
    if (e instanceof ServiceErrorRejection) {
      // IN_USE names what holds it; NOT_FOUND = the row went away since it was read: the same answer as a missing entity.
      return { error: e.serviceError.code === "NOT_FOUND" ? "Entity not found" : inUseText(e.serviceError) };
    }
    // P2003 (a pin that landed since the check) -> IN_USE by name; lock timeout / deadlock -> retryable CONFLICT; anything
    // else -> the generic message (the driver text is logged, never shown).
    return { error: inUseText(await entityDeleteFailure(prisma, entity ?? { id: entityId }, e)) };
  }
}

// ---------------------------------------------------------------------------
// Shared Enum CRUD
// ---------------------------------------------------------------------------

export async function createSharedEnumAction(
  domainId: string | null,
  data: { name: string; values: string[]; description?: string },
  target?: ScopeTarget
): Promise<AssetOutcome> {
  const input = readFields(data, { name: isString, values: isStringArray, description: optional(isString) }, "an enum");
  if (!input.success) return failure(input.error);
  const name = trimmedName(input.data.name, "Enum");
  if (!name.success) return failure(name.error);
  try {
    const scopeTarget = await dataTypeTarget(domainId, target);
    if (!scopeTarget.success) return failure(scopeTarget.error);
    // A DOMAIN / PRODUCT target is a client id: it must lie in the active tenant and the caller's roles must reach `asset.write` over it
    // (a foreign one, or one their roles do not cover, reads exactly like a missing one).
    const notOwned = await guardedTarget("asset.write", scopeTarget.data);
    if (notOwned) return { ...notOwned };
    const result = await createInScope(prisma, {
      kind: "dataType",
      target: scopeTarget.data,
      name: name.data,
      write: (tx, scope) =>
        tx.sharedEnum.create({
          data: { name: name.data, values: input.data.values as string[], description: (input.data.description as string | undefined) ?? "", ...scope },
        }),
    });
    if (!result.success) return { error: result.error.message };
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("createSharedEnumAction", e) };
  }
}

export async function deleteSharedEnumAction(enumId: string): Promise<AssetOutcome> {
  const id = requireId(enumId, "Enum id");
  if (!id.success) return failure(id.error);
  try {
    const access = await guardSubject("asset.write", { kind: "sharedEnum", id: id.data }, { label: "Enum" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    await prisma.sharedEnum.delete({ where: { id: id.data } });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("deleteSharedEnumAction", e) };
  }
}

/**
 * Editable columns of an enum / scalar / union. Placement (`tenantId` / `domainId` / `productId`), `id`, timestamps and
 * `name` are deliberately absent: a data type has no move or rename path through these actions (a rename would have to go
 * through the line-unique name registry), so an update that names any of them is rejected with VALIDATION_ERROR.
 */
const ENUM_EDITABLE = { values: isStringArray, description: isString, valueDescriptions: isStringRecordOrNull };
const SCALAR_EDITABLE = { baseType: isString, logicalType: isStringOrNull, format: isStringOrNull, pattern: isStringOrNull, constraints: isConstraintsOrNull, description: isString };
const UNION_EDITABLE = { memberTypes: isStringArray, description: isString };

/** An enum's `valueDescriptions` edit: null (none) or an object of strings. */
function isStringRecordOrNull(value: unknown): value is Record<string, string> | null {
  if (value === null) return true;
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((v) => typeof v === "string");
}

/** A scalar's `constraints` edit: null (none) or an object of finite numbers under the known keys. */
function isConstraintsOrNull(value: unknown): value is ScalarConstraints | null {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([k, v]) => (SCALAR_CONSTRAINT_KEYS as readonly string[]).includes(k) && typeof v === "number" && Number.isFinite(v));
}

export async function updateSharedEnumAction(
  enumId: string,
  data: { values?: string[]; description?: string; valueDescriptions?: Record<string, string> | null }
): Promise<AssetOutcome> {

  const id = requireId(enumId, "Enum id");
  if (!id.success) return failure(id.error);
  const picked = pickEditable(data, ENUM_EDITABLE, "an enum");
  if (!picked.success) return failure(picked.error);

  try {
    const access = await guardSubject("asset.write", { kind: "sharedEnum", id: id.data }, { label: "Enum" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const { valueDescriptions, ...rest } = picked.data as Record<string, unknown>;
    // The enum is the one place its symbols and their descriptions are edited: every field that uses it (`decorators.enumName`) follows.
    const touched = new Set<string>();
    let removedValues: string[] = [];
    const updatedFields = await prisma.$transaction(async (tx) => {
      const before = await tx.sharedEnum.findUnique({ where: { id: id.data }, select: { values: true } });
      const row = await tx.sharedEnum.update({
        where: { id: id.data },
        data: {
          ...rest,
          ...(valueDescriptions !== undefined ? { valueDescriptions: valueDescriptions === null ? Prisma.DbNull : (valueDescriptions as Prisma.InputJsonObject) } : {}),
        } as Prisma.SharedEnumUpdateInput,
      });
      removedValues = (before?.values ?? []).filter((value) => !row.values.includes(value));
      const enumValue = { name: row.name, values: row.values, valueDescriptions: readValueDescriptions(row.valueDescriptions) };
      if (row.domainId) return cascadeEnumToFields(tx, { domainId: row.domainId, productId: row.productId, enum: enumValue }, touched);
      return cascadeTenantEnumToFields(tx, { tenantId: row.tenantId, enumId: row.id, enum: enumValue }, touched);
    }, IMPORT_TRANSACTION_OPTIONS);
    revalidatePath("/schemas");
    return { success: true, updatedFields, ...(removedValues.length > 0 ? { removedValues, affectedEntities: touched.size } : {}) };
  } catch (e: unknown) {
    return { ...unexpectedFailure("updateSharedEnumAction", e) };
  }
}

// ---------------------------------------------------------------------------
// Custom Scalar CRUD
// ---------------------------------------------------------------------------

export async function createCustomScalarAction(
  domainId: string | null,
  data: { name: string; baseType: string; logicalType?: string | null; format?: string; pattern?: string; constraints?: ScalarConstraints | null; description?: string },
  target?: ScopeTarget
): Promise<AssetOutcome> {
  const input = readFields(
    data,
    { name: isString, baseType: isString, logicalType: optional(isStringOrNull), format: optional(isStringOrNull), pattern: optional(isStringOrNull), constraints: optional(isConstraintsOrNull), description: optional(isString) },
    "a scalar"
  );
  if (!input.success) return failure(input.error);
  const name = trimmedName(input.data.name, "Scalar");
  if (!name.success) return failure(name.error);
  try {
    const scopeTarget = await dataTypeTarget(domainId, target);
    if (!scopeTarget.success) return failure(scopeTarget.error);
    // A DOMAIN / PRODUCT target is a client id: it must lie in the active tenant and the caller's roles must reach `asset.write` over it
    // (a foreign one, or one their roles do not cover, reads exactly like a missing one).
    const notOwned = await guardedTarget("asset.write", scopeTarget.data);
    if (notOwned) return { ...notOwned };
    const result = await createInScope(prisma, {
      kind: "dataType",
      target: scopeTarget.data,
      name: name.data,
      write: (tx, scope) =>
        tx.customScalar.create({
          data: {
            name: name.data,
            baseType: input.data.baseType as string,
            logicalType: (input.data.logicalType as string | null | undefined) ?? null,
            format: (input.data.format as string | null | undefined) ?? null,
            pattern: (input.data.pattern as string | null | undefined) ?? null,
            ...(input.data.constraints ? { constraints: input.data.constraints as Prisma.InputJsonObject } : {}),
            description: (input.data.description as string | undefined) ?? "",
            ...scope,
          },
        }),
    });
    if (!result.success) return { error: result.error.message };
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("createCustomScalarAction", e) };
  }
}

export async function deleteCustomScalarAction(scalarId: string): Promise<AssetOutcome> {
  const id = requireId(scalarId, "Scalar id");
  if (!id.success) return failure(id.error);
  try {
    const access = await guardSubject("asset.write", { kind: "customScalar", id: id.data }, { label: "Scalar" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    await prisma.customScalar.delete({ where: { id: id.data } });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("deleteCustomScalarAction", e) };
  }
}

export async function updateCustomScalarAction(
  scalarId: string,
  data: { baseType?: string; logicalType?: string | null; format?: string | null; pattern?: string | null; constraints?: ScalarConstraints | null; description?: string }
): Promise<AssetOutcome> {

  const id = requireId(scalarId, "Scalar id");
  if (!id.success) return failure(id.error);
  const picked = pickEditable(data, SCALAR_EDITABLE, "a scalar");
  if (!picked.success) return failure(picked.error);

  try {
    const access = await guardSubject("asset.write", { kind: "customScalar", id: id.data }, { label: "Scalar" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    // The scalar is the one place its type, format and bounds are edited: every field that uses it (`decorators.scalarName`) follows, in the
    // same transaction.
    const updatedFields = await prisma.$transaction(async (tx) => {
      const { constraints, ...rest } = picked.data as Record<string, unknown>;
      const row = await tx.customScalar.update({
        where: { id: id.data },
        data: { ...rest, ...(constraints !== undefined ? { constraints: constraints === null ? Prisma.DbNull : (constraints as Prisma.InputJsonObject) } : {}) } as Prisma.CustomScalarUpdateInput,
      });
      return row.domainId
        ? cascadeScalarToFields(tx, { domainId: row.domainId, productId: row.productId, scalar: { name: row.name, baseType: row.baseType, logicalType: row.logicalType, format: row.format, pattern: row.pattern, constraints: row.constraints } })
        : 0;
    }, IMPORT_TRANSACTION_OPTIONS);
    revalidatePath("/schemas");
    return { success: true, updatedFields };
  } catch (e: unknown) {
    return { ...unexpectedFailure("updateCustomScalarAction", e) };
  }
}

// ---------------------------------------------------------------------------
// Union Type CRUD
// ---------------------------------------------------------------------------

export async function createUnionTypeAction(
  domainId: string | null,
  data: { name: string; memberTypes: string[]; description?: string },
  target?: ScopeTarget
): Promise<AssetOutcome> {
  const input = readFields(data, { name: isString, memberTypes: isStringArray, description: optional(isString) }, "a union");
  if (!input.success) return failure(input.error);
  const name = trimmedName(input.data.name, "Union");
  if (!name.success) return failure(name.error);
  try {
    const scopeTarget = await dataTypeTarget(domainId, target);
    if (!scopeTarget.success) return failure(scopeTarget.error);
    // A DOMAIN / PRODUCT target is a client id: it must lie in the active tenant and the caller's roles must reach `asset.write` over it
    // (a foreign one, or one their roles do not cover, reads exactly like a missing one).
    const notOwned = await guardedTarget("asset.write", scopeTarget.data);
    if (notOwned) return { ...notOwned };
    const result = await createInScope(prisma, {
      kind: "dataType",
      target: scopeTarget.data,
      name: name.data,
      write: (tx, scope) =>
        tx.unionType.create({
          data: { name: name.data, memberTypes: input.data.memberTypes as string[], description: (input.data.description as string | undefined) ?? "", ...scope },
        }),
    });
    if (!result.success) return { error: result.error.message };
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("createUnionTypeAction", e) };
  }
}

export async function deleteUnionTypeAction(unionId: string): Promise<AssetOutcome> {
  const id = requireId(unionId, "Union id");
  if (!id.success) return failure(id.error);
  try {
    const access = await guardSubject("asset.write", { kind: "unionType", id: id.data }, { label: "Union" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    await prisma.unionType.delete({ where: { id: id.data } });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("deleteUnionTypeAction", e) };
  }
}

export async function updateUnionTypeAction(
  unionId: string,
  data: { memberTypes?: string[]; description?: string }
): Promise<AssetOutcome> {

  const id = requireId(unionId, "Union id");
  if (!id.success) return failure(id.error);
  const picked = pickEditable(data, UNION_EDITABLE, "a union");
  if (!picked.success) return failure(picked.error);

  try {
    const access = await guardSubject("asset.write", { kind: "unionType", id: id.data }, { label: "Union" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    await prisma.unionType.update({ where: { id: id.data }, data: picked.data as Prisma.UnionTypeUpdateInput });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("updateUnionTypeAction", e) };
  }
}

// ---------------------------------------------------------------------------
// API service / operation CRUD
// ---------------------------------------------------------------------------

export async function createServiceAction(
  domainId: string,
  data: { name: string; description?: string; basePath?: string; scope: "DOMAIN" | "ENTITY"; entityId?: string },
  target: ScopeTarget = { level: "DOMAIN", domainId }
) {
  const input = readFields(
    data,
    {
      name: isString,
      description: optional(isString),
      basePath: optional(isString),
      scope: (v) => v === "DOMAIN" || v === "ENTITY",
      entityId: optional(isStringOrNull),
    },
    "an API"
  );
  if (!input.success) return failure(input.error);
  const name = trimmedName(input.data.name, "API");
  if (!name.success) return failure(name.error);
  const scope = input.data.scope as "DOMAIN" | "ENTITY";
  const entityId = input.data.entityId as string | null | undefined;

  try {
    // An entity-scoped API lives at its entity's product scope; any passed target is ignored. That entity must belong to
    // the active tenant (`resolveEntityApiTarget`); every other target is validated, and its domain / product checked below.
    let apiTarget: ScopeTarget;
    if (scope === "ENTITY") {
      const derived = await resolveEntityApiTarget(entityId);
      if ("error" in derived) return { error: derived.error };
      apiTarget = derived.target;
    } else {
      const parsed = parseScopeTarget(target);
      if (!parsed.success) return failure(parsed.error);
      // A TENANT target is never taken from the client (same rule as data types); an API cannot live there anyway.
      apiTarget = parsed.data.level === "TENANT" ? { level: "TENANT", tenantId: await getActiveTenantId() } : parsed.data;
    }
    const notOwned = await guardedTarget("asset.write", apiTarget);
    if (notOwned) return { ...notOwned };

    const result = await createInScope(prisma, {
      kind: "api",
      target: apiTarget,
      name: name.data,
      write: (tx, placement) =>
        tx.serviceDefinition.create({
          data: {
            name: name.data,
            description: (input.data.description as string | undefined) ?? "",
            basePath: (input.data.basePath as string | undefined) ?? "/",
            ...requireApiPlacement(placement),
            scope,
            entityId: scope === "ENTITY" ? (entityId ?? undefined) : undefined,
          },
        }),
    });
    if (!result.success) return { error: result.error.message };
    revalidatePath("/schemas");
    return { success: true, serviceId: result.data.id };
  } catch (e: unknown) {
    return { ...unexpectedFailure("createServiceAction", e) };
  }
}

// Entity API tab calls this once, on the first operation it adds, so each
// entity gets a single implicit ENTITY-scoped service to hang operations off.
// The service lives at its entity's own level: product-level entities get a
// product-level API, and tenant-level (Enterprise) entities cannot own one.
export async function getOrCreateEntityServiceAction(_domainId: string, entityId: string, entityName: string) {
  if (typeof entityName !== "string") return failure({ code: "VALIDATION_ERROR", message: "Entity name is required" });
  try {
    // The entity is resolved (and checked against the active tenant) BEFORE the existing-service lookup: the lookup
    // would otherwise hand the service id of another tenant's entity to whoever guessed the entity id.
    const derived = await resolveEntityApiTarget(entityId);
    if ("error" in derived) return { error: derived.error };

    const existing = await prisma.serviceDefinition.findFirst({
      where: { entityId },
      select: { id: true },
    });
    if (existing) return { success: true, serviceId: existing.id };

    const name = `${entityName}Api`;
    const result = await createInScope(prisma, {
      kind: "api",
      target: derived.target,
      name,
      write: (tx, scope) =>
        tx.serviceDefinition.create({
          data: { name, basePath: "/", ...requireApiPlacement(scope), scope: "ENTITY", entityId },
        }),
    });
    if (!result.success) return { error: result.error.message };
    revalidatePath("/schemas");
    return { success: true, serviceId: result.data.id };
  } catch (e: unknown) {
    return { ...unexpectedFailure("getOrCreateEntityServiceAction", e) };
  }
}

export async function deleteServiceAction(serviceId: string) {
  const id = requireId(serviceId, "Service id");
  if (!id.success) return failure(id.error);
  try {
    const access = await guardSubject("asset.write", { kind: "service", id: id.data }, { label: "API service" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    await prisma.serviceDefinition.delete({ where: { id: id.data } });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("deleteServiceAction", e) };
  }
}

/** Editable columns of an API service. Placement, scope and the owning entity have no edit path here. */
const SERVICE_EDITABLE = { name: isString, basePath: isString };

/** A base path: "/" or "/segment[/segment...]", no whitespace, query or fragment; a trailing slash is dropped. */
function normalizedBasePath(value: string): Result<string> {
  const trimmed = value.trim() || "/";
  if (!trimmed.startsWith("/") || /[\s?#{}]/.test(trimmed)) {
    return err({ code: "VALIDATION_ERROR", message: 'Base path must start with "/" and must not contain spaces, ?, #, { or }' });
  }
  return ok(trimmed.length > 1 ? trimmed.replace(/\/+$/, "") || "/" : trimmed);
}

/**
 * Renames an API service and / or changes its base path. The service must be in the active tenant and writable by the caller
 * (`asset.write` at its place, like every sibling); a new name goes through the line-unique name registry under the tenant
 * lock, the service itself excluded.
 */
export async function updateServiceAction(
  serviceId: string,
  data: { name?: string; basePath?: string }
): Promise<{ success: true; service: { id: string; name: string; basePath: string } } | { success?: undefined; error: string; code?: string }> {
  const id = requireId(serviceId, "Service id");
  if (!id.success) return failure(id.error);
  const picked = pickEditable(data, SERVICE_EDITABLE, "an API");
  if (!picked.success) return failure(picked.error);
  const changes: { name?: string; basePath?: string } = {};
  if (picked.data.name !== undefined) {
    const name = trimmedName(picked.data.name, "API");
    if (!name.success) return failure(name.error);
    changes.name = name.data;
  }
  if (picked.data.basePath !== undefined) {
    const basePath = normalizedBasePath(picked.data.basePath as string);
    if (!basePath.success) return failure(basePath.error);
    changes.basePath = basePath.data;
  }

  try {
    const access = await guardSubject("asset.write", { kind: "service", id: id.data }, { label: "API service" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const row = await prisma.serviceDefinition.findUnique({
      where: { id: id.data },
      select: { id: true, name: true, basePath: true, tenantId: true, domainId: true, productId: true },
    });
    if (!row) return { error: "API service not found", code: "NOT_FOUND" };

    const write = (db: Pick<Prisma.TransactionClient, "serviceDefinition">) =>
      db.serviceDefinition.update({ where: { id: id.data }, data: changes, select: { id: true, name: true, basePath: true } });
    let updated: { id: string; name: string; basePath: string };
    if (changes.name !== undefined && changes.name !== row.name) {
      const result = await writeWithUniqueName(prisma, {
        scope: { tenantId: row.tenantId, domainId: row.domainId, productId: row.productId },
        name: changes.name,
        exclude: { kind: "service", id: id.data },
        write: (tx) => write(tx),
      });
      if (!result.success) return failure(result.error);
      updated = result.data;
    } else {
      updated = await write(prisma);
    }
    revalidatePath("/schemas");
    return { success: true, service: { id: updated.id ?? row.id, name: updated.name ?? changes.name ?? row.name, basePath: updated.basePath ?? changes.basePath ?? row.basePath } };
  } catch (e: unknown) {
    return { ...unexpectedFailure("updateServiceAction", e) };
  }
}

/**
 * Persists the editor order of a service's operations. Operations carry no sort column: every loader (entity page, emission)
 * reads them by `createdAt`, so the order is written there, spaced one millisecond apart from the earliest stored timestamp
 * (later creates still land after them). `orderedIds` must name exactly the service's operations; anything else is a stale list.
 */
export async function reorderOperationsAction(
  serviceId: string,
  orderedIds: string[]
): Promise<{ success: true } | { success?: undefined; error: string; code?: string }> {
  const id = requireId(serviceId, "Service id");
  if (!id.success) return failure(id.error);
  if (!isStringArray(orderedIds) || new Set(orderedIds).size !== orderedIds.length) {
    return failure({ code: "VALIDATION_ERROR", message: "Expected a list of distinct operation ids" });
  }
  try {
    const access = await guardSubject("asset.write", { kind: "service", id: id.data }, { label: "API service" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const rows = (await prisma.operation.findMany({ where: { serviceId: id.data }, select: { id: true, createdAt: true } })) ?? [];
    const stored = new Set(rows.map((r) => r.id));
    if (rows.length !== orderedIds.length || orderedIds.some((o) => !stored.has(o))) {
      return failure({ code: "VALIDATION_ERROR", message: "The operation list is out of date. Reload the page and try again." });
    }
    if (rows.length === 0) return { success: true };
    const base = Math.min(...rows.map((r) => new Date(r.createdAt).getTime()));
    await prisma.$transaction(
      orderedIds.map((opId, i) => prisma.operation.update({ where: { id: opId }, data: { createdAt: new Date(base + i) } }))
    );
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("reorderOperationsAction", e) };
  }
}

/** A parameter as the editor may send it: the contract's, plus the legacy `"body"` location (read as the request body). */
export type OperationParamInput = Omit<z.input<typeof apiParameterSchema>, "location"> & {
  location: ApiParameter["location"] | typeof LEGACY_BODY_LOCATION;
};

export type OperationResponseInput = z.input<typeof apiResponseSchema>;

/**
 * An operation as the editor sends it: the `api-operation.ts` contract (defaults not yet applied). `httpMethod` is any
 * string here and is checked (case-insensitively) at runtime; a legacy body parameter becomes `requestBody`.
 */
export type OperationDetailsInput = Omit<ApiOperationInput, "httpMethod" | "parameters" | "responses"> & {
  httpMethod: string;
  parameters?: OperationParamInput[];
  responses?: OperationResponseInput[];
};

/** A failed operation save: the toast text, plus every issue (field path + message) for the editor to place. */
type OperationValidationFailure = { error: string; code: "VALIDATION_ERROR"; issues: ApiOperationIssue[] };

const operationInvalid = (issues: ApiOperationIssue[]): OperationValidationFailure => ({
  error: formatIssues(issues),
  code: "VALIDATION_ERROR",
  issues,
});

/**
 * The editor's operation payload, checked at runtime (it arrives from the browser untyped) against the contract and the
 * operation's own rules (identifier names, `{placeholders}` vs path parameters, unique status codes): a malformed payload is
 * a VALIDATION_ERROR here, before any query, never a TypeError or a Prisma message further down. `listsRequired`: the
 * live save always sends both complete lists, so a missing one is an error rather than "no parameters".
 */
function readOperationDetails(
  data: unknown,
  listsRequired: boolean
): { success: true; data: ApiOperation } | { success: false; failure: OperationValidationFailure } {
  const invalid = (issues: ApiOperationIssue[]) => ({ success: false as const, failure: operationInvalid(issues) });
  if (!isPlainObject(data)) return invalid([{ path: "", message: "Expected an operation object" }]);
  const record = data as Record<string, unknown>;
  if (typeof record.name !== "string" || record.name.trim() === "") return invalid([{ path: "name", message: "Operation name is required" }]);
  if (listsRequired) {
    const missing = (["parameters", "responses"] as const).filter((k) => !Array.isArray(record[k]));
    if (missing.length) return invalid(missing.map((k) => ({ path: k, message: "must be a list" })));
  }
  const parsed = parseApiOperation(data);
  if (!parsed.success) return invalid(parsed.issues);
  const issues = checkApiOperation(parsed.data);
  return issues.length ? invalid(issues) : { success: true, data: parsed.data };
}

/**
 * The stored operations of a service, in the contract shape, for the sibling checks (duplicate method + path,
 * operationId). Selected by the service id, or by one of its operations' ids (`ofOperation`), which is then left out.
 */
async function serviceOperations(where: { serviceId: string } | { ofOperation: string }) {
  const rows = await prisma.operation.findMany({
    where: "serviceId" in where ? { serviceId: where.serviceId } : { service: { operations: { some: { id: where.ofOperation } } } },
    include: OPERATION_DETAILS_INCLUDE,
  });
  const records = (rows ?? []).map(operationRecordFromRow);
  const self = "ofOperation" in where ? records.find((r) => r.id === where.ofOperation) : undefined;
  const siblings = records.filter((r) => r !== self).map(operationFromRecord);
  return { self, siblings };
}

/**
 * Sibling rules + `@scalar/openapi-parser` on the (already self-checked) operation: the failure when it may not be stored,
 * otherwise its save-time warnings (what is stored but will not be generated as written, e.g. OPTIONS), as display text.
 */
async function operationServiceIssues(
  op: ApiOperation,
  siblings: ApiOperation[]
): Promise<{ invalid: OperationValidationFailure; warnings?: undefined } | { invalid?: undefined; warnings: string[] }> {
  const result = await validateApiOperation(op, siblings);
  return result.valid ? { warnings: result.warnings.map((w) => w.message) } : { invalid: operationInvalid(result.issues) };
}

/** `{ warnings }` when there are any, `{}` otherwise: spread into a success result so a clean save carries no key. */
const withWarnings = (warnings: string[]): { warnings?: string[] } => (warnings.length ? { warnings } : {});

export async function createOperationAction(
  serviceId: string,
  data: OperationDetailsInput
): Promise<
  | { success: true; operationId: string; operation: ApiOperation; warnings?: string[] }
  | { success?: undefined; error: string; code?: string; issues?: ApiOperationIssue[] }
> {
  const id = requireId(serviceId, "Service id");
  if (!id.success) return failure(id.error);
  const details = readOperationDetails(data, false);
  if (!details.success) return details.failure;

  try {
    // The PARENT is an API of a domain or product: judged at its place (`asset.write`), in the active tenant, before anything is written.
    const access = await guardSubject("asset.write", { kind: "service", id: id.data }, { label: "API service" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };

    const { siblings } = await serviceOperations({ serviceId: id.data });
    const { invalid, warnings } = await operationServiceIssues(details.data, siblings);
    if (invalid) return invalid;

    const children = operationChildRows(details.data);
    const created = await prisma.operation.create({
      data: {
        serviceId: id.data,
        ...operationColumns(details.data),
        parameters: { create: children.parameters },
        responses: { create: children.responses },
      },
    });
    revalidatePath("/schemas");
    return { success: true, operationId: created.id, operation: details.data, ...withWarnings(warnings) };
  } catch (e: unknown) {
    return { ...unexpectedFailure("createOperationAction", e) };
  }
}

/**
 * Editable columns of an operation. `serviceId` (the move-to-another-API column), `decorators` and everything else are
 * deliberately absent: an update that names anything else is rejected with VALIDATION_ERROR.
 */
const OPERATION_EDITABLE = {
  name: isString,
  httpMethod: isString,
  httpPath: isString,
  description: isString,
  summary: isString,
  operationId: isStringOrNull,
  tags: isStringArray,
  deprecated: isBoolean,
};

export type OperationUpdateInput = Partial<{
  name: string;
  httpMethod: string;
  httpPath: string;
  description: string;
  summary: string;
  /** null or "" = defaults to the name. */
  operationId: string | null;
  tags: string[];
  deprecated: boolean;
}>;

/**
 * Updates an operation's scalar columns (not its parameters / responses: `replaceOperationDetailsAction`). The result is
 * validated as a whole (the stored operation with the change applied) against the contract, its own rules and its siblings.
 */
export async function updateOperationAction(
  operationId: string,
  data: OperationUpdateInput
): Promise<
  | { success: true; operation: ApiOperation; warnings?: string[] }
  | { success?: undefined; error: string; code?: string; issues?: ApiOperationIssue[] }
> {
  const id = requireId(operationId, "Operation id");
  if (!id.success) return failure(id.error);
  const picked = pickEditable(data, OPERATION_EDITABLE, "an operation");
  if (!picked.success) return failure(picked.error);
  if (picked.data.name !== undefined) {
    const name = trimmedName(picked.data.name, "Operation");
    if (!name.success) return failure(name.error);
    picked.data.name = name.data;
  }

  try {
    const access = await guardSubject("asset.write", { kind: "operation", id: id.data }, { label: "Operation" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };

    const { self, siblings } = await serviceOperations({ ofOperation: id.data });
    if (!self) return { error: "Operation not found", code: "NOT_FOUND" };
    const { operationId: newOperationId, ...rest } = picked.data;
    const candidate = {
      ...operationFromRecord(self),
      ...rest,
      ...(newOperationId !== undefined ? { operationId: (newOperationId as string | null) || undefined } : {}),
    };
    const details = readOperationDetails(candidate, true);
    if (!details.success) return details.failure;
    const { invalid, warnings } = await operationServiceIssues(details.data, siblings);
    if (invalid) return invalid;

    // Only the named columns are written, in their normalized form.
    const columns = operationColumns(details.data);
    const write = Object.fromEntries(Object.keys(picked.data).map((k) => [k, columns[k as keyof typeof columns]]));
    await prisma.operation.update({ where: { id: id.data }, data: write as Prisma.OperationUpdateInput });
    revalidatePath("/schemas");
    return { success: true, operation: details.data, ...withWarnings(warnings) };
  } catch (e: unknown) {
    return { ...unexpectedFailure("updateOperationAction", e) };
  }
}

/** Columns an editor may not know about yet: absent from a replace payload means "keep what is stored", not "reset". */
const KEPT_WHEN_UNSENT = ["operationId", "summary", "tags", "deprecated", "requestBody", "extensions"] as const;

function keepUnsentColumns(op: ApiOperation, sent: unknown, stored: ApiOperation): ApiOperation {
  const raw = sent as Record<string, unknown>;
  const sentLegacyBody = Array.isArray(raw.parameters) && raw.parameters.some((p) => isPlainObject(p) && (p as { location?: unknown }).location === LEGACY_BODY_LOCATION);
  const kept: Partial<ApiOperation> = {};
  for (const key of KEPT_WHEN_UNSENT) {
    if (raw[key] !== undefined || (key === "requestBody" && sentLegacyBody)) continue;
    Object.assign(kept, { [key]: stored[key] });
  }
  return { ...op, ...kept };
}

// Replaces an operation's core fields and its full parameter/response list in
// one transaction — simpler than per-row param/response CRUD actions, and the
// editor always has the complete lists in hand anyway. Contract columns the payload
// leaves out (`KEPT_WHEN_UNSENT`) keep their stored values.
export async function replaceOperationDetailsAction(
  operationId: string,
  data: OperationDetailsInput & { parameters: OperationParamInput[]; responses: OperationResponseInput[] }
): Promise<
  | { success: true; operation: ApiOperation; warnings?: string[] }
  | { success?: undefined; error: string; code?: string; issues?: ApiOperationIssue[] }
> {
  const id = requireId(operationId, "Operation id");
  if (!id.success) return failure(id.error);
  // Both lists are required here (the editor always sends the complete lists): a missing one is a validation failure.
  const details = readOperationDetails(data, true);
  if (!details.success) return details.failure;

  try {
    // Ownership: the operation's API must belong to the active tenant; anything else reads as missing. Checked before the
    // batch: its first statements delete the operation's parameters and responses.
    const access = await guardSubject("asset.write", { kind: "operation", id: id.data }, { label: "Operation" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };

    const { self, siblings } = await serviceOperations({ ofOperation: id.data });
    const operation = self ? keepUnsentColumns(details.data, data, operationFromRecord(self)) : details.data;
    const { invalid, warnings } = await operationServiceIssues(operation, siblings);
    if (invalid) return invalid;

    const children = operationChildRows(operation);
    await prisma.$transaction([
      prisma.operationParameter.deleteMany({ where: { operationId: id.data } }),
      prisma.operationResponse.deleteMany({ where: { operationId: id.data } }),
      prisma.operation.update({
        where: { id: id.data },
        data: {
          ...operationColumns(operation),
          parameters: { create: children.parameters },
          responses: { create: children.responses },
        },
      }),
    ]);
    revalidatePath("/schemas");
    return { success: true, operation, ...withWarnings(warnings) };
  } catch (e: unknown) {
    return { ...unexpectedFailure("replaceOperationDetailsAction", e) };
  }
}

export async function deleteOperationAction(operationId: string) {
  const id = requireId(operationId, "Operation id");
  if (!id.success) return failure(id.error);
  try {
    const access = await guardSubject("asset.write", { kind: "operation", id: id.data }, { label: "Operation" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    await prisma.operation.delete({ where: { id: id.data } });
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("deleteOperationAction", e) };
  }
}

// ---------------------------------------------------------------------------
// Bulk import: create models, entities, shared types, decorators, and services
// ---------------------------------------------------------------------------

export interface ImportedOperationPayload {
  name: string;
  httpMethod?: string;
  httpPath?: string;
  description?: string;
  returnType?: string;
  params: Array<{
    name: string;
    type: string;
    location?: string;
    isOptional: boolean;
  }>;
}

export interface ImportedServicePayload {
  name: string;
  description?: string;
  basePath?: string;
  scope?: "domain" | "entity";
  entityName?: string;
  operations: ImportedOperationPayload[];
}

export interface ImportedDecoratorDefinitionPayload {
  name: string;
  description?: string;
  signature: string;
  targetTypes: string[];
}

export interface BulkImportPayload {
  domainId: string;
  productId?: string;
  namespace?: string;
  /** Format the assets were imported from (ModelDefinition.sourceFormat); defaults to "typespec". */
  sourceFormat?: string;
  models: Array<{
    name: string;
    description?: string;
    extends?: string;
    /** Vendor extensions of the model (unknown JSON Schema keys etc.). */
    extensions?: Record<string, unknown>;
    fields: CreateFieldInput[];
  }>;
  entities: Array<{
    name: string;
    description?: string;
    extends?: string;
    /** Model tags from the import (TypeSpec `x-tags`), stored as the entity's metadata.tags. */
    tags?: string[];
    /** Vendor extensions of the model, stored flat as the entity's metadata.custom.extensions (validated at create). */
    extensions?: Record<string, unknown>;
    /** The source marks the entity deprecated: stored as the entity's metadata.deprecation. */
    deprecated?: boolean;
    fields: CreateFieldInput[];
  }>;
  sharedEnums: Array<{ name: string; values: string[]; description?: string; valueDescriptions?: Record<string, string>; sourceRef?: string }>;
  customScalars: Array<{
    name: string;
    baseType: string;
    format?: string;
    pattern?: string;
    description?: string;
    /** Logical type a field using the scalar gets, and its other bounds (see `scalar-asset.ts`). */
    logicalType?: string;
    constraints?: ScalarConstraints;
    sourceRef?: string;
  }>;
  unionTypes: Array<{ name: string; memberTypes: string[]; description?: string }>;
  services: ImportedServicePayload[];
  decoratorDefinitions: ImportedDecoratorDefinitionPayload[];
}

export interface BulkImportResult {
  modelsCreated: number;
  entitiesCreated: number;
  enumsCreated: number;
  scalarsCreated: number;
  unionsCreated: number;
  servicesCreated: number;
  decoratorsCreated: number;
  entityIds: string[];
  modelIds: string[];
  errors: string[];
}

function sortByInheritance<T extends { name: string; extends?: string }>(items: T[]): T[] {
  const nameSet = new Set(items.map((item) => item.name));
  const sorted: T[] = [];
  const added = new Set<string>();
  const remaining = [...items];

  let maxPasses = items.length + 1;
  while (remaining.length > 0 && maxPasses-- > 0) {
    const nextRemaining: typeof remaining = [];
    for (const item of remaining) {
      const parent = item.extends;
      if (!parent || !nameSet.has(parent) || added.has(parent)) {
        sorted.push(item);
        added.add(item.name);
      } else {
        nextRemaining.push(item);
      }
    }
    if (nextRemaining.length === remaining.length) {
      sorted.push(...nextRemaining);
      break;
    }
    remaining.length = 0;
    remaining.push(...nextRemaining);
  }

  return sorted;
}

function mapModelFieldCreateInput(
  field: CreateFieldInput,
  index: number
): Prisma.ModelFieldDefinitionCreateWithoutModelInput {
  return {
    name: field.name,
    type: field.type,
    nullable: field.nullable,
    isKey: field.isKey,
    description: field.description,
    classification: field.classification,
    precision: field.precision,
    scale: field.scale,
    sortOrder: index,
    ...(field.aliases?.length ? { aliases: field.aliases } : {}),
    ...(field.decorators && Object.keys(field.decorators).length > 0
      ? { decorators: field.decorators as Prisma.InputJsonValue }
      : {}),
  };
}

function inferResponseFromReturnType(
  returnType: string | undefined
): Prisma.OperationResponseCreateWithoutOperationInput {
  const normalized = returnType?.trim();
  if (!normalized || normalized === "void" || normalized === "never") {
    return {
      statusCode: 204,
      type: null,
      description: "Imported from TypeSpec operation without a response body.",
    };
  }

  return {
    statusCode: 200,
    type: normalized,
    description: "Imported from TypeSpec operation return type.",
  };
}

/**
 * A failed placement / scope / registry Result thrown out of the import transaction (so it rolls back): its message is
 * user-facing and reaches the dialog. An opaque failure (`DB_ERROR` / `INTERNAL_ERROR`) is a plain Error instead: the catch
 * answers it generically.
 */
function rejection(error: ServiceError): Error {
  return isOpaqueErrorCode(error.code) ? new Error(error.message) : new ServiceErrorRejection(error);
}

function emptyImportResult(errors: string[] = []): BulkImportResult {
  return {
    modelsCreated: 0,
    entitiesCreated: 0,
    enumsCreated: 0,
    scalarsCreated: 0,
    unionsCreated: 0,
    servicesCreated: 0,
    decoratorsCreated: 0,
    entityIds: [],
    modelIds: [],
    errors,
  };
}

const IMPORT_KIND_LABEL: Record<RegistryKind, string> = {
  entity: "Entity",
  sharedEnum: "Enum",
  customScalar: "Scalar",
  unionType: "Union",
  service: "API",
  // Events kinds are never produced by this importer, but the label map must cover every RegistryKind.
  trait: "Trait",
  eventSpec: "Event Spec",
};

/**
 * How a registry NAME_CONFLICT is reported for one imported asset. Re-importing an asset
 * that already sits at the same kind and placement keeps the familiar "already exists —
 * skipped" wording; anything else (another kind, another level) is a real naming-rule
 * violation, so the registry's own message is shown.
 */
function importConflictMessage(
  kind: RegistryKind,
  name: string,
  scope: LevelScope,
  error: ServiceError
): string {
  const hit = (error.details as { conflict?: NamedAsset } | undefined)?.conflict;
  const samePlace =
    hit && hit.kind === kind && hit.domainId === scope.domainId && hit.productId === scope.productId;
  return samePlace ? `${IMPORT_KIND_LABEL[kind]} "${name}" already exists — skipped` : error.message;
}

/**
 * Bulk import into one domain, in a single transaction.
 *
 * Rule: never issue a statement that can fail on a known conflict inside the
 * interactive transaction (Postgres aborts it). So scope is resolved and validated
 * before the first create, and every known conflict is pre-checked (model/decorator
 * by name, entity by slug, registry kinds by the line-unique name registry) and
 * skipped with a message while the rest of the import continues. Any other error
 * (registry DB_ERROR, unexpected Prisma error, product mismatch) escapes the
 * transaction, which rolls back; nothing is then reported as created.
 */
export async function createDomainAssetsFromImportAction(
  payload: BulkImportPayload
): Promise<BulkImportResult> {
  // The payload arrives from the browser untyped: anything but an object is refused before a property is read (a null payload
  // would otherwise surface as "Cannot read properties of null").
  if (!isPlainObject(payload)) return emptyImportResult(["The import payload must be an object"]);

  // Skip messages accumulated so far; kept outside the transaction so a later
  // failure can report them alongside its own error.
  const skipped: string[] = [];

  try {
    // The import writes into the payload's domain (models, decorators, data types, APIs) and, through it, its products: it is judged AT THAT
    // DOMAIN (`import.run`) in the active tenant, before anything is created. A foreign domain, or one the caller's roles do not cover, reads
    // exactly like a missing one (same message); too low a role is refused generically.
    const access = await guardTarget("import.run", { level: "DOMAIN", domainId: payload.domainId });
    if (!access.allowed) return emptyImportResult([access.refusal.error]);
    const currentUserId = access.principal.userId;

    // An entity id inside a field's decorators is what publish pins and the renderers load: it must be an entity of the active tenant.
    if (Array.isArray(payload.entities)) {
      for (const entity of payload.entities) {
        if (!(await fieldsReferenceAllowed(isPlainObject(entity) ? entity.fields : undefined, readableEntity))) {
          return emptyImportResult([FOREIGN_REFERENCE_MESSAGE]);
        }
      }
    }

    const imported = await prisma.$transaction(async (tx) => {
      const result = emptyImportResult(skipped); // errors aliases `skipped`

      // 1. Resolve + validate every scope before the first create.
      const domainScope = await resolveScope(tx, { level: "DOMAIN", domainId: payload.domainId });
      if (!domainScope.success) throw rejection(domainScope.error);
      const dataTypeScope = validateScope("dataType", domainScope.data);
      if (!dataTypeScope.success) throw rejection(dataTypeScope.error);
      const apiScope = validateScope("api", domainScope.data);
      if (!apiScope.success) throw rejection(apiScope.error);
      const { tenantId } = domainScope.data;

      // Serialize name checks + writes for this tenant (spec §4.3).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}))`;

      const importProductId =
        payload.productId ?? (await ensureDefaultProductId(payload.domainId, tx));
      const productScope = await resolveScope(tx, { level: "PRODUCT", productId: importProductId });
      if (!productScope.success) throw rejection(productScope.error);
      if (productScope.data.domainId !== payload.domainId) {
        throw new ServiceErrorRejection({ code: "INVALID_SCOPE", message: "Product does not belong to this domain" });
      }
      const entityScope = validateScope("entity", productScope.data);
      if (!entityScope.success) throw rejection(entityScope.error);

      // Registry check right before each create, so later checks also see this batch's
      // earlier rows. Returns true when the asset is free; on a conflict it records the
      // skip and returns false. A failed check (DB_ERROR) aborts the whole import.
      const isNameFree = async (kind: RegistryKind, name: string, scope: LevelScope) => {
        const free = await assertNameAvailable(tx, { name, ...scope });
        if (free.success) return true;
        if (free.error.code !== "NAME_CONFLICT") throw rejection(free.error);
        skipped.push(importConflictMessage(kind, name, scope, free.error));
        return false;
      };

      // A model, or a model field, named like a key the AsyncAPI parser cannot read is renamed (`_1`) and reported, like the entities below;
      // a model that extends a renamed one follows it.
      const note = (message: string) => skipped.push(message);
      // An entity named like a built-in type (`Duration`, `Record`, `Date` ...) is renamed, never skipped, and everything of THIS import that names it
      // follows (field references, `extends`, union members, a service's entity and its operations' types). Unions and services are created
      // before the entities, so this comes first; `createImportedEntities` then finds nothing left to rename.
      const builtInTaken =
        Array.isArray(payload.entities) && payload.entities.some((entity) => builtInNameConflict(entity?.name) !== null)
          ? await existingEntityNames(tx, importProductId)
          : {};
      const named = renameBuiltInPayload(payload, { ...builtInTaken, onRename: (from, to, languages) => note(builtInRenamedMessage(from, to, languages)) });
      const reservedFreeModels = renameReservedNames(payload.models, (from, to) => note(reservedNameRenamedMessage("model", from, to))).items;
      for (const model of sortByInheritance(reservedFreeModels)) {
        const name = model.name.trim();
        const existing = await tx.modelDefinition.findFirst({
          where: { name, domainId: payload.domainId },
          select: { id: true },
        });
        if (existing) {
          skipped.push(`Model "${model.name}" already exists — skipped`);
          continue;
        }
        const modelFields = renameReservedFields(model.fields, (from, to) => note(reservedFieldRenamedMessage(from, to, name, "model")));
        const created = await tx.modelDefinition.create({
          data: {
            name,
            description: model.description ?? "",
            domainId: payload.domainId,
            sourceFormat: payload.sourceFormat ?? "typespec",
            sourceNamespace: payload.namespace ?? null,
            extendsModelName: model.extends ?? null,
            fields: {
              create: modelFields.map((field, index) => mapModelFieldCreateInput(field, index)),
            },
          },
        });
        result.modelIds.push(created.id);
        result.modelsCreated++;
      }

      for (const decorator of payload.decoratorDefinitions) {
        const existing = await tx.decoratorDefinition.findFirst({
          where: { name: decorator.name, domainId: payload.domainId },
          select: { id: true },
        });
        if (existing) {
          skipped.push(`Decorator "${decorator.name}" already exists — skipped`);
          continue;
        }
        await tx.decoratorDefinition.create({
          data: {
            name: decorator.name,
            description: decorator.description ?? "",
            signature: decorator.signature,
            targetTypes: decorator.targetTypes,
            domainId: payload.domainId,
          },
        });
        result.decoratorsCreated++;
      }

      // Names are trimmed before BOTH the registry check and the write: the registry compares trimmed names, so an
      // untrimmed stored name ("Foo ") would slip past a later "Foo" and break line uniqueness.
      for (const sharedEnum of payload.sharedEnums) {
        const name = sharedEnum.name.trim();
        if (!(await isNameFree("sharedEnum", name, domainScope.data))) continue;
        const valueDescriptions = readValueDescriptions(sharedEnum.valueDescriptions);
        await tx.sharedEnum.create({
          data: {
            name,
            values: sharedEnum.values,
            ...(valueDescriptions ? { valueDescriptions } : {}),
            ...(sharedEnum.sourceRef ? { sourceRef: sharedEnum.sourceRef } : {}),
            description: sharedEnum.description ?? "",
            ...domainScope.data,
          },
        });
        result.enumsCreated++;
        // entities imported before this enum that pointed at its file by name are linked to it now
        if (domainScope.data.domainId)
          await relinkDanglingFieldsToEnum(tx, {
            domainId: domainScope.data.domainId,
            enum: { name, values: sharedEnum.values, valueDescriptions, sourceRef: sharedEnum.sourceRef },
            actor: { userId: currentUserId, tenantId },
          });
      }

      for (const scalar of payload.customScalars) {
        const name = scalar.name.trim();
        if (!(await isNameFree("customScalar", name, domainScope.data))) continue;
        const constraints = readScalarConstraints(scalar.constraints);
        await tx.customScalar.create({
          data: {
            name,
            baseType: scalar.baseType,
            logicalType: scalar.logicalType ?? null,
            format: scalar.format ?? null,
            pattern: scalar.pattern ?? null,
            ...(Object.keys(constraints).length > 0 ? { constraints } : {}),
            ...(scalar.sourceRef ? { sourceRef: scalar.sourceRef } : {}),
            description: scalar.description ?? "",
            ...domainScope.data,
          },
        });
        result.scalarsCreated++;
        // entities imported before this scalar that pointed at its file by name now use it
        if (domainScope.data.domainId) {
          await relinkDanglingFieldsToScalar(tx, {
            domainId: domainScope.data.domainId,
            scalar: { name, baseType: scalar.baseType, logicalType: scalar.logicalType, format: scalar.format, pattern: scalar.pattern, constraints, sourceRef: scalar.sourceRef },
          });
        }
      }

      for (const unionType of named.unionTypes) {
        const name = unionType.name.trim();
        if (!(await isNameFree("unionType", name, domainScope.data))) continue;
        await tx.unionType.create({
          data: {
            name,
            memberTypes: unionType.memberTypes,
            description: unionType.description ?? "",
            ...domainScope.data,
          },
        });
        result.unionsCreated++;
      }

      // Entities created in this batch, or resolved by name below, with the product
      // each one lives in (an entity-scoped API takes its entity's product scope).
      const entityRefs = new Map<string, { id: string; productId: string }>();
      // The payload arrives untyped from the browser: only a non-blank string is an import format.
      const importedFormat =
        typeof payload.sourceFormat === "string" && payload.sourceFormat.trim() !== "" ? payload.sourceFormat.trim() : undefined;

      // The loop itself is shared with the AsyncAPI import service (`createImportedEntities`).
      const createdEntities = await createImportedEntities(tx, {
        entities: sortByInheritance(named.entities),
        productScope: productScope.data,
        productId: importProductId,
        ownerId: currentUserId,
        sourceFormat: importedFormat,
        isNameFree: (name) => isNameFree("entity", name, productScope.data),
        skip: (message) => skipped.push(message),
        // a renamed reserved field name is reported next to the skips: the import dialog shows every one as a warning
        note: (message) => skipped.push(message),
        refs: entityRefs,
      });
      for (const created of createdEntities) {
        result.entityIds.push(created.id);
        result.entitiesCreated++;
      }

      // Entity-scoped services may reference an entity that already existed
      // before this import (not just one created in this same batch) — e.g.
      // an OpenAPI import registering a new operation against an entity the
      // domain already has. Resolve those by name in one query.
      const unresolvedEntityNames = [
        ...new Set(
          named.services
            .filter((s) => s.scope === "entity" && s.entityName && !entityRefs.has(s.entityName))
            .map((s) => s.entityName as string)
        ),
      ];
      if (unresolvedEntityNames.length > 0) {
        const existingEntities = await tx.entity.findMany({
          where: { domainId: payload.domainId, name: { in: unresolvedEntityNames } },
          select: { id: true, name: true, productId: true },
        });
        for (const existing of existingEntities) {
          // Same name in several products of the domain: prefer the import's own product.
          if (!existing.productId) continue;
          if (entityRefs.has(existing.name) && existing.productId !== importProductId) continue;
          entityRefs.set(existing.name, { id: existing.id, productId: existing.productId });
        }
      }

      for (const service of named.services) {
        const entityRef =
          service.scope === "entity" && service.entityName
            ? entityRefs.get(service.entityName)
            : undefined;
        // An entity-scoped API lives at its entity's product scope; others at the domain.
        const serviceScope: LevelScope = entityRef
          ? { ...domainScope.data, productId: entityRef.productId }
          : domainScope.data;

        if (!(await isNameFree("service", service.name.trim(), serviceScope))) continue;
        await tx.serviceDefinition.create({
          data: {
            name: service.name.trim(),
            description: service.description ?? "",
            basePath: service.basePath ?? "/",
            tenantId,
            domainId: payload.domainId,
            productId: serviceScope.productId,
            scope: entityRef ? "ENTITY" : "DOMAIN",
            entityId: entityRef?.id,
            operations: {
              create: service.operations.map((operation) => ({
                name: operation.name,
                httpMethod: operation.httpMethod ?? "GET",
                httpPath: operation.httpPath ?? "/",
                description: operation.description ?? "",
                parameters: {
                  create: operation.params.map((param) => ({
                    name: param.name,
                    type: param.type,
                    location: param.location ?? "query",
                    required: !param.isOptional,
                    description: "",
                  })),
                },
                responses: {
                  create: [inferResponseFromReturnType(operation.returnType)],
                },
              })),
            },
          },
        });
        result.servicesCreated++;
      }

      return result;
    }, IMPORT_TRANSACTION_OPTIONS);

    revalidatePath("/schemas");
    return imported;
  } catch (e: unknown) {
    // The transaction rolled back (or never started): nothing from this import exists, so report zero counts with every skip
    // message so far plus the cause. Only a user-facing rejection (placement / scope / registry: `ServiceErrorRejection`) and
    // the stale session say what happened; anything else (a driver or Prisma error, a malformed payload's TypeError) is
    // logged server-side and answered generically (Next control-flow errors are re-thrown first).
    const message =
      e instanceof AuditUserMissingError
        ? STALE_SESSION_IMPORT_ERROR
        : e instanceof ServiceErrorRejection
          ? e.message
          : unexpectedFailure("createDomainAssetsFromImportAction", e).error;
    // The cause comes FIRST: it is what a caller that shows one message shows, and the notes made before it (a rename, a skip) say nothing
    // about why everything was rolled back.
    return emptyImportResult([message, ...skipped]);
  }
}

export async function createEntitiesFromImportAction(
  payload: Omit<
    BulkImportPayload,
    "models" | "services" | "decoratorDefinitions" | "namespace"
  > & {
    models?: BulkImportPayload["models"];
    services?: BulkImportPayload["services"];
    decoratorDefinitions?: BulkImportPayload["decoratorDefinitions"];
    namespace?: string;
  }
): Promise<BulkImportResult> {
  if (!isPlainObject(payload)) return emptyImportResult(["The import payload must be an object"]);
  return createDomainAssetsFromImportAction({
    namespace: payload.namespace,
    models: payload.models ?? [],
    services: payload.services ?? [],
    decoratorDefinitions: payload.decoratorDefinitions ?? [],
    ...payload,
  });
}
