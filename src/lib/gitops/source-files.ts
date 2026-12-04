/**
 * What a Git-mode repository holds that Super Schema reads: canonical object documents, and the level files that carry the
 * hierarchy. Pure: callers fetch the files and decide what to do with the result.
 */
import { parse } from "yaml";
import { PACKAGE_LANGUAGES, packageNameProblem, type PackageLanguage } from "@/lib/codegen/packages";
import { isCanonicalPath, isRetiredHierarchyPath, validateRepository } from "./canonical";
import type { CanonicalDocument } from "./contracts";
import { isConfigPath, parseConfigFile, yamlSyntaxMessage, type ConfigFile } from "./config-files";
import { validateConfiguration, type KnownNames } from "./config-validate";
import { isLevelFilePath, parseLevelFiles } from "./level-documents";

type File = { path: string; content: string };
type Problem = { path: string; message: string };

const RETIRED = "Retired layout file; remove it (hierarchy identity lives in the level file)";
const retiredEnvironments = (base: string, path: string) => path.startsWith(base ? `${base}/environments/` : "environments/");

/** The slugs of a schema level file `<tenant>/<domain>/<product>/<schema>/<schema>.yaml` (under `base`), or undefined for any other path. */
export function schemaFileOwner(base: string, path: string) {
  const prefix = base ? `${base}/` : "";
  if (prefix && !path.startsWith(prefix)) return undefined;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length !== 5 || parts.some((p) => !p)) return undefined;
  const [tenant, domain, product, schema, file] = parts;
  return schema.startsWith(".") || file !== `${schema}.yaml` ? undefined : { tenant, domain, product, schema };
}
export const isSchemaFilePath = (base: string, path: string): boolean => schemaFileOwner(base, path) !== undefined;

/** A schema level file's `codegen.packages` overrides, with the slugs of the schema directory it sits in. */
export type SchemaFile = { path: string; tenant: string; domain: string; product: string; schema: string; packages: Record<string, string> };

function parseSchemaFile(owner: NonNullable<ReturnType<typeof schemaFileOwner>>, path: string, content: string): SchemaFile {
  let raw: unknown;
  try { raw = parse(content); } catch (e) { throw new Error(yamlSyntaxMessage(e)); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Schema level file must be a mapping");
  const codegen = (raw as { codegen?: unknown }).codegen;
  const packages = codegen && typeof codegen === "object" ? (codegen as { packages?: unknown }).packages : undefined;
  if (packages === undefined || packages === null) return { path, ...owner, packages: {} };
  if (typeof packages !== "object" || Array.isArray(packages)) throw new Error("codegen.packages must be a mapping of language to package name");
  for (const [language, value] of Object.entries(packages)) {
    if (!(PACKAGE_LANGUAGES as readonly string[]).includes(language)) throw new Error(`codegen.packages.${language}: unsupported language`);
    if (typeof value !== "string" || !value.trim()) throw new Error(`codegen.packages.${language} must be a package name`);
    const problem = packageNameProblem(language as PackageLanguage, value);
    if (problem) throw new Error(`codegen.packages.${language}: ${problem}`);
  }
  return { path, ...owner, packages: packages as Record<string, string> };
}

/** Every file `readSourceFiles` looks at, including retired layout files, which it reports. */
export const isSourcePath = (base: string, path: string): boolean =>
  isCanonicalPath(path) || isSchemaFilePath(base, path) || isLevelFilePath(base, path) || isConfigPath(base, path) || isRetiredHierarchyPath(path) || retiredEnvironments(base, path);

export function readSourceFiles(
  base: string,
  files: File[],
  previous: File[] = [],
  external: CanonicalDocument[] = [],
  known?: KnownNames,
): { documents: { path: string; content: string; document: CanonicalDocument }[]; configs: ConfigFile[]; schemaFiles: SchemaFile[]; errors: Problem[] } {
  const errors: Problem[] = [];
  const levels: File[] = [];
  const canonical: File[] = [];
  const configs: ConfigFile[] = [];
  const schemaFiles: SchemaFile[] = [];
  for (const f of files) {
    if (isRetiredHierarchyPath(f.path) || retiredEnvironments(base, f.path)) errors.push({ path: f.path, message: RETIRED });
    else if (isConfigPath(base, f.path)) {
      try { configs.push(parseConfigFile(base, f.path, f.content)); } catch (e) { errors.push({ path: f.path, message: (e as Error).message }); }
    } else if (isLevelFilePath(base, f.path)) levels.push(f);
    else if (isSchemaFilePath(base, f.path)) {
      try { schemaFiles.push(parseSchemaFile(schemaFileOwner(base, f.path)!, f.path, f.content)); } catch (e) { errors.push({ path: f.path, message: (e as Error).message }); }
    } else if (isCanonicalPath(f.path)) canonical.push(f);
  }
  const parsed = parseLevelFiles(base, levels);
  const result = validateRepository(
    canonical,
    base,
    previous.filter((f) => isCanonicalPath(f.path)),
    [...external, ...parsed.documents.map((d) => d.document)],
  );
  const documents = [...parsed.documents, ...result.documents];
  const baseConfigs: ConfigFile[] = [];
  for (const f of previous) {
    if (!isConfigPath(base, f.path)) continue;
    try { baseConfigs.push(parseConfigFile(base, f.path, f.content)); } catch { /* a broken base file defines no numbers to protect */ }
  }
  const crossFile = validateConfiguration(configs, documents.map((d) => d.document), baseConfigs, known, base);
  return { documents, configs, schemaFiles, errors: [...parsed.errors, ...errors, ...result.errors, ...crossFile] };
}
