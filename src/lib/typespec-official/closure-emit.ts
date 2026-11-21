/**
 * Closure emission (multi-entity emission, Task 6): an entity plus everything it references, compiled once by the real
 * `tsp`, written as ONE FILE PER ENTITY on the five schema targets (JSON Schema, OpenAPI 3, Protobuf, Avro, Java POJO).
 *
 * How each target links the files (that format's own way):
 * - json-schema: no `bundleId`, so one `<Model>.json` per declaration, with native `$ref`s to the sibling files.
 * - openapi3: one `@service` namespace per entity, so one self-contained file per service; the entities a service refers to are
 *   inlined in its `components.schemas` (OpenAPI has no cross-file references).
 * - protobuf: one `@package` per entity from its qualified path (`Domain.Product.Entity`), `import`s between the `.proto`
 *   files. Imports must be acyclic, so the members of a reference cycle share ONE package (and file) and a warning says so.
 * - avro: each entity file is self-contained: first use of a referenced record inline, later or recursive use by full name.
 * - java-pojo: one class per entity under its package directory, `import`ed across packages.
 *
 * The closure source (closure-source.ts) puts every entity under the reserved root `SuperSchemaClosure`. That root is an
 * implementation detail and must not reach the output: Avro and Java are told to drop it (`strip-namespace-root`), Protobuf
 * packages are written explicitly, OpenAPI service names and schema names are written explicitly (`@service` title,
 * `@friendlyName`), and the OpenAPI file names are rewritten without it.
 *
 * A STAND-ALONE entity (a closure of one, no reference cycle) keeps today's package, options and content: it is generated from
 * the unchanged stand-alone source (`buildSourceForTarget`), not from the closure source. Only the file layout differs from
 * before (JSON Schema is no longer one bundle).
 *
 * Deterministic: same closure, same files in the same order (sorted by path, code-unit order). Never throws: every failure is a
 * `Result` error. The pin tag (`x-super-schema-pin`) is part of the governance overlay, which closure emission leaves off, so it
 * never reaches a target.
 */

import { liftItemKeywords } from "./item-keywords";
import { mergeEntityJsonSchemaFiles } from "./json-schema-merge";
import { compileEntity, type PrismaEntityInput, type PrismaFieldInput } from "@/lib/compiler/compiler.service";
import { CLOSURE_ROOT_NAMESPACE, builtInQualificationNotes, generateClosureTypeSpec, type ClosureTypeSpec } from "@/lib/compiler/closure-source";
import { DEFAULT_MAX_CLOSURE_ENTITIES, type ReferenceClosure } from "@/lib/references/closure";
import { TENANT_PLACEHOLDER, qualifiedName, type EntityRef } from "@/lib/references/entity-reference";
import type { TargetId } from "@/lib/schema-targets/catalog";
import type { SuperSchemaModel } from "@/types/super-schema-model";
import { err, ok, type Result, type ServiceError } from "@/types/result";
import { isDbTypeSpecTarget } from "./db-source";
import { describeNameCollision, findNameCollisions } from "./name-collisions";
import { describeAvroProjection, describeInvalidAvroSymbols, findInvalidAvroSymbols, projectTypeSpecSourceForAvro } from "./avro-source";
import { projectTypeSpecSourceForProtobuf } from "./protobuf-source";
import { withUnionFieldsAsString } from "@/lib/compiler/union-fields";
import { sanitizeIdentifier } from "@/lib/compiler/typespec-identifiers";
import {
  addAvroFieldAliases,
  addAvroProperties,
  attributeKeysIn,
  internalKeySet,
  itemsTagsFor,
  moveTagsToItems,
  skippedAttributeWarning,
  stripInternalFromClosure,
  type AvroRecordName,
  type MetadataEmissionContext,
} from "@/lib/metadata-attributes/emission";
import { annotateProto, buildOptionsProto, METADATA_OPTIONS_PROTO_PATH } from "@/lib/metadata-attributes/protobuf-options";
import { deepStripInternalFromFiles } from "@/lib/metadata-attributes/deep-strip";
import {
  buildEmitterOptions,
  buildSourceForTarget,
  bundleGeneratedFiles,
  danglingReferenceWarnings,
  emitterFailureMessage,
  escapeTypeSpecString,
  findOverlongName,
  injectProtobufFieldNumbers,
  injectProtobufReserved,
  overlongNameMessage,
  resolveEmittableTarget,
  runTypeSpecEmitterWithWarnings,
  splitLeadingImports,
  unusableOutputReason,
  type EmitterRunOptions,
} from "./emitter.service";

export type { TargetId };

/**
 * One generated file of a closure emission: where it goes, what it holds, which target wrote it and the entity it was written for.
 *
 * NOT every entity has a file carrying its own `entityId`: the members of a Protobuf reference cycle share ONE package and ONE
 * `.proto` file, which is tagged with the first member only (the others are served by it). Use {@link ClosureEmission.entityFiles}
 * to find the files that carry an entity, never `files.find((f) => f.entityId === id)` alone. A file whose entity cannot be told
 * (none is dropped silently: see {@link emitClosure}) has no `entityId`.
 */
export type EmittedFile = { path: string; content: string; target: TargetId; entityId?: string };

export type ClosureEmission = {
  files: EmittedFile[];
  warnings: string[];
  /**
   * For EVERY entity of the closure (by id), the paths of the files that carry its definition: its own files, or the shared file
   * of the cycle it belongs to (Protobuf: one file lists several entities). Empty only when no file could be tied to the entity.
   */
  entityFiles: Record<string, string[]>;
};

