/**
 * The positional repository layout every Git writer uses (deployment PRs, GitOps storage, GitOps artifact targets):
 *
 *   <root>/<tenant>/<tenant>.tenant.yaml
 *   <root>/<tenant>/<domain>/<domain>.domain.yaml
 *   <root>/<tenant>/<domain>/<product>/<product>.product.yaml
 *   <root>/<tenant>/<domain>/<product>/<schema>/<schema>.yaml
 *   <root>/<tenant>/<domain>/<product>/<schema>/<version>/{<schema>.schema.avsc, generated/…, .superschema/…}
 *
 * No collection directories; every file is prefixed with its owner's name; `.superschema/` holds logical artefacts only.
 * Spec: docs/superpowers/specs/2026-11-18-repository-layout-alignment-design.md
 */
import { segment, schemaSegment, contractVersion } from "@/lib/deployments/contracts";
import { layoutName } from "./layout-name";

export { layoutName, layoutNameOrNull, layoutNameProblem, sameLayoutName } from "./layout-name";

export type SchemaIdentity = { tenant: string; domain: string; product: string; schema: string };
export type LevelKind = "tenant" | "domain" | "product";

export const LOGICAL_DIR = ".superschema";
export const GENERATED_DIR = "generated";

const seg = (value: string) => segment.parse(value);
/** Schema directories (and shared-type directories) use the entity slug or the event name as written. */
const schemaSeg = (value: string) => schemaSegment.parse(value);
const join = (root: string | undefined, ...parts: string[]) => [root, ...parts].filter(Boolean).join("/");

export function tenantDir(root: string | undefined, id: { tenant: string }): string {
  return join(root, seg(id.tenant));
}
export function domainDir(root: string | undefined, id: { tenant: string; domain: string }): string {
  return join(tenantDir(root, id), seg(id.domain));
}
export function productDir(root: string | undefined, id: { tenant: string; domain: string; product: string }): string {
  return join(domainDir(root, id), seg(id.product));
}
export function schemaDir(root: string | undefined, id: SchemaIdentity): string {
  return join(productDir(root, id), schemaSeg(id.schema));
}
export function schemaConfigPath(root: string | undefined, id: SchemaIdentity): string {
  return `${schemaDir(root, id)}/${id.schema}.yaml`;
}
export function versionDir(root: string | undefined, id: SchemaIdentity, version: string): string {
  return `${schemaDir(root, id)}/${contractVersion.parse(version)}`;
}

/** `<tenant>.tenant.yaml`, `<domain>.domain.yaml`, `<product>.product.yaml` in their own level directory. */
export function levelFilePath(root: string | undefined, level: LevelKind, id: Partial<SchemaIdentity> & { tenant: string }): string {
  if (level === "tenant") return `${tenantDir(root, id)}/${id.tenant}.tenant.yaml`;
  if (!id.domain) throw new Error("A domain level file needs a domain");
  if (level === "domain") return `${domainDir(root, { tenant: id.tenant, domain: id.domain })}/${id.domain}.domain.yaml`;
  if (!id.product) throw new Error("A product level file needs a product");
  return `${productDir(root, { tenant: id.tenant, domain: id.domain, product: id.product })}/${id.product}.product.yaml`;
}

const PAYLOAD_SUFFIX: Record<string, string> = {
  avro: ".schema.avsc", "json-schema": ".schema.json", protobuf: ".proto",
  // Each SQL dialect keeps its own file: two datastores of one schema never write the same path.
  bigquery: ".bigquery.sql", postgresql: ".postgresql.sql", spanner: ".spanner.sql", openapi3: ".openapi.yaml",
};
/** The physical payload file of a schema version, relative to its version directory. */
export function payloadFileName(schema: string, format: string): string {
  return `${schema}${PAYLOAD_SUFFIX[format] ?? `.${seg(format)}`}`;
}
/** `generated/asyncapi/<schema>.event.yaml`: like generated code, the generated AsyncAPI sits in a folder of its kind. */
export const eventFileName = (schema: string) => `${GENERATED_DIR}/asyncapi/${schema}.event.yaml`;
export const exampleFileName = (schema: string) => `${schema}.example.yaml`;

