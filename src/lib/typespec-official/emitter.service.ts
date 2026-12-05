import { execFile } from "node:child_process";
import { requireTargetSpec } from "@/lib/schema-targets/spec-versions";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { stringify as stringifyYaml } from "yaml";
import { compileEntity } from "@/lib/compiler/compiler.service";
import type {
  PrismaEntityInput,
  PrismaFieldInput,
} from "@/lib/compiler/compiler.service";
import { generateTypeSpec, generateTypeSpecWithDiagnostics } from "@/lib/compiler/typespec-generator";
import { protobufFieldName, quoteIdentifier, sanitizeIdentifier } from "@/lib/compiler/typespec-identifiers";
import type { ValidationError } from "@/lib/compiler/types";
import type { ValidationStatus } from "@/lib/emission/emission.types";
import type { SuperSchemaModel } from "@/types/super-schema-model";
import { getSchemaTargetDefinition, type SchemaTargetDefinition } from "@/lib/schema-targets/catalog";
import { CLOSURE_ROOT_NAMESPACE } from "@/lib/compiler/closure-source";
import { buildDbTypeSpecTarget, isDbTypeSpecTarget } from "./db-source";
import { describeNameCollision, findNameCollisions } from "./name-collisions";
import { boundedForLog, describeEmitterFailure, errorDiagnostics, warningDiagnostics } from "./emitter-diagnostics";
import { describeAvroProjection, describeInvalidAvroSymbols, findInvalidAvroSymbols, projectTypeSpecSourceForAvro } from "./avro-source";
import { projectTypeSpecSourceForProtobuf } from "./protobuf-source";
import { withUnionFieldsAsString } from "@/lib/compiler/union-fields";
import { ok, err, type Result, type ServiceError } from "@/types/result";
import { checkTypeSpecImports, TYPESPEC_IMPORT_NOT_ALLOWED } from "@/lib/typespec/import-guard";
import { bundleFileContents } from "./bundle";
import { hasTypeSpecEmitter } from "./package-availability";
import { attributeKeysIn, skippedAttributeWarning, stripInternal, type MetadataEmissionContext } from "@/lib/metadata-attributes/emission";
import { Semaphore, SemaphoreCancelledError, SemaphoreFullError, SemaphoreWaitTimeoutError } from "@/lib/concurrency/semaphore";

const execFileAsync = promisify(execFile);

/** Same limit as the importer (MAX_IMPORTED_NAME_LENGTH), checked again here for names that were stored before it existed. */
const MAX_EMITTED_NAME_LENGTH = 128;

export interface OfficialTypeSpecTargetResult {
  output: string;
  validationStatus: ValidationStatus;
  warnings: string[];
  errors: ValidationError[];
  /**
   * Set when the target was NOT emitted because the compiler was busy (`EMITTER_BUSY`): the result is INVALID as usual, but the caller
   * must answer "try again" (503), not "the schema is invalid", and must not record it as an emission failure.
   */
  busy?: true;
}

/** How one `tsp` run is held: its timeout, the signal that cancels it, and a hook that runs when it gets its slot (its timeout starts then). */
export interface EmitterRunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  onStart?: () => void;
  /**
   * The tenant's metadata attribute dictionary (`loadMetadataEmission`): `internal` keys are stripped from the outputs, `abc-primitive`
   * keys of primitive arrays go on `items`, Avro gets the values as properties. Undefined (no dictionary): today's output, byte for byte.
   */
  metadata?: MetadataEmissionContext;
}

/** The `busy` flag of a failed run: set only for a run refused because the compiler is busy. */
const busyFlag = (error: ServiceError): { busy?: true } => (error.code === "EMITTER_BUSY" ? { busy: true } : {});