/** What emission needs of a closure; a `ReferenceClosure` (from `loadReferenceClosure`) is one. */
export type Closure = Pick<ReferenceClosure, "entities" | "cycles"> & Partial<Pick<ReferenceClosure, "root" | "draftEntities">>;

/** The closure of one entity that references nothing: what the stand-alone emission entry points are built on. */
export function standaloneClosure(entity: PrismaEntityInput, fields: PrismaFieldInput[]): Closure {
  const ref: EntityRef = {
    entityId: entity.id,
    domain: entity.domain?.name ?? TENANT_PLACEHOLDER,
    product: TENANT_PLACEHOLDER,
    entity: entity.name,
  };
  const member = { entityId: entity.id, ref, source: "draft" as const, fields, entity };
  return { root: member, entities: [member], draftEntities: [], cycles: [] };
}

/** The bundled `===== path =====` string of a file list (a single file is its bare content): `SchemaVersion.output`. */
export function bundleEmittedFiles(files: ReadonlyArray<Pick<EmittedFile, "path" | "content">>): string {
  return bundleGeneratedFiles(files.map((file) => ({ relativePath: file.path, content: file.content })));
}

/** The files written for one entity, in path order. */
export function filesForEntity(files: readonly EmittedFile[], entityId: string): EmittedFile[] {
  return files.filter((file) => file.entityId === entityId);
}

/**
 * Where a file goes and which entity it belongs to; `null` drops a file that matches no entity of the closure (on every target:
 * an emitter may write what the closure did not ask for, such as a library model, and it must not reach the set). `alsoFor` lists
 * the other entities a shared file carries (a Protobuf cycle's package).
 */
type Attribution = { entityId: string; path?: string; alsoFor?: string[] } | null;

interface Plan {
  source: string;
  options: Record<string, unknown>;
  warnings: string[];
  errors: string[];
  attribute: (file: { path: string; content: string }) => Attribution;
  /**
   * Called for a file `attribute` dropped, with the files kept so far: a file that a kept file points at (a JSON Schema `$ref` to a
   * library model such as `RecordUnknown.json`) must stay, or the set would hold a file pointing at a file that is not in it. Returns
   * the attribution to keep it under, `null` to leave it dropped. Repeated until no file is adopted any more.
   */
  adopt?: (file: { path: string; content: string }, kept: readonly EmittedFile[]) => Attribution;
  /** Avro (combined plan): entity id -> the full name of its record, which the metadata attribute post-pass matches on. */
  avroRecords?: ReadonlyMap<string, AvroRecordName>;
  /** JSON Schema: entity id -> the stem of the entity's own file (its model name), when the plan knows it. */
  rootStems?: ReadonlyMap<string, string>;
  /** Checks the finished file list; returns what is wrong with it, if anything. */
  verify?: (files: EmittedFile[]) => string[];
}

type Place = {
  entityId: string;
  entityName: string;
  model: SuperSchemaModel;
  /** The block's namespace (`SuperSchemaClosure.Domain.Product.Entity`). */
  namespace: string;
  modelName: string;
};

const invalid = (errors: string[], warnings: string[] = []): Result<never> =>
  err({ code: "EMISSION_INVALID", message: errors.join("\n"), details: { errors, warnings } });

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Emits the closure for one schema target: every entity's file, sorted by path, plus the warnings (what a projection changed,
 * a reference that could not be typed, a cycle that had to share a package). Stand-alone entities keep today's content.
 *
 * Files that match no entity of the closure are dropped on every target, and every entity must be served by at least one file (an
 * emitter that skipped one is an error, not a smaller "valid" set). Never throws: a failure anywhere in compiling, generating or
 * running is an `EMISSION_FAILED` error.
 */
export async function emitClosure(closure: Closure, targetKey: TargetId, run: EmitterRunOptions = {}): Promise<Result<ClosureEmission, ServiceError>> {
  try {
    return await emitClosureUnguarded(closure, targetKey, run);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return err({ code: "EMISSION_FAILED", message: `Closure emission failed: ${reason.length > 300 ? `${reason.slice(0, 300)}...` : reason}` });
  }
}

