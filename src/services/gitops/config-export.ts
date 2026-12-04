/**
 * Bootstrap export: a Git-mode tenant's configuration rows as `.config/*.yaml` files, with the sealed credentials of connections and
 * webhooks opened for the tenant secret store (files only ever name a secret). Only kinds that differ from install defaults are written,
 * but every product that has workflow settings gets a `workflow.yaml` (so Git owns its settings once the bootstrap merges). Rows the app
 * made itself (`system`) are never exported. Reads only; the caller stores the secrets and names the unnamed webhooks.
 */
import type { Prisma } from "@/generated/prisma/client";
import { openSecret } from "@/lib/crypto/secret-box";
import { configPath, serializeConfigFile, type ConfigBodies, type ConfigKind, type ConfigOwner } from "@/lib/gitops/config-files";
import { DEFAULT_ENVIRONMENTS } from "@/lib/gitops/config-validate";
import { secretNameFor } from "@/services/deployments/config-in-git";

type Db = Prisma.TransactionClient;
type Json = Record<string, never>;
type WorkflowEntry = ConfigBodies["Workflows"]["workflows"][string];
const object = (v: unknown): Record<string, never> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, never>) : {});
const filled = (v: unknown): boolean => Object.keys(object(v)).length > 0;
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export type ExportedConfiguration = {
  files: { path: string; content: string }[];
  secrets: { name: string; value: string }[];
  /** Unnamed webhook endpoints and the name the file keys each by; the caller writes these names onto the rows. */
  webhookNames: { id: string; name: string }[];
};

/** A webhook's file key: its name, else its URL's host (lowercase letters, digits, hyphens), made unique among `used`. */
function webhookKey(url: string, used: Set<string>): string {
  let host = "webhook";
  try {
    host = new URL(url).hostname;
  } catch { /* an unparseable URL keeps the generic name */ }
  const base = host.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "webhook";
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
  used.add(name);
  return name;
}

/** Allocates secret names for sealed values: an existing secret already holding the same value is reused, so a repeated export is stable. */
async function secretAllocator(db: Db, tenantId: string, taken: Set<string>) {
  const stored = new Map((await db.tenantSecret.findMany({ where: { tenantId } })).map((s) => [s.name, s.value]));
  const secrets: { name: string; value: string }[] = [];
  return {
    secrets,
    allocate(name: string, value: string): string {
      const base = secretNameFor(name);
      const held = stored.get(base);
      const reusable = held !== undefined && !taken.has(base) && openSecret(held, "TenantSecret.value") === value;
      const chosen = reusable ? base : secretNameFor(name, new Set([...stored.keys(), ...taken]));
      taken.add(chosen);
      secrets.push({ name: chosen, value });
      return chosen;
    },
  };
}

