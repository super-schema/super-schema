// src/services/deployments/config-in-git.ts
// A Git-mode tenant keeps environments, connections and workflows in `.config/*.yaml`. These helpers apply one settings edit to the
// file's current body (the author's open draft, else the indexed file) and stage the result with `saveConfigDraft`. Rows are the
// read model only: nothing here writes them, and the app's own rows (`system`) are never copied into a body.
import { createHash } from "node:crypto";
import type { ChangeSet } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { resolveTenantStorage } from "@/lib/gitops/tenant-mode";
import { GitOpsError } from "@/lib/gitops/contracts";
import type { ConfigBodies } from "@/lib/gitops/config-files";
import type { ConnectionConfig, Credentials, EnvironmentDetails, WorkflowSettings } from "@/lib/deployments/contracts";
import type { ServiceContext } from "@/types/service-context";
import { readConfigBody, requireIndexedRepository, saveConfigDraft } from "@/services/gitops/config-drafts";
import { setTenantSecret } from "@/services/tenant-secret.service";

export type ConfigDraft = { draft: ChangeSet };

export const isGitStorage = (tenant: { contentStorage: string | null }): boolean => resolveTenantStorage(tenant.contentStorage) === "git";

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const MANAGED = "is managed by the GitOps repository binding; manage it through Tenant storage settings";
export const managedByBinding = (what: string): GitOpsError => new GitOpsError(`${what} ${MANAGED}`, "SYSTEM_ROW");
/** Workflow targets in the order the files carry them: the primary target first. */
export const orderedTargets = (format: string, supported: readonly string[]): string[] => [format, ...supported.filter((t) => t !== format)];
export const ENTITY_SCOPE_UNAVAILABLE = "Entity-scoped connections and workflows are not available in Git mode; use tenant or product workflows";

/** The environment details in force: the file's, else the rows' (a tenant that has no environments file yet). */
export async function currentEnvironmentDetails(tenantId: string, ctx: ServiceContext, rows: EnvironmentDetails): Promise<EnvironmentDetails> {
  const body = await readConfigBody({ tenantId }, "Environments", ctx);
  if (!body) return rows;
  return Object.fromEntries(body.environments.flatMap((e) => (e.details ? [[e.name, e.details as EnvironmentDetails[string]]] : [])));
}

/** The environment names in force: the file's (or its draft's), else the rows'. */
export async function currentEnvironmentNames(tenantId: string, ctx: ServiceContext, rows: readonly string[]): Promise<string[]> {
  const body = await readConfigBody({ tenantId }, "Environments", ctx);
  return body ? body.environments.map((e) => e.name) : [...rows];
}

export async function draftEnvironments(tenantId: string, names: readonly string[], details: EnvironmentDetails, ctx: ServiceContext): Promise<ConfigDraft> {
  const environments = names.map((name) => (details[name] && Object.keys(details[name]).length ? { name, details: plain(details[name]) } : { name }));
  return { draft: await saveConfigDraft({ tenantId, kind: "Environments", body: { environments } }, ctx) };
}

