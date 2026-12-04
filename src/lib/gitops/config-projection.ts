/**
 * Projects a Git-mode tenant's `.config/*.yaml` files into today's database rows (the read model every service already uses).
 * Runs inside the projection transaction of a synchronization, so it passes the Git-mode write guard and rolls back with it.
 * Idempotent: a second run over the same files changes nothing (revisions bump only when a row changes).
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { equal } from "./canonical";
import type { ConfigFile } from "./config-files";
import { DEFAULT_ENVIRONMENTS } from "./config-validate";
import { ProductSettingsSchema, type CanonicalDocument } from "./contracts";
import { schemaFileOwner, type SchemaFile } from "./source-files";

type Tx = Prisma.TransactionClient;
type Json = Prisma.InputJsonValue;
const j = (v: unknown) => JSON.parse(JSON.stringify(v)) as Json;
const nullable = (v: unknown) => (v === undefined || v === null ? Prisma.DbNull : j(v));

/** The package overrides one schema (entity or event) has in Git; no entry means none. */
export type SchemaPackages = { entityId?: string; eventSpecId?: string; packages: Record<string, string> };
export type ProjectionContext = {
  /** Author of rows the projection creates. */
  userId: string;
  /** The binding whose files these are: owner of `gitDefaults` and of product settings the projection creates. */
  bindingId: string;
  /** The tenant has configuration rows but no config file was ever indexed: leave every row as it is (the files are not exported yet). */
  unexported?: boolean;
  /** False for a product-only binding: it carries no tenant files, so tenant-level rows are left alone. */
  tenantLevel?: boolean;
  schemas?: SchemaPackages[];
  /** Products whose workflow.yaml existed at the previous sync: one that is gone now has its settings reset; one never there is left as the app set it. */
  hadProductFile?: ReadonlySet<string>;
};

const one = <K extends ConfigFile["kind"]>(configs: ConfigFile[], kind: K) =>
  configs.find((c) => c.kind === kind && !c.owner.product) as ConfigFile<K> | undefined;

/** Resolve each schema directory to the entity or event it holds (directory = entity slug, or event name as written). */
export function schemaPackages(base: string, documents: CanonicalDocument[], files: SchemaFile[], failed: string[] = []): SchemaPackages[] {
  const out = new Map<string, SchemaPackages>();
  for (const d of documents) {
    if (d.kind !== "Entity" && d.kind !== "Event") continue;
    const { tenantSlug, domainSlug, productSlug } = d.scope;
    if (!domainSlug || !productSlug) continue;
    const names = [d.spec.record.slug, d.spec.record.name].filter((n): n is string => typeof n === "string");
    const file = files.find((f) => f.tenant === tenantSlug && f.domain === domainSlug && f.product === productSlug && names.includes(f.schema));
    const broken = failed.some((p) => {
      const o = schemaFileOwner(base, p);
      return o && o.tenant === tenantSlug && o.domain === domainSlug && o.product === productSlug && names.includes(o.schema);
    });
    if (broken) continue;
    out.set(`${d.kind}:${d.id}`, { ...(d.kind === "Entity" ? { entityId: d.id } : { eventSpecId: d.id }), packages: file?.packages ?? {} });
  }
  return [...out.values()];
}

async function environments(tx: Tx, tenantId: string, configs: ConfigFile[]) {
  const file = one(configs, "Environments");
  const list = file?.body.environments ?? DEFAULT_ENVIRONMENTS.map((name) => ({ name, details: undefined }));
  const details = Object.fromEntries(list.flatMap((e) => (e.details ? [[e.name, e.details]] : [])));
  await tx.tenant.update({ where: { id: tenantId }, data: { deploymentEnvironments: list.map((e) => e.name), deploymentEnvironmentDetails: j(details) } });
}