async function emitClosureUnguarded(input: Closure, targetKey: TargetId, run: EmitterRunOptions): Promise<Result<ClosureEmission, ServiceError>> {
  const resolved = resolveEmittableTarget(targetKey);
  if ("error" in resolved) return err({ code: "UNSUPPORTED_TARGET", message: resolved.error });
  const target = resolved.target;
  if (!target.closureEmission || isDbTypeSpecTarget(target.key)) {
    return err({
      code: "UNSUPPORTED_TARGET",
      message: `Closure emission does not apply to "${target.displayName}": a reference stays a plain column there, so emit the entity on its own.`,
    });
  }
  // `internal` metadata attributes never reach a target output: strip them from the input both plans compile from.
  const closure = run.metadata ? stripInternalFromClosure(input, run.metadata.definitions) : input;
  const entities = closure.entities;
  if (entities.length === 0) return err({ code: "EMPTY_CLOSURE", message: "The closure has no entity to emit." });
  if (entities.length > DEFAULT_MAX_CLOSURE_ENTITIES) {
    return err({ code: "CLOSURE_TOO_LARGE", message: `The closure has ${entities.length} entities; at most ${DEFAULT_MAX_CLOSURE_ENTITIES} can be emitted at once.`, details: { limit: DEFAULT_MAX_CLOSURE_ENTITIES } });
  }

  const key = target.key;
  const multi = entities.length > 1;
  const models = entities.map((e) => compileEntity(e.entity, e.fields));
  const label = (i: number): string => {
    if (!multi) return "";
    const name = entities[i].entity.name;
    return `${name.length > 40 ? `${name.slice(0, 40)}...` : name}: `;
  };

  // A name that already exists in the database may be too long for the emitters (they write a file per declaration and crash
  // with ENAMETOOLONG): say so instead.
  const overlong = models.flatMap((model, i) => {
    const name = findOverlongName(model);
    return name === undefined ? [] : [`${label(i)}${overlongNameMessage(name)}`];
  });
  if (overlong.length > 0) return invalid(overlong);
  // Names that this target rewrites into the same identifier would give an invalid schema: refuse, naming them.
  const collisions = models.flatMap((model, i) => findNameCollisions(model, key).map((c) => `${label(i)}${describeNameCollision(c, key)}`));
  if (collisions.length > 0) return invalid(collisions);

  // A closure of ONE entity is generated from the stand-alone source, unless it references ITSELF (a cycle of one), which the closure plan
  // writes with a file / record / class pointing back at itself. Operations are the exception: their model names are free text, bare, and
  // in the closure plan a bare `Order` binds to the entity's NAMESPACE (the type silently becomes `{}`), so an entity that references only
  // itself and has operations keeps the stand-alone source, where the bare name IS the model (as it was before closures).
  const hasOperations = models.some((model) => (model.interfaces ?? []).some((iface) => iface.operations.length > 0));
  const standalone = entities.length === 1 && (closure.cycles.length === 0 || hasOperations);
  const plan = standalone ? standalonePlan(closure, models[0], key) : combinedPlan(closure, models, key);
  if (plan.errors.length > 0) return invalid(plan.errors, plan.warnings);

  const packageName = target.packageName ?? "";
  const emitted = await runTypeSpecEmitterWithWarnings(packageName, plan.source, plan.options, run);
  if (!emitted.success) {
    return err({ code: emitted.error.code, message: emitterFailureMessage(packageName, emitted.error), details: { ...(emitted.error.details ?? {}), warnings: plan.warnings } });
  }

  const files: EmittedFile[] = [];
  const served = new Map<string, Set<string>>(entities.map((e) => [e.entityId, new Set<string>()]));
  const keep = (path: string, content: string, attribution: NonNullable<Attribution>): void => {
    const finalPath = attribution.path ?? path;
    // The keywords of an array's items that the IR keeps on the array field go back on `items` (JSON Schema: a $ref may have siblings).
    const text = key === "json-schema" && finalPath.endsWith(".json") ? liftItemKeywords(content) : content;
    files.push({ path: finalPath, content: text, target: key, entityId: attribution.entityId });
    for (const id of [attribution.entityId, ...(attribution.alsoFor ?? [])]) served.get(id)?.add(finalPath);
  };
  let dropped: Array<{ path: string; content: string }> = [];
  for (const raw of emitted.data.files) {
    const path = raw.relativePath.split(/[\\/]/).join("/");
    const attribution = plan.attribute({ path, content: raw.content });
    if (attribution === null) dropped.push({ path, content: raw.content });
    else keep(path, raw.content, attribution);
  }
  // A dropped file that a kept file points at stays (a library model the entity's file `$ref`s); adopting one can make the next one
  // referenced, so go on until a round adopts nothing (at most one round per dropped file).
  if (plan.adopt) {
    for (let progress = true; progress && dropped.length > 0; ) {
      progress = false;
      const stillDropped: typeof dropped = [];
      for (const file of dropped) {
        const attribution = plan.adopt(file, files);
        if (attribution === null) stillDropped.push(file);
        else {
          keep(file.path, file.content, attribution);
          progress = true;
        }
      }
      dropped = stillDropped;
    }
  }
  files.sort((a, b) => compareCodeUnits(a.path, b.path));
  if (files.length === 0) return err({ code: "EMITTER_NO_OUTPUT", message: `Emitter "${packageName}" completed but wrote no file for this closure.`, details: { warnings: plan.warnings } });

  // Every entity needs a file: a target that skipped one must not pass as a smaller, "valid" set.
  const unserved = entities.filter((e) => (served.get(e.entityId)?.size ?? 0) === 0).map((e) => `The ${target.displayName} emitter wrote no file for ${e.entity.name}.`);
  const problems = [...unserved, ...(plan.verify?.(files) ?? []), ...verifyTargetOutput(key, files)];
  if (problems.length > 0) return invalid(problems, plan.warnings);
  // JSON Schema: one file per ENTITY. The emitter's file per declaration (the entity's enums, unions, scalars) is folded into the
  // entity's own file as `$defs`; only a `$ref` to another entity stays a file ref.
  let finalFiles = files;
  if (key === "json-schema") {
    const stemOf = (path: string): string => (path.split("/").pop() ?? path).replace(/\.json$/, "");
    const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const rootStems = new Map<string, string>();
    for (const e of entities) {
      const own = files.filter((f) => f.entityId === e.entityId && f.path.endsWith(".json")).map((f) => stemOf(f.path));
      const stem = plan.rootStems?.get(e.entityId) ?? own.find((s) => s === e.entity.name) ?? own.find((s) => norm(s) === norm(e.entity.name));
      if (stem !== undefined) rootStems.set(e.entityId, stem);
    }
    finalFiles = mergeEntityJsonSchemaFiles(files, rootStems);
    served.forEach((paths) => paths.clear());
    for (const f of finalFiles) if (f.entityId !== undefined) served.get(f.entityId)?.add(f.path);
  }
  const entityFiles = Object.fromEntries(entities.map((e) => [e.entityId, [...(served.get(e.entityId) ?? [])].sort(compareCodeUnits)]));
  const members = entities.map((e, i) => ({ entityId: e.entityId, model: models[i], avroRecord: plan.avroRecords?.get(e.entityId) }));
  // Avro field aliases (a renamed field keeps the name its readers use): the emitter writes record aliases only, so this pass adds
  // them on every plan, stand-alone and combined alike.
  const withFieldAliases =
    key === "avro" ? finalFiles.map((f) => members.reduce((file, m) => addAvroFieldAliases(file, m.model, m.avroRecord), f)) : finalFiles;
  if (!run.metadata) return ok({ files: withFieldAliases, warnings: plan.warnings, entityFiles });
  const projected = projectMetadataAttributes(key, withFieldAliases, members, run.metadata, entityFiles);
  // R10: the defensive last pass. An `internal` key the input projection could not see (nested in another attribute's value) never reaches
  // an emitted JSON / YAML document. Byte-identical files when nothing matched.
  const stripped = deepStripInternalFromFiles(projected.files, internalKeySet(run.metadata.definitions));
  return ok({ files: stripped, warnings: [...plan.warnings, ...projected.warnings], entityFiles });
}