export async function emitOfficialTypeSpecTargetForEntity(
  entityId: string,
  targetKey: string,
  /** Who asks and in which mode: needed for an entity that extends another (its columns come from the bases, read as `reader` may). */
  inherit?: { tenantId: string; mode: import("@/lib/references/closure").ResolveMode; reader: import("@/lib/references/closure").ClosureReader }
): Promise<OfficialTypeSpecTargetResult> {
  // Lazy import so the module can be used (FromData path) without a DATABASE_URL.
  const { prisma } = await import("@/lib/db");
  const entity = await prisma.entity.findUnique({
    where: { id: entityId },
    include: { domain: true },
  });

  if (!entity) {
    return {
      output: "",
      validationStatus: "INVALID",
      warnings: [],
      errors: [{ message: `Entity not found: ${entityId}` }],
    };
  }

  const fields = await prisma.field.findMany({
    where: { entityId },
    orderBy: { sortOrder: "asc" },
  });

  const prismaEntity: PrismaEntityInput = {
    id: entity.id,
    name: entity.name,
    description: entity.description,
    status: entity.status,
    version: entity.version,
    domainId: entity.domainId,
    metadata: entity.metadata,
    domain: entity.domain
      ? {
          id: entity.domain.id,
          name: entity.domain.name,
          slug: entity.domain.name.toLowerCase().replace(/\s+/g, "-"),
        }
      : null,
  };

  const prismaFields: PrismaFieldInput[] = fields.map((field) => ({
    id: field.id,
    name: field.name,
    type: field.type,
    precision: field.precision,
    scale: field.scale,
    nullable: field.nullable,
    isKey: field.isKey,
    fieldNumber: field.fieldNumber,
    description: field.description,
    classification: field.classification,
    aliases: field.aliases,
    decorators: field.decorators,
    sortOrder: field.sortOrder,
  }));

  const { loadMetadataEmission } = await import("@/services/metadata-emission.service");
  const metadata = await loadMetadataEmission(entity.tenantId);
  const run: EmitterRunOptions = metadata ? { metadata } : {};
  const closure = await import("@/lib/references/closure");
  if (closure.baseNameOf(entity.metadata) !== undefined) {
    if (!inherit) return invalidResult(`${entity.name} extends another entity: generating it needs the caller's tenant, mode and roles.`);
    const inherited = await closure.loadInheritedFields(prisma, inherit.tenantId, entity.id, entity.metadata, inherit.mode, { reader: inherit.reader });
    if (!inherited.success) {
      const { closureFailure } = await import("@/lib/emission/closure-generation");
      return invalidResult(closureFailure(inherited.error).message);
    }
    return emitOfficialTypeSpecTargetFromData(prismaEntity, closure.withInheritedFields(prismaFields, inherited.data.fields), targetKey, run);
  }
  return emitOfficialTypeSpecTargetFromData(prismaEntity, prismaFields, targetKey, run);
}

/** The catalog target for a key that the Schemas tab can emit, else the message that says why not. */
export function resolveEmittableTarget(targetKey: string): { target: SchemaTargetDefinition } | { error: string } {
  const target = getSchemaTargetDefinition(targetKey);
  if (!target || target.runtime !== "typespec-cli") {
    return { error: `Unsupported TypeSpec target "${targetKey}"` };
  }
  if (!target.enabledInSchemaTab) {
    return { error: target.unavailableReason ?? `Target "${target.displayName}" is not available in the Schemas tab.` };
  }
  return { target };
}

export async function emitOfficialTypeSpecTargetFromData(
  entity: PrismaEntityInput,
  fields: PrismaFieldInput[],
  targetKey: string,
  run: EmitterRunOptions = {}
): Promise<OfficialTypeSpecTargetResult> {
  const resolved = resolveEmittableTarget(targetKey);
  if ("error" in resolved) return invalidResult(resolved.error);
  const target = resolved.target;

  // The schema targets (not the DB ones, where a reference stays a plain column) go through the same closure pipeline as an
  // entity with references: a stand-alone entity is a closure of one, which `emitClosure` generates from the unchanged
  // stand-alone source. Loaded lazily: closure-emit imports this module for the runner and the source builders.
  if (target.closureEmission) {
    const { emitClosure, standaloneClosure, bundleEmittedFiles } = await import("./closure-emit");
    const emitted = await emitClosure(standaloneClosure(entity, fields), target.key, run);
    if (!emitted.success) return resultFromEmissionError(emitted.error);
    const { files, warnings } = emitted.data;
    return { output: bundleEmittedFiles(files), validationStatus: warnings.length > 0 ? "WARNING" : "VALID", warnings, errors: [] };
  }

  const compiled = compileEntity(entity, fields);
  const model = run.metadata ? stripInternal(compiled, run.metadata.definitions) : compiled;
  // A name that already exists in the database may be too long for the emitters (they write a file per declaration and crash with
  // ENAMETOOLONG): say so instead.
  const overlong = findOverlongName(model);
  if (overlong !== undefined) return invalidResult(overlongNameMessage(overlong));
  // Names that this target rewrites into the same identifier would give an invalid schema: refuse, naming them.
  const collisions = findNameCollisions(model, target.key);
  if (collisions.length > 0) {
    return { output: "", validationStatus: "INVALID", warnings: [], errors: collisions.map((c) => ({ message: describeNameCollision(c, target.key) })) };
  }
  const built = buildSourceForTarget(model, target.key);
  built.warnings.push(...danglingReferenceWarnings(model, target.key));
  if (run.metadata) {
    // The DB targets have no place for metadata attributes.
    const skipped = attributeKeysIn([model], run.metadata.definitions);
    if (skipped.length > 0) built.warnings.push(skippedAttributeWarning(target.key, skipped));
  }
  if (built.errors.length > 0) {
    return { output: "", validationStatus: "INVALID", warnings: built.warnings, errors: built.errors.map((message) => ({ message })) };
  }
  const options = buildEmitterOptions(target.key, "entity");
  const result = await runTypeSpecEmitter(target.packageName ?? "", built.source, options, isDbTypeSpecTarget(target.key), run);
  if (built.warnings.length === 0) return result;
  return {
    ...result,
    warnings: [...built.warnings, ...result.warnings],
    validationStatus: result.validationStatus === "VALID" ? "WARNING" : result.validationStatus,
  };
}

