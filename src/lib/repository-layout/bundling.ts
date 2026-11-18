/**
 * Self-containment of physical payloads (principle 5 of the layout spec).
 *
 * - JSON Schema: closure emission writes one `<Model>.json` per entity with sibling-file `$ref`s. The payload is a JSON Schema
 *   2020-12 compound document: every sibling is embedded under the root's `$defs` WITH its `$id`, so `$ref: "Address.json"`
 *   resolves to the embedded resource without rewriting any reference.
 * - Protobuf: a `.proto` cannot inline another package, so imports are rewritten to the referenced contract's positional path
 *   (resolved against the repository root, the usual `-I` include root).
 */
import type { ArtifactFile } from "@/lib/deployments/contracts";

const stem = (path: string) => (path.split("/").pop() ?? path).replace(/\.json$/i, "");

export function bundleJsonSchema(files: readonly ArtifactFile[], primary: string): string {
  const rootFile = files.find((f) => f.path === primary);
  if (!rootFile) throw new Error(`The JSON Schema root ${primary} is missing from the closure`);
  if (files.length === 1) return rootFile.content;
  const root = JSON.parse(rootFile.content) as Record<string, unknown>;
  const defs = { ...((root.$defs && typeof root.$defs === "object" && !Array.isArray(root.$defs) ? root.$defs : {}) as Record<string, unknown>) };
  for (const file of files.toSorted((a, b) => a.path.localeCompare(b.path))) {
    if (file.path === primary) continue;
    const embedded = JSON.parse(file.content) as Record<string, unknown>;
    if (embedded.$schema === root.$schema) delete embedded.$schema;
    if (typeof embedded.$id !== "string") embedded.$id = file.path;
    const base = stem(file.path);
    let key = base;
    for (let n = 2; key in defs; n++) key = `${base}_${n}`;
    defs[key] = embedded;
  }
  return JSON.stringify({ ...root, $defs: defs }, null, 2) + "\n";
}

export function rewriteProtoImports(content: string, map: Readonly<Record<string, string>>): string {
  return content.replace(/^(\s*import\s+(?:public\s+|weak\s+)?)"([^"]+)"(\s*;)/gm, (line, head: string, path: string, tail: string) =>
    map[path] ? `${head}"${map[path]}"${tail}` : line);
}