/**
 * The metadata attribute post-passes on the emitted files (paths never change): JSON Schema / OpenAPI move the `abc-primitive` keys of
 * primitive arrays onto `items`, Avro gets the `schema`-scope values as properties, Protobuf gets them as custom options (each entity's
 * `.proto` sets them, `superschema/metadata_options.proto` declares them; that file belongs to no entity, so it is not in `entityFiles`),
 * Java POJO warns that it skips them.
 */
function projectMetadataAttributes(
  key: string,
  files: EmittedFile[],
  members: Array<{ entityId: string; model: SuperSchemaModel; avroRecord?: AvroRecordName }>,
  metadata: MetadataEmissionContext,
  entityFiles: Record<string, string[]>
): { files: EmittedFile[]; warnings: string[] } {
  const defs = metadata.definitions;
  switch (key) {
    case "json-schema": {
      const tagsOf = new Map(members.map((m) => [m.entityId, itemsTagsFor(m.model, defs)]));
      return { files: files.map((f) => (f.entityId === undefined ? f : moveTagsToItems(f, tagsOf.get(f.entityId) ?? {}))), warnings: [] };
    }
    case "openapi3": {
      // Every document inlines the schemas it refers to: each entity's keys apply to that entity's schema (by its declared name).
      const perModel = members.map((m) => ({ tags: itemsTagsFor(m.model, defs), names: [m.model.entity.name, sanitizeIdentifier(m.model.entity.name)] }));
      return { files: files.map((f) => perModel.reduce((file, m) => moveTagsToItems(file, m.tags, m.names), f)), warnings: [] };
    }
    case "avro":
      return { files: files.map((f) => members.reduce((file, m) => addAvroProperties(file, m.model, defs, m.avroRecord), f)), warnings: [] };
    case "protobuf": {
      if (files.some((f) => f.path === METADATA_OPTIONS_PROTO_PATH)) {
        const keys = attributeKeysIn(members.map((m) => m.model), defs);
        const clash = `The emitted set already has a file at ${METADATA_OPTIONS_PROTO_PATH}, so these metadata attributes were not emitted as Protobuf options: ${keys.join(", ")}.`;
        return { files, warnings: keys.length > 0 ? [clash] : [] };
      }
      const warnings: string[] = [];
      const used = new Set<string>();
      // Each entity's values go on the file(s) that carry it (a cycle's shared package file carries several).
      const annotated = files.map((f) =>
        members.reduce((file, m) => ((entityFiles[m.entityId] ?? []).includes(f.path) ? annotateProto(file, m.model, defs, { warnings, used }) : file), f)
      );
      if (used.size > 0) {
        const options = buildOptionsProto(defs, used, warnings);
        annotated.push({ path: options.path, content: options.content, target: "protobuf" });
        annotated.sort((a, b) => compareCodeUnits(a.path, b.path));
      }
      return { files: annotated, warnings: [...new Set(warnings)] };
    }
    default: {
      const skipped = attributeKeysIn(members.map((m) => m.model), defs);
      return { files, warnings: skipped.length > 0 ? [skippedAttributeWarning(key, skipped)] : [] };
    }
  }
}