/** The first entity or field name that is too long for the emitters (see {@link MAX_EMITTED_NAME_LENGTH}). */
export function findOverlongName(model: SuperSchemaModel): string | undefined {
  return [model.entity.name, ...model.fields.map((f) => f.name)].find((name) => name.length > MAX_EMITTED_NAME_LENGTH);
}

export function overlongNameMessage(name: string): string {
  return `The name "${name.slice(0, 40)}..." is ${name.length} characters long; names longer than ${MAX_EMITTED_NAME_LENGTH} characters cannot be generated. Rename it.`;
}

/**
 * A failed closure emission as a target result. `EMISSION_INVALID` carries its messages (and the warnings found so far) in
 * `details`; any other error is one message.
 */
/** A failed closure emission as a target result: INVALID, with the emitter's own messages (`details.errors`) and warnings. */
export function resultFromEmissionError(error: ServiceError): OfficialTypeSpecTargetResult {
  const details = (error.details ?? {}) as { errors?: unknown; warnings?: unknown };
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
  const messages = strings(details.errors);
  return {
    output: "",
    validationStatus: "INVALID",
    warnings: strings(details.warnings),
    errors: (messages.length > 0 ? messages : [error.message]).map((message) => ({ message })),
    ...busyFlag(error),
  };
}

/**
 * The emitter options for a target. `scope: "closure"` is the multi-entity run: the closure source puts every entity under the
 * reserved root namespace, so the sibling emitters that derive a package / namespace from it are told to drop that root
 * (`strip-namespace-root`), and Avro names every file by its namespace-qualified name (`qualified-file-names`) so a file name
 * never depends on what else was emitted. `scope: "entity"` keeps the stand-alone options.
 */
export function buildEmitterOptions(targetKey: string, scope: "entity" | "closure"): Record<string, unknown> {
  switch (targetKey) {
    case "openapi3":
      return {
        "file-type": "yaml",
        // The version the Schemas tab names (spec-versions.ts): the latest OpenAPI line.
        "openapi-versions": [requireTargetSpec("openapi3").version],
      };
    case "json-schema":
      // No `bundleId`: one `<Model>.json` per model, with native `$ref`s to the sibling files.
      return {
        emitAllModels: true,
        "file-type": "json",
      };
    case "protobuf":
      return {};
    case "avro":
      return scope === "closure" ? { "strip-namespace-root": CLOSURE_ROOT_NAMESPACE, "qualified-file-names": true } : {};
    case "java-pojo":
      return scope === "closure" ? { "strip-namespace-root": CLOSURE_ROOT_NAMESPACE } : {};
    case "spanner":
    case "postgresql":
    case "bigquery":
      return { "naming-convention": "snake_case" };
    default:
      return {};
  }
}

/** The `main.tsp` for a target, plus what the projection for that target had to change (warnings) or could not (errors). */
export interface TargetSource {
  source: string;
  warnings: string[];
  errors: string[];
}

/** Targets whose output has no way to say "a reference defined elsewhere": they carry the unresolved `$ref` as an untyped value. */
const UNTYPED_REFERENCE_TARGETS = new Set(["avro", "java-pojo", "protobuf"]);

/** One warning per field that holds an unresolved external `$ref`, for the targets that degrade it (the others keep or note it themselves). */
export function danglingReferenceWarnings(model: SuperSchemaModel, targetKey: string): string[] {
  if (!UNTYPED_REFERENCE_TARGETS.has(targetKey)) return [];
  return model.fields
    .filter((field) => field.danglingRef !== undefined)
    .map(
      (field) =>
        `Field "${field.name}": ${field.danglingRef?.element ? "items reference" : "references"} \`${field.danglingRef?.ref}\`, which is not defined here; this target has no way to keep it, so the field is emitted untyped.`
    );
}

const plainSource = (source: string): TargetSource => ({ source, warnings: [], errors: [] });

