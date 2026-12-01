import { generatedLanguageDir } from "@/lib/repository-layout/paths";

/**
 * Where each selected generator's files go under the version folder: `generated/<language>/`, or, when several selected generators
 * share a language, `generated/<language>/<role>/` (the role option, else the generator id). Client-safe: the delivery picker shows
 * the same folder the PR gets. `options` are the effective options (defaults applied).
 */
export function codegenOutputDirs(selection: readonly { id: string; language: string; options: Record<string, string | boolean> }[]): string[] {
  const count = new Map<string, number>();
  for (const s of selection) count.set(s.language.toLowerCase(), (count.get(s.language.toLowerCase()) ?? 0) + 1);
  return selection.map((s) => (count.get(s.language.toLowerCase())! > 1
    ? generatedLanguageDir(s.language, typeof s.options.role === "string" && s.options.role ? s.options.role : s.id)
    : generatedLanguageDir(s.language)));
}