/** A tenant secret name (lowercase letters, digits, hyphens) for a connection called `name`, unused by any other connection. */
export function secretNameFor(name: string, taken: ReadonlySet<string> = new Set()): string {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100).replace(/-+$/, "");
  if (!base) base = `connection-${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, 100 - String(n).length - 1)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Secret names not to reuse in a tenant: every stored secret, and every name another connection or webhook refers to (the rows and the
 * open draft's files). `connection` / `webhook` exclude that entry's own reference.
 */
export async function takenSecretNames(tenantId: string, ctx: ServiceContext, own: { connection?: string; webhook?: string } = {}): Promise<Set<string>> {
  const refs = (rows: { ref: string | null }[]) => rows.flatMap((r) => (r.ref ? [r.ref] : []));
  const connectionFile = (await readConfigBody({ tenantId }, "Connections", ctx))?.connections ?? {};
  const webhookFile = (await readConfigBody({ tenantId }, "Webhooks", ctx))?.webhooks ?? {};
  return new Set<string>([
    ...(await prisma.tenantSecret.findMany({ where: { tenantId }, select: { name: true } })).map((s) => s.name),
    ...Object.entries(connectionFile).filter(([n]) => n !== own.connection).flatMap(([, c]) => (c.credentialRef ? [c.credentialRef] : [])),
    ...Object.entries(webhookFile).filter(([n]) => n !== own.webhook).flatMap(([, w]) => (w.secretRef ? [w.secretRef] : [])),
    ...refs((await prisma.deploymentConnection.findMany({ where: { tenantId, credentialRef: { not: null }, ...(own.connection ? { NOT: { name: own.connection } } : {}) }, select: { credentialRef: true } })).map((r) => ({ ref: r.credentialRef }))),
    ...refs((await prisma.webhookEndpoint.findMany({ where: { tenantId, secretRef: { not: null }, ...(own.webhook ? { NOT: { name: own.webhook } } : {}) }, select: { secretRef: true } })).map((r) => ({ ref: r.secretRef }))),
  ]);
}

export async function draftConnection(
  args: { tenantId: string; name: string; method: string; config: ConnectionConfig; credentials?: Credentials; active: boolean; previous: { name: string; system: boolean } | null },
  ctx: ServiceContext,
): Promise<ConfigDraft> {
  const { tenantId, name, previous } = args;
  await requireIndexedRepository(tenantId);
  if (previous?.system) throw managedByBinding("This connection");
  if (await prisma.deploymentConnection.findFirst({ where: { tenantId, name, system: true }, select: { id: true } })) throw managedByBinding(`The name "${name}"`);
  const connections = { ...((await readConfigBody({ tenantId }, "Connections", ctx))?.connections ?? {}) };
  if (name in connections && name !== previous?.name) throw new GitOpsError(`A connection named "${name}" already exists`);
  const existing = connections[previous?.name ?? name];
  if (previous && previous.name !== name) delete connections[previous.name];
  let credentialRef = existing?.credentialRef;
  if (args.credentials) {
    if (!credentialRef) {
      const taken = await takenSecretNames(tenantId, ctx, { connection: previous?.name ?? name });
      credentialRef = secretNameFor(name, taken);
    }
    // The value is stored now (secrets never go through Git); the file only names it.
    await setTenantSecret(tenantId, credentialRef, JSON.stringify(args.credentials), ctx);
  }
  if (!credentialRef) throw new GitOpsError("Connection credentials are required");
  // A disabled connection is simply not in the file.
  if (args.active) connections[name] = { method: args.method, config: plain(args.config) as never, credentialRef };
  else delete connections[name];
  return { draft: await saveConfigDraft({ tenantId, kind: "Connections", body: { connections } }, ctx) };
}

type WorkflowEntry = ConfigBodies["Workflows"]["workflows"][string];
type WorkflowChange = {
  tenantId: string;
  productId?: string;
  name: string;
  connection: string;
  environment: string;
  targets: readonly string[];
  settings: WorkflowSettings;
  active: boolean;
  isDefault: boolean;
  /** The row being edited (its current name), when the save names an existing workflow. */
  previous: { name: string; system: boolean } | null;
};

function applyWorkflow(
  workflows: Record<string, WorkflowEntry>,
  chosen: string | undefined,
  c: WorkflowChange,
): { workflows: Record<string, WorkflowEntry>; chosen: string | undefined } {
  if (c.previous?.system) throw managedByBinding("This workflow");
  if (c.name in workflows && c.name !== c.previous?.name) throw new GitOpsError(`A workflow named "${c.name}" already exists`);
  const next = { ...workflows };
  if (c.previous && c.previous.name !== c.name) delete next[c.previous.name];
  if (c.active) next[c.name] = { connection: c.connection, environment: c.environment, targets: [...c.targets], settings: plain(c.settings) as never };
  else delete next[c.name];
  // Like a row save: only an enabled workflow becomes the default; otherwise the earlier default stands unless this save removed it.
  const kept = chosen !== undefined && chosen !== c.previous?.name && chosen !== c.name ? chosen : undefined;
  return { workflows: next, chosen: c.isDefault && c.active ? c.name : kept };
}

const systemNames = async (tenantId: string, productId: string | null) =>
  new Set((await prisma.deploymentWorkflow.findMany({ where: { tenantId, productId, system: true }, select: { name: true } })).map((w) => w.name));

export async function draftTenantWorkflow(c: WorkflowChange, ctx: ServiceContext): Promise<ConfigDraft> {
  if ((await systemNames(c.tenantId, null)).has(c.name)) throw managedByBinding(`The name "${c.name}"`);
  const body = await readConfigBody({ tenantId: c.tenantId }, "Workflows", ctx);
  const base: ConfigBodies["Workflows"] = body ?? { workflows: {}, ...(await bindingDefaults(c.tenantId)) };
  const { workflows, chosen } = applyWorkflow(base.workflows, base.default, c);
  const { default: _old, ...rest } = base;
  return { draft: await saveConfigDraft({ tenantId: c.tenantId, kind: "Workflows", body: { ...rest, workflows, ...(chosen ? { default: chosen } : {}) } }, ctx) };
}

/** The tenant's Git workflow defaults (`gitDefaults` in workflows.yaml), kept next to its workflows. */
export async function draftGitDefaults(tenantId: string, defaults: Record<string, unknown>, ctx: ServiceContext): Promise<ConfigDraft> {
  const base = (await readConfigBody({ tenantId }, "Workflows", ctx)) ?? { workflows: {} };
  return { draft: await saveConfigDraft({ tenantId, kind: "Workflows", body: { ...base, gitDefaults: plain(defaults) as never } }, ctx) };
}

export async function draftTargetMethods(tenantId: string, mappings: Record<string, unknown>, ctx: ServiceContext): Promise<ConfigDraft> {
  const base = (await readConfigBody({ tenantId }, "Workflows", ctx)) ?? { workflows: {}, ...(await bindingDefaults(tenantId)) };
  return { draft: await saveConfigDraft({ tenantId, kind: "Workflows", body: { ...base, targetMethods: plain(mappings) as never } }, ctx) };
}

/** `gitDefaults` a tenant without a workflows file already has as binding defaults, so a first save does not reset them. */
async function bindingDefaults(tenantId: string): Promise<{ gitDefaults?: never }> {
  const root = await prisma.tenantGitBinding.findFirst({ where: { tenantId, productId: null }, select: { workflowDefaults: true } });
  const defaults = root?.workflowDefaults;
  return defaults && typeof defaults === "object" && !Array.isArray(defaults) && Object.keys(defaults).length ? { gitDefaults: defaults as never } : {};
}

/** The product's workflow file body: its draft or indexed file, else what its settings row holds (stages, targets, repository overrides). */
export async function productWorkflowBody(tenantId: string, productId: string, ctx: ServiceContext): Promise<ConfigBodies["ProductWorkflow"]> {
  const body = await readConfigBody({ tenantId, productId }, "ProductWorkflow", ctx);
  if (body) return body;
  const row = await prisma.productGitSettings.findUnique({ where: { productId } });
  if (!row) throw new GitOpsError("Configure this product's workflow settings before adding workflows", "SETTINGS_REQUIRED");
  const repository = row.repositoryUrl && row.installationId && row.branch && row.basePath ? { url: row.repositoryUrl, installationId: row.installationId, branch: row.branch, basePath: row.basePath } : undefined;
  return { stages: row.stages as never, targets: row.targets as never, ...(repository ? { repository } : {}) };
}

export async function draftProductWorkflow(c: WorkflowChange & { productId: string }, ctx: ServiceContext): Promise<ConfigDraft> {
  if ((await systemNames(c.tenantId, c.productId)).has(c.name)) throw managedByBinding(`The name "${c.name}"`);
  const base = await productWorkflowBody(c.tenantId, c.productId, ctx);
  const { workflows, chosen } = applyWorkflow(base.workflows ?? {}, base.workflow, c);
  const { workflow: _old, workflows: _before, ...rest } = base;
  const body = { ...rest, ...(Object.keys(workflows).length ? { workflows } : {}), ...(chosen ? { workflow: chosen } : {}) };
  return { draft: await saveConfigDraft({ tenantId: c.tenantId, productId: c.productId, kind: "ProductWorkflow", body }, ctx) };
}