export function buildSourceForTarget(model: SuperSchemaModel, targetKey: string): TargetSource {
  if (isDbTypeSpecTarget(targetKey)) {
    return buildDbTypeSpecTarget(model, targetKey);
  }

  // Emission source = the generator's text WITHOUT the governance overlay (Story 16.6): field classification
  // (`@Enterprise.dataClassification` / `x-classification`), entity tags (`x-tags`) and their imports. It is
  // an explicit projection, not a strip — the canonical source (Source tab, publish gate, frozen versions)
  // carries the overlay and compiles as is. Omitted here because no typespec-cli emitter reads it
  // (@typespec/avro reads only its avro* decorators by name), and importing @superschema/typespec-enterprise
  // would leak its enums (DataClassification, AvroLogicalType, …) into the java-pojo and json-schema output.
  // Opt a target in here if an emitter ever starts consuming the overlay.
  // A .proto message field cannot be a union: it is written as string (and the warning says so) rather than failing the entity.
  const unions = targetKey === "protobuf" ? withUnionFieldsAsString(model) : undefined;
  const sourceModel = unions?.model ?? model;
  const baseSource = generateTypeSpec(sourceModel, { governance: false }).trim();

  switch (targetKey) {
    case "json-schema":
      return plainSource(['import "@typespec/json-schema";', "", baseSource, ""].join("\n"));
    case "openapi3": {
      // OpenAPI 3 is the one target that carries the entity's API operations (as `paths`): regenerate with them, keeping what the
      // generator could not write as asked (a skipped operation, a type that is not in the document) as warnings.
      if (!model.apiOperations || model.apiOperations.length === 0) return plainSource(buildOpenApi3Source(baseSource, model));
      const withOperations = generateTypeSpecWithDiagnostics(model, { governance: false, httpOperations: true });
      const warnings = withOperations.diagnostics.filter((d) => d.code === "API_OPERATION").map((d) => d.message);
      return { source: buildOpenApi3Source(withOperations.source.trim(), model), warnings, errors: [] };
    }
    case "protobuf":
      return { source: buildProtobufSource(baseSource, sourceModel), warnings: unions?.warnings ?? [], errors: [] };
    case "avro": {
      // An Avro enum symbol must be [A-Za-z_][A-Za-z0-9_]*; the canonical source keeps wire values (see avro-source.ts).
      const projection = projectTypeSpecSourceForAvro(baseSource);
      return { source: projection.source, ...describeAvroProjection(projection) };
    }
    default:
      return plainSource(baseSource);
  }
}

function buildOpenApi3Source(baseSource: string, model: SuperSchemaModel): string {
  const withNamespace = ensureNamespace(
    baseSource,
    deriveNamespace(model),
    `@service(#{ title: "${escapeTypeSpecString(model.entity.name)}" })`
  );

  const { imports, rest } = splitLeadingImports(withNamespace);
  // @typespec/rest is deliberately NOT imported: its validator allows one @key per model (`rest/duplicate-key`), so a composite key
  // made the whole entity ungeneratable, and nothing in the generated source uses a rest decorator.
  return [
    'import "@typespec/http";',
    'import "@typespec/openapi3";',
    ...imports,
    "using TypeSpec.Http;",
    "",
    rest,
    "",
  ].join("\n");
}

/**
 * The canonical source uses TypeSpec stdlib scalars (decimal, utcDateTime,
 * plainDate, duration, …), `Record<…>` and value-less enums that the official
 * protobuf emitter rejects. `projectTypeSpecSourceForProtobuf` substitutes the
 * proto representations (google.protobuf.Timestamp, decimal text, map<>, …)
 * for this target only — every other target still compiles the canonical text.
 */
function buildProtobufSource(baseSource: string, model: SuperSchemaModel): string {
  const protobufSource = projectTypeSpecSourceForProtobuf(baseSource);
  const withNamespace = ensureNamespace(protobufSource, deriveNamespace(model), "@package");
  const withFieldNumbers = injectProtobufFieldDecorators(withNamespace, model);

  const { imports, rest } = splitLeadingImports(withFieldNumbers);
  return [
    'import "@typespec/protobuf";',
    ...imports,
    "using TypeSpec.Protobuf;",
    "",
    rest,
    "",
  ].join("\n");
}

const LEADING_IMPORTS = /^(?:\s*import\s+"[^"\n]+";[ \t]*\n)+/;

/** The `import "...";` lines a source opens with (they must stay ahead of any `using` / namespace the wrapper adds), and the rest. */
export function splitLeadingImports(source: string): { imports: string[]; rest: string } {
  const head = LEADING_IMPORTS.exec(source)?.[0] ?? "";
  return { imports: head.split("\n").map((line) => line.trim()).filter(Boolean), rest: source.slice(head.length) };
}

function ensureNamespace(
  source: string,
  namespaceName: string,
  decoratorLine?: string
): string {
  if (/^\s*namespace\s+/m.test(source)) {
    if (!decoratorLine) return source;
    return source.replace(
      /^(\s*namespace\s+[^\n]+;)/m,
      `${decoratorLine}\n$1`
    );
  }

  // `import`s must come before every other statement (`import-first`): the namespace goes in after the source's own imports.
  const imports = LEADING_IMPORTS.exec(source)?.[0] ?? "";
  const rest = source.slice(imports.length);
  const prefixLines = [];
  if (decoratorLine) {
    prefixLines.push(decoratorLine);
  }
  prefixLines.push(`namespace ${namespaceName};`, "");
  return `${imports}${prefixLines.join("\n")}${rest}`;
}

