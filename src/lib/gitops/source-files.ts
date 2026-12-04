/**
 * What a Git-mode repository holds that Super Schema reads: canonical object documents, and the level files that carry the
 * hierarchy. Pure: callers fetch the files and decide what to do with the result.
 */
import { isCanonicalPath, isRetiredHierarchyPath, validateRepository } from "./canonical";
import type { CanonicalDocument } from "./contracts";
import { isConfigPath, parseConfigFile, type ConfigFile } from "./config-files";
import { validateConfiguration, type KnownNames } from "./config-validate";
import { isLevelFilePath, parseLevelFiles } from "./level-documents";

type File = { path: string; content: string };
type Problem = { path: string; message: string };

const RETIRED = "Retired layout file; remove it (hierarchy identity lives in the level file)";
const retiredEnvironments = (base: string, path: string) => path.startsWith(base ? `${base}/environments/` : "environments/");

/** Every file `readSourceFiles` looks at, including retired layout files, which it reports. */
export const isSourcePath = (base: string, path: string): boolean =>
  isCanonicalPath(path) || isLevelFilePath(base, path) || isConfigPath(base, path) || isRetiredHierarchyPath(path) || retiredEnvironments(base, path);

export function readSourceFiles(
  base: string,
  files: File[],
  previous: File[] = [],
  external: CanonicalDocument[] = [],
  known?: KnownNames,
): { documents: { path: string; content: string; document: CanonicalDocument }[]; configs: ConfigFile[]; errors: Problem[] } {
  const errors: Problem[] = [];
  const levels: File[] = [];
  const canonical: File[] = [];
  const configs: ConfigFile[] = [];
  for (const f of files) {
    if (isRetiredHierarchyPath(f.path) || retiredEnvironments(base, f.path)) errors.push({ path: f.path, message: RETIRED });
    else if (isConfigPath(base, f.path)) {
      try { configs.push(parseConfigFile(base, f.path, f.content)); } catch (e) { errors.push({ path: f.path, message: (e as Error).message }); }
    } else if (isLevelFilePath(base, f.path)) levels.push(f);
    else if (isCanonicalPath(f.path)) canonical.push(f);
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
  return { documents, configs, errors: [...parsed.errors, ...errors, ...result.errors, ...crossFile] };
}