async function connections(tx: Tx, tenantId: string, configs: ConfigFile[], userId: string) {
  const defined = one(configs, "Connections")?.body.connections ?? {};
  for (const [name, c] of Object.entries(defined)) {
    const row = await tx.deploymentConnection.findUnique({ where: { tenantId_name: { tenantId, name } } });
    const data = { method: c.method, config: j(c.config), credentialRef: c.credentialRef ?? null, credentials: null, active: true };
    if (row?.system) continue;
    if (!row) await tx.deploymentConnection.create({ data: { ...data, tenantId, name, createdBy: userId } });
    else if (row.method !== c.method || !equal(row.config, c.config) || row.credentialRef !== (c.credentialRef ?? null) || row.credentials !== null || !row.active)
      await tx.deploymentConnection.update({ where: { id: row.id }, data: { ...data, revision: row.revision + 1 } });
  }
  return Object.keys(defined);
}

/**
 * Removed connections go after workflows are repointed: a row a run or workflow still references is deactivated, not deleted.
 * Every connection that is not `system` (the app's own repository connection) belongs to the files, wherever it was made.
 */
async function retireConnections(tx: Tx, tenantId: string, kept: string[]) {
  for (const row of await tx.deploymentConnection.findMany({ where: { tenantId, system: false, name: { notIn: kept } } })) {
    const used = (await tx.deploymentRun.count({ where: { connectionId: row.id } })) + (await tx.deploymentWorkflow.count({ where: { connectionId: row.id } }));
    if (used) await tx.deploymentConnection.update({ where: { id: row.id }, data: { active: false } });
    else await tx.deploymentConnection.delete({ where: { id: row.id } });
  }
}

type WorkflowBody = ConfigFile<"Workflows">["body"]["workflows"][string];
/** Upsert one scope's workflows (`productId` null = the tenant's), drop the unlisted, and return the id of each by name. */
async function workflows(tx: Tx, tenantId: string, productId: string | null, defined: Record<string, WorkflowBody>, fallback: string | undefined, userId: string, warnings: string[]) {
  const scope = { tenantId, productId, entityId: null };
  // A file that names a default displaces any other default, the app's own included (one default per scope); without one, only files' rows are reset.
  await tx.deploymentWorkflow.updateMany({ where: { ...scope, isDefault: true, name: { not: fallback ?? "" }, ...(fallback === undefined ? { system: false } : {}) }, data: { isDefault: false } });
  const ids = new Map<string, string>();
  for (const [name, w] of Object.entries(defined)) {
    const connection = await tx.deploymentConnection.findUnique({ where: { tenantId_name: { tenantId, name: w.connection } } });
    if (!connection) { warnings.push(`Workflow "${name}" was not projected: connection "${w.connection}" is not defined`); continue; }
    const data = {
      connectionId: connection.id, format: w.targets[0] ?? "", supportedTargets: w.targets, environment: w.environment,
      settings: j(w.settings), active: true, isDefault: fallback === name,
    };
    const row = await tx.deploymentWorkflow.findFirst({ where: { ...scope, name } });
    if (row?.system) continue;
    const unchanged = row && row.connectionId === data.connectionId && row.format === data.format && row.environment === data.environment && row.active && row.isDefault === data.isDefault &&
      equal(row.supportedTargets, data.supportedTargets) && equal(row.settings, w.settings);
    const saved = unchanged
      ? row
      : row
        ? await tx.deploymentWorkflow.update({ where: { id: row.id }, data: { ...data, revision: row.revision + 1 } })
        : await tx.deploymentWorkflow.create({ data: { ...data, ...scope, name, createdBy: userId } });
    ids.set(name, saved.id);
  }
  for (const row of await tx.deploymentWorkflow.findMany({ where: { ...scope, name: { notIn: [...ids.keys()] }, system: false } })) {
    const used = (await tx.deploymentRun.count({ where: { workflowId: row.id } })) + (await tx.productGitSettings.count({ where: { workflowId: row.id } }));
    if (used) await tx.deploymentWorkflow.update({ where: { id: row.id }, data: { active: false, isDefault: false } });
    else await tx.deploymentWorkflow.delete({ where: { id: row.id } });
  }
  return ids;
}

/**
 * A product without a workflow.yaml is configured like a newly bootstrapped one (content-store.ts `bootstrap`): the stages and targets
 * of the tenant's saved workflow defaults, else one stage per environment, the first on the binding's branch; no repository overrides;
 * the app's own same-repository workflow.
 */
