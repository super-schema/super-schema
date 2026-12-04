/**
 * Hierarchy identity in level files: `<slug>.tenant.yaml` / `<slug>.domain.yaml` / `<slug>.product.yaml` carry the Tenant, Domain
 * and Product ids and settings, so the repository alone defines the hierarchy. Pure: no I/O.
 */
import { parse } from "yaml";
import { yamlSyntaxMessage } from "./config-files";
import { CanonicalSchema, type CanonicalDocument, type Scope } from "./contracts";
import { mergeLevelFile, renderLevelFile, type LevelFileKind } from "@/lib/repository-layout/level-files";
import { levelFilePath as positionalPath } from "@/lib/repository-layout/paths";

type Level = "tenant" | "domain" | "product";
type LevelOwner = { tenant: string; domain?: string; product?: string };
const KIND: Record<Level, "Tenant" | "Domain" | "Product"> = { tenant: "Tenant", domain: "Domain", product: "Product" };
const LEVELS: Level[] = ["tenant", "domain", "product"];

/** The level and slugs of a level file path, or undefined when it is not one (file slug must equal its directory). */
function locate(base: string, path: string): { level: Level; owner: LevelOwner } | undefined {
  const prefix = base ? `${base}/` : "";
  if (prefix && !path.startsWith(prefix)) return undefined;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length < 2 || parts.length > 4) return undefined;
  const level = LEVELS[parts.length - 2];
  const dirs = parts.slice(0, -1);
  if (dirs.some((d) => !d)) return undefined;
  if (parts[parts.length - 1] !== `${dirs[dirs.length - 1]}.${level}.yaml`) return undefined;
  return { level, owner: { tenant: dirs[0], domain: dirs[1], product: dirs[2] } };
}

export function isLevelFilePath(base: string, path: string): boolean {
  return locate(base, path) !== undefined;
}

export function levelFilePath(base: string, owner: LevelOwner): string {
  const level: Level = owner.product ? "product" : owner.domain ? "domain" : "tenant";
  return positionalPath(base || undefined, level, owner);
}

type Raw = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
const compact = (o: Raw): Raw => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ""));

function record(level: Level, raw: Raw, id: string, slug: string): Raw {
  const owners = (raw.owners && typeof raw.owners === "object" ? raw.owners : {}) as Raw;
  const base = { id, name: text(raw.name) ?? slug, slug, description: text(raw.description) };
  if (level === "tenant") return compact(base);
  if (level === "domain") return compact({ ...base, policyTemplate: raw.policyTemplate });
  return compact({
    ...base,
    tierName: text(raw.tier),
    ownerTeam: text(owners.team),
    engineeringLead: text(owners.engineeringLead),
    manager: text(owners.manager),
    teamEmails: raw.teamEmails,
    compatibilityMode: raw.compatibilityMode,
  });
}

export type ParsedLevelDocument = { path: string; content: string; document: CanonicalDocument };

/** Two passes in hierarchy order: tenants, then domains (scope from the parent tenant's `id`), then products. */
export function parseLevelFiles(base: string, files: { path: string; content: string }[]) {
  const documents: ParsedLevelDocument[] = [];
  const errors: { path: string; message: string }[] = [];
  const byDir = new Map<string, CanonicalDocument>();
  const located = files.flatMap((f) => { const l = locate(base, f.path); return l ? [{ ...f, ...l }] : []; });
  const dirOf = (path: string) => path.split("/").slice(0, -1).join("/");
  for (const level of LEVELS) {
    for (const f of located.filter((l) => l.level === level)) {
      const fail = (message: string) => void errors.push({ path: f.path, message });
      let raw: unknown;
      try { raw = parse(f.content); } catch (e) { fail(yamlSyntaxMessage(e)); continue; }
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) { fail("Level file must be a mapping"); continue; }
      const data = raw as Raw;
      const id = text(data.id);
      if (!id) { fail("Level file needs an id"); continue; }
      const { tenant, domain, product } = f.owner;
      const parent = level === "tenant" ? undefined : byDir.get(dirOf(dirOf(f.path)));
      if (level !== "tenant" && !parent) { fail("Parent level file is missing"); continue; }
      const scope: Scope = { ...(parent?.scope ?? { tenantId: id, tenantSlug: tenant }) };
      if (level === "domain") { scope.domainId = id; scope.domainSlug = domain; }
      if (level === "product") { scope.productId = id; scope.productSlug = product; }
      const rec = record(level, data, id, (level === "tenant" ? tenant : level === "domain" ? domain : product)!);
      if (level === "domain") rec.tenantId = scope.tenantId;
      if (level === "product") rec.domainId = scope.domainId!;
      const parsed = CanonicalSchema.safeParse({
        apiVersion: "superschema.io/v1", kind: KIND[level], id, scope,
        owners: Array.isArray(data.codeowners) ? data.codeowners : [],
        references: [], spec: { record: rec, children: {} },
      });
      if (!parsed.success) { fail(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")); continue; }
      byDir.set(dirOf(f.path), parsed.data);
      documents.push({ path: f.path, content: f.content, document: parsed.data });
    }
  }
  return { documents, errors };
}

/**
 * Render a level document as its level file, merged into `existing` so unknown keys, comments and order survive. With
 * `authoritative` (GitOps writes) a managed key the document no longer sets is removed from the file; deployment PRs leave it.
 */
export function renderLevelDocument(d: CanonicalDocument, existing?: string, options: { authoritative?: boolean } = {}): string {
  const kind = d.kind as LevelFileKind;
  const r = d.spec.record;
  const body: Raw = { id: d.id, name: r.name, description: r.description, codeowners: d.owners };
  if (kind === "Domain") body.policyTemplate = r.policyTemplate;
  if (kind === "Product") {
    body.owners = { team: r.ownerTeam, engineeringLead: r.engineeringLead, manager: r.manager };
    body.tier = r.tierName;
    body.teamEmails = r.teamEmails;
    body.compatibilityMode = r.compatibilityMode;
  }
  const s = d.scope;
  const path = levelFilePath("", {
    tenant: s.tenantSlug,
    domain: kind === "Tenant" ? undefined : s.domainSlug,
    product: kind === "Product" ? s.productSlug : undefined,
  });
  return mergeLevelFile(existing, renderLevelFile(kind, body), kind, path, options.authoritative);
}