/** Checks every target makes of what the emitter wrote (the safety nets behind the source projections). */
function verifyTargetOutput(key: string, files: EmittedFile[]): string[] {
  if (key !== "avro") return [];
  // Behind the Avro projection: a symbol it could not fix (a numeric-valued member) must fail here, naming the enum.
  return describeInvalidAvroSymbols(files.flatMap((file) => findInvalidAvroSymbols(parseJsonOrNull(file.content))));
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Stand-alone: a closure of one entity, today's source and options
// ---------------------------------------------------------------------------

function standalonePlan(closure: Closure, model: SuperSchemaModel, key: string): Plan {
  const built = buildSourceForTarget(model, key);
  const warnings = [...built.warnings, ...danglingReferenceWarnings(model, key)];
  const entityId = closure.entities[0].entityId;
  // Numbers and names an earlier version used are declared reserved, so a deleted field's number can never come back.
  const source = key === "protobuf" ? injectProtobufReserved(built.source, sanitizeIdentifier(model.entity.name), closure.entities[0].protobufReserved) : built.source;
  return {
    source,
    options: buildEmitterOptions(key, "entity"),
    warnings,
    errors: built.errors,
    attribute: () => ({ entityId }),
    verify:
      key === "protobuf"
        ? (files) => {
            const unusable = unusableOutputReason("@typespec/protobuf", bundleEmittedFiles(files));
            return unusable ? [unusable] : [];
          }
        : undefined,
  };
}

// ---------------------------------------------------------------------------
// Combined: one program for the whole closure
// ---------------------------------------------------------------------------

function combinedPlan(closure: Closure, models: SuperSchemaModel[], key: string): Plan {
  const entities = closure.entities;
  const multi = entities.length > 1;
  const errors: string[] = [];
  models.forEach((model, i) => {
    const owner = entities[i].entity.name;
    // `extends` / spread of another model are written as bare, unqualified names, which cannot name a model in another entity's
    // namespace. The Prisma path (`compileEntity`) never populates them, so no closure member has one today; refuse rather than
    // emit a source that does not compile or, worse, binds to the wrong model.
    if (model.entity.parentEntityName || (model.entity.spreadFrom?.length ?? 0) > 0) {
      errors.push(`${owner}: "extends" and spread of another model are not supported in a multi-entity closure (their names cannot be qualified across entities); remove the inheritance.`);
    }
    // LEGACY interfaces (`metadata.custom.interfaces`, from a TypeSpec import): their parameter and response types are free text
    // naming models by their bare names. In the closure every entity sits in a namespace called like the entity, so a bare `Order`
    // resolves to that NAMESPACE and the type silently becomes `{}` in the output (the compile still succeeds). Text cannot be
    // qualified safely (`string` may be an entity name too), so refuse. The entity's API operations (`model.apiOperations`, the
    // API tab) are NOT refused: their types are typed references (a contract primitive or a name), which the closure source writes
    // fully qualified (`generateClosureTypeSpec`, `namedType`), and only the OpenAPI 3 plan writes them at all.
    for (const iface of model.interfaces ?? []) {
      if (iface.operations.length > 0) {
        errors.push(`${owner}: interface "${iface.name}" has operations, which are not supported in a multi-entity closure (the model names in their types cannot be qualified across entities); remove the operations or the references.`);
      }
    }
  });
  if (errors.length > 0) return { source: "", options: {}, warnings: [], errors, attribute: () => null };

  const groups = cycleGroups(closure);
  const generated = generateClosureTypeSpec(closure, {
    target: key,
    ...(key === "protobuf" ? { mergeNamespaces: groups } : {}),
    // Each entity's API operations become `paths` of its own `@service` document.
    ...(key === "openapi3" ? { httpOperations: true } : {}),
  });

  const places: Place[] = [];
  entities.forEach((entity, i) => {
    const qualified = generated.models.get(entity.entityId);
    if (qualified === undefined) return;
    const dot = qualified.lastIndexOf(".");
    places.push({ entityId: entity.entityId, entityName: entity.entity.name, model: models[i], namespace: qualified.slice(0, dot), modelName: qualified.slice(dot + 1) });
  });

  const warnings: string[] = [
    ...builtInQualificationNotes(entities.map((entity) => entity.ref)),
    // An API operation that could not be written as asked (a skipped one, a type that is not part of the closure).
    ...generated.diagnostics.filter((d) => d.code === "API_OPERATION").map((d) => d.message),
  ];
  // A .proto message field cannot be a union: the source types it string (generateClosureTypeSpec), and each such field is reported.
  if (key === "protobuf") {
    models.forEach((model, i) => warnings.push(...withUnionFieldsAsString(model).warnings.map((w) => (multi ? `${entities[i].entity.name}: ${w}` : w))));
  }
  // Entities whose qualified names sanitize to the same namespace (`a-b` / `a_b` entities of one product) share it: one OpenAPI
  // service, one Protobuf package, one Avro namespace and Java package. Their models keep distinct names, but say so.
  if (key !== "json-schema") {
    const cycleMembers = new Set(key === "protobuf" ? groups.flat() : []);
    for (const [namespace, group] of placesByNamespace(places)) {
      if (group.length > 1 && !group.every((p) => cycleMembers.has(p.entityId))) {
        warnings.push(`${group.map((p) => p.entityName).join(" and ")} have the same namespace "${stripRoot(namespace)}" once their names are made valid identifiers, so they share it.`);
      }
    }
  }
  entities.forEach((entity, i) => {
    const prefix = multi ? `${entity.entity.name}: ` : "";
    warnings.push(...danglingReferenceWarnings(models[i], key).map((w) => `${prefix}${w}`));
  });
  for (const u of generated.unresolved) {
    const owner = entities.find((e) => e.entityId === u.entityId)?.entity.name ?? u.entityId;
    warnings.push(`${owner}: Field "${u.fieldName}" references ${u.reference}, which is not part of this schema set; the field is emitted untyped.`);
  }

  const base = { warnings, errors, options: buildEmitterOptions(key, "closure") };
  switch (key) {
    case "json-schema":
      errors.push(...duplicateDeclarationErrors(generated, places, "JSON Schema writes one file per name"));
      return { ...base, ...jsonSchemaPlan(generated, places) };
    case "openapi3":
      errors.push(...duplicateDeclarationErrors(generated, places, "an OpenAPI document keys every schema by its name"));
      return { ...base, ...openApiPlan(generated, places) };
    case "protobuf": {
      const proto = protobufPlan(generated, places, groups, closure);
      warnings.push(...proto.warnings);
      return { ...base, source: proto.source, attribute: proto.attribute, verify: proto.verify };
    }
    case "avro": {
      const projection = projectTypeSpecSourceForAvro(generated.source);
      const described = describeAvroProjection(projection);
      warnings.push(...described.warnings);
      errors.push(...described.errors);
      errors.push(...emittedNameCollisions(places, "Avro", avroEmitted));
      const avroRecords = new Map(places.map((p): [string, AvroRecordName] => [p.entityId, { namespace: avroEmitted(p).directory, name: avroEmitted(p).record }]));
      return { ...base, source: projection.source, attribute: emittedAttribution(places, avroEmitted, avroNamespaceOf), avroRecords };
    }
    default:
      errors.push(...emittedNameCollisions(places, "Java POJO", javaEmitted));
      return { ...base, source: generated.source, attribute: emittedAttribution(places, javaEmitted, javaDirectoryOf) };
  }
}

/**
 * A name two entities both declare (a model named like another entity's inline enum `<Entity>_<field>`, say). Models are named after
 * their entity and only qualified when entity names collide, so this is rare; the targets that put every declaration in one flat
 * name space (`why`) would fail it with an opaque compiler diagnostic or overwrite a file: say which entities and which name instead.
 */
function duplicateDeclarationErrors(generated: ClosureTypeSpec, places: Place[], why: string): string[] {
  const owners = new Map<string, string[]>();
  for (const p of places) {
    for (const name of new Set(generated.declarations.get(p.entityId) ?? [])) owners.set(name, [...(owners.get(name) ?? []), p.entityName]);
  }
  return [...owners]
    .filter(([, names]) => names.length > 1)
    .map(([name, names]) => `${names.join(" and ")} both declare "${name}", and ${why}: rename one of them.`);
}

/** Entity ids of each reference cycle with more than one member, in the order the closure lists them (sorted by qualified name). */
function cycleGroups(closure: Closure): string[][] {
  const byLabel = new Map<string, string[]>();
  for (const e of closure.entities) {
    const label = qualifiedName(e.ref);
    byLabel.set(label, [...(byLabel.get(label) ?? []), e.entityId]);
  }
  return closure.cycles
    .filter((group) => group.length > 1)
    .map((group) => [...new Set(group.flatMap((label) => byLabel.get(label) ?? []))])
    .filter((ids) => ids.length > 1);
}

const stripRoot = (namespace: string): string =>
  namespace.startsWith(`${CLOSURE_ROOT_NAMESPACE}.`) ? namespace.slice(CLOSURE_ROOT_NAMESPACE.length + 1) : namespace;

/**
 * The places of each namespace, in closure order. A namespace several entities share (a Protobuf cycle's package, or qualified
 * names that sanitize alike) is ONE document / package / directory that serves all of them.
 */
function placesByNamespace(places: Place[]): Map<string, Place[]> {
  const groups = new Map<string, Place[]>();
  for (const p of places) groups.set(p.namespace, [...(groups.get(p.namespace) ?? []), p]);
  return groups;
}

/** A namespace-level file as an attribution: tagged with the group's first entity, serving the others too. */
function attributeToGroup(group: Place[], path?: string): NonNullable<Attribution> {
  return { entityId: group[0].entityId, ...(path !== undefined ? { path } : {}), alsoFor: group.slice(1).map((p) => p.entityId) };
}

/**
 * Puts `decorators(namespace)` in front of the first `namespace X {` block of every namespace, and `declaration(name)` in front of
 * every top-level `model` / `enum` / `union` / `scalar` of the closure source (blocks are written at column 0, their declarations
 * at two spaces, by `generateClosureTypeSpec`).
 */
function decorateBlocks(source: string, decorators: (namespace: string) => string[], declaration?: (name: string) => string | null): string {
  const out: string[] = [];
  const decorated = new Set<string>();
  for (const line of source.split("\n")) {
    const namespace = /^namespace (\S+) \{$/.exec(line)?.[1];
    if (namespace !== undefined) {
      if (!decorated.has(namespace)) {
        decorated.add(namespace);
        out.push(...decorators(namespace));
      }
      out.push(line);
      continue;
    }
    const declared = declaration ? /^  (?:model|enum|union|scalar) ([A-Za-z_][A-Za-z0-9_]*)/.exec(line)?.[1] : undefined;
    const prefix = declared !== undefined && declaration ? declaration(declared) : null;
    if (prefix !== null) out.push(prefix);
    out.push(line);
  }
  return out.join("\n");
}

// JSON Schema ----------------------------------------------------------------

/** Every `$ref` string of a JSON document (none when it does not parse). Iterative: a deep document cannot overflow the stack. */
function jsonRefs(content: string): string[] {
  const parsed = parseJsonOrNull(content);
  const refs: string[] = [];
  const pending: unknown[] = [parsed];
  while (pending.length > 0) {
    const node = pending.pop();
    if (Array.isArray(node)) pending.push(...node);
    else if (node !== null && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "$ref" && typeof v === "string") refs.push(v);
        else pending.push(v);
      }
    }
  }
  return refs;
}

