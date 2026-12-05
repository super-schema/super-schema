/**
 * The targets the Schemas tab can generate, READ FROM THE CATALOG (src/lib/schema-targets/catalog.ts: `enabledInSchemaTab`), so a
 * target added to the catalog is picked up by every lifecycle spec without an edit here. Playwright's TS loader resolves the
 * relative import; the catalog is plain data with no path aliases.
 */
import { getSchemaTargetCatalog } from "../../../src/lib/schema-targets/catalog";
import { hasTypeSpecEmitter } from "../../../src/lib/typespec-official/package-availability";

export const SCHEMA_TARGETS_FOR_TESTS = getSchemaTargetCatalog()
  .filter((t) => t.enabledInSchemaTab)
  .map((t) => ({ key: t.key, displayName: t.displayName, language: t.outputLanguage, packageName: t.packageName }));


export const UNAVAILABLE_SCHEMA_TARGETS = new Set(SCHEMA_TARGETS_FOR_TESTS
  .filter(({ packageName }) => packageName && !hasTypeSpecEmitter(packageName))
  .map(({ key }) => key));
