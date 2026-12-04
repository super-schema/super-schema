/**
 * Git rendering of a frozen artifact on the positional layout. The frozen bundle keeps its raw closure files (registry and API
 * delivery resolve references between them); only the Git file set is reshaped here:
 *
 * - the root's payload becomes `<schema>.<format extension>`, self-contained (JSON Schema bundled, Protobuf imports rewritten),
 * - every referenced entity found in the closure gets its own contract at `<tenant>/<domain>/<product>/<ref>/<ver>/`,
 * - logical sources go to `.superschema/` (TypeSpec), code to `generated/<language>/`; an entity version also records its
 *   `<format>.manifest.json` there (several formats share one version directory). An event version has no manifest: its
 *   `generated/asyncapi/<event>.event.yaml` names every input file and payload entity,
 * - level files that carry configuration are written beside their level (`level-files.ts`).
 */
import { createHash } from "node:crypto";
import { targetSpec } from "@/lib/schema-targets/spec-versions";
import path from "node:path";
import type { ArtifactBundle, ArtifactFile } from "@/lib/deployments/contracts";
import { LOGICAL_DIR, eventFileName, payloadFileName, schemaConfigPath, versionDir, generatedLanguageDir, type SchemaIdentity } from "./paths";
import { levelFiles, renderLevelFile, type LevelConfigs, type LevelFileKind } from "./level-files";
import { accessFilePath, serializeProductAccess } from "@/lib/gitops/product-access";
import { bundleJsonSchema, rewriteProtoImports } from "./bundling";

export type ReferenceContext = { entityId: string; identity: SchemaIdentity; version: string; logical?: ArtifactFile[] };
/** Everything the Git layout needs besides the frozen files; loaded by the service at preview time and frozen with the bundle. */
export type LayoutContext = {
  levels?: LevelConfigs;
  /** Logical sources, relative to the version directory (`.superschema/…`). */
  logical?: ArtifactFile[];
  /** Additional physical files, relative to the version directory (e.g. `<schema>.example.yaml`). */
  files?: ArtifactFile[];
  references?: ReferenceContext[];
  /** Preview warnings found while the context was built. */
  notes?: string[];
};
export type RenderedReference = { entityId: string; versionRoot: string; payloadPath: string; paths: string[] };
export type RenderedLayout = {
  files: ArtifactFile[];
  versionRoot: string;
  /** Every level file, rendered. Only `required` ones are in `files`; the others update the repository's copy when it has one. */
  /** The product's `.config/access.yaml`, wholly owned by Super Schema; `content: null` means the file should not exist. Absent when the layout carries no level configuration: the roles are unknown, never "none". */
  accessFile?: { path: string; content: string | null };
  levelFiles: { path: string; kind: LevelFileKind; content: string; required: boolean }[];
  references: RenderedReference[];
  notes: string[];
};

const sha = (content: string) => `sha256:${createHash("sha256").update(content).digest("hex")}`;
/** Formats whose closure emission writes one file per entity, so a reference has a file of its own. */
const CLOSURE_FORMATS = new Set(["avro", "json-schema", "protobuf", "openapi3"]);

function refsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => refsIn(v, out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) { if (k === "$ref" && typeof v === "string") out.push(v); else refsIn(v, out); }
  return out;
}
/** The closure files a JSON Schema file reaches through sibling-file `$ref`s, itself first. */
function jsonReachable(files: readonly ArtifactFile[], start: ArtifactFile): ArtifactFile[] {
  const seen = new Map<string, ArtifactFile>([[start.path, start]]);
  const queue = [start];
  while (queue.length) {
    const file = queue.shift()!;
    let parsed: unknown;
    try { parsed = JSON.parse(file.content); } catch { continue; }
    for (const ref of refsIn(parsed)) {
      const target = ref.split("#")[0];
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const joined = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), target));
      const hit = files.find((f) => f.path === target || f.path === joined) ?? files.find((f) => path.posix.basename(f.path) === path.posix.basename(target));
      if (hit && !seen.has(hit.path)) { seen.set(hit.path, hit); queue.push(hit); }
    }
  }
  return [...seen.values()];
}