function injectProtobufFieldDecorators(
  source: string,
  model: SuperSchemaModel
): string {
  return injectProtobufFieldNumbers(source, sanitizeIdentifier(model.entity.name), model.fields);
}

/**
 * Inject `@field(n)` before every listed property of `model <modelName>` — n is the
 * field's stored number, else its 1-based position. The model is matched by exact name
 * (`Order` never matches `OrderKey`); property lines keep their indentation.
 */
export function injectProtobufFieldNumbers(
  source: string,
  modelName: string,
  fields: ReadonlyArray<{ name: string; fieldNumber?: number | null }>
): string {
  const header = new RegExp(`\\bmodel\\s+${escapeRegExp(modelName)}(?![A-Za-z0-9_])`).exec(source);
  if (!header) return source;
  const openBrace = source.indexOf("{", header.index);
  if (openBrace === -1) return source;

  let depth = 0;
  let closeBrace = -1;
  for (let i = openBrace; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        closeBrace = i;
        break;
      }
    }
  }
  if (closeBrace === -1) return source;

  const before = source.slice(0, openBrace + 1);
  let body = source.slice(openBrace + 1, closeBrace);
  const after = source.slice(closeBrace);

  fields.forEach((field, index) => {
    // The property is written as the protobuf projection leaves it: the bare name (the generator keeps every
    // reserved-for-future word bare), the backticked wire name (a hard keyword such as `op` / `model`, which the
    // projection keeps) or the `_`-replaced name of a non-identifier. The decorator goes in front of whichever it is.
    const fieldNumber = field.fieldNumber ?? index + 1;
    const matcher = new RegExp(
      `^([ \\t]*)(${escapeRegExp(protobufFieldName(field.name))}|${escapeRegExp(quoteIdentifier(field.name))})(\\??:)`,
      "m"
    );
    if (matcher.test(body)) {
      body = body.replace(matcher, (_whole, indent: string, name: string, tail: string) => `${indent}@field(${fieldNumber})\n${indent}${name}${tail}`);
    }
  });

  return `${before}${body}${after}`;
}

/**
 * Put `@reserve(...)` on `model <modelName>` for the numbers and names an earlier version used that no field holds now, so the Protobuf
 * message declares them `reserved` and nothing can reuse them. The decorator goes on the line before the model, at its indentation.
 */