export async function exportTenantConfiguration(db: Db, tenantId: string, base: string): Promise<ExportedConfiguration> {
  const tenant = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const root = await db.tenantGitBinding.findFirst({ where: { tenantId, productId: null } });
  const files: ExportedConfiguration["files"] = [];
  const put = <K extends ConfigKind>(owner: ConfigOwner, kind: K, body: ConfigBodies[K]) =>
    files.push({ path: configPath(base, owner, kind), content: serializeConfigFile({ kind, body }) });
  const owner: ConfigOwner = { tenant: tenant.slug };

  const connectionRows = await db.deploymentConnection.findMany({ where: { tenantId, system: false, active: true }, orderBy: { name: "asc" } });
  const webhookRows = await db.webhookEndpoint.findMany({ where: { tenantId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  // Refs rows already hold stay theirs; new secret names avoid every ref and stored secret.
  const taken = new Set<string>([
    ...connectionRows.flatMap((c) => (c.credentialRef ? [c.credentialRef] : [])),
    ...webhookRows.flatMap((w) => (w.secretRef ? [w.secretRef] : [])),
  ]);
  const allocator = await secretAllocator(db, tenantId, taken);

  const environments = tenant.deploymentEnvironments.map((name) => {
    const details = object(object(tenant.deploymentEnvironmentDetails)[name]);
    return filled(details) ? { name, details: plain(details) as Json } : { name };
  });
  if (environments.map((e) => e.name).join("\n") !== DEFAULT_ENVIRONMENTS.join("\n") || environments.some((e) => "details" in e)) put(owner, "Environments", { environments });

  const connections: ConfigBodies["Connections"]["connections"] = {};
  for (const c of connectionRows) {
    // A connection with no stored credentials is still carried (without a ref) so its row and its workflows survive the merge.
    let credentialRef = c.credentialRef ?? undefined;
    if (!credentialRef && c.credentials !== null) credentialRef = allocator.allocate(c.name, openSecret(c.credentials, "DeploymentConnection.credentials"));
    connections[c.name] = { method: c.method, config: plain(object(c.config)) as Json, ...(credentialRef ? { credentialRef } : {}) };
  }
  if (filled(connections)) put(owner, "Connections", { connections });

  const workflowEntry = (w: { connectionId: string; format: string; supportedTargets: string[]; environment: string; settings: unknown }): WorkflowEntry | undefined => {
    const connection = connectionRows.find((c) => c.id === w.connectionId);
    if (!connection || !(connection.name in connections)) return undefined;
    const targets = [w.format, ...w.supportedTargets.filter((t) => t !== w.format)].filter(Boolean);
    return { connection: connection.name, environment: w.environment, targets, settings: plain(object(w.settings)) as Json };
  };
  const workflowRows = await db.deploymentWorkflow.findMany({ where: { tenantId, entityId: null, system: false, active: true }, orderBy: { name: "asc" } });
  const tenantWorkflows: Record<string, WorkflowEntry> = {};
  let chosen: string | undefined;
  for (const w of workflowRows.filter((r) => r.productId === null)) {
    const entry = workflowEntry(w);
    if (!entry) continue;
    tenantWorkflows[w.name] = entry;
    if (w.isDefault) chosen = w.name;
  }
  const targetMethods = object(tenant.deploymentTargetMethods);
  const gitDefaults = object(root?.workflowDefaults);
  if (filled(tenantWorkflows) || filled(targetMethods) || filled(gitDefaults))
    put(owner, "Workflows", {
      workflows: tenantWorkflows,
      ...(chosen ? { default: chosen } : {}),
      ...(filled(targetMethods) ? { targetMethods: plain(targetMethods) } : {}),
      ...(filled(gitDefaults) ? { gitDefaults: plain(gitDefaults) } : {}),
    });

  const display = (r: { displayColor: string; bgColor: string; textColor: string; description: string; sortOrder: number }) => ({
    displayColor: r.displayColor, bgColor: r.bgColor, textColor: r.textColor, sortOrder: r.sortOrder, ...(r.description ? { description: r.description } : {}),
  });
  const tiers = await db.productTier.findMany({ where: { tenantId }, orderBy: { name: "asc" } });
  const classes = await db.classificationLevel.findMany({ where: { tenantId }, orderBy: { name: "asc" } });
  const schemaPolicy = object(tenant.schemaPolicy);
  const eventAuthoring = object(tenant.eventAuthoring);
  if (tiers.length || classes.length || filled(schemaPolicy) || filled(eventAuthoring))
    put(owner, "Governance", {
      ...(tiers.length ? { tiers: Object.fromEntries(tiers.map((t) => [t.name, display(t)])) } : {}),
      ...(classes.length ? { classifications: Object.fromEntries(classes.map((c) => [c.name, { ...display(c), classNumber: c.classNumber }])) } : {}),
      ...(filled(schemaPolicy) ? { schemaPolicy: plain(schemaPolicy) } : {}),
      ...(filled(eventAuthoring) ? { eventAuthoring: plain(eventAuthoring) } : {}),
    });

  const definitions = await db.metadataAttributeDefinition.findMany({ where: { tenantId }, orderBy: { key: "asc" } });
  if (definitions.length) {
    // Numbers handed out below the counter that no attribute holds any more were released: the file keeps them reserved.
    const next = (await db.metadataAttributeCounter.findUnique({ where: { tenantId } }))?.nextProtobufOption ?? 50000;
    const held = new Set(definitions.flatMap((d) => (d.protobufOptionNumber === null ? [] : [d.protobufOptionNumber])));
    const reserved: number[] = [];
    for (let n = 50000; n < next; n++) if (!held.has(n)) reserved.push(n);
    put(owner, "Attributes", {
      attributes: Object.fromEntries(
        definitions.map((d) => [
          d.key,
          {
            label: d.label, valueSchema: plain(d.valueSchema) as never, targets: d.targets, scope: d.scope, placement: d.placement, requiredWhen: d.requiredWhen,
            ...(d.description ? { description: d.description } : {}),
            ...(d.derive !== null ? { derive: plain(d.derive) as never } : {}),
            ...(d.pack ? { pack: d.pack } : {}),
            ...(d.protobufOptionNumber !== null ? { protobufOptionNumber: d.protobufOptionNumber } : {}),
          },
        ]),
      ),
      reserved,
    });
  }

  const entries = await db.fieldDictionaryEntry.findMany({ where: { tenantId }, orderBy: { name: "asc" } });
  const concepts = new Map((await db.businessConcept.findMany({ where: { id: { in: entries.flatMap((e) => (e.conceptId ? [e.conceptId] : [])) } } })).map((c) => [c.id, c.name]));
  if (entries.length)
    put(owner, "Dictionary", {
      entries: Object.fromEntries(
        entries.map((e) => [
          e.name,
          {
            type: e.type,
            ...(e.aliases.length ? { aliases: e.aliases } : {}),
            ...(e.description ? { description: e.description } : {}),
            ...(e.classification ? { classification: e.classification } : {}),
            ...(filled(e.attributes) ? { attributes: plain(object(e.attributes)) as Json } : {}),
            ...(e.conceptId && concepts.has(e.conceptId) ? { concept: concepts.get(e.conceptId) } : {}),
            ...(e.precision !== null ? { precision: e.precision } : {}),
            ...(e.scale !== null ? { scale: e.scale } : {}),
            ...(e.maxLength !== null ? { maxLength: e.maxLength } : {}),
          },
        ]),
      ),
    });

  const webhooks: ConfigBodies["Webhooks"]["webhooks"] = {};
  const webhookNames: ExportedConfiguration["webhookNames"] = [];
  const used = new Set(webhookRows.flatMap((w) => (w.name ? [w.name] : [])));
  for (const w of webhookRows) {
    const name = w.name ?? webhookKey(w.url, used);
    if (!w.name) webhookNames.push({ id: w.id, name });
    let secretRef = w.secretRef ?? undefined;
    if (!secretRef && w.secret !== null) secretRef = allocator.allocate(`webhook-${name}`, openSecret(w.secret, "WebhookEndpoint.secret"));
    webhooks[name] = { url: w.url, events: w.events, active: w.active, ...(secretRef ? { secretRef } : {}) };
  }
  if (filled(webhooks)) put(owner, "Webhooks", { webhooks });

  const settings = await db.productGitSettings.findMany({ where: { tenantId } });
  const products = await db.product.findMany({ where: { id: { in: settings.map((s) => s.productId) } }, include: { domain: true }, orderBy: { slug: "asc" } });
  for (const product of products) {
    const row = settings.find((s) => s.productId === product.id)!;
    const own: Record<string, WorkflowEntry> = {};
    for (const w of workflowRows.filter((r) => r.productId === product.id)) {
      const entry = workflowEntry(w);
      if (entry) own[w.name] = entry;
    }
    const picked = row.workflowId ? workflowRows.find((w) => w.id === row.workflowId) : undefined;
    const workflow = picked && (picked.productId === product.id ? picked.name in own : picked.productId === null && picked.name in tenantWorkflows) ? picked.name : undefined;
    // A partial override (only a branch, say) takes the rest from the root binding, as saving the settings does; none set means no override.
    const overridden = [row.repositoryUrl, row.installationId, row.branch, row.basePath].some((v) => v !== null);
    const resolved = overridden && root
      ? { url: row.repositoryUrl ?? root.repositoryUrl, installationId: row.installationId ?? root.installationId, branch: row.branch ?? root.branch, basePath: row.basePath ?? root.basePath }
      : undefined;
    const repository = resolved?.url && resolved.installationId && resolved.branch && resolved.basePath ? resolved : undefined;
    put({ tenant: tenant.slug, domain: product.domain.slug, product: product.slug }, "ProductWorkflow", {
      stages: plain(row.stages) as never,
      targets: plain(row.targets) as never,
      ...(workflow ? { workflow } : {}),
      ...(filled(own) ? { workflows: own } : {}),
      ...(repository ? { repository } : {}),
    });
  }
  return { files, secrets: allocator.secrets, webhookNames };
}