function payloadOf(format: string, files: readonly ArtifactFile[], file: ArtifactFile, protoImports: Record<string, string>): string {
  if (format === "json-schema") return bundleJsonSchema(jsonReachable(files, file), file.path);
  if (format === "protobuf") return rewriteProtoImports(file.content, protoImports);
  return file.content;
}

export function renderSchemaLayout(bundle: ArtifactBundle, version: string, gitRoot?: string): RenderedLayout {
  const e = bundle.entity;
  const identity: SchemaIdentity = { tenant: e.tenant, domain: e.domain, product: e.product, schema: e.schema };
  const versionRoot = versionDir(gitRoot, identity, version);
  const layout = bundle.layout ?? {};
  const format = bundle.format;
  const isEvent = bundle.subjectKind === "event";
  const notes: string[] = [...(layout.notes ?? [])];
  const out: ArtifactFile[] = [];
  const own: ArtifactFile[] = [];
  let payloadFile: string;

  // References first: Protobuf imports of the root point at their positional payloads.
  const refFiles = new Map<string, ArtifactFile>();
  const references = isEvent || !CLOSURE_FORMATS.has(format) ? [] : (layout.references ?? []).filter((ref) => {
    if (ref.entityId === e.id) return false;
    const file = bundle.files.find((f) => f.entityId === ref.entityId && f.path !== bundle.primaryFile);
    if (!file) { notes.push(`Referenced ${ref.identity.schema} ${ref.version} has no ${format} file in this artifact; its contract was not added`); return false; }
    refFiles.set(ref.entityId, file);
    return true;
  });
  const protoImports: Record<string, string> = {};
  for (const ref of references) protoImports[refFiles.get(ref.entityId)!.path] = `${versionDir(gitRoot, ref.identity, ref.version)}/${payloadFileName(ref.identity.schema, format)}`;
  // Protobuf cannot inline: every other closure file the payload may import (metadata options, entities without a contract
  // identity) stays in the version directory under its emitted path, and imports point there.
  const protoSupport = format === "protobuf" && !isEvent
    ? bundle.files.filter((f) => f.path !== bundle.primaryFile && ![...refFiles.values()].includes(f))
    : [];
  for (const f of protoSupport) {
    protoImports[f.path] = `${versionRoot}/${f.path}`;
    if (f.entityId && f.entityId !== e.id) notes.push(`${f.path} has no contract of its own here; it is kept in ${versionRoot}`);
  }

  if (isEvent) {
    // The final AsyncAPI only: `asyncapi.json` is the same document and is not delivered to Git. Git previews pass the annotated
    // document with the event's input files (event-inputs.ts); without them the published document is written as it is.
    payloadFile = eventFileName(e.schema);
    if (!layout.files?.some((f) => f.path === payloadFile)) {
      const yaml = bundle.files.find((f) => f.path === bundle.primaryFile);
      if (!yaml) throw new Error("The event artifact has no AsyncAPI document");
      own.push({ path: payloadFile, content: yaml.content });
    }
  } else if (format === "java-pojo") {
    const dir = generatedLanguageDir("java");
    own.push(...bundle.files.map((f) => ({ path: `${dir}/${f.path}`, content: f.content })));
    payloadFile = `${dir}/${bundle.primaryFile}`;
  } else {
    const primary = bundle.files.find((f) => f.path === bundle.primaryFile);
    if (!primary) throw new Error("The artifact does not identify its root schema file");
    payloadFile = payloadFileName(e.schema, format);
    own.push({ path: payloadFile, content: payloadOf(format, bundle.files, primary, protoImports) });
    for (const f of protoSupport) own.push({ path: f.path, content: rewriteProtoImports(f.content, protoImports) });
  }
  for (const f of [...(layout.files ?? []), ...(layout.logical ?? [])]) own.push({ path: f.path, content: f.content });
  out.push(...own.map((f) => ({ path: `${versionRoot}/${f.path}`, content: f.content })));

  const rendered: RenderedReference[] = [];
  const manifestRefs: { path: string; version: string; hash: string }[] = [];
  for (const ref of references) {
    const refRoot = versionDir(gitRoot, ref.identity, ref.version);
    const payloadPath = `${refRoot}/${payloadFileName(ref.identity.schema, format)}`;
    const payload = payloadOf(format, bundle.files, refFiles.get(ref.entityId)!, protoImports);
    const files = [
      { path: payloadPath, content: payload },
      ...(ref.logical ?? []).map((f) => ({ path: `${refRoot}/${f.path}`, content: f.content })),
      // `kind: Entity`, so Event Schema Central does not read the referenced schema's directory as a topic (kept if the repository has one).
      { path: schemaConfigPath(gitRoot, ref.identity), content: renderLevelFile("Entity", {}) },
      // Marks a contract written on behalf of a referencing schema: that entity's own deployment may supersede it.
      { path: `${refRoot}/${LOGICAL_DIR}/${format}.reference.json`, content: JSON.stringify({ referencedBy: versionRoot, entityId: ref.entityId, format, version: ref.version }, null, 2) + "\n" },
    ];
    out.push(...files);
    rendered.push({ entityId: ref.entityId, versionRoot: refRoot, payloadPath, paths: files.map((f) => f.path) });
    manifestRefs.push({ path: refRoot, version: ref.version, hash: sha(payload) });
  }

  // An event version holds one format and its generated document already names every input and payload entity: no manifest.
  if (!isEvent) {
    const spec = targetSpec(format);
    out.push({
      path: `${versionRoot}/${LOGICAL_DIR}/${format}.manifest.json`,
      content: JSON.stringify({
        entityId: e.id, format, ...(spec ? { spec: { name: spec.name, version: spec.version } } : {}), artifactVersion: bundle.version,
        sourceEntityVersion: bundle.sourceEntityVersion,
        contentHash: bundle.contentHash, primaryFile: bundle.primaryFile, payloadFile,
        files: own.map((f) => ({ path: f.path, hash: sha(f.content) })),
        ...(manifestRefs.length ? { references: manifestRefs } : {}),
      }, null, 2) + "\n",
    });
  }

  const levels = layout.levels ? levelFiles(gitRoot, identity, layout.levels) : [];
  for (const l of levels) if (l.required) out.push({ path: l.path, content: l.content });
  // `requiredRoles` undefined means unknown (a Git-mode tenant owns the file): no access file, so nothing is written or deleted.
  const roles = layout.levels?.product.requiredRoles;
  const accessFile = roles
    ? { path: accessFilePath(gitRoot ?? "", identity), content: serializeProductAccess(roles) }
    : undefined;
  if (accessFile?.content != null) out.push({ path: accessFile.path, content: accessFile.content });
  // A reference may live in the root's own schema directory only if it IS the root; dedupe by path, root's level file wins.
  // Last write wins (level files are pushed last), so the root's level file replaces a colliding entry.
  const unique = [...new Map(out.map((f) => [f.path, f])).values()];
  return {
    files: unique.toSorted((a, b) => a.path.localeCompare(b.path)),
    versionRoot,
    accessFile,
    levelFiles: levels.map((l) => ({ path: l.path, kind: l.levelKind, content: l.content, required: l.required })),
    references: rendered,
    notes,
  };
}

/**
 * GitOps artifact targets render one canonical object per directory (`pathTemplate`); this maps their raw output onto the
 * version-directory names of the layout. Protobuf keeps its emitted closure files (they import each other by file name).
 */
export function artifactTargetFiles(slug: string, target: string, files: readonly ArtifactFile[], rootId: string): ArtifactFile[] {
  if (target === "asyncapi") {
    const yaml = files.find((f) => f.path.endsWith(".yaml") || f.path.endsWith(".yml"));
    return yaml ? [{ path: eventFileName(slug), content: yaml.content }] : files.map((f) => ({ path: f.path, content: f.content }));
  }
  if (target === "protobuf") return files.map((f) => ({ path: f.path, content: f.content }));
  if (target === "java-pojo") return files.map((f) => ({ path: `${generatedLanguageDir("java")}/${f.path}`, content: f.content }));
  const primary = files.find((f) => f.entityId === rootId) ?? (files.length === 1 ? files[0] : undefined);
  if (!primary) throw new Error("The artifact does not identify its root schema file");
  const content = target === "json-schema" ? bundleJsonSchema(jsonReachable(files, primary), primary.path) : primary.content;
  return [{ path: payloadFileName(slug, target), content }];
}