export function injectProtobufReserved(source: string, modelName: string, reserved: { numbers: readonly number[]; names: readonly string[] } | undefined): string {
  if (!reserved || (reserved.numbers.length === 0 && reserved.names.length === 0)) return source;
  const header = new RegExp(`^([ \\t]*)model\\s+${escapeRegExp(modelName)}(?![A-Za-z0-9_])`, "m").exec(source);
  if (!header) return source;
  const args = [...reserved.numbers.map(String), ...reserved.names.map((n) => `"${n.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)].join(", ");
  return `${source.slice(0, header.index)}${header[1]}@reserve(${args})\n${source.slice(header.index)}`;
}

export interface EmittedFile {
  relativePath: string;
  content: string;
}

/** A hung `tsp` is killed after this long (`EMITTER_TIMEOUT`). */
export const DEFAULT_EMITTER_TIMEOUT_MS = 120_000;

/**
 * An allowlisted NAME is not enough for the `tsp` CLI: it resolves a library by walking up from the workspace
 * (under `os.tmpdir()`), so a name that is not installed in `<cwd>/node_modules` could still be found in
 * `<tmpdir>/node_modules/...` or any other `node_modules` above the workspace, and that package's JavaScript
 * would run. The workspace's own `node_modules` is a symlink to `<cwd>/node_modules` and is searched first, so
 * requiring every imported library to be installed there pins resolution to the project's installed packages.
 * Returns the first imported library that is not installed, if any.
 */
async function findUninstalledLibrary(specifiers: readonly string[]): Promise<string | null> {
  for (const specifier of new Set(specifiers)) {
    const installed = await fs.stat(path.join(process.cwd(), "node_modules", specifier)).then((s) => s.isDirectory(), () => false);
    if (!installed) return specifier;
  }
  return null;
}

/** The env var that sets how many `tsp` runs may run at once in this process (a positive whole number; anything else is the default). */
export const TSP_MAX_CONCURRENT_RUNS_ENV = "TSP_MAX_CONCURRENT_RUNS";

/** How many runs may wait for a slot at once. A run beyond that is refused at once (`EMITTER_BUSY`), so a flood cannot queue without bound. */
export const TSP_MAX_WAITING_RUNS = 200;

/**
 * The longest a run waits for a slot. Past it the run is refused (`EMITTER_BUSY`, answered 503 by the REST routes): a request must not stay
 * open behind a queue that does not move. Normal load clears well inside it; the clock of the run itself starts only when its process starts.
 */
export const TSP_MAX_WAIT_MS = 60_000;

/**
 * How many `tsp` runs may run at once in this process: `TSP_MAX_CONCURRENT_RUNS` when it is a positive whole number, else half the cores (at
 * least one). A run is a Node process of roughly 100 MB that is CPU bound, so more of them at once only make every run slower.
 */
export function tspMaxConcurrentRuns(
  env: Readonly<Record<string, string | undefined>> = process.env,
  parallelism: number = os.availableParallelism(),
): number {
  const configured = (env[TSP_MAX_CONCURRENT_RUNS_ENV] ?? "").trim();
  if (/^[1-9][0-9]*$/.test(configured)) return Number(configured);
  return Math.max(1, Math.floor(parallelism / 2));
}

/** The slots of every `tsp` run of this process (src/lib/concurrency/semaphore.ts). Built once, when this module loads, with the limit then set. */
const tspRuns = new Semaphore(tspMaxConcurrentRuns(), { maxWaiting: TSP_MAX_WAITING_RUNS });

/**
 * Run one TypeSpec emitter in a throw-away workspace; every file it wrote, sorted by path. Never throws: a
 * workspace that cannot be created, a failed compile and a `tsp` that outlives `timeoutMs` (SIGKILL) are errors.
 *
 * `tsp` LOADS (and, for `.js` / `.mjs`, executes) whatever the source imports, so the source is checked first with
 * the TypeSpec parser (`checkTypeSpecImports`): any import that is not an allowed library is
 * `TYPESPEC_IMPORT_NOT_ALLOWED` and no workspace is created; so is an allowed name that is not installed in
 * `<cwd>/node_modules` (`findUninstalledLibrary`). This is the single choke point for every `tsp` run
 * (Schemas-tab targets and the events renderer alike).
 */
export async function runTypeSpecEmitterFiles(
  packageName: string,
  source: string,
  emitterOptions: Record<string, unknown>,
  runOptions: EmitterRunOptions = {}
): Promise<Result<EmittedFile[]>> {
  const run = await runTypeSpecEmitterWithWarnings(packageName, source, emitterOptions, runOptions);
  return run.success ? ok(run.data.files) : err(run.error);
}

/** What a successful emitter run produced: its files and the warning diagnostics the compile printed (`<code>: <message>`). */
export interface EmitterRun {
  files: EmittedFile[];
  warnings: string[];
}

/** {@link runTypeSpecEmitterFiles}, plus the compile's warning diagnostics (which the CLI prints on success and which would be lost otherwise). */
export async function runTypeSpecEmitterWithWarnings(
  packageName: string,
  source: string,
  emitterOptions: Record<string, unknown>,
  runOptions: EmitterRunOptions = {}
): Promise<Result<EmitterRun>> {
  const imports = checkTypeSpecImports(source);
  if (!imports.success) return imports;
  if (runOptions.signal?.aborted) return cancelledRun(packageName);
  if (!hasTypeSpecEmitter(packageName)) {
    return err({ code: "EMITTER_UNAVAILABLE", message: `TypeSpec emitter "${packageName}" is unavailable. Install and build it to generate this target.` });
  }
  const uninstalled = await findUninstalledLibrary(imports.data.imports.map((i) => i.specifier));
  if (uninstalled !== null) {
    return err({
      code: TYPESPEC_IMPORT_NOT_ALLOWED,
      message: `import "${uninstalled}" is not allowed: it is not an installed TypeSpec library`,
      details: { specifier: uninstalled },
    });
  }
  // A run takes its slot before its workspace is made: a run that waits holds no temp directory, and its timeout (inside the run) starts when
  // its process starts (`onStart`), not while it waits. A run refused by a full waiting line is answered at once and starts no process. A run
  // whose caller goes away leaves the line at once; a run that waits longer than TSP_MAX_WAIT_MS is refused as busy.
  try {
    return await tspRuns.run(() => runTypeSpecInWorkspace(packageName, source, emitterOptions, runOptions), {
      signal: runOptions.signal,
      maxWaitMs: TSP_MAX_WAIT_MS,
    });
  } catch (error) {
    if (error instanceof SemaphoreFullError) {
      return err({ code: "EMITTER_BUSY", message: `The TypeSpec compiler is busy: ${error.waiting} runs are already waiting. Try again in a moment.` });
    }
    if (error instanceof SemaphoreWaitTimeoutError) {
      return err({ code: "EMITTER_BUSY", message: "The TypeSpec compiler is busy: no slot freed up in time. Try again in a moment." });
    }
    if (error instanceof SemaphoreCancelledError) return cancelledRun(packageName);
    throw error;
  }
}

/** A run whose caller went away (its signal is aborted): an error that starts no process, or stops the one that is running. */
function cancelledRun(packageName: string): Result<EmitterRun> {
  return err({ code: "EMITTER_CANCELLED", message: `Emitter "${packageName}" was cancelled by its caller.` });
}

/** One `tsp` run in its own workspace, which is removed afterwards. The caller holds a slot of `tspRuns` for the whole of it. */
async function runTypeSpecInWorkspace(
  packageName: string,
  source: string,
  emitterOptions: Record<string, unknown>,
  runOptions: EmitterRunOptions
): Promise<Result<EmitterRun>> {
  // The slot is held now: this is the moment the run starts (its timeout is armed by `onStart`), and a run cancelled while it waited starts nothing.
  if (runOptions.signal?.aborted) return cancelledRun(packageName);
  runOptions.onStart?.();
  let workspace: string;
  try {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "superschema-tsp-"));
  } catch (error) {
    return err({ code: "EMITTER_FAILED", message: `Could not create a TypeSpec workspace: ${error instanceof Error ? error.message : String(error)}` });
  }
  const outputDir = path.join(workspace, "out");
  const timeoutMs = runOptions.timeoutMs ?? DEFAULT_EMITTER_TIMEOUT_MS;

  try {
    await fs.symlink(
      path.join(process.cwd(), "node_modules"),
      path.join(workspace, "node_modules"),
      "dir"
    );

    const mainFile = path.join(workspace, "main.tsp");
    const configFile = path.join(workspace, "tspconfig.yaml");
    await fs.writeFile(mainFile, source, "utf8");
    await fs.writeFile(
      configFile,
      stringifyYaml({
        emit: [packageName],
        options: {
          [packageName]: {
            "emitter-output-dir": "{project-root}/out",
            ...emitterOptions,
          },
        },
      }),
      "utf8"
    );

    // `signal` stops the process when the caller goes away (the child is killed with SIGKILL, like a timeout).
    const { stdout, stderr } = await execFileAsync(getTspBinaryPath(), ["compile", mainFile, "--config", configFile, "--pretty", "false"], {
      cwd: workspace,
      maxBuffer: 10 * 1024 * 1024,
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      signal: runOptions.signal,
    });

    const files = await collectTextFiles(outputDir);
    if (files.length === 0) {
      return err({ code: "EMITTER_NO_OUTPUT", message: `Emitter "${packageName}" completed but did not write any files.` });
    }
    return ok({ files, warnings: warningDiagnostics(`${stdout}\n${stderr}`) });
  } catch (error) {
    if (runOptions.signal?.aborted) return cancelledRun(packageName);
    if (typeof error === "object" && error !== null && (error as { killed?: boolean }).killed === true) {
      return err({ code: "EMITTER_TIMEOUT", message: `Emitter "${packageName}" did not finish within ${timeoutMs} ms and was killed.` });
    }
    const message = error instanceof Error ? error.message : "TypeSpec emitter failed";
    const details = typeof error === "object" && error !== null && "stdout" in error
      ? [String((error as { stdout?: string }).stdout ?? ""), String((error as { stderr?: string }).stderr ?? "")]
          .filter(Boolean)
          .join("\n")
          .trim()
      : "";

    return err({ code: "EMITTER_FAILED", message: details || message });
  } finally {
    await fs.rm(workspace, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * One emitter run as a Schemas-tab target result. `surfaceWarnings`: the compile's warning diagnostics become the result's
 * warnings (status WARNING) — the DB DDL targets need it: their emitters report a column they had to skip as a warning
 * (`unsupported-type`) and still write a table without it, which must not pass as a plain VALID.
 */
async function runTypeSpecEmitter(
  packageName: string,
  source: string,
  emitterOptions: Record<string, unknown>,
  surfaceWarnings = false,
  runOptions: EmitterRunOptions = {}
): Promise<OfficialTypeSpecTargetResult> {
  const run = await runTypeSpecEmitterWithWarnings(packageName, source, emitterOptions, runOptions);
  if (!run.success) return { ...invalidResult(emitterFailureMessage(packageName, run.error)), ...busyFlag(run.error) };
  const result = targetResultFromFiles(packageName, run.data.files);
  if (!surfaceWarnings || run.data.warnings.length === 0 || result.validationStatus === "INVALID") return result;
  return {
    ...result,
    warnings: [...result.warnings, ...run.data.warnings],
    validationStatus: result.validationStatus === "VALID" ? "WARNING" : result.validationStatus,
  };
}

/**
 * The message a user sees for a failed emitter run. Every code but EMITTER_FAILED is a message written here. EMITTER_FAILED carries
 * the compiler's raw output (banner, temp paths, progress lines, an emitter crash's stack): its error diagnostics are the message; a
 * failure without any is the generic text, the raw output goes to the server log only.
 */
export function emitterFailureMessage(packageName: string, error: ServiceError): string {
  if (error.code !== "EMITTER_FAILED") return error.message;
  if (errorDiagnostics(error.message).length === 0) {
    console.error(`[typespec-emitter] ${packageName} failed without an error diagnostic:`, boundedForLog(error.message));
  }
  return describeEmitterFailure(error.message);
}

/** What an emitter run wrote, as a target result: VALID only when the output is usable (see {@link unusableOutputReason}). */
export function targetResultFromFiles(packageName: string, files: EmittedFile[]): OfficialTypeSpecTargetResult {
  const output = bundleGeneratedFiles(files);
  const unusable = unusableOutputReason(packageName, output);
  if (unusable) return invalidResult(unusable);
  if (packageName === "@typespec/avro") {
    // Safety net behind the Avro projection: a symbol it could not fix (a numeric-valued member) must fail here, naming
    // the enum, not later as dozens of opaque AsyncAPI parser errors.
    const problems = describeInvalidAvroSymbols(files.flatMap((file) => findInvalidAvroSymbols(parseJsonOrNull(file.content))));
    if (problems.length > 0) {
      return { output: "", validationStatus: "INVALID", warnings: [], errors: problems.map((message) => ({ message })) };
    }
  }
  return { output, validationStatus: "VALID", warnings: [], errors: [] };
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * An emitter can finish "successfully" and still write nothing useful. The protobuf emitter silently drops a message
 * whose fields lack `@field(n)` and then writes only `syntax = "proto3";` — that is not a valid result, so say so.
 */
export function unusableOutputReason(packageName: string, output: string): string | null {
  if (packageName === "@typespec/protobuf" && !/^\s*message\s+\S+\s*\{/m.test(output)) {
    return "The protobuf emitter wrote no message: none of the model's fields received a @field(n) number, so it dropped the whole message.";
  }
  return null;
}

async function collectTextFiles(rootDir: string): Promise<EmittedFile[]> {
  const files: EmittedFile[] = [];

  // An emitter that has nothing to write never creates its output directory: that is "no files" (EMITTER_NO_OUTPUT),
  // not a scandir failure that would leak the temp workspace path.
  if (!(await fs.stat(rootDir).then((s) => s.isDirectory(), () => false))) return files;

  async function walk(currentDir: string) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      const content = await fs.readFile(fullPath, "utf8");
      files.push({
        relativePath: path.relative(rootDir, fullPath),
        content,
      });
    }
  }

  await walk(rootDir);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return files;
}

export function bundleGeneratedFiles(files: EmittedFile[]): string {
  return bundleFileContents(files.map((file) => ({ path: file.relativePath, content: file.content })));
}

function getTspBinaryPath(): string {
  return process.platform === "win32"
    ? path.join(process.cwd(), "node_modules", ".bin", "tsp.cmd")
    : path.join(process.cwd(), "node_modules", ".bin", "tsp");
}

function invalidResult(message: string): OfficialTypeSpecTargetResult {
  return {
    output: "",
    validationStatus: "INVALID",
    warnings: [],
    errors: [{ message }],
  };
}

function deriveNamespace(model: SuperSchemaModel): string {
  return sanitizeNamespace(model.namespace || model.entity.domain || model.entity.name);
}

/** A namespace segment: invalid characters become `_`; a keyword is backticked by {@link sanitizeNamespace}, not renamed. */
function sanitizeNamespaceSegment(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9_]/g, "_");
  return /^[0-9]/.test(safe) ? `_${safe}` : safe;
}

/**
 * TypeSpec keywords (incl. reserved-for-future ones) from the
 * @typespec/compiler 1.10 scanner. A bare keyword used as an identifier fails
 * the real compile with `reserved-identifier`; it must be backtick-escaped.
 * Reachable in practice: a tenant-level entity has no domain, so
 * `compileEntity()` reports its domain as "unknown" — a keyword.
 */
const TYPESPEC_KEYWORDS = new Set([
  "import", "model", "scalar", "namespace", "interface", "union", "if", "else",
  "projection", "using", "op", "extends", "is", "enum", "alias", "dec", "fn",
  "valueof", "typeof", "const", "init", "true", "false", "return", "void",
  "never", "unknown", "extern", "internal", "statemachine", "macro", "package",
  "metadata", "env", "arg", "declare", "array", "struct", "record", "module",
  "mod", "sym", "context", "prop", "property", "scenario", "pub", "sub",
  "typeref", "trait", "this", "self", "super", "keyof", "with", "implements",
  "impl", "satisfies", "flag", "auto", "partial", "private", "public",
  "protected", "sealed", "local", "async",
]);

function sanitizeNamespace(value: string): string {
  return value
    .split(".")
    .map((segment) => sanitizeNamespaceSegment(segment))
    .map((segment) => (TYPESPEC_KEYWORDS.has(segment) ? `\`${segment}\`` : segment))
    .join(".");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function escapeTypeSpecString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
