import { codegenEntry } from "@/lib/codegen/catalog";
import { CODEGEN_MANIFEST, type CodegenManifest } from "@/lib/codegen/plan-manifest";
import type { ArtifactFile } from "./contracts";

export type PlanFileGroup = { key: string; label: string; files: ArtifactFile[] };
/** Groups that are not a code generator's output. */
export const LAYOUT_GROUP_KEYS: ReadonlySet<string> = new Set(["schema", "logical", "configuration", "references"]);
export const isGeneratorGroup = (g: PlanFileGroup) => !LAYOUT_GROUP_KEYS.has(g.key);

function readManifest(files: readonly ArtifactFile[]): { root: string; manifest: CodegenManifest } | null {
  const file = files.find((f) => f.path === CODEGEN_MANIFEST || f.path.endsWith(`/${CODEGEN_MANIFEST}`));
  if (!file) return null;
  try {
    const manifest = JSON.parse(file.content) as CodegenManifest;
    if (!Array.isArray(manifest?.generators)) return null;
    return { root: file.path.slice(0, file.path.length - CODEGEN_MANIFEST.length), manifest };
  } catch { return null; }
}

function generatorLabel(g: CodegenManifest["generators"][number]): string {
  const entry = codegenEntry(g.id);
  const label = entry?.label ?? g.label ?? g.id;
  const language = entry && !label.startsWith(entry.language) ? `${entry.language} · ` : "";
  const role = typeof g.options?.role === "string" ? ` (${g.options.role})` : "";
  return `${language}${label}${role}`;
}

/**
 * The contract version directory of a plan (`…/<schema>/<version>/`): its `.superschema/*.manifest.json` (an entity format's, or the
 * codegen manifest), else an event's `<schema>/<version>/generated/asyncapi/<schema>.event.yaml`; undefined when unknown.
 */
function versionRoot(files: readonly ArtifactFile[]): string | undefined {
  const marker = files.find((f) => /(?:^|\/)\.superschema\/[a-z0-9-]+\.manifest\.json$/.test(f.path));
  if (marker) return marker.path.slice(0, marker.path.lastIndexOf(".superschema/"));
  for (const f of files) {
    const m = /^(.*\/)?([^/]+)\/([^/]+)\/generated\/asyncapi\/([^/]+)\.event\.yaml$/.exec(f.path);
    if (m && m[2] === m[4]) return `${m[1] ?? ""}${m[2]}/${m[3]}/`;
  }
  return undefined;
}

/**
 * PR review grouping on the repository layout: schema files of the version first, one group per generator in codegen-manifest
 * order, then the version's Super Schema source (`.superschema/`), level configuration files, and referenced contracts.
 */
export function groupPlanFiles(files: readonly ArtifactFile[]): PlanFileGroup[] {
  const found = readManifest(files);
  const root = versionRoot(files);
  const generators = (found?.manifest.generators ?? []).map((g) => ({ key: g.id, label: generatorLabel(g), prefix: `${found!.root}${g.dir}/`, files: [] as ArtifactFile[] }));
  const schema: ArtifactFile[] = [], logical: ArtifactFile[] = [], configuration: ArtifactFile[] = [], references: ArtifactFile[] = [];
  // `<schema>/<schema>.yaml` of the deployed schema: the directory above the version directory.
  const schemaDir = root?.replace(/[^/]+\/$/, "");
  const schemaConfig = schemaDir ? `${schemaDir}${schemaDir.split("/").at(-2)}.yaml` : undefined;
  for (const file of files) {
    const owner = generators.find((g) => file.path.startsWith(g.prefix));
    if (owner) owner.files.push(file);
    else if (root === undefined || file.path.startsWith(root)) (root !== undefined && file.path.startsWith(`${root}.superschema/`) ? logical : schema).push(file);
    else if (file.path === schemaConfig || /\.(?:tenant|domain|product)\.yaml$/.test(file.path)) configuration.push(file);
    else references.push(file);
  }
  return [
    { key: "schema", label: "Schema files", files: schema },
    ...generators.filter((g) => g.files.length).map(({ key, label, files: f }) => ({ key, label, files: f })),
    ...(logical.length ? [{ key: "logical", label: "Super Schema source", files: logical }] : []),
    ...(configuration.length ? [{ key: "configuration", label: "Configuration", files: configuration }] : []),
    ...(references.length ? [{ key: "references", label: "Referenced contracts", files: references }] : []),
  ];
}

const SOURCE = /\.(java|kt|kts|scala|ts|tsx|js|mjs|cjs|py|go|cs|rs|php|rb|swift|dart|md|html|htm|gradle|xml|properties|toml|mod|csproj|sln)$/i;
/** Editor format for a PR file: schema formats keep their highlighter, generated sources use the generic code highlighter. */
export function sourceFormatFor(path: string): string | undefined {
  if (/\.sql$/i.test(path)) return "bigquery-ddl";
  if (/\.proto$/i.test(path)) return "protobuf";
  if (/\.tsp$/i.test(path)) return "typespec";
  if (SOURCE.test(path)) return "source-code";
  return undefined;
}

/** Output folder of each generator in the plan (`…/generated/<id>`, no trailing slash) mapped to its display label. */
export function generatorFolders(files: readonly ArtifactFile[]): Map<string, string> {
  const found = readManifest(files);
  return new Map((found?.manifest.generators ?? []).map((g) => [`${found!.root}${g.dir}`, generatorLabel(g)]));
}
