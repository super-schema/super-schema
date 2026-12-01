import { z } from "zod";
import { DeliveryError } from "@/lib/deployments/errors";
import { canonicalCodegenId, codegenEntry, isCodegenOffered, type CodegenEntry } from "./catalog";
import { validatePackagePattern, type PackageLanguage } from "./packages";

type OptionValue = string | boolean;
const optionValues = z.record(z.string(), z.union([z.string().max(250), z.boolean()]));
/**
 * Platform code generation settings (one for every tenant, Admin › Code Generation › Code generators): which generators are enabled, the
 * default options per generator, the options it enforces (locked: workflows and deliveries cannot change them) and the one package naming pattern every language uses
 * (unset = the default pattern).
 */
export const CodeGeneratorSettingsSchema = z.object({
  enabled: z.record(z.string(), z.boolean()).default({}),
  defaults: z.record(z.string(), optionValues).default({}),
  locked: z.record(z.string(), z.array(z.string().max(100)).max(50)).default({}),
  packagePattern: z.string().max(250).optional(),
}).strict();
export type CodeGeneratorSettings = { enabled: Record<string, boolean>; defaults: Record<string, Record<string, OptionValue>>; locked: Record<string, string[]>; packagePattern?: string };

/** A stored selection naming merged generators (both former ZenWave rows) reads as one code generator selection. */
function mergeLegacySelection(raw: unknown): unknown {
  type Item = { generatorId: string; options?: Record<string, unknown> };
  const isItem = (v: unknown): v is Item => !!v && typeof v === "object" && typeof (v as Item).generatorId === "string";
  if (!Array.isArray(raw) || !raw.every(isItem) || !raw.some((i) => canonicalCodegenId(i.generatorId) !== i.generatorId)) return raw;
  const merged = new Map<string, Item>();
  for (const item of raw) {
    const id = canonicalCodegenId(item.generatorId);
    merged.set(id, { ...item, generatorId: id, options: { ...merged.get(id)?.options, ...item.options } });
  }
  return [...merged.values()];
}

export const CodegenSelectionSchema = z.preprocess(mergeLegacySelection, z.array(z.object({
  generatorId: z.string().min(1).max(100),
  options: z.record(z.string(), z.union([z.string().max(250), z.boolean()])).default({}),
}).strict()).max(20).refine((s) => new Set(s.map((e) => e.generatorId)).size === s.length, "Each code generator can be selected once"));
export type CodegenSelection = z.infer<typeof CodegenSelectionSchema>;
export type ResolvedCodegen = { entry: CodegenEntry; options: Record<string, string | boolean> }[];

/** A tenant default is kept only for a known option with a value its field accepts. */
function validDefaults(entry: CodegenEntry, values: Record<string, OptionValue>): Record<string, OptionValue> {
  const keys = new Set(entry.fields.map((f) => f.key));
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => keys.has(key) && entry.options.safeParse({ [key]: value }).success));
}

/** Settings keyed by merged generator ids move to the code generator: enabled if any was, options and locks combined. */
function canonicalSettings(root: Record<string, unknown>): Record<string, unknown> {
  const rekey = (v: unknown, merge: (a: unknown, b: unknown) => unknown) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(v)) { const key = canonicalCodegenId(id); out[key] = key in out ? merge(out[key], value) : value; }
    return out;
  };
  const objects = (a: unknown, b: unknown) => ({ ...(a && typeof a === "object" ? a : {}), ...(b && typeof b === "object" ? b : {}) });
  return {
    ...root,
    enabled: rekey(root.enabled, (a, b) => a === true || b === true),
    defaults: rekey(root.defaults, objects),
    locked: rekey(root.locked, (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])]),
  };
}

/**
 * Stored platform settings, read leniently: ids no longer in the catalog, unknown options, invalid values and invalid patterns
 * are dropped (a removed generator is simply off; a bad default falls back to the catalog default).
 */
export function parseCodegenSettings(raw: unknown): CodeGeneratorSettings {
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const root = canonicalSettings(obj(raw));
  const data = {
    enabled: Object.fromEntries(Object.entries(obj(root.enabled)).filter((e): e is [string, boolean] => typeof e[1] === "boolean")),
    defaults: Object.fromEntries(Object.entries(obj(root.defaults)).map(([id, v]) => [id, Object.fromEntries(Object.entries(obj(v)).filter((e): e is [string, OptionValue] => typeof e[1] === "string" || typeof e[1] === "boolean"))])),
    locked: Object.fromEntries(Object.entries(obj(root.locked)).map(([id, v]) => [id, Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []])),
    // Older settings kept one pattern per language; the Java (else Kotlin) one becomes the shared pattern.
    packagePattern: [root.packagePattern, obj(root.packagePatterns).java, obj(root.packagePatterns).kotlin].find((p): p is string => typeof p === "string" && !!p.trim()),
  };
  const known = <T>(record: Record<string, T>) => Object.entries(record).flatMap(([id, v]) => { const entry = codegenEntry(id); return entry ? [[id, v, entry] as const] : []; });
  return {
    enabled: Object.fromEntries(known(data.enabled).map(([id, v]) => [id, v])),
    defaults: Object.fromEntries(known(data.defaults).map(([id, v, entry]) => [id, validDefaults(entry, v)] as const).filter(([, v]) => Object.keys(v).length)),
    locked: Object.fromEntries(known(data.locked).map(([id, keys, entry]) => [id, keys.filter((k) => entry.fields.some((f) => f.key === k))] as const).filter(([, k]) => k.length)),
    ...(data.packagePattern && validatePackagePattern(data.packagePattern) === null ? { packagePattern: data.packagePattern.trim() } : {}),
  };
}