/** Whether `ref` (`RecordUnknown.json`, `RecordUnknown.json#/x`) names the file at `path`. */
const refersToFile = (ref: string, path: string): boolean => {
  const target = ref.split("#")[0];
  return target !== "" && (target === path || path.endsWith(`/${target}`));
};

function jsonSchemaPlan(generated: ClosureTypeSpec, places: Place[]): Pick<Plan, "source" | "attribute" | "adopt" | "verify" | "rootStems"> {
  // One `<Name>.json` per declaration: the model and each enum / union / scalar its block declares.
  const owner = new Map<string, string>();
  for (const [entityId, names] of generated.declarations) for (const name of names) if (!owner.has(name)) owner.set(name, entityId);
  const stemOf = (path: string): string => (path.split("/").pop() ?? path).replace(/\.json$/, "");
  return {
    source: generated.source,
    rootStems: new Map(places.map((p) => [p.entityId, p.modelName])),
    attribute: (file) => {
      const entityId = owner.get(stemOf(file.path));
      return entityId === undefined ? null : { entityId };
    },
    // A library model an entity's file `$ref`s (`Record<unknown>`, a field typed `object` or a map, is `RecordUnknown.json`) is no
    // entity's declaration but must stay: a file that points at a file that is not in the set is not a usable set. It is kept under the
    // entity of the file that points at it.
    adopt: (file, kept) => {
      if (!file.path.endsWith(".json")) return null;
      const referencing = kept.find((k) => k.path.endsWith(".json") && k.entityId !== undefined && jsonRefs(k.content).some((ref) => refersToFile(ref, file.path)));
      return referencing?.entityId === undefined ? null : { entityId: referencing.entityId };
    },
    // Every entity's model must have its file: an emitter that skipped one must not pass as a smaller, "valid" set.
    verify: (files) =>
      places
        .filter((p) => !files.some((f) => f.entityId === p.entityId && stemOf(f.path) === p.modelName))
        .map((p) => `The JSON Schema emitter wrote no file for ${p.entityName}.`),
  };
}