async function resetProductSettings(tx: Tx, tenantId: string, productId: string) {
  const row = await tx.productGitSettings.findUnique({ where: { productId } });
  if (!row) return;
  const root = await tx.tenantGitBinding.findFirst({ where: { tenantId, productId: null } });
  const defaults = ProductSettingsSchema.safeParse(root?.workflowDefaults);
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { deploymentEnvironments: true } });
  const stages = defaults.success
    ? defaults.data.stages
    : tenant.deploymentEnvironments.map((name, i) => ({ name, branch: i === 0 ? (root?.branch ?? "main") : name.toLowerCase().replace(/[^a-z0-9-]/g, "-") }));
  const own = await tx.deploymentWorkflow.findFirst({ where: { tenantId, productId, system: true, active: true } });
  await tx.productGitSettings.update({
    where: { productId },
    data: { stages: j(stages), targets: j(defaults.success ? defaults.data.targets : []), workflowId: own?.id ?? null, repositoryUrl: null, installationId: null, branch: null, basePath: null },
  });
}

async function productWorkflows(tx: Tx, tenantId: string, configs: ConfigFile[], products: Map<string, string>, ctx: ProjectionContext, warnings: string[]) {
  for (const [slugPath, productId] of products) {
    const file = configs.find((c): c is ConfigFile<"ProductWorkflow"> => c.kind === "ProductWorkflow" && [c.owner.tenant, c.owner.domain, c.owner.product].join("/") === slugPath);
    const own = await workflows(tx, tenantId, productId, file?.body.workflows ?? {}, file?.body.workflow, ctx.userId, warnings);
    if (!file) { if (ctx.hadProductFile?.has(productId)) await resetProductSettings(tx, tenantId, productId); continue; }
    const chosen = file.body.workflow;
    // No `workflow:` means the product's own system (same-repository) workflow when it has one, like a reset product.
    const workflowId = chosen === undefined ? ((await tx.deploymentWorkflow.findFirst({ where: { tenantId, productId, system: true, active: true } }))?.id ?? null) : (own.get(chosen) ?? (await tx.deploymentWorkflow.findFirst({ where: { tenantId, productId: null, entityId: null, name: chosen, active: true } }))?.id ?? null);
    const repo = file.body.repository;
    const data = {
      stages: j(file.body.stages), targets: j(file.body.targets), workflowId,
      repositoryUrl: repo?.url ?? null, installationId: repo?.installationId ?? null, branch: repo?.branch ?? null, basePath: repo?.basePath ?? null,
    };
    const row = await tx.productGitSettings.findUnique({ where: { productId } });
    if (row) await tx.productGitSettings.update({ where: { productId }, data });
    else await tx.productGitSettings.create({ data: { ...data, productId, tenantId, bindingId: ctx.bindingId } });
  }
}

const display = (v: { displayColor: string; bgColor: string; textColor: string; description?: string; sortOrder?: number }) => ({
  displayColor: v.displayColor, bgColor: v.bgColor, textColor: v.textColor, description: v.description ?? "", sortOrder: v.sortOrder ?? 0, isSystem: false,
});

/** The tenant's own tiers, created or updated (never removed). Runs before the level documents so a product can name a tier added in the same sync. */
export async function projectTiers(tx: Tx, tenantId: string, configs: ConfigFile[]) {
  for (const [name, v] of Object.entries(one(configs, "Governance")?.body.tiers ?? {}))
    await tx.productTier.upsert({ where: { tenantId_name: { tenantId, name } }, create: { ...display(v), tenantId, name }, update: display(v) });
}

