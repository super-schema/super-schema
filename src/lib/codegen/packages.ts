/**
 * Package / namespace naming for generated code. A schema's package is part of its identity: computed from one tenant pattern
 * over the hierarchy (`com.{tenant}.{domain}.{product}.{schema}`) that applies to every language, each with its own casing
 * (C#/PHP PascalCase, Go keeps only the last segment), unless that schema has an explicit per-language override.
 * Client-safe (no server imports).
 */
export const PACKAGE_LANGUAGES = ["java", "kotlin", "csharp", "go", "php"] as const;
export type PackageLanguage = (typeof PACKAGE_LANGUAGES)[number];
export type PackageContext = { tenant: string; domain: string; product: string; schema: string };

export const PACKAGE_LANGUAGE_LABELS: Record<PackageLanguage, string> = { java: "Java", kotlin: "Kotlin", csharp: "C#", go: "Go", php: "PHP" };
/** The pattern every language uses until the tenant sets its own. */
export const DEFAULT_PACKAGE_PATTERN = "com.{tenant}.{domain}.{product}.{schema}";

const PLACEHOLDERS = ["tenant", "domain", "product", "schema"] as const;
const PASCAL: ReadonlySet<PackageLanguage> = new Set(["csharp", "php"]);
// Reserved words that cannot be a package segment; a trailing "_" keeps the name.
const RESERVED: Record<PackageLanguage, ReadonlySet<string>> = {
  java: new Set("abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null var record yield".split(" ")),
  kotlin: new Set("as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while".split(" ")),
  csharp: new Set(),
  go: new Set("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var".split(" ")),
  php: new Set(),
};

/** One slug ("account-changed") as a package segment in `language`. */
function segment(language: PackageLanguage, slug: string): string {
  const words = slug.split(/[^A-Za-z0-9]+/).filter(Boolean);
  let s = PASCAL.has(language) ? words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join("") : words.join("").toLowerCase();
  if (!s) s = "x";
  if (/^\d/.test(s)) s = `_${s}`;
  if (RESERVED[language].has(s)) s = `${s}_`;
  return s;
}

/** The shared pattern as a package in `language`: placeholders become segments in its casing; Go keeps the last segment only. */
export function renderPackagePattern(language: PackageLanguage, pattern: string, ctx: PackageContext): string {
  const parts = pattern.split(".");
  return (language === "go" ? parts.slice(-1) : parts).map((part) => {
    const rendered = part.replace(/\{(tenant|domain|product|schema)\}/g, (_m, key: (typeof PLACEHOLDERS)[number]) => segment(language, ctx[key]));
    return PASCAL.has(language) && rendered ? rendered[0].toUpperCase() + rendered.slice(1) : rendered;
  }).join(".");
}

const PACKAGE_NAME: Record<PackageLanguage, { re: RegExp; message: string }> = {
  java: { re: /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*$/i, message: "Use a dotted package name like com.acme.events" },
  kotlin: { re: /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*$/i, message: "Use a dotted package name like com.acme.events" },
  csharp: { re: /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/, message: "Use a dotted namespace like Acme.Events" },
  php: { re: /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/, message: "Use a dotted namespace like Acme.Events" },
  go: { re: /^[a-z_][a-z0-9_]*$/, message: "A Go package is a single identifier like events" },
};

/** Null when `name` is a valid package of `language` (a per-schema override), else the reason: the service and the panel share it. */
export function packageNameProblem(language: PackageLanguage, name: string): string | null {
  const rule = PACKAGE_NAME[language];
  return rule && !rule.re.test(name.trim()) ? rule.message : null;
}

/** Null when the pattern is usable, else the reason (shown in tenant settings). */
export function validatePackagePattern(pattern: string): string | null {
  if (!pattern.trim()) return "Enter a pattern";
  for (const m of pattern.matchAll(/\{([^}]*)\}/g)) {
    if (!(PLACEHOLDERS as readonly string[]).includes(m[1])) return `Unknown placeholder {${m[1]}}; use {tenant}, {domain}, {product} or {schema}`;
  }
  const literal = pattern.replace(/\{(tenant|domain|product|schema)\}/g, "x");
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(literal) || /\.\.|\.$/.test(literal)) return "Use letters, digits, '_', '.' and placeholders only";
  return null;
}

/** The package for one schema: its own override, else the tenant pattern, else the default pattern. */
export function packageFor(language: PackageLanguage, ctx: PackageContext, opts: { pattern?: string | null; override?: string | null }): string {
  if (opts.override) return opts.override;
  return renderPackagePattern(language, opts.pattern?.trim() || DEFAULT_PACKAGE_PATTERN, ctx);
}