// OpenAPI 3 ------------------------------------------------------------------

function openApiPlan(generated: ClosureTypeSpec, places: Place[]): Pick<Plan, "source" | "attribute" | "verify"> {
  const groups = placesByNamespace(places);
  // `@service` makes each entity's namespace its own document. `@friendlyName` names every schema by its declaration, because
  // a schema from another namespace would otherwise be keyed by its namespace-qualified name (root segment included).
  const decorated = decorateBlocks(
    generated.source,
    (namespace) => [`@service(#{ title: "${escapeTypeSpecString(groups.get(namespace)?.[0].entityName ?? stripRoot(namespace))}" })`],
    (name) => `  @friendlyName("${name}")`
  );
  const { imports, rest } = splitLeadingImports(decorated);
  // @typespec/rest is deliberately NOT imported (see buildOpenApi3Source): nothing here uses a rest decorator.
  const source = ['import "@typespec/http";', 'import "@typespec/openapi3";', ...imports, "using TypeSpec.Http;", "", rest, ""].join("\n");

  return {
    source,
    attribute: (file) => {
      const named = /^openapi(?:\.(.+))?\.(yaml|json)$/.exec(file.path);
      if (!named) return null;
      // One service: the emitter writes `openapi.yaml`. Several: `openapi.<namespace>.yaml`; the namespace names the entity.
      const namespace = named[1];
      if (namespace === undefined) {
        const only = [...groups.values()][0];
        return only && groups.size === 1 ? attributeToGroup(only) : null;
      }
      const group = groups.get(namespace);
      return group ? attributeToGroup(group, `openapi.${stripRoot(namespace)}.${named[2]}`) : null;
    },
    // Every service (one per namespace) must have its document.
    verify: (files) =>
      [...groups.values()]
        .filter((group) => !files.some((f) => f.entityId === group[0].entityId))
        .map((group) => `The OpenAPI emitter wrote no document for ${group[0].entityName}.`),
  };
}

// Protobuf -------------------------------------------------------------------