async function governance(tx: Tx, tenantId: string, configs: ConfigFile[]) {
  const body = one(configs, "Governance")?.body;
  const tiers = body?.tiers ?? {};
  await projectTiers(tx, tenantId, configs);
  for (const row of await tx.productTier.findMany({ where: { tenantId, name: { notIn: Object.keys(tiers) } } }))
    if (!(await tx.product.count({ where: { tierId: row.id } }))) await tx.productTier.delete({ where: { id: row.id } });
  const classes = body?.classifications ?? {};
  for (const [name, v] of Object.entries(classes)) {
    const data = { ...display(v), classNumber: v.classNumber };
    await tx.classificationLevel.upsert({ where: { tenantId_name: { tenantId, name } }, create: { ...data, tenantId, name }, update: data });
  }
  for (const row of await tx.classificationLevel.findMany({ where: { tenantId, name: { notIn: Object.keys(classes) } } })) {
    const used = (await tx.field.count({ where: { classification: row.name, entity: { tenantId } } })) + (await tx.fieldDictionaryEntry.count({ where: { tenantId, classification: row.name } }));
    if (!used) await tx.classificationLevel.delete({ where: { id: row.id } });
  }
  await tx.tenant.update({ where: { id: tenantId }, data: { schemaPolicy: j(body?.schemaPolicy ?? {}), eventAuthoring: j(body?.eventAuthoring ?? {}) } });
}

async function attributes(tx: Tx, tenantId: string, configs: ConfigFile[]) {
  const defined = one(configs, "Attributes")?.body.attributes ?? {};
  await tx.metadataAttributeDefinition.deleteMany({ where: { tenantId, key: { notIn: Object.keys(defined) } } });
  for (const [key, a] of Object.entries(defined)) {
    const data = {
      label: a.label, description: a.description ?? "", valueSchema: j(a.valueSchema), targets: a.targets, scope: a.scope ?? "schema",
      placement: a.placement ?? "field", derive: nullable(a.derive), requiredWhen: a.requiredWhen ?? "never", pack: a.pack ?? null,
      protobufOptionNumber: a.protobufOptionNumber ?? null,
    };
    await tx.metadataAttributeDefinition.upsert({ where: { tenantId_key: { tenantId, key } }, create: { ...data, tenantId, key }, update: data });
  }
}

async function dictionary(tx: Tx, tenantId: string, configs: ConfigFile[], warnings: string[]) {
  const defined = one(configs, "Dictionary")?.body.entries ?? {};
  await tx.fieldDictionaryEntry.deleteMany({ where: { tenantId, name: { notIn: Object.keys(defined) } } });
  for (const [name, e] of Object.entries(defined)) {
    const concept = e.concept === undefined ? null : await tx.businessConcept.findUnique({ where: { name: e.concept } });
    if (e.concept !== undefined && !concept) warnings.push(`Dictionary entry "${name}": business concept "${e.concept}" does not exist`);
    const data = {
      aliases: e.aliases ?? [], type: e.type, description: e.description ?? "", classification: e.classification ?? null, attributes: j(e.attributes ?? {}),
      conceptId: concept?.id ?? null, precision: e.precision ?? null, scale: e.scale ?? null, maxLength: e.maxLength ?? null,
    };
    await tx.fieldDictionaryEntry.upsert({ where: { tenantId_name: { tenantId, name } }, create: { ...data, tenantId, name }, update: data });
  }
}

async function webhooks(tx: Tx, tenantId: string, configs: ConfigFile[]) {
  const defined = one(configs, "Webhooks")?.body.webhooks ?? {};
  await tx.webhookEndpoint.deleteMany({ where: { tenantId, name: { not: null, notIn: Object.keys(defined) } } });
  for (const [name, w] of Object.entries(defined)) {
    const data = { url: w.url, events: w.events, active: w.active, secret: null, secretRef: w.secretRef ?? null };
    await tx.webhookEndpoint.upsert({ where: { tenantId_name: { tenantId, name } }, create: { ...data, tenantId, name }, update: data });
  }
}

async function codegenPackages(tx: Tx, tenantId: string, schemas: SchemaPackages[], userId: string) {
  for (const s of schemas) {
    const owner = s.entityId ? { entityId: s.entityId } : { eventSpecId: s.eventSpecId };
    await tx.codegenPackageOverride.deleteMany({ where: { ...owner, language: { notIn: Object.keys(s.packages) } } });
    for (const [language, packageName] of Object.entries(s.packages)) {
      const row = await tx.codegenPackageOverride.findFirst({ where: { ...owner, language } });
      if (!row) await tx.codegenPackageOverride.create({ data: { ...owner, tenantId, language, packageName, updatedBy: userId } });
      else if (row.packageName !== packageName) await tx.codegenPackageOverride.update({ where: { id: row.id }, data: { packageName, updatedBy: userId } });
    }
  }
}

