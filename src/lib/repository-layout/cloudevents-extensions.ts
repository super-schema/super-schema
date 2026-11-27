// src/lib/repository-layout/cloudevents-extensions.ts
// How a message trait's headers map to CloudEvents extensions in `<event>.metadata.yaml`, and the rules ESC enforces on them.
// Pure and client-safe: Git delivery throws on the issues, the trait editor and the publish dialog list them as warnings.
import { DeliveryError } from "@/lib/deployments/errors";
import type { JsonObject } from "@/lib/event-specs/types";
import type { HeaderSources } from "@/lib/events/header-sources";

/** CloudEvents core attributes: never envelope extensions (ESC `CORE_ATTRIBUTE_NAMES`). */
export const CORE_ATTRIBUTES: ReadonlySet<string> = new Set(["specversion", "id", "source", "type", "time", "subject", "dataschema", "datacontenttype", "partitionkey"]);
const EXTENSION_FORMATS = new Set(["date-time", "uri", "uuid", "byte"]);
const EXTENSION_KEYS = ["description", "type", "required", "enum", "pattern", "format", "minLength", "maxLength", "example"] as const;
const EXTENSION_NAME = /^[a-z][a-z0-9]+$/;

export type Extension = Record<string, unknown>;
/** The column of the properties table an issue belongs to. */
export type ExtensionField = "name" | "type" | "description";
/** One header ESC would reject: `header` as authored, `message` without the trait/header prefix. */
export type HeaderExtensionIssue = { header: string; field: ExtensionField; message: string };
export const EXTENSION_NAME_RULE = "a CloudEvents extension name is 2–20 lowercase letters and digits, starting with a letter";

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
export const unprefixed = (name: string) => name.replace(/^ce_/i, "");

/**
 * What ESC would reject in one property that becomes a CloudEvents extension (`name` without a `ce_` prefix), by table column. The
 * caller skips core attributes and headers filled from the payload or a supplier (`becomesExtension`).
 */
export function extensionPropertyIssues(name: string, schema: JsonObject): Array<{ field: ExtensionField; message: string }> {
  const found: Array<{ field: ExtensionField; message: string }> = [];
  if (!EXTENSION_NAME.test(name) || name.length > 20) found.push({ field: "name", message: EXTENSION_NAME_RULE });
  if (schema.type !== undefined && schema.type !== "string") found.push({ field: "type", message: `CloudEvents extensions are strings (found ${JSON.stringify(schema.type)})` });
  if (typeof schema.format === "string" && !EXTENSION_FORMATS.has(schema.format)) found.push({ field: "type", message: `format ${schema.format} is not one of ${[...EXTENSION_FORMATS].join(", ")}` });
  if (typeof schema.description !== "string" || !schema.description.trim()) found.push({ field: "description", message: "add a description" });
  return found;
}

/** Whether a header (as authored, maybe `ce_`-prefixed) is written as a CloudEvents extension: not a core attribute, not filled from the payload or a supplier. */
export function becomesExtension(raw: string, sources?: HeaderSources): boolean {
  const kind = sources?.[raw]?.kind;
  if (kind === "payload" || kind === "supplier") return false;
  return !CORE_ATTRIBUTES.has(unprefixed(raw).toLowerCase());
}

/** The closest valid extension name ("caseType" → "casetype", "case_type" → "casetype", "9lives" → "x9lives"), or null when nothing is left. */
export function suggestExtensionName(raw: string): string | null {
  let name = unprefixed(raw).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (name === "") return null;
  if (!/^[a-z]/.test(name)) name = `x${name}`;
  if (name.length < 2) return null;
  return name.slice(0, 20);
}

/** Every extension a headers schema maps to, and every issue ESC would reject (all of them, not only the first). */
export function scanHeaderExtensions(headers: unknown, sources?: HeaderSources): { extensions: Record<string, Extension>; issues: HeaderExtensionIssue[] } {
  const schema = isObject(headers) ? headers : undefined;
  const properties = isObject(schema?.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required.filter((r): r is string => typeof r === "string") : []);
  const extensions: Record<string, Extension> = {};
  const issues: HeaderExtensionIssue[] = [];
  for (const [raw, value] of Object.entries(properties)) {
    const name = unprefixed(raw);
    // A core attribute, or filled from the payload or a runtime supplier (a plain transport header): not a CloudEvents extension.
    if (!becomesExtension(raw, sources)) continue;
    const p = isObject(value) ? value : {};
    const found = extensionPropertyIssues(name, p);
    if (found.length) {
      issues.push(...found.map((f) => ({ header: raw, ...f })));
      continue;
    }
    const ext: Extension = {};
    for (const key of EXTENSION_KEYS) {
      if (key === "type") ext.type = p.contentEncoding === "base64" ? "binary" : "string";
      else if (key === "required") ext.required = required.has(raw);
      else if (key === "example") { const first = Array.isArray(p.examples) ? p.examples[0] : p.example; if (first !== undefined) ext.example = first; }
      else if (p[key] !== undefined) ext[key] = p[key];
    }
    extensions[name] = ext;
  }
  return { extensions, issues };
}

/** "Trait Routing, header caseType: …" — the text Git delivery and the publish dialog show. */
export const describeHeaderIssue = (traitName: string, issue: HeaderExtensionIssue) => `Trait ${traitName}, header ${issue.header}: ${issue.message}`;

/** The CloudEvents extensions a trait's headers schema maps to (`<event>.metadata.yaml`); throws every header ESC would reject, together. */
export function headerExtensions(traitName: string, headers: JsonObject | undefined, sources?: HeaderSources): Record<string, Extension> {
  const { extensions, issues } = scanHeaderExtensions(headers, sources);
  if (issues.length) throw new DeliveryError(issues.map((i) => describeHeaderIssue(traitName, i)).join("; "));
  return extensions;
}
