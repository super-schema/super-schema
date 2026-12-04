// The deployment configuration screens of a Git-mode tenant read rows (the projection of the indexed files). When the author has an open draft
// of a file, the screen shows the draft instead: these overlays map a draft body back into the shape the screen already reads. Without a draft
// the rows are returned untouched. Rows made by the app (`system`) and schema-scoped workflows are not in files and always stay.
import { prisma } from "@/lib/db";
import { ConnectionConfigSchema, WorkflowSettingsSchema, type ConnectionView, type EnvironmentDetails } from "@/lib/deployments/contracts";
import { TargetMethodMappingsSchema } from "@/lib/deployments/target-methods";
import type { ConfigBodies } from "@/lib/gitops/config-files";
import type { ServiceContext } from "@/types/service-context";
import { readOpenDraft } from "@/services/gitops/config-drafts";

type WorkflowEntry = ConfigBodies["Workflows"]["workflows"][string];
const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);

export type CommonConfiguration = {
  targetMethods: ReturnType<typeof TargetMethodMappingsSchema.parse>;
  environments: string[];
  environmentDetails: EnvironmentDetails;
  connections: ConnectionView[];
};

/** Environments, target methods and connections as the author's drafts of environments.yaml, workflows.yaml and connections.yaml have them. */
export async function overlayCommon<T extends CommonConfiguration>(tenantId: string, ctx: ServiceContext, base: T): Promise<T> {
  const result: T = { ...base };
  const environments = await readOpenDraft({ tenantId }, "Environments", ctx);
  if (environments) {
    const list = environments.body?.environments ?? [];
    result.environments = list.map((e) => e.name);
    result.environmentDetails = Object.fromEntries(list.flatMap((e) => (e.details ? [[e.name, e.details as EnvironmentDetails[string]]] : [])));
  }
  const workflows = await readOpenDraft({ tenantId }, "Workflows", ctx);
  if (workflows) {
    const parsed = TargetMethodMappingsSchema.safeParse(workflows.body?.targetMethods ?? {});
    if (parsed.success) result.targetMethods = parsed.data;
  }
  const connections = await readOpenDraft({ tenantId }, "Connections", ctx);
  if (connections) {
    const system = new Set((await prisma.deploymentConnection.findMany({ where: { tenantId, system: true }, select: { name: true } })).map((r) => r.name));
    const drafted = Object.entries(connections.body?.connections ?? {}).flatMap(([name, c]): ConnectionView[] => {
      const config = ConnectionConfigSchema.safeParse(c.config);
      if (!config.success) return [];
      const row = base.connections.find((r) => r.name === name);
      // A connection that exists only in the draft has no row yet: its id is a placeholder until the change set merges.
      return [{ id: row?.id ?? `draft:${name}`, name, method: c.method as ConnectionView["method"], config: config.data, revision: row?.revision ?? 1, active: true }];
    });
    result.connections = [...base.connections.filter((r) => system.has(r.name)), ...drafted].sort(byName);
  }
  return result;
}

type WorkflowRow = { id: string; name: string; entityId: string | null; productId: string | null; system: boolean; revision: number; connectionId: string; [k: string]: unknown };

function fromEntries<W extends WorkflowRow>(rows: W[], entries: Record<string, WorkflowEntry>, chosen: string | undefined, connections: ConnectionView[], scope: { tenantId: string; productId: string | null }, scopeName: string): W[] {
  // What files do not carry stays: the app's own workflows and schema-scoped ones; the rest of the scope is what the draft says.
  const own = (r: W) => r.entityId === null && r.productId === scope.productId && !r.system;
  const drafted = Object.entries(entries).map(([name, w]) => {
    const row = rows.find((r) => own(r) && r.name === name);
    const settings = WorkflowSettingsSchema.safeParse(w.settings);
    const template = { tenantId: scope.tenantId, entityId: null, productId: scope.productId, system: false, createdBy: "", createdAt: new Date(0), updatedAt: new Date(0) };
    return {
      ...(row ?? template),
      id: row?.id ?? `draft:${name}`,
      name,
      connectionId: connections.find((c) => c.name === w.connection)?.id ?? row?.connectionId ?? "",
      format: w.targets[0] ?? "",
      supportedTargets: w.targets,
      environment: w.environment,
      settings: settings.success ? settings.data : (row?.settings ?? WorkflowSettingsSchema.parse({})),
      active: true,
      isDefault: chosen === name,
      revision: row?.revision ?? 1,
      scope: scopeName,
    } as unknown as W;
  });
  return [...rows.filter((r) => !own(r)), ...drafted].sort(byName);
}

/** The tenant's workflows as the author's draft of workflows.yaml has them. */
export async function overlayTenantWorkflows<W extends WorkflowRow>(tenantId: string, ctx: ServiceContext, rows: W[], connections: ConnectionView[]): Promise<W[]> {
  const draft = await readOpenDraft({ tenantId }, "Workflows", ctx);
  if (!draft) return rows;
  return fromEntries(rows, draft.body?.workflows ?? {}, draft.body?.default, connections, { tenantId, productId: null }, "tenant");
}

/** A product's workflows as the author's draft of its workflow.yaml has them. */
export async function overlayProductWorkflows<W extends WorkflowRow>(tenantId: string, productId: string, ctx: ServiceContext, rows: W[], connections: ConnectionView[]): Promise<W[]> {
  const draft = await readOpenDraft({ tenantId, productId }, "ProductWorkflow", ctx);
  if (!draft) return rows;
  return fromEntries(rows, draft.body?.workflows ?? {}, draft.body?.workflow, connections, { tenantId, productId }, "product");
}

export const DRAFT_ID_PREFIX = "draft:";
/** The name a placeholder id (`draft:<name>`, see the overlays) stands for; undefined for a real row id. */
export const draftNameOf = (id: string | undefined): string | undefined => (id?.startsWith(DRAFT_ID_PREFIX) ? id.slice(DRAFT_ID_PREFIX.length) : undefined);

/** The connection a placeholder id names in the author's open draft of connections.yaml (only its name and method are known). */
export async function draftConnectionOf(tenantId: string, id: string, ctx: ServiceContext): Promise<{ id: string; name: string; method: string; system: false } | null> {
  const name = draftNameOf(id);
  const entry = name === undefined ? undefined : (await readOpenDraft({ tenantId }, "Connections", ctx))?.body?.connections[name];
  return name !== undefined && entry ? { id, name, method: entry.method, system: false } : null;
}

/** The workflow a placeholder id names in the author's open draft of workflows.yaml (tenant) or the product's workflow.yaml. */
export async function draftWorkflowOf(scope: { tenantId: string; productId?: string }, id: string, ctx: ServiceContext): Promise<{ id: string; name: string; system: false; entityId: null } | null> {
  const name = draftNameOf(id);
  if (name === undefined) return null;
  const draft = scope.productId ? await readOpenDraft(scope, "ProductWorkflow", ctx) : await readOpenDraft(scope, "Workflows", ctx);
  return draft?.body?.workflows?.[name] ? { id, name, system: false, entityId: null } : null;
}
