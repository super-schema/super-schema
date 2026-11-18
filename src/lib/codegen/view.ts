import { getCodegenCatalog, isCodegenOffered, type CodegenCategory, type CodegenEngine, type CodegenOptionField } from "./catalog";
import type { GeneratorAvailability } from "./runner";
import { isCodegenEnabled, tenantDefaultsFor, type CodeGeneratorSettings } from "./settings";

/** Serializable generator row for settings pages and the delivery picker (no zod schemas cross the wire). */
export type CodegenGeneratorView = {
  id: string; label: string; language: string; category: CodegenCategory; engine: CodegenEngine; version: string;
  fields: CodegenOptionField[]; available: boolean; reason?: string; installable?: boolean; enabled: boolean;
  /** Effective defaults (catalog, then tenant) and the options the tenant enforces. */
  defaults: Record<string, string | boolean>; tenantDefaults: Record<string, string | boolean>; locked: string[];
};

export function generatorViews(settings: CodeGeneratorSettings, availability: GeneratorAvailability): CodegenGeneratorView[] {
  return getCodegenCatalog().filter(isCodegenOffered).map((e) => ({
    id: e.id, label: e.label, language: e.language, category: e.category, engine: e.engine, version: e.version, fields: e.fields,
    available: availability[e.id]?.available ?? false, ...(availability[e.id]?.reason ? { reason: availability[e.id]!.reason } : {}),
    ...(availability[e.id]?.installable ? { installable: true } : {}),
    enabled: isCodegenEnabled(settings, e.id),
    defaults: tenantDefaultsFor(e, settings), tenantDefaults: settings.defaults[e.id] ?? {}, locked: settings.locked[e.id] ?? [],
  }));
}