/** Strict validation for saving platform settings: every id, option, value and pattern must be valid (errors name the problem). */
export function validateCodegenSettings(raw: unknown): CodeGeneratorSettings {
  const input = CodeGeneratorSettingsSchema.parse(raw ?? {});
  const entryOf = (id: string) => codegenEntry(id) ?? (() => { throw new DeliveryError(`Unknown code generator ${id}`); })();
  for (const [id, on] of Object.entries(input.enabled)) {
    const entry = entryOf(id);
    if (on && !isCodegenOffered(entry)) throw new DeliveryError(`${entry.label} is not available: it has not passed the AsyncAPI 3 smoke test on this server`);
  }
  for (const [id, values] of Object.entries(input.defaults)) {
    const entry = entryOf(id);
    for (const key of Object.keys(values)) if (!entry.fields.some((f) => f.key === key)) throw new DeliveryError(`${entry.label} has no option ${key}`);
    const parsed = entry.options.safeParse(values);
    if (!parsed.success) throw new DeliveryError(`${entry.label}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  for (const [id, keys] of Object.entries(input.locked)) {
    const entry = entryOf(id);
    for (const key of keys) if (!entry.fields.some((f) => f.key === key)) throw new DeliveryError(`${entry.label} has no option ${key}`);
  }
  const pattern = input.packagePattern?.trim();
  const problem = pattern ? validatePackagePattern(pattern) : null;
  if (problem) throw new DeliveryError(`Package pattern: ${problem}`);
  return {
    enabled: Object.fromEntries(Object.entries(input.enabled).filter(([, on]) => on)),
    defaults: Object.fromEntries(Object.entries(input.defaults).filter(([, v]) => Object.keys(v).length)),
    locked: Object.fromEntries(Object.entries(input.locked).map(([id, keys]): [string, string[]] => [id, [...new Set(keys)]]).filter(([, k]) => k.length)),
    ...(pattern ? { packagePattern: pattern } : {}),
  };
}

/** Effective defaults before a workflow or delivery changes anything: catalog defaults, then the tenant's. */
export function tenantDefaultsFor(entry: CodegenEntry, settings: CodeGeneratorSettings): Record<string, OptionValue> {
  return { ...entry.options.parse({}), ...settings.defaults[entry.id] };
}

export type OptionProvenance = "enforced" | "tenant" | "custom" | "default" | "derived";
/** Where each option's value comes from, for the badges next to it. `chosen` holds the keys a workflow or delivery set. */
export function optionProvenance(entry: CodegenEntry, settings: CodeGeneratorSettings, chosen: Record<string, OptionValue>): Record<string, OptionProvenance> {
  const locked = new Set(settings.locked[entry.id] ?? []), tenant = settings.defaults[entry.id] ?? {};
  return Object.fromEntries(entry.fields.map((f) => {
    if (locked.has(f.key)) return [f.key, "enforced"];
    if (f.key in chosen && chosen[f.key] !== "") return [f.key, "custom"];
    if (f.key in tenant && tenant[f.key] !== "") return [f.key, "tenant"];
    return [f.key, f.package ? "derived" : "default"];
  }));
}

export const isCodegenEnabled = (settings: CodeGeneratorSettings, id: string) => {
  const entry = codegenEntry(id);
  return settings.enabled[id] === true && !!entry && isCodegenOffered(entry);
};

function resolveOne(generatorId: string, options: Record<string, OptionValue>) {
  const entry = codegenEntry(generatorId);
  if (!entry) throw new DeliveryError(`Unknown code generator ${generatorId}`);
  const parsed = entry.options.safeParse(options);
  if (!parsed.success) throw new DeliveryError(`${entry.label}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return { entry, options: parsed.data };
}

/** Workflow save: generators must exist and their options must be valid; tenant enablement is checked when a preview runs. */
export function validateCodegenOptions(selection: CodegenSelection): void {
  for (const { generatorId, options } of selection) resolveOne(generatorId, options);
}

/**
 * Resolve a workflow/delivery selection against tenant settings: catalog defaults < tenant defaults < chosen options, and the
 * options the tenant enforces always take the tenant's value. Package options left empty are derived later (applyDerivedPackages).
 */
export function resolveCodegenSelection(selection: CodegenSelection, settings: CodeGeneratorSettings): ResolvedCodegen {
  return selection.map(({ generatorId, options }) => {
    const { entry } = resolveOne(generatorId, options);
    if (!isCodegenOffered(entry)) throw new DeliveryError(`${entry.label} is not available: it has not passed the AsyncAPI 3 smoke test on this server`);
    if (!isCodegenEnabled(settings, generatorId)) throw new DeliveryError(`${entry.label} is not enabled in code generation settings (Admin › Code Generation › Code generators)`);
    const defaults = tenantDefaultsFor(entry, settings);
    const chosen = Object.fromEntries(Object.entries(options).filter(([, v]) => v !== ""));
    const enforced = Object.fromEntries((settings.locked[entry.id] ?? []).map((key) => [key, defaults[key]]));
    return resolveOne(generatorId, { ...defaults, ...chosen, ...enforced });
  });
}

export type DerivedPackages = { event: Partial<Record<PackageLanguage, string>>; payload: Partial<Record<PackageLanguage, string>> };
/** Fill package options that are still empty from the event's package or the payload owner's package. */
export function applyDerivedPackages<T extends { entry: CodegenEntry; options: Record<string, OptionValue> }>(resolved: T, packages: DerivedPackages): T {
  const options = { ...resolved.options };
  for (const f of resolved.entry.fields) {
    if (!f.package || options[f.key]) continue;
    const derived = packages[f.package.source][f.package.language] ?? packages.event[f.package.language];
    if (derived) options[f.key] = derived;
  }
  return { ...resolved, options };
}
