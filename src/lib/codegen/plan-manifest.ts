/** Client-safe codegen manifest constants (no server-only imports). */
export const CODEGEN_MANIFEST = ".superschema/codegen.manifest.json";
export const CODEGEN_DIR = "generated";
export type CodegenManifest = { generators: { id: string; label: string; version: string; options: Record<string, string | boolean>; dir: string; files: { path: string; hash: string }[] }[] };
