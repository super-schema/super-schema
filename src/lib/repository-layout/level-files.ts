/**
 * Level configuration files: the settings a user sets in Super Schema at each level of the hierarchy, overridden by lower levels.
 * Only contract-relevant settings; operational connection data (environments, target methods, credentials) never goes here.
 * Deployment PRs merge into an existing file: managed keys are replaced, every other key (hand edits, other tools) is kept.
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
/** `ownerTeam` is not written as a Super Schema key: it feeds ESC's required `ownership.team` (see {@link escLevelKeys}). */
export type DomainLevel = { name: string; description?: string | null; policyTemplate?: unknown; ownerTeam?: string | null };
export type ProductLevel = { name: string; description?: string | null; owners?: { team?: string | null; engineeringLead?: string | null; manager?: string | null }; tier?: string | null };
/** `asyncapi.source: authored` (events): Super Schema renders `generated/<event>.event.yaml`; ESC verifies it against the inputs. */
export type SchemaLevel = { kind: "Entity" | "Event"; asyncapi?: { source: "authored" }; codegen?: { packages?: Record<string, unknown> } };
export type LevelConfigs = { tenant: TenantLevel; domain: DomainLevel; product: ProductLevel; schema: SchemaLevel };

/** Top-level keys Super Schema owns in each file, in the order it writes them. */
export const MANAGED_KEYS: Record<LevelFileKind, readonly string[]> = {
  Tenant: ["name", "description"],
  Domain: ["name", "description", "policyTemplate"],
  Product: ["name", "description", "owners", "tier"],
  Entity: ["codegen"],
  Event: ["asyncapi", "codegen"],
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

/** `esc`: Event Schema Central's required keys, written after `kind` (only ever for a file the PR creates; see {@link escLevelKeys}). */
export function renderLevelFile(kind: LevelFileKind, body: object, esc: Record<string, unknown> = {}): string {
  return stringify({ version: LEVEL_FILE_VERSION, kind, ...esc, ...managedBody(kind, body) }, { lineWidth: 0 });
}

export type HierarchyLevelKind = "Tenant" | "Domain" | "Product";
/** ESC's `schemaPolicy` for a product Super Schema creates: JSON Schema allows only BACKWARD_TRANSITIVE, and Avro accepts it too. */
export const ESC_SCHEMA_POLICY = { validity: "FULL", compatibility: "BACKWARD_TRANSITIVE" } as const;
const ESC_SCHEMA_FORMATS = { avro: "application/vnd.apache.avro+json;version=1.9.0", "json-schema": "application/schema+json;version=2020-12" } as const;

/** `TIER_2` / `Tier 2` / `2` → 2; undefined unless the name ends in a tier from 1 to 4. */
export function criticalityTier(tier: string | null | undefined): number | undefined {
  const match = /(?:^|[^0-9])([1-4])$/.exec((tier ?? "").trim());
  return match ? Number(match[1]) : undefined;
}

/**
 * Event Schema Central's required keys for a hierarchy file (spec 2026-11-18-event-version-inputs-design.md, *Level files for
 * ESC*), mapped from Super Schema settings: `displayName` from the name; `ownership.team` from the product's owner team (for a
 * domain, the deployed product's team, else another product's); and for a product `criticalityTier`, `payload.schemaFormat`
 * (the event's payload format) and {@link ESC_SCHEMA_POLICY}. `problems` names each value that is missing; the caller refuses
 * them only for a file the PR creates, because an existing file keeps its own ESC keys.
 */
export function escLevelKeys(kind: HierarchyLevelKind, configs: LevelConfigs, payloadFormat?: keyof typeof ESC_SCHEMA_FORMATS): { keys: Record<string, unknown>; problems: string[] } {
  const problems: string[] = [];
  if (kind === "Tenant") return { keys: { displayName: configs.tenant.name }, problems };
  const team = (kind === "Domain" ? configs.domain.ownerTeam : configs.product.owners?.team)?.trim();
  if (!team) problems.push(kind === "Domain"
    ? `Event Schema Central requires an owner team for domain ${configs.domain.name}: set the owner team of one of its products`
    : `Event Schema Central requires an owner team for product ${configs.product.name}: set it in the product settings`);
  const ownership = team ? { ownership: { team } } : {};
  if (kind === "Domain") return { keys: { displayName: configs.domain.name, ...ownership }, problems };
  const tier = criticalityTier(configs.product.tier);
  if (tier === undefined) problems.push(`Event Schema Central requires a criticality tier from 1 to 4 for product ${configs.product.name}: ${configs.product.tier ? `the tier "${configs.product.tier}" does not end in 1–4` : "set its tier"}`);
  if (!payloadFormat) problems.push(`Event Schema Central requires the payload format of product ${configs.product.name}; only an event delivery sets it`);
  return {
    keys: {
      displayName: configs.product.name, ...ownership,
      ...(tier !== undefined ? { criticalityTier: tier } : {}),
      ...(payloadFormat ? { payload: { schemaFormat: ESC_SCHEMA_FORMATS[payloadFormat] } } : {}),
      schemaPolicy: { ...ESC_SCHEMA_POLICY },
    },
    problems,
  };
}

/**
 * Merge a rendered level file into the destination's copy. Managed keys take the rendered value (or are removed when no longer
 * set); unmanaged keys, comments and order are kept. Returns `existing` byte-for-byte when nothing changes.
 */
export function mergeLevelFile(existing: string | undefined, rendered: string, kind: LevelFileKind, path: string): string {
  if (existing === undefined) return rendered;
  const doc = parseDocument(existing);
  const current = doc.errors.length ? undefined : doc.toJS();
  if (!current || typeof current !== "object" || Array.isArray(current)) throw new DeliveryError(`${path} is not valid YAML (expected a mapping)`);
  const next = parseDocument(rendered).toJS() as Record<string, unknown>;
  for (const key of ["version", "kind", ...MANAGED_KEYS[kind]]) {
    if (key in next) { if (!isDeepStrictEqual(current[key], next[key])) doc.set(key, doc.createNode(next[key])); }
    else if (key in current && key !== "version" && key !== "kind") doc.delete(key);
  }
  if (isDeepStrictEqual(doc.toJS(), current)) return existing;
  return doc.toString({ lineWidth: 0 });
}

export type LevelFileOptions = {
  /** Validating with an Event Schema Central toolkit: hierarchy files carry ESC's required keys (see {@link escLevelKeys}). */
  esc?: { payloadFormat?: keyof typeof ESC_SCHEMA_FORMATS };
};
export type RenderedLevelFile = ArtifactFile & { levelKind: LevelFileKind; escProblems?: string[] };

/** The four level files of a schema: tenant, domain, product and the schema-level `<schema>/<schema>.yaml`. */
export function levelFiles(root: string | undefined, id: SchemaIdentity, configs: LevelConfigs, options: LevelFileOptions = {}): RenderedLevelFile[] {
  const hierarchy = (kind: HierarchyLevelKind, level: "tenant" | "domain" | "product", body: object): RenderedLevelFile => {
    const esc = options.esc ? escLevelKeys(kind, configs, options.esc.payloadFormat) : undefined;
    return { path: levelFilePath(root, level, id), content: renderLevelFile(kind, body, esc?.keys), levelKind: kind, ...(esc?.problems.length ? { escProblems: esc.problems } : {}) };
  };
  return [
    hierarchy("Tenant", "tenant", configs.tenant),
    hierarchy("Domain", "domain", configs.domain),
    hierarchy("Product", "product", configs.product),
    { path: schemaConfigPath(root, id), content: renderLevelFile(configs.schema.kind, configs.schema.kind === "Event" ? { ...configs.schema, asyncapi: { source: "authored" } } : configs.schema), levelKind: configs.schema.kind },
  ];
}
