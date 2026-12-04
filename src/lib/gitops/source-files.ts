/**
 * What a Git-mode repository holds that Super Schema reads: canonical object documents, and the level files that carry the
 * hierarchy. Pure: callers fetch the files and decide what to do with the result.
 */
import { isCanonicalPath, isRetiredHierarchyPath, validateRepository } from "./canonical";
import type { CanonicalDocument } from "./contracts";
import { isLevelFilePath, parseLevelFiles } from "./level-documents";

type File = { path: string; content: string };
type Problem = { path: string; message: string };

const RETIRED = "Retired layout file; remove it (hierarchy identity lives in the level file)";
const retiredEnvironments = (base: string, path: string) => path.startsWith(base ? `${base}/environments/` : "environments/");

/** Every file `readSourceFiles` looks at, including retired layout files, which it reports. */
export const isSourcePath = (base: string, path: string): boolean =>
  isCanonicalPath(path) || isLevelFilePath(base, path) || isRetiredHierarchyPath(path) || retiredEnvironments(base, path);

export function readSourceFiles(
  base: string,
  files: File[],
  previous: File[] = [],
  external: CanonicalDocument[] = [],
): { documents: { path: string; content: string; document: CanonicalDocument }[]; errors: Problem[] } {
  const errors: Problem[] = [];
  const levels: File[] = [];
  const canonical: File[] = [];
  for (const f of files) {
    if (isRetiredHierarchyPath(f.path) || retiredEnvironments(base, f.path)) errors.push({ path: f.path, message: RETIRED });
    else if (isLevelFilePath(base, f.path)) levels.push(f);
    else if (isCanonicalPath(f.path)) canonical.push(f);
  }
  const parsed = parseLevelFiles(base, levels);
  const result = validateRepository(
    canonical,
    base,
    previous.filter((f) => isCanonicalPath(f.path)),
    [...external, ...parsed.documents.map((d) => d.document)],
  );
  return { documents: [...parsed.documents, ...result.documents], errors: [...parsed.errors, ...errors, ...result.errors] };
}