function protobufPlan(
  generated: ClosureTypeSpec,
  places: Place[],
  groups: string[][],
  closure: Closure
): { source: string; warnings: string[]; attribute: Plan["attribute"]; verify: NonNullable<Plan["verify"]> } {
  // The canonical source uses stdlib scalars, `Record<...>` and value-less enums the emitter rejects: project it (as stand-alone
  // does), then number every entity's fields.
  let body = projectTypeSpecSourceForProtobuf(generated.source);
  for (const p of places) body = injectProtobufFieldNumbers(body, p.modelName, generated.fields.get(p.entityId) ?? p.model.fields);
  // Numbers and names an earlier version used are declared reserved, so a deleted field's number can never come back.
  for (const p of places) body = injectProtobufReserved(body, p.modelName, closure.entities.find((e) => e.entityId === p.entityId)?.protobufReserved);

  const groupsOfPackages = placesByNamespace(places);
  const packageOf = (namespace: string): string => stripRoot(namespace);
  const decorated = decorateBlocks(body, (namespace) => [`@package({ name: "${packageOf(namespace)}" })`]);
  const { imports, rest } = splitLeadingImports(decorated);
  const source = ['import "@typespec/protobuf";', ...imports, "using TypeSpec.Protobuf;", "", rest, ""].join("\n");

  const warnings = groups.map((group) => {
    const names = group.map((id) => closure.entities.find((e) => e.entityId === id)).filter((e): e is NonNullable<typeof e> => e !== undefined).map((e) => qualifiedName(e.ref));
    const shared = packageOf(generated.namespaces.get(group[0]) ?? "");
    return `${names.join(", ")} reference each other; Protobuf imports must be acyclic, so they share the package "${shared}" and one .proto file.`;
  });

  const pathOf = (namespace: string): string => `${packageOf(namespace).split(".").join("/")}.proto`;
  const byPath = new Map([...groupsOfPackages].map(([namespace, group]) => [pathOf(namespace), group]));
  return {
    source,
    warnings,
    attribute: (file) => {
      const group = byPath.get(file.path);
      return group ? attributeToGroup(group) : null;
    },
    // The protobuf emitter silently drops a message whose fields lack `@field(n)` and then writes no file (or only the syntax line).
    verify: (files) =>
      [...byPath].flatMap(([path, group]) => {
        const written = files.find((f) => f.path === path);
        return written && /^\s*message\s+\S+\s*\{/m.test(written.content)
          ? []
          : [`The protobuf emitter wrote no message for ${group[0].entityName}: none of its fields received a @field(n) number, so it dropped the whole message.`];
      }),
  };
}

// Avro and Java ----------------------------------------------------------------

/** What the Avro / Java emitters write for one entity: the namespace / package, the record / class and the file. */
type EmittedName = {
  /** The Avro namespace / the Java package, dotted. */
  directory: string;
  /** The record / class name. */
  record: string;
  /** `<directory>.<record>` */
  fullName: string;
  /** The file's path as the emitter writes it. */
  file: string;
};

/** The emitters' own rule for a record / class name (`@typespec/avro`, `@typespec/java-pojo` `toPascalCase`): `Order_Item` and `OrderItem` are both `OrderItem`. */
function pascalCase(input: string): string {
  return (
    input
      .replace(/[^a-zA-Z0-9]+/g, " ")
      .split(" ")
      .filter((word) => word.length > 0)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join("") || "Unnamed"
  );
}

/** The entity's namespace segments as the emitters write them: root stripped, every segment lowercased (the segments are already identifiers). */
const emittedSegments = (place: Place): string[] =>
  stripRoot(place.namespace)
    .split(".")
    .filter((segment) => segment !== "")
    .map((segment) => segment.toLowerCase());

const avroEmitted = (place: Place): EmittedName => {
  const parts = emittedSegments(place);
  const directory = parts.length > 0 ? `com.superschema.${parts.join(".")}` : "com.superschema.generated";
  const record = pascalCase(place.modelName);
  // (closure emission asks for `qualified-file-names`: every file is `<namespace>.<Name>.avsc.json`)
  return { directory, record, fullName: `${directory}.${record}`, file: `${directory}.${record}.avsc.json` };
};

const javaEmitted = (place: Place): EmittedName => {
  const parts = emittedSegments(place);
  const directory = parts.length > 0 ? parts.join(".") : "com.superschema.generated";
  const record = pascalCase(place.modelName);
  return { directory, record, fullName: `${directory}.${record}`, file: `${directory.split(".").join("/")}/${record}.java` };
};

/** `a.b.c.Name.avsc.json` -> the namespace `a.b.c` (a flat file name qualified by its namespace). */
function avroNamespaceOf(path: string): string | null {
  const name = (path.split("/").pop() ?? path).replace(/\.avsc(?:\.json)?$/, "");
  const dot = name.lastIndexOf(".");
  return dot < 0 ? null : name.slice(0, dot);
}

/** `sales/orders/order/SalesOrdersOrder.java` -> `sales.orders.order`. */
function javaDirectoryOf(path: string): string | null {
  const dirs = path.split("/").slice(0, -1);
  return dirs.length === 0 ? null : dirs.join(".");
}

/**
 * Two entities the emitter would write as ONE record / class (the same namespace / package and the same PascalCased name: `order_item`
 * and `Order_Item`, whose namespace is lowercased alike and whose names are both `OrderItem`) are refused before anything is emitted:
 * the second file would overwrite the first, and which entity "has no file" would be a misleading way to say so.
 */
function emittedNameCollisions(places: Place[], targetName: string, emittedOf: (place: Place) => EmittedName): string[] {
  const owners = new Map<string, Place[]>();
  for (const place of places) {
    const { file } = emittedOf(place);
    owners.set(file, [...(owners.get(file) ?? []), place]);
  }
  return [...owners]
    .filter(([, group]) => group.length > 1)
    .map(
      ([, group]) =>
        `${group.map((p) => p.entityName).join(" and ")} would both be written by the ${targetName} emitter as "${emittedOf(group[0]).fullName}": it lowercases the namespace and PascalCases the name, so one file would overwrite the other. Rename one of them.`
    );
}

/**
 * Maps a file to the entity it was written for by what the emitter writes: the file of an entity is `emittedOf(place).file`, EXACTLY
 * (the segments are lowercased and the name PascalCased by the same rule the emitters use, so there is nothing to guess). Any other
 * file in an entity's namespace / package (a Java enum) belongs to the entities of that namespace. A file that matches none is dropped
 * like on every other target; an entity left without a file is an error (see `emitClosure`), never a silently smaller set.
 */
function emittedAttribution(places: Place[], emittedOf: (place: Place) => EmittedName, directoryOfFile: (path: string) => string | null): Plan["attribute"] {
  const byFile = new Map(places.map((place) => [emittedOf(place).file, place]));
  const byDirectory = new Map<string, Place[]>();
  for (const place of places) {
    const { directory } = emittedOf(place);
    byDirectory.set(directory, [...(byDirectory.get(directory) ?? []), place]);
  }
  return (file) => {
    const own = byFile.get(file.path);
    if (own) return { entityId: own.entityId };
    const directory = directoryOfFile(file.path);
    const group = directory === null ? undefined : byDirectory.get(directory);
    return group ? attributeToGroup(group) : null;
  };
}
