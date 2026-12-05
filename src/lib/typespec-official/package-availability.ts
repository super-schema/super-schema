import { existsSync } from "node:fs";
import path from "node:path";

/** A linked package can have a manifest before its JavaScript entry point has been built. */
export function hasTypeSpecEmitter(packageName: string, root = process.cwd()): boolean {
  if (!existsSync(path.join(root, "node_modules", packageName, "package.json"))) return false;
  try {
    // Resolve from the installed project at runtime. Webpack rewrites direct createRequire calls.
    const nodeModule = process.getBuiltinModule("node:module") as typeof import("node:module");
    nodeModule.createRequire(path.join(root, "package.json")).resolve(packageName);
    return true;
  } catch {
    return false;
  }
}
