/**
 * The targets the Schemas tab can generate, READ FROM THE CATALOG (src/lib/schema-targets/catalog.ts: `enabledInSchemaTab`), so a
 * target added to the catalog is picked up by every lifecycle spec without an edit here. Playwright's TS loader resolves the
 * relative import; the catalog is plain data with no path aliases.
 */
import { expect } from "@playwright/test";
import { getSchemaTargetCatalog } from "../../../src/lib/schema-targets/catalog";
import { hasTypeSpecEmitter } from "../../../src/lib/typespec-official/package-availability";

export const SCHEMA_TARGETS_FOR_TESTS = getSchemaTargetCatalog()
  .filter((t) => t.enabledInSchemaTab)
  .map((t) => ({ key: t.key, displayName: t.displayName, language: t.outputLanguage, packageName: t.packageName }));


export const UNAVAILABLE_SCHEMA_TARGETS = new Set(SCHEMA_TARGETS_FOR_TESTS
  .filter(({ packageName }) => packageName && !hasTypeSpecEmitter(packageName))
  .map(({ key }) => key));

/** Check the expected unavailable diagnostic, or require success when the package is built. */
export function expectEmitterResult(key: string, error?: string): boolean {
  const target = SCHEMA_TARGETS_FOR_TESTS.find((t) => t.key === key);
  if (target && UNAVAILABLE_SCHEMA_TARGETS.has(key)) {
    expect(error).toContain(`TypeSpec emitter "${target.packageName}" is unavailable`);
    return false;
  }
  expect(error).toBeUndefined();
  return true;
}