// ── Event version inputs (spec 2026-11-18-event-version-inputs-design.md): one event = one topic, N messages ──
const EVENT_PAYLOAD_SUFFIX: Record<string, string> = { avro: ".schema.avsc", "json-schema": ".schema.json" };
/** The file-name segment of a message key: the key as written (`AccountOpened` → `AccountOpened`). */
export const messageSegment = (key: string) => layoutName(key);
const eventBase = (event: string, message?: string) => (message ? `${event}.${message}` : event);
function eventSuffix(format: string): string {
  const suffix = EVENT_PAYLOAD_SUFFIX[format];
  if (!suffix) throw new Error(`Events delivered to Git use Avro or JSON Schema 2020-12, not ${format}`);
  return suffix;
}
/** `<event>.schema.<ext>` for a single-message event, `<event>.<message>.schema.<ext>` for one of several. */
export const eventPayloadFileName = (event: string, format: string, message?: string) => `${eventBase(event, message)}${eventSuffix(format)}`;
export const eventHeadersFileName = (event: string, message?: string) => `${eventBase(event, message)}.headers.schema.json`;
export const eventKeyFileName = (event: string, format: string, message?: string) => `${eventBase(event, message)}.key${eventSuffix(format)}`;
export const eventMetadataFileName = (event: string) => `${event}.metadata.yaml`;
export const eventExampleFileName = (event: string, message?: string) => `${eventBase(event, message)}.example.yaml`;
/** Logical sources: `.superschema/<schema>.tsp` (TypeSpec) or `.superschema/<schema>.superschema.yaml` (canonical document). */
export function logicalSourceName(schema: string, kind: "tsp" | "superschema"): string {
  return `${LOGICAL_DIR}/${schema}.${kind === "tsp" ? "tsp" : "superschema.yaml"}`;
}
/** `generated/<language>[/<role>]`, lower-cased. */
export function generatedLanguageDir(language: string, role?: string): string {
  const slug = (v: string) => seg(v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
  return [GENERATED_DIR, slug(language), ...(role ? [slug(role)] : [])].join("/");
}

const KIND_DIRS: Record<string, string> = {
  Entity: "entities", Event: "events", Trait: "traits", Enum: "enums", Scalar: "scalars", Union: "unions", Service: "services", Interface: "interfaces", Model: "models", Decorator: "decorators",
};
/** Directory of the owning level (tenant, domain or product) of a shared type. */
export function ownerDir(root: string | undefined, owner: { tenant: string; domain?: string | null; product?: string | null }): string {
  if (owner.product && !owner.domain) throw new Error("A product owner needs its domain");
  if (owner.domain && owner.product) return productDir(root, { tenant: owner.tenant, domain: owner.domain, product: owner.product });
  if (owner.domain) return domainDir(root, { tenant: owner.tenant, domain: owner.domain });
  return tenantDir(root, owner);
}
/** Shared logical types never produce a physical file: `<owner>/.superschema/<kinds>/<slug>/<version>/<slug>.superschema.yaml`. */
export function sharedTypePath(root: string | undefined, owner: { tenant: string; domain?: string | null; product?: string | null }, kind: string, slug: string, version: string): string {
  const dir = KIND_DIRS[kind];
  if (!dir) throw new Error(`${kind} is not a shared type kind`);
  return `${ownerDir(root, owner)}/${LOGICAL_DIR}/${dir}/${schemaSeg(slug)}/${contractVersion.parse(version)}/${slug}.superschema.yaml`;
}
/** Deployed-state manifest written by promotion PRs: `<product dir>/.superschema/environments/<environment>.json`. Bookkeeping, not configuration. */
export function environmentManifestPath(root: string | undefined, owner: { tenant: string; domain: string; product: string }, environment: string): string {
  return `${ownerDir(root, owner)}/${LOGICAL_DIR}/environments/${environment.replace(/[^a-zA-Z0-9_-]/g, "-")}.json`;
}
