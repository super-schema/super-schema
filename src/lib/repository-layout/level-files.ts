/**
 * Level configuration files: the settings a user sets in Super Schema at each level of the hierarchy, overridden by lower levels.
 * Only contract-relevant settings; operational connection data (environments, target methods, credentials) never goes here.
 * A level file is created only when it carries configuration ({@link CONFIG_KEYS}; an entity's schema file always, for its
 * `kind`); without one, every value is the default (display name from the directory slug, nothing inherited) and the file is left
 * out. A file the repository already has is kept in sync: deployment PRs merge into it (see {@link mergeLevelFile}).
 */
import { isDeepStrictEqual } from "node:util";
import { parseDocument, stringify } from "yaml";
import { DeliveryError, type ArtifactFile } from "@/lib/deployments/contracts";
import { levelFilePath, schemaConfigPath, type SchemaIdentity } from "./paths";

export type LevelFileKind = "Tenant" | "Domain" | "Product" | "Entity" | "Event";
export const LEVEL_FILE_VERSION = "1.0.0";

/**
 * Tenant settings in Git: name and description only. Code generation is chosen per PR (on by default, every tenant-enabled
 * generator) and recorded in each version's `.superschema/codegen.manifest.json`; event-authoring options are UI settings.
 */
export type TenantLevel = { name: string; description?: string | null };
export type DomainLevel = { name: string; description?: string | null; policyTemplate?: unknown };
export type ProductLevel = { name: string; description?: string | null; owners?: { team?: string | null; engineeringLead?: string | null; manager?: string | null }; tier?: string | null;
  /** IAM roles required for changes to the product. Not part of the product level file: it goes only into `.config/access.yaml`. */
  requiredRoles?: string[] };
/**
 * The schema-level `<schema>/<schema>.yaml`. `asyncapi.source: authored` is not written: Event Schema Central treats a committed
 * `generated/asyncapi/<event>.event.yaml` as authored when the topic has no `<topic>.yaml`, or one with `kind: Event` (ESC `model.py`
 * `asyncapi_source`).
 */
export type SchemaLevel = { kind: "Entity" | "Event"; codegen?: { packages?: Record<string, unknown> } };
export type LevelConfigs = { tenant: TenantLevel; domain: DomainLevel; product: ProductLevel; schema: SchemaLevel };

/** Top-level keys Super Schema owns in each file, in the order it writes them. */
export const MANAGED_KEYS: Record<LevelFileKind, readonly string[]> = {
  Tenant: ["id", "name", "description", "codeowners"],
  Domain: ["id", "name", "description", "codeowners", "policyTemplate"],
  Product: ["id", "name", "description", "codeowners", "owners", "tier", "teamEmails", "compatibilityMode"],
  Entity: ["codegen"],
  Event: ["codegen"],
};

/**
 * Managed keys that are configuration. The `id` is hierarchy identity, so a Tenant, Domain or Product file is created whenever it
 * carries one. Name and description are display values; on their own they do not create a file (the defaults cover them).
 */
export const CONFIG_KEYS: Record<LevelFileKind, readonly string[]> = {
  Tenant: ["id", "codeowners"],
  Domain: ["id", "codeowners", "policyTemplate"],
  Product: ["id", "codeowners", "owners", "tier"],
  Entity: ["codegen"],
  Event: ["codegen"],
};

/** Drops undefined, null, empty strings, empty arrays and empty objects, recursively. `false` and `0` are values. */
function prune(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(prune).filter((v) => v !== undefined);
    return items.length ? items : undefined;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).map(([k, v]) => [k, prune(v)] as const).filter(([, v]) => v !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  if (value === null || value === undefined || value === "") return undefined;
  return value;
}

function managedBody(kind: LevelFileKind, body: object): Record<string, unknown> {
  const source = body as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of MANAGED_KEYS[kind]) {
    const v = prune(source[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** True when `body` sets a configuration key of its level, so its file must exist. */
export function hasLevelConfiguration(kind: LevelFileKind, body: object): boolean {
  // An entity's `kind` is itself configuration: Event Schema Central reads a schema directory without `<schema>.yaml` as a topic.
  if (kind === "Entity") return true;
  const managed = managedBody(kind, body);
  return CONFIG_KEYS[kind].some((key) => key in managed);
}

export function renderLevelFile(kind: LevelFileKind, body: object): string {
  return stringify({ version: LEVEL_FILE_VERSION, kind, ...managedBody(kind, body) }, { lineWidth: 0 });
}

/**
 * Keys only Super Schema writes: removed from the destination's copy once Super Schema no longer sets them (an override cleared).
 * Every other managed key (name, description, owners, tier, policyTemplate) may also be set by hand or by Event Schema Central, so
 * a PR replaces it when Super Schema has a value and otherwise leaves it as the repository has it.
 */
const SUPER_SCHEMA_ONLY_KEYS: ReadonlySet<string> = new Set(["codegen"]);

/**
 * Merge a rendered level file into the destination's copy. Managed keys take the rendered value; one Super Schema no longer sets
 * is removed only when Super Schema alone writes it ({@link SUPER_SCHEMA_ONLY_KEYS}). Unmanaged keys, comments and order are
 * kept. Returns `existing` byte-for-byte when nothing changes.
 */
export function mergeLevelFile(existing: string | undefined, rendered: string, kind: LevelFileKind, path: string, authoritative = false): string {
  if (existing === undefined) return rendered;
  const doc = parseDocument(existing);
  const current = doc.errors.length ? undefined : doc.toJS();
  if (!current || typeof current !== "object" || Array.isArray(current)) throw new DeliveryError(`${path} is not valid YAML (expected a mapping)`);
  const next = parseDocument(rendered).toJS() as Record<string, unknown>;
  for (const key of ["version", "kind", ...MANAGED_KEYS[kind]]) {
    if (key in next) { if (!isDeepStrictEqual(current[key], next[key])) doc.set(key, doc.createNode(next[key])); }
    else if (key in current && (authoritative || SUPER_SCHEMA_ONLY_KEYS.has(key))) doc.delete(key);
  }
  if (isDeepStrictEqual(doc.toJS(), current)) return existing;
  return doc.toString({ lineWidth: 0 });
}

export type LevelFile = ArtifactFile & { levelKind: LevelFileKind; /** Carries configuration: created when the repository lacks it. */ required: boolean };

/**
 * The four level files of a schema: tenant, domain, product and the schema-level `<schema>/<schema>.yaml`. Only `required` ones
 * are created; the others are merged into the repository's copy when it has one (see `prepareDelivery`).
 */
export function levelFiles(root: string | undefined, id: SchemaIdentity, configs: LevelConfigs): LevelFile[] {
  const file = (path: string, kind: LevelFileKind, body: object): LevelFile => ({ path, content: renderLevelFile(kind, body), levelKind: kind, required: hasLevelConfiguration(kind, body) });
  return [
    file(levelFilePath(root, "tenant", id), "Tenant", configs.tenant),
    file(levelFilePath(root, "domain", id), "Domain", configs.domain),
    file(levelFilePath(root, "product", id), "Product", configs.product),
    file(schemaConfigPath(root, id), configs.schema.kind, configs.schema),
  ];
}