/**
 * `configs` are the tenant's valid config files (a skipped file's previous body stands in for it); `products` maps `tenant/domain/product`
 * slugs to product ids. Returns warnings (a referenced secret that is not set yet); never fails for them.
 */
export async function projectConfiguration(
  tx: Tx,
  tenantId: string,
  configs: ConfigFile[],
  products: Map<string, string>,
  ctx: ProjectionContext,
): Promise<{ warnings: string[] }> {
  const warnings: string[] = [];
  if (ctx.unexported) warnings.push("Configuration has not been exported to Git yet");
  else if (ctx.tenantLevel !== false) {
    await environments(tx, tenantId, configs);
    const kept = await connections(tx, tenantId, configs, ctx.userId);
    const file = one(configs, "Workflows");
    await workflows(tx, tenantId, null, file?.body.workflows ?? {}, file?.body.default, ctx.userId, warnings);
    await tx.tenant.update({ where: { id: tenantId }, data: { deploymentTargetMethods: j(file?.body.targetMethods ?? {}) } });
    await tx.tenantGitBinding.update({ where: { id: ctx.bindingId }, data: { workflowDefaults: j(file?.body.gitDefaults ?? {}) } });
    await governance(tx, tenantId, configs);
    await attributes(tx, tenantId, configs);
    await dictionary(tx, tenantId, configs, warnings);
    await webhooks(tx, tenantId, configs);
    await productWorkflows(tx, tenantId, configs, products, ctx, warnings);
    await retireConnections(tx, tenantId, kept);
    const refs = [
      ...Object.values(one(configs, "Connections")?.body.connections ?? {}).flatMap((c) => (c.credentialRef ? [c.credentialRef] : [])),
      ...Object.values(one(configs, "Webhooks")?.body.webhooks ?? {}).flatMap((w) => (w.secretRef ? [w.secretRef] : [])),
    ];
    const known = new Set((await tx.tenantSecret.findMany({ where: { tenantId }, select: { name: true } })).map((s) => s.name));
    for (const name of new Set(refs)) if (!known.has(name)) warnings.push(`Secret "${name}" is not set`);
  } else await productWorkflows(tx, tenantId, configs, products, ctx, warnings);
  await codegenPackages(tx, tenantId, ctx.schemas ?? [], ctx.userId);
  return { warnings };
}

/** Names a file may not take: the app's own rows (`system`) hold them. Reported per file, which is then skipped. */
export async function reservedNameProblems(db: Tx | PrismaClient, tenantId: string, configs: ConfigFile[], products: Map<string, string>): Promise<{ path: string; message: string }[]> {
  const out: { path: string; message: string }[] = [];
  const connections = new Set((await db.deploymentConnection.findMany({ where: { tenantId, system: true }, select: { name: true } })).map((c) => c.name));
  const system = await db.deploymentWorkflow.findMany({ where: { tenantId, system: true }, select: { name: true, productId: true } });
  for (const c of configs) {
    if (c.kind === "Connections")
      for (const name of Object.keys((c as ConfigFile<"Connections">).body.connections)) if (connections.has(name)) out.push({ path: c.path, message: `${name} is reserved for the GitOps repository connection` });
    const defined = c.kind === "Workflows" || c.kind === "ProductWorkflow" ? Object.keys((c as ConfigFile<"Workflows">).body.workflows ?? {}) : [];
    const productId = c.owner.product ? (products.get([c.owner.tenant, c.owner.domain, c.owner.product].join("/")) ?? null) : null;
    for (const name of defined) if (system.some((w) => w.name === name && w.productId === productId)) out.push({ path: c.path, message: `${name} is reserved for the GitOps repository workflow` });
  }
  return out;
}
