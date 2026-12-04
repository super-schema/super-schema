import { applyDerivedPackages, resolveCodegenSelection, validateCodegenOptions, type CodeGeneratorSettings, type CodegenSelection } from "@/lib/codegen/settings";
import { loadCodegenSettings } from "./codegen-settings.service";
import { getGeneratorRunner } from "@/lib/codegen/runner";
import { codegenInputFor } from "@/lib/codegen/document";
import { eventCodegenPlanInputs } from "./codegen-packages.service";
import { assertCodegenStillEnabled } from "@/lib/codegen/plan";
import { defaultCodegenSelection } from "@/lib/codegen/defaults";
import { generatorViews, type CodegenGeneratorView } from "@/lib/codegen/view";
import { gitOpsWorkflowPolicy, assertGitOpsWorkflowRevision, gitOpsStageDestinations } from "@/lib/gitops/workflow-policy";
import { gitBranchForEnvironment } from "@/lib/deployments/git-branch";
import { randomUUID } from "node:crypto";
import { Prisma, type DeploymentConnection } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { actorTrailers } from "@/lib/gitops/actor-trailers";
import { resolveCommitActor } from "@/services/commit-actor.service";
import { withAudit } from "@/lib/audit";
import { ctxCan } from "@/lib/access/context";
import { can } from "@/lib/access";
import { ROLE_ROW_SELECT, assignmentsFromRows } from "@/lib/access/assignments";
import { openSecret, sealSecret } from "@/lib/crypto/secret-box";
import { freezeArtifact, digest } from "@/lib/deployments/artifact";
import { entityPolicy, eventPolicy } from "@/services/compatibility-policy.service";
import { loadSchemaVersions, loadTargetVersions } from "@/services/schema-versions.store";
import { isProductionEnvironment, snapshotBeyondFirstMessage, snapshotInProductionMessage, workflowPipeline } from "@/lib/deployments/environments";
import { prepareDelivery, deliverPrepared, gitPreviewStillCurrent } from "@/lib/deployments/adapters";
import { authHeaders } from "@/lib/deployments/http";
import { GitHubClient, parseRepository } from "@/lib/deployments/github";
import { deploymentLifecycleNote, parseDeprecation } from "@/lib/events/lifecycle";
import { RegistryClient } from "@/lib/deployments/registry";
import { deploymentMethodsFor, TargetMethodMappingsSchema, registryCapable } from "@/lib/deployments/target-methods";
import { getSchemaTargetCatalog, getSchemaTargetDefinition } from "@/lib/schema-targets/catalog";
import { privateTargetsAllowed, requestExternal } from "@/lib/webhook-transport";
import {
  ConnectionConfigSchema, CredentialsSchema, DeliveryError, EnvironmentDetailsSchema, EnvironmentListSchema, SaveEnvironmentsSchema, ExecuteSchema, PreviewSchema, SaveConnectionSchema, SaveWorkflowSchema, WorkflowSettingsSchema, workflowTargets,
  type ArtifactBundle, type ConnectionConfig, type ConnectionView, type EnvironmentDetails, type EnvironmentWorkflowUsage, type Credentials, type GitDestinationView, type DeploymentMethod, type DeploymentWorkspace, type DeliveryReceipt, type PreparedPlan, type RunView, type WorkflowSettings,
} from "@/lib/deployments/contracts";
import type { ServiceContext } from "@/types/service-context";
import { assetHref } from "@/lib/navigation/asset-href";
import type { SchemaVersionsMap } from "@/types/schema-version";
import { freezeEventArtifact, deployableEventVersions, eventLayoutContext, eventRegistryPlan, eventVersionPayloads } from "./events/event-deployment-artifact";
import { assertSchemaDirectoryAvailable, entityLayoutContext, entityVersionLabel } from "./deployment-layout.service";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { deliveredIsCurrent, recordEnvironmentDeployment, runRecord } from "./deployments/environment-deployments";
import { confirmPullRequest, confirmPullRequests, receiptWithHealth } from "./deployments/pr-confirmation";
import { CONNECTION_SECRET_FIELD, credentialsOf, storedAuthType } from "./deployments/connection-credentials";
import { ENTITY_SCOPE_UNAVAILABLE, currentEnvironmentDetails, draftConnection, draftEnvironments, draftProductWorkflow, draftTargetMethods, draftTenantWorkflow, isGitStorage, orderedTargets, type ConfigDraft } from "./deployments/config-in-git";
import { GitOpsError } from "@/lib/gitops/contracts";
import { draftConnectionOf, draftNameOf, draftWorkflowOf, overlayCommon, overlayProductWorkflows, overlayTenantWorkflows } from "./deployments/config-draft-view";

const secretField = CONNECTION_SECRET_FIELD;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const asError = (message: string): never => { throw new DeliveryError(message); };
const methodOf = (row: { method: string }) => row.method as DeploymentMethod;
const CONNECTION_VIEW_SELECT = { id: true, name: true, method: true, config: true, revision: true, active: true } as const;
const RUN_VIEW_SELECT = { id: true, workflowId: true, method: true, format: true, artifactVersion: true, artifactVersionLabel: true, environment: true, status: true, createdAt: true, attemptCount: true, error: true, receipt: true, planHash: true, expiresAt: true, prState: true, createdBy: true } as const;
type RunSummary = Prisma.DeploymentRunGetPayload<{ select: typeof RUN_VIEW_SELECT }>;
const RUN_VIEW_SELECT_WITH_CHECK = { ...RUN_VIEW_SELECT, prCheckError: true } as const;
export const connectionView = (row: Pick<DeploymentConnection, keyof typeof CONNECTION_VIEW_SELECT>): ConnectionView => ({ id: row.id, name: row.name, method: methodOf(row), config: ConnectionConfigSchema.parse(row.config), revision: row.revision, active: row.active });
export { credentialsOf } from "./deployments/connection-credentials";
export const runView = (row: RunSummary, actorNames?: ReadonlyMap<string, string | null>): RunView => ({ id: row.id, workflowId: row.workflowId, method: methodOf(row), format: row.format, artifactVersion: row.artifactVersion, artifactVersionLabel: row.artifactVersionLabel, environment: row.environment, status: row.status, createdAt: row.createdAt.toISOString(), attemptCount: row.attemptCount, error: row.error, receipt: row.receipt as unknown as DeliveryReceipt | null, planHash: row.planHash, expiresAt: row.expiresAt.toISOString(), prState: row.prState, ...(actorNames ? { actorName: actorNames.get(row.createdBy) ?? null } : {}) });

async function entityFor(entityId: string, ctx: ServiceContext, action: "deploy.read" | "deploy.run" | "deploy.configure") {
  const entity = await prisma.entity.findUnique({ where: { id: entityId }, include: { tenant: true, domain: true, product: true } });
  if (!entity || !ctxCan(ctx, action, { tenantId: entity.tenantId, domainId: entity.domainId, productId: entity.productId })) return asError("Entity not found or deployment access denied");
  return entity;
}

export type DeploymentSubject = string | { kind: "event"; id: string; productId: string };
export async function subjectFor(subject: DeploymentSubject, ctx: ServiceContext, action: "deploy.read" | "deploy.run") {
  if (typeof subject === "string") return { ...await entityFor(subject, ctx, action), subjectKind: "entity" as const };
  const event = await prisma.eventSpec.findUnique({ where: { id: subject.id }, include: { tenant: true, domain: true, product: true } });
  if (!event || event.productId !== subject.productId || !ctxCan(ctx, action, event)) return asError("Event not found or deployment access denied");
  return { ...event, subjectKind: "event" as const, slug: `event-${event.id.toLowerCase()}`, metadata: null };
}
export const subjectWhere = (subject: { id: string; subjectKind: "entity" | "event" }) =>
  subject.subjectKind === "event" ? { eventSpecId: subject.id, entityId: null } : { entityId: subject.id, eventSpecId: null };
/** The workflows a subject may use: its own (schema), its product's, and the tenant's (neither product nor entity). */
export const workflowWhere = (subject: { id: string; productId: string | null; subjectKind: "entity" | "event" }) => {
  const tenantWide = { entityId: null, productId: null };
  return subject.subjectKind === "event"
    ? { OR: [{ entityId: null, productId: subject.productId ?? "" }, tenantWide] }
    : { OR: [{ entityId: subject.id }, ...(subject.productId ? [{ entityId: null, productId: subject.productId }] : []), tenantWide] };
};

async function readableBundle(bundle: ArtifactBundle, ctx: Pick<ServiceContext, "assignments">, tenantId: string): Promise<void> {
  const refs = bundle.referenceEntityIds;
  if (!refs.length) return;
  const rows = await prisma.entity.findMany({ where: { id: { in: refs } }, select: { id: true, tenantId: true, domainId: true, productId: true } });
  for (const id of refs) {
    const row = rows.find((r) => r.id === id);
    if (!can([...(ctx.assignments ?? [])], "entity.read", row ?? { tenantId })) asError("Deployment requires access to every referenced artifact");
  }
}

function destination(config: unknown, method: DeploymentMethod) {
  const parsed = ConnectionConfigSchema.parse(config);
  if (method === "git") parseRepository(parsed.url);
  else {
    const url = new URL(parsed.url);
    if (url.username || url.password || url.hash || (url.protocol !== "https:" && !(privateTargetsAllowed() && url.protocol === "http:"))) asError("Use an HTTPS destination without URL credentials");
  }
  return parsed;
}

type StageDestination = Awaited<ReturnType<typeof gitOpsStageDestinations>> extends Map<string, infer V> ? V : never;
/** Where a Git workflow delivers for one environment: GitOps stage branch, then the environment's branch override, then a branch named after the environment. */
function gitDestinationFor(config: ConnectionConfig, environment: string, details: EnvironmentDetails, stage?: StageDestination): GitDestinationView {
  const stageBranch = stage?.branches[environment];
  if (stage && stageBranch) return { url: stage.url, branch: stageBranch, gitRoot: stage.gitRoot, source: "gitops-stage" };
  const resolved = gitBranchForEnvironment(details, environment);
  return { url: config.url, branch: resolved.branch, gitRoot: config.gitRoot, source: resolved.overridden ? "environment-override" : "environment-name" };
}
const environmentDetails = (raw: unknown): EnvironmentDetails => EnvironmentDetailsSchema.parse(raw ?? {});

/**
 * The repository, root and branch a Git delivery to `environment` goes to: the GitOps stage policy when the workflow has one, else the
 * stage destination or the environment's own branch. Shared by previews and promotions so both open their PR against the same branch.
 */
export async function gitDeliveryTarget(
  workflowId: string, baseConfig: ConnectionConfig, tenant: { deploymentEnvironmentDetails: unknown }, environment: string,
  policy: { url: string; baseBranch: string; gitRoot?: string } | null,
): Promise<GitDestinationView> {
  if (policy) return { url: policy.url, branch: policy.baseBranch, gitRoot: policy.gitRoot, source: "gitops-stage" };
  return gitDestinationFor(baseConfig, environment, environmentDetails(tenant.deploymentEnvironmentDetails), (await gitOpsStageDestinations([workflowId])).get(workflowId));
}

/** One environment of an event: the label it was delivered as and the PR that put it there (the first environment keeps its snapshot). */
function eventRecordView(r: { environment: string; recordedAt: Date; eventSpecVersion: { sequence: number; major: number; minor: number; patch: number; stage: "RELEASED" | "SNAPSHOT"; updatedAt: Date; releasedAt: Date | null }; run: { artifactVersionLabel: string | null; receipt: unknown; createdAt: Date } | null }): DeploymentWorkspace["recorded"][number] {
  const receipt = (r.run?.receipt ?? null) as { prNumber?: unknown; url?: unknown } | null;
  const v = r.eventSpecVersion;
  return {
    target: "asyncapi", environment: r.environment, version: v.sequence, sourceVersion: null,
    label: r.run?.artifactVersionLabel ?? formatVersionLabel(v, v.stage),
    prNumber: typeof receipt?.prNumber === "number" ? receipt.prNumber : null, prUrl: typeof receipt?.url === "string" ? receipt.url : null,
    at: r.recordedAt.toISOString(), current: deliveredIsCurrent(v, r),
  };
}

export async function getDeploymentWorkspace(subject: DeploymentSubject, ctx: ServiceContext): Promise<DeploymentWorkspace> {
  const entity = await subjectFor(subject, ctx, "deploy.read");
  const entityId = entity.id;
  const isEvent = entity.subjectKind === "event";
  const [connections, workflows, runs, records, eventVersions, eventRecords, payloadLabels] = await Promise.all([
    prisma.deploymentConnection.findMany({ where: { tenantId: entity.tenantId }, select: CONNECTION_VIEW_SELECT, orderBy: { name: "asc" } }),
    prisma.deploymentWorkflow.findMany({ where: { tenantId: entity.tenantId, ...workflowWhere(entity) }, orderBy: { name: "asc" } }),
    prisma.deploymentRun.findMany({ where: { tenantId: entity.tenantId, ...subjectWhere(entity) }, select: RUN_VIEW_SELECT, orderBy: { createdAt: "desc" }, take: 50 }),
    isEvent ? [] : prisma.deploymentRecord.findMany({ where: { target: { startsWith: `${entityId}:` } } }),
    isEvent ? deployableEventVersions(entityId, ctx) : [],
    isEvent ? prisma.environmentDeployment.findMany({ where: { eventSpecId: entityId }, orderBy: { eventSpecVersion: { sequence: "desc" } }, select: { environment: true, recordedAt: true, eventSpecVersion: { select: { sequence: true, major: true, minor: true, patch: true, stage: true, updatedAt: true, releasedAt: true } }, run: { select: { artifactVersionLabel: true, receipt: true, createdAt: true } } } }) : [],
    isEvent ? eventVersionPayloads(entityId, ctx) : undefined,
  ]);
  // DeploymentRun.createdBy is a bare user id (no relation), so the creators' display names are read in one extra query.
  const actorNames = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(runs.map((r) => r.createdBy))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const versions: SchemaVersionsMap = isEvent ? {} : await loadSchemaVersions(prisma, entityId);
  // The entity version each artifact was generated from, by its label ("1.0.0", "1.1.0_snapshot"): what the matrix shows as the source and
  // what a Git PR's destination directory follows unless the deployer overrides it.
  const entityVersionLabels = isEvent ? undefined : Object.fromEntries(
    (await prisma.entityVersion.findMany({ where: { entityId }, select: { sequence: true, major: true, minor: true, patch: true, stage: true } })).map((v) => [String(v.sequence), formatVersionLabel(v, v.stage)])
  );
  const legacyGit = ctxCan(ctx, "git.manage") ? (await prisma.gitConfig.findMany({ select: { id: true } })).map((c, i) => ({ id: c.id, name: `Legacy Git configuration ${i + 1}` })) : [];
  const gitConnections = new Map(connections.filter((c) => methodOf(c) === "git").map((c) => [c.id, ConnectionConfigSchema.parse(c.config)]));
  const gitWorkflows = workflows.filter((w) => gitConnections.has(w.connectionId));
  const stages = await gitOpsStageDestinations(gitWorkflows.map((w) => w.id));
  const gitDestinations = Object.fromEntries(gitWorkflows.map((w) => [w.id, Object.fromEntries(entity.tenant.deploymentEnvironments.map((env) => [env, gitDestinationFor(gitConnections.get(w.connectionId)!, env, environmentDetails(entity.tenant.deploymentEnvironmentDetails), stages.get(w.id))]))]));
  // Each workflow's promotion path starts at its own environment (GitOps stages, else the tenant's order).
  const pipelines = Object.fromEntries(workflows.map((w) => [w.id, workflowPipeline(stages.get(w.id) ? Object.keys(stages.get(w.id)!.branches) : entity.tenant.deploymentEnvironments, w.environment)]));
  const legacyMarkers = Object.entries(versions).flatMap(([format, entries]) => entries.filter((v) => v.status === "deployed").map((v) => ({ format, version: v.version, deployedAt: v.deployedAt })));
  return { subjectKind: entity.subjectKind, subjectName: entity.name, entitySlug: entity.slug, targetMethods: TargetMethodMappingsSchema.parse(entity.tenant.deploymentTargetMethods), environments: entity.tenant.deploymentEnvironments, environmentDetails: environmentDetails(entity.tenant.deploymentEnvironmentDetails),
    productWorkflowsHref: entity.domain && entity.product ? assetHref({ kind: "product", domainSlug: entity.domain.slug, productSlug: entity.product.slug }, { query: { tab: "workflows" } }) : null,
    recorded: isEvent ? eventRecords.flatMap((r) => r.eventSpecVersion ? [eventRecordView(r as typeof r & { eventSpecVersion: NonNullable<typeof r.eventSpecVersion> })] : []) : records.map((r) => { const target = r.target.slice(entityId.length + 1); return { target, environment: r.environment, version: r.version, sourceVersion: versions[target]?.find((v) => v.version === r.version)?.entityVersion ?? null }; }),
    gitDestinations, pipelines, legacyGit, legacyMarkers, connections: connections.map(connectionView), workflows: workflows.map((w) => ({ id: w.id, name: w.name, format: w.format, supportedTargets: [...workflowTargets(w)], environment: w.environment, connectionId: w.connectionId, settings: WorkflowSettingsSchema.parse(w.settings), revision: w.revision, active: w.active, isDefault: w.isDefault, scope: w.productId ? "product" as const : "schema" as const })), runs: runs.map((r) => runView(r, actorNames)),
    formats: isEvent ? [{ key: "asyncapi", versions: eventVersions.map((v) => v.sequence), versionLabels: Object.fromEntries(eventVersions.map((v) => [String(v.sequence), formatVersionLabel(v, v.stage)])), payloadLabels: payloadLabels?.labels, payloadKinds: payloadLabels?.kinds }] : Object.entries(versions).map(([key, entries]) => ({ key, sourceVersions: Object.fromEntries(entries.map((v) => [String(v.version), v.entityVersion])), versions: entries.filter((v) => v.status === "published" || v.status === "deployed").map((v) => v.version).sort((a, b) => b - a) })).filter((f) => f.key),
    ...(entityVersionLabels ? { entityVersionLabels } : {}),
    ...(isEvent ? { codeGenerators: await enabledCodeGenerators(await loadCodegenSettings()), canConfigureCodegen: ctxCan(ctx, "emitter.manage"), unpublishedChanges: "hasUnpublishedChanges" in entity && entity.hasUnpublishedChanges === true } : {}),
    canConfigure: ctxCan(ctx, "deploy.configure", { tenantId: entity.tenantId }), canRun: ctxCan(ctx, "deploy.run", { tenantId: entity.tenantId, domainId: entity.domainId, productId: entity.productId }) };
}

export async function importLegacyGitConnection(entityId: string, id: string, ctx: ServiceContext): Promise<ConnectionView | ConfigDraft> {
  const entity = await entityFor(entityId, ctx, "deploy.configure");
  return importTenantLegacyGitConnection(entity.tenantId, id, ctx);
}

export async function importTenantLegacyGitConnection(tenantId: string, id: string, ctx: ServiceContext): Promise<ConnectionView | ConfigDraft> {
  if (!ctxCan(ctx, "deploy.configure", { tenantId })) return asError("Deployment configuration access denied");
  if (!ctxCan(ctx, "git.manage")) return asError("Only a platform administrator may migrate unscoped legacy Git credentials");
  const config = await prisma.gitConfig.findUnique({ where: { id } });
  if (!config) return asError("Legacy Git configuration not found");
  const value = openSecret(config.authCredential, "GitConfig.authCredential");
  let credentials: Credentials;
  if (config.authMethod === "PERSONAL_ACCESS_TOKEN") credentials = CredentialsSchema.parse({ authType: "bearer", token: value });
  else if (config.authMethod === "GITHUB_APP") {
    try { credentials = CredentialsSchema.parse({ ...JSON.parse(value), authType: "github-app" }); }
    catch { return asError("Configure the GitHub App installation and private key in a new connection"); }
  } else return asError("SSH credentials cannot open GitHub PRs; configure a GitHub token or App connection");
  const repository = parseRepository(config.repositoryUrl);
  return saveTenantDeploymentConnection(tenantId, { name: `${repository.owner}/${repository.repo}`.slice(0, 100), method: "git", config: { url: repository.web, baseBranch: config.branch, supportsIdempotency: false }, credentials }, ctx);
}

export async function saveDeploymentConnection(entityId: string, raw: unknown, ctx: ServiceContext): Promise<ConnectionView> {
  const entity = await entityFor(entityId, ctx, "deploy.configure");
  if (isGitStorage(entity.tenant)) throw new GitOpsError(ENTITY_SCOPE_UNAVAILABLE);
  // Not a Git-mode tenant (refused above): the save writes the row.
  return (await saveTenantDeploymentConnection(entity.tenantId, raw, ctx)) as ConnectionView;
}

export async function saveTenantDeploymentConnection(tenantId: string, raw: unknown, ctx: ServiceContext): Promise<ConnectionView | ConfigDraft> {
  if (!ctxCan(ctx, "deploy.configure", { tenantId })) return asError("Deployment configuration access denied");
  const entity = { tenantId };
  const input = SaveConnectionSchema.parse(raw);
  const config = destination(input.config, input.method);
  const gitTenant = isGitStorage(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { contentStorage: true } }));
  // A placeholder id names a connection that exists only in the author's open draft (Git-mode tenants).
  const old = input.id ? (gitTenant && draftNameOf(input.id) !== undefined ? ((await draftConnectionOf(tenantId, input.id, ctx)) as unknown as DeploymentConnection | null) : await prisma.deploymentConnection.findFirst({ where: { id: input.id, tenantId: entity.tenantId } })) : null;
  if (input.id && !old) asError("Connection not found");
  if (old && old.method !== input.method) asError("Create a separate connection to change its deployment method");
  if (isGitStorage(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { contentStorage: true } }))) {
    if (input.credentials && input.method === "git" && !["bearer", "github-app"].includes(input.credentials.authType)) asError("GitHub requires a token or GitHub App credentials");
    if (input.credentials && input.method !== "git") authHeaders(input.credentials);
    return draftConnection({ tenantId, name: input.name, method: input.method, config, credentials: input.credentials, active: input.active, previous: old ? { name: old.name, system: old.system } : null }, ctx);
  }
  if (old && (await storedAuthType(old)) === "gitops-development") return asError("Manage this development connection through Tenant storage settings");
  const credentials = input.credentials ?? (old ? await credentialsOf(old, ctx.userId) : asError("Connection credentials are required"));
  if (input.method === "git" && !["bearer", "github-app"].includes(credentials.authType)) asError("GitHub requires a token or GitHub App credentials");
  if (input.method !== "git") authHeaders(credentials);
  const data = { name: input.name, method: input.method, config: json(config), credentials: sealSecret(JSON.stringify(credentials), secretField), active: input.active };
  return withAudit({ action: old ? "UPDATE" : "CREATE", entityType: "DeploymentConnection", entityId: old?.id ?? "pending", tenantId: entity.tenantId, userId: ctx.userId,
    beforeState: old ? connectionView(old) : undefined, fn: async () => {
      const row = old ? await prisma.deploymentConnection.update({ where: { id: old.id }, data: { ...data, revision: { increment: 1 } } })
        : await prisma.deploymentConnection.create({ data: { ...data, tenantId: entity.tenantId, createdBy: ctx.userId } });
      return connectionView(row);
    } });
}

export async function verifyDeploymentConnection(entityId: string, id: string, ctx: ServiceContext): Promise<string> {
  const entity = await entityFor(entityId, ctx, "deploy.configure");
  return verifyTenantDeploymentConnection(entity.tenantId, id, ctx);
}

export async function verifyTenantDeploymentConnection(tenantId: string, id: string, ctx: ServiceContext): Promise<string> {
  if (!ctxCan(ctx, "deploy.configure", { tenantId })) return asError("Deployment configuration access denied");
  const entity = { tenantId };
  const connection = await prisma.deploymentConnection.findFirst({ where: { id, tenantId: entity.tenantId, active: true } });
  if (!connection) return asError("Connection not found");
  const config = destination(connection.config, methodOf(connection)), credentials = await credentialsOf(connection, ctx.userId);
  if (connection.method === "git") { await new GitHubClient(config.url, credentials).verify(); return "GitHub repository access verified"; }
  if (connection.method === "registry") { await new RegistryClient(config.url, credentials).verify(); return "Schema Registry access verified"; }
  const response = await requestExternal(config.url, { method: "GET", headers: authHeaders(credentials) });
  if (response.status >= 400 && response.status !== 405) asError(`Endpoint verification returned HTTP ${response.status}`);
  if (response.status >= 300 && response.status < 400) asError("Endpoint redirects are not followed");
  return "API endpoint reachable; JSON POST acceptance is verified when delivering a schema";
}

export async function saveDeploymentWorkflow(entityId: string, raw: unknown, ctx: ServiceContext) {
  const entity = await entityFor(entityId, ctx, "deploy.run");
  if (isGitStorage(entity.tenant)) throw new GitOpsError(ENTITY_SCOPE_UNAVAILABLE);
  const input = SaveWorkflowSchema.parse(raw);
  validateEnvironment(entity.tenant.deploymentEnvironments, input.environment);
  const connection = await prisma.deploymentConnection.findFirst({ where: { id: input.connectionId, tenantId: entity.tenantId, active: true } });
  if (!connection) return asError("Connection not found");
  for (const target of input.supportedTargets) validateTargetMethod(target, methodOf(connection), entity.tenant.deploymentTargetMethods);
  validateCodegenOptions(input.settings.codegen);
  if (input.id && !await prisma.deploymentWorkflow.findFirst({ where: { id: input.id, tenantId: entity.tenantId, entityId } })) asError("Workflow not found");
  const data = { name: input.name, connectionId: input.connectionId, format: input.format, supportedTargets: input.supportedTargets, environment: input.environment, settings: json(input.settings), active: input.active };
  return withAudit({ action: input.id ? "UPDATE" : "CREATE", entityType: "DeploymentWorkflow", entityId: input.id ?? "pending", tenantId: entity.tenantId, userId: ctx.userId, fn: async () => {
    const row = input.id ? await prisma.deploymentWorkflow.update({ where: { id: input.id }, data: { ...data, revision: { increment: 1 } } })
      : await prisma.deploymentWorkflow.create({ data: { ...data, tenantId: entity.tenantId, entityId, createdBy: ctx.userId } });
    return { id: row.id, name: row.name, entityId, connectionId: row.connectionId, format: row.format, environment: row.environment, revision: row.revision };
  } });
}

function validateEnvironment(environments: readonly string[], environment: string) {
  if (!environments.includes(environment)) asError("Choose an environment configured in tenant settings");
}

function validateTargetMethod(target: string, method: DeploymentMethod, configured: unknown) {
  if (!deploymentMethodsFor(target, TargetMethodMappingsSchema.parse(configured)).includes(method) || (method === "registry" && !registryCapable(target))) asError("This deployment method is not enabled for the selected target in tenant settings");
}

export async function saveDeploymentTargetMethods(tenantId: string, raw: unknown, ctx: ServiceContext) {
  if (!ctxCan(ctx, "deploy.configure", { tenantId })) return asError("Deployment configuration access denied");
  const mappings = TargetMethodMappingsSchema.parse(raw);
  const targets = new Set(["*", "asyncapi", ...getSchemaTargetCatalog().filter((t) => t.enabledInSchemaTab).map((t) => t.key)]);
  for (const [target, methods] of Object.entries(mappings)) {
    if (!targets.has(target)) asError("Choose a supported target datastore or format");
    if (methods.includes("registry") && !registryCapable(target)) asError("Schema registry delivery requires an Avro, JSON Schema, Protobuf or AsyncAPI target");
  }
  const workflows = await prisma.deploymentWorkflow.findMany({ where: { tenantId, active: true }, select: { name: true, format: true, supportedTargets: true, connection: { select: { method: true } } } });
  if (workflows.some((w) => workflowTargets(w).some((target) => !deploymentMethodsFor(target, mappings).includes(methodOf(w.connection))))) asError("Update or disable workflows that use a method before removing it from a target");
  if (isGitStorage(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { contentStorage: true } }))) return draftTargetMethods(tenantId, mappings, ctx);
  return withAudit({ action: "UPDATE", entityType: "Tenant", entityId: tenantId, tenantId, userId: ctx.userId, fn: async () => {
    await prisma.tenant.update({ where: { id: tenantId }, data: { deploymentTargetMethods: json(mappings) } });
    return { targetMethods: mappings };
  } });
}

/** Enabled generators (platform settings) with this server's availability, for the delivery and workflow pickers. */
async function enabledCodeGenerators(settings: CodeGeneratorSettings): Promise<CodegenGeneratorView[]> {
  const ids = Object.keys(settings.enabled).filter((id) => settings.enabled[id]);
  if (!ids.length) return [];
  return generatorViews(settings, await getGeneratorRunner().availability(ids)).filter((g) => g.enabled);
}

function workflowApplies(workflow: { entityId: string | null; productId: string | null }, entity: { id: string; productId: string | null; subjectKind?: "entity" | "event" }) {
  if (workflow.entityId === null && workflow.productId === null) return true; // a tenant workflow serves every subject of the tenant
  return (entity.subjectKind !== "event" && workflow.entityId === entity.id) || (workflow.entityId === null && workflow.productId !== null && workflow.productId === entity.productId);
}

/** The tenant's own workflows (neither product nor schema), in the shape the workflow editor reads. */
export async function getTenantWorkflowConfiguration(tenantId: string, ctx: ServiceContext) {
  if (!ctxCan(ctx, "deploy.configure", { tenantId })) return asError("Deployment configuration access denied");
  const [tenant, connections, workflows] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { deploymentEnvironments: true, deploymentEnvironmentDetails: true, deploymentTargetMethods: true } }),
    prisma.deploymentConnection.findMany({ where: { tenantId }, select: CONNECTION_VIEW_SELECT, orderBy: { name: "asc" } }),
    prisma.deploymentWorkflow.findMany({ where: { tenantId, productId: null, entityId: null }, orderBy: { name: "asc" } }),
  ]);
  if (!tenant) return asError("Tenant not found");
  // A Git-mode author sees their open drafts of the files over the rows.
  const common = await overlayCommon(tenantId, ctx, { targetMethods: TargetMethodMappingsSchema.parse(tenant.deploymentTargetMethods), environments: tenant.deploymentEnvironments, environmentDetails: environmentDetails(tenant.deploymentEnvironmentDetails), connections: connections.map(connectionView) });
  const tenantWorkflows = workflows.map((w) => ({ ...w, supportedTargets: [...workflowTargets(w)], settings: WorkflowSettingsSchema.parse(w.settings), scope: "tenant" as const }));
  return { ...common,
    workflows: await overlayTenantWorkflows(tenantId, ctx, tenantWorkflows, common.connections),
    codeGenerators: await enabledCodeGenerators(await loadCodegenSettings()),
    canConfigureCodegen: ctxCan(ctx, "emitter.manage"),
    canManage: ctxCan(ctx, "deploy.run", { tenantId }) };
}

export async function getTenantDeploymentConfiguration(tenantId: string, ctx: ServiceContext) {
  if (!ctxCan(ctx, "deploy.configure", { tenantId })) return asError("Deployment configuration access denied");
  const [tenant, connections] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { deploymentEnvironments: true, deploymentEnvironmentDetails: true, deploymentTargetMethods: true } }),
    prisma.deploymentConnection.findMany({ where: { tenantId }, select: CONNECTION_VIEW_SELECT, orderBy: { name: "asc" } }),
  ]);
  if (!tenant) return asError("Tenant not found");
  const legacyGit = ctxCan(ctx, "git.manage") ? (await prisma.gitConfig.findMany({ select: { id: true } })).map((c, i) => ({ id: c.id, name: `Legacy Git configuration ${i + 1}` })) : [];
  const common = await overlayCommon(tenantId, ctx, { targetMethods: TargetMethodMappingsSchema.parse(tenant.deploymentTargetMethods), environments: tenant.deploymentEnvironments, environmentDetails: environmentDetails(tenant.deploymentEnvironmentDetails), connections: connections.map(connectionView) });
  return { ...common, environmentUsage: await environmentUsage(tenantId), legacyGit };
}

/** Active workflows per environment, with where each one is defined. */
async function environmentUsage(tenantId: string): Promise<Record<string, EnvironmentWorkflowUsage[]>> {
  const rows = await prisma.deploymentWorkflow.findMany({
    where: { tenantId, active: true },
    select: { id: true, name: true, environment: true, product: { select: { name: true, slug: true, domain: { select: { slug: true } } } }, entity: { select: { name: true, slug: true, domain: { select: { slug: true } }, product: { select: { slug: true } } } } },
    orderBy: { name: "asc" },
  });
  const usage: Record<string, EnvironmentWorkflowUsage[]> = {};
  for (const w of rows) {
    const view: EnvironmentWorkflowUsage = w.product
      ? { id: w.id, name: w.name, scope: `Product ${w.product.name}`, href: assetHref({ kind: "product", domainSlug: w.product.domain.slug, productSlug: w.product.slug }, { query: { tab: "workflows" } }) }
      : w.entity
        ? { id: w.id, name: w.name, scope: `Schema ${w.entity.name}`, href: assetHref({ kind: "entity", slug: w.entity.slug, domainSlug: w.entity.domain?.slug ?? null, productSlug: w.entity.product?.slug ?? null }, { query: { tab: "deployments" } }) }
        : { id: w.id, name: w.name, scope: "Tenant", href: null };
    (usage[w.environment] ??= []).push(view);
  }
  return usage;
}

export async function saveDeploymentEnvironments(tenantId: string, raw: unknown, ctx: ServiceContext) {
  if (!ctxCan(ctx, "deploy.configure", { tenantId })) return asError("Deployment configuration access denied");
  // Never refuses over workflows: renamed environments carry them, removed ones move as chosen or are disabled.
  // Accepts { environments, renames, reassign }, bare ordered definitions, or a plain ordered name list (details are then kept).
  const legacyNames = Array.isArray(raw) && raw.every((v) => typeof v === "string");
  const input = legacyNames ? null : SaveEnvironmentsSchema.parse(Array.isArray(raw) ? { environments: raw } : raw);
  const definitions = input?.environments ?? null;
  const environments = definitions ? definitions.map((e) => e.name) : EnvironmentListSchema.parse(raw);
  const renames = input?.renames ?? {};
  const reassign = input?.reassign ?? {};
  for (const [from, to] of [...Object.entries(renames), ...Object.entries(reassign)]) {
    if (to !== null && !environments.includes(to)) asError(`"${from}" can only move to an environment in the new list`);
  }
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { contentStorage: true, deploymentEnvironmentDetails: true } });
  if (isGitStorage(tenant)) {
    // Workflows live in their own files, so moving them with an environment cannot be done from this save.
    if (Object.keys(renames).length || Object.keys(reassign).length)
      throw new GitOpsError("Renaming or removing an environment that workflows use is done in Git: edit environments.yaml and the workflow files in one pull request");
    const details: EnvironmentDetails = definitions
      ? Object.fromEntries(definitions.map((e) => [e.name, { ...(e.description ? { description: e.description } : {}), ...(e.branch ? { branch: e.branch } : {}), ...(e.production !== undefined ? { production: e.production } : {}) }]))
      : Object.fromEntries(Object.entries(await currentEnvironmentDetails(tenantId, ctx, environmentDetails(tenant.deploymentEnvironmentDetails))).filter(([name]) => environments.includes(name)));
    return draftEnvironments(tenantId, environments, details, ctx);
  }
  const affected = await prisma.deploymentWorkflow.findMany({ where: { tenantId, active: true, environment: { notIn: environments } }, select: { id: true, name: true, environment: true } });
  return withAudit({ action: "UPDATE", entityType: "Tenant", entityId: tenantId, tenantId, userId: ctx.userId, fn: async () => {
    const previous = environmentDetails((await prisma.tenant.findUnique({ where: { id: tenantId }, select: { deploymentEnvironmentDetails: true } }))?.deploymentEnvironmentDetails);
    const details: EnvironmentDetails = definitions
      ? Object.fromEntries(definitions.map((e) => [e.name, { ...(e.description ? { description: e.description } : {}), ...(e.branch ? { branch: e.branch } : {}), ...(e.production !== undefined ? { production: e.production } : {}) }]))
      : Object.fromEntries(Object.entries(previous).filter(([name]) => environments.includes(name)));
    const moved: { workflow: string; from: string; to: string | null }[] = [];
    await prisma.$transaction(async (tx) => {
      for (const w of affected) {
        // No choice given (older callers): disable rather than deliver somewhere the admin did not pick.
        const to = w.environment in renames ? renames[w.environment] : w.environment in reassign ? reassign[w.environment] : null;
        // A revision bump invalidates previews prepared against the old environment.
        await tx.deploymentWorkflow.update({ where: { id: w.id }, data: to === null ? { active: false, revision: { increment: 1 } } : { environment: to, revision: { increment: 1 } } });
        moved.push({ workflow: w.name, from: w.environment, to });
      }
      await tx.tenant.update({ where: { id: tenantId }, data: { deploymentEnvironments: environments, deploymentEnvironmentDetails: json(details) } });
    });
    return { environments, environmentDetails: details, moved };
  } });
}

async function productFor(productId: string, ctx: ServiceContext, action: "deploy.read" | "deploy.run") {
  const product = await prisma.product.findUnique({ where: { id: productId }, include: { domain: { include: { tenant: true } } } });
  if (!product || !ctxCan(ctx, action, { tenantId: product.domain.tenantId, domainId: product.domainId, productId })) return asError("Product not found or deployment access denied");
  return product;
}

export async function getProductDeploymentConfiguration(productId: string, ctx: ServiceContext) {
  const product = await productFor(productId, ctx, "deploy.read");
  const tenantId = product.domain.tenantId;
  const [connections, workflows] = await Promise.all([
    prisma.deploymentConnection.findMany({ where: { tenantId }, select: CONNECTION_VIEW_SELECT, orderBy: { name: "asc" } }),
    prisma.deploymentWorkflow.findMany({ where: { tenantId, OR: [{ productId, entityId: null }, { entity: { productId } }] }, orderBy: { name: "asc" } }),
  ]);
  const common = await overlayCommon(tenantId, ctx, { targetMethods: TargetMethodMappingsSchema.parse(product.domain.tenant.deploymentTargetMethods), environments: product.domain.tenant.deploymentEnvironments, environmentDetails: environmentDetails(product.domain.tenant.deploymentEnvironmentDetails), connections: connections.map(connectionView) });
  const productWorkflows = workflows.map((w) => ({ ...w, supportedTargets: [...workflowTargets(w)], settings: WorkflowSettingsSchema.parse(w.settings), scope: w.entityId ? "schema" as const : "product" as const }));
  return { ...common,
    workflows: await overlayProductWorkflows(tenantId, productId, ctx, productWorkflows, common.connections),
    codeGenerators: await enabledCodeGenerators(await loadCodegenSettings()),
    canConfigureCodegen: ctxCan(ctx, "emitter.manage"),
    canManage: ctxCan(ctx, "deploy.run", { tenantId, domainId: product.domainId, productId }) };
}

export async function saveProductDeploymentWorkflow(productId: string, raw: unknown, ctx: ServiceContext): Promise<ConfigDraft | { id: string }> {
  const product = await productFor(productId, ctx, "deploy.run");
  const tenantId = product.domain.tenantId, input = SaveWorkflowSchema.parse(raw);
  validateEnvironment(product.domain.tenant.deploymentEnvironments, input.environment);
  if (input.supportedTargets.some((key) => key !== "asyncapi" && !getSchemaTargetDefinition(key)?.enabledInSchemaTab)) return asError("Choose a supported target datastore or format");
  const gitProduct = isGitStorage(product.domain.tenant);
  // A placeholder id names a connection or workflow that exists only in the author's open draft (Git-mode tenants).
  const connection = gitProduct && draftNameOf(input.connectionId) !== undefined ? ((await draftConnectionOf(tenantId, input.connectionId, ctx)) as unknown as DeploymentConnection | null) : await prisma.deploymentConnection.findFirst({ where: { id: input.connectionId, tenantId, active: true } });
  if (!connection) return asError("Connection not found");
  for (const target of input.supportedTargets) validateTargetMethod(target, methodOf(connection), product.domain.tenant.deploymentTargetMethods);
  validateCodegenOptions(input.settings.codegen);
  const existing = input.id ? (gitProduct && draftNameOf(input.id) !== undefined ? await draftWorkflowOf({ tenantId, productId }, input.id, ctx) : await prisma.deploymentWorkflow.findFirst({ where: { id: input.id, tenantId, OR: [{ productId, entityId: null }, { entity: { productId } }] }, select: { entityId: true, name: true, system: true } })) : null;
  if (input.id && !existing) asError("Workflow not found");
  if (isGitStorage(product.domain.tenant)) {
    if (existing?.entityId) throw new GitOpsError(ENTITY_SCOPE_UNAVAILABLE);
    return draftProductWorkflow({ tenantId, productId, name: input.name, connection: connection.name, environment: input.environment, targets: orderedTargets(input.format, input.supportedTargets), settings: input.settings, active: input.active, isDefault: input.isDefault, previous: existing ? { name: existing.name, system: existing.system } : null }, ctx);
  }
  // Only an enabled product workflow can be the default; making one the default clears the product's previous default.
  const isDefault = input.isDefault && input.active && !existing?.entityId;
  const data = { name: input.name, connectionId: input.connectionId, format: input.format, supportedTargets: input.supportedTargets, environment: input.environment, settings: json(input.settings), active: input.active, isDefault };
  return withAudit({ action: input.id ? "UPDATE" : "CREATE", entityType: "DeploymentWorkflow", entityId: input.id ?? "pending", tenantId, userId: ctx.userId, fn: () => prisma.$transaction(async (tx) => {
    if (isDefault) await tx.deploymentWorkflow.updateMany({ where: { tenantId, productId, entityId: null, isDefault: true, ...(input.id ? { id: { not: input.id } } : {}) }, data: { isDefault: false } });
    const row = input.id ? await tx.deploymentWorkflow.update({ where: { id: input.id }, data: { ...data, revision: { increment: 1 } } })
      : await tx.deploymentWorkflow.create({ data: { ...data, tenantId, productId, createdBy: ctx.userId } });
    return { id: row.id };
  }).catch((e: unknown) => {
    // deployment_workflows_one_default_per_product: a concurrent save made another workflow the default first.
    if (!isUniqueViolation(e)) throw e;
    // The message embeds source excerpts, so classify by the reported constraint only.
    const constraint = JSON.stringify((e as { meta?: unknown }).meta ?? {}) + (/Unique constraint failed on the fields: \([^)]*\)/.exec((e as Error).message ?? "")?.[0] ?? "");
    return asError(/_name_key|`name`|"name"/.test(constraint)
      ? "A workflow with this name already exists for this product"
      : "Another workflow became this product's default at the same time; reload and save again");
  }) });
}

/**
 * A tenant workflow (neither product nor schema): what a product without its own default, and a tenant-level schema, publish to.
 * Same input and rules as a product workflow; making one the default clears the tenant's previous default.
 */
export async function saveTenantDeploymentWorkflow(tenantId: string, raw: unknown, ctx: ServiceContext): Promise<ConfigDraft | { id: string }> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, contentStorage: true, deploymentEnvironments: true, deploymentTargetMethods: true } });
  if (!tenant || !ctxCan(ctx, "deploy.run", { tenantId })) return asError("Deployment access to this tenant is required");
  const input = SaveWorkflowSchema.parse(raw);
  validateEnvironment(tenant.deploymentEnvironments, input.environment);
  if (input.supportedTargets.some((key) => key !== "asyncapi" && !getSchemaTargetDefinition(key)?.enabledInSchemaTab)) return asError("Choose a supported target datastore or format");
  const gitTenant = isGitStorage(tenant);
  const connection = gitTenant && draftNameOf(input.connectionId) !== undefined ? ((await draftConnectionOf(tenantId, input.connectionId, ctx)) as unknown as DeploymentConnection | null) : await prisma.deploymentConnection.findFirst({ where: { id: input.connectionId, tenantId, active: true } });
  if (!connection) return asError("Connection not found");
  for (const target of input.supportedTargets) validateTargetMethod(target, methodOf(connection), tenant.deploymentTargetMethods);
  validateCodegenOptions(input.settings.codegen);
  const tenantWide = { tenantId, productId: null, entityId: null };
  const existing = input.id ? (gitTenant && draftNameOf(input.id) !== undefined ? await draftWorkflowOf({ tenantId }, input.id, ctx) : await prisma.deploymentWorkflow.findFirst({ where: { id: input.id, ...tenantWide }, select: { id: true, name: true, system: true } })) : null;
  if (input.id && !existing) asError("Workflow not found");
  if (isGitStorage(tenant)) {
    return draftTenantWorkflow({ tenantId, name: input.name, connection: connection.name, environment: input.environment, targets: orderedTargets(input.format, input.supportedTargets), settings: input.settings, active: input.active, isDefault: input.isDefault, previous: existing ? { name: existing.name, system: existing.system } : null }, ctx);
  }
  if (await prisma.deploymentWorkflow.findFirst({ where: { ...tenantWide, name: input.name, ...(input.id ? { id: { not: input.id } } : {}) }, select: { id: true } })) {
    return asError("A tenant workflow with this name already exists");
  }
  const isDefault = input.isDefault && input.active;
  const data = { name: input.name, connectionId: input.connectionId, format: input.format, supportedTargets: input.supportedTargets, environment: input.environment, settings: json(input.settings), active: input.active, isDefault };
  return withAudit({ action: input.id ? "UPDATE" : "CREATE", entityType: "DeploymentWorkflow", entityId: input.id ?? "pending", tenantId, userId: ctx.userId, fn: () => prisma.$transaction(async (tx) => {
    if (isDefault) await tx.deploymentWorkflow.updateMany({ where: { ...tenantWide, isDefault: true, ...(input.id ? { id: { not: input.id } } : {}) }, data: { isDefault: false } });
    const row = input.id ? await tx.deploymentWorkflow.update({ where: { id: input.id }, data: { ...data, revision: { increment: 1 } } })
      : await tx.deploymentWorkflow.create({ data: { ...data, tenantId, createdBy: ctx.userId } });
    return { id: row.id };
  }).catch((e: unknown) => {
    // deployment_workflows_one_default_per_tenant: a concurrent save made another workflow the default first.
    if (!isUniqueViolation(e)) throw e;
    return asError("Another workflow became the tenant's default at the same time; reload and save again");
  }) });
}

/** A unique-constraint refusal: Prisma's P2002, or (a driver that does not set the code) its text. */
function isUniqueViolation(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  if ((e as { code?: unknown }).code === "P2002") return true;
  return e instanceof Error && e.message.includes("Unique constraint");
}

/**
 * An event's code generation for one preview: options resolved against the platform settings with packages derived from the hierarchy (the event's
 * and the payload owner's), and a prepared document: for ZenWave every shared entity in its owner's package, for Modelina payloads as named schemas.
 */
async function eventCodegen(event: { id: string; productId: string | null }, sequence: number, selection: CodegenSelection, bundle: ArtifactBundle) {
  const settings = await loadCodegenSettings();
  const resolved = resolveCodegenSelection(selection, settings);
  const inputs = await eventCodegenPlanInputs(event, sequence, settings);
  const published = bundle.files.find((f) => f.path === "asyncapi.yaml")?.content ?? "";
  const prepared = new Map([...new Set(resolved.map((r) => r.entry.engine))].map((engine) => [engine, codegenInputFor(engine, published, { payloadNames: inputs.payloadNames, javaPackages: inputs.javaPackages })]));
  return {
    selection: resolved.map((r) => ({ ...applyDerivedPackages(r, inputs.derived), ...(prepared.get(r.entry.engine) ? { asyncapiYaml: prepared.get(r.entry.engine) } : {}) })),
    runner: getGeneratorRunner(), sourceDateEpoch: Math.floor(Date.parse(bundle.generatedAt) / 1000) || 0,
  };
}

export async function previewDeployment(subject: DeploymentSubject, raw: unknown, ctx: ServiceContext): Promise<{ run: RunView; plan: PreparedPlan; reused?: true }> {
  const entity = await subjectFor(subject, ctx, "deploy.run");
  const entityId = entity.id;
  const input = PreviewSchema.parse(raw);
  const requestHash = digest({ ...input, idempotencyKey: undefined });
  const old = await prisma.deploymentRun.findUnique({ where: { tenantId_idempotencyKey: { tenantId: entity.tenantId, idempotencyKey: input.idempotencyKey } } });
  if (old) {
    if ((entity.subjectKind === "event" ? old.eventSpecId !== entityId : old.entityId !== entityId) || old.workflowId !== input.workflowId || old.artifactVersion !== input.version || old.createdBy !== ctx.userId) asError("This delivery intent belongs to another request");
    const plan = old.snapshot as unknown as PreparedPlan;
    if (plan.requestHash !== requestHash) asError("This delivery intent belongs to another request");
    await readableBundle(plan.bundle, ctx, entity.tenantId);
    return { run: runView(old), plan };
  }
  // G11: a RETIRED event is never deployed; a DEPRECATED one deploys with a warning in the plan's validation notes.
  let lifecycleWarning: string | null = null;
  if (entity.subjectKind === "event") {
    const lifecycle = await prisma.eventSpec.findUnique({ where: { id: entity.id }, select: { status: true, deprecation: true } });
    if (!lifecycle) return asError("Event not found");
    const note = deploymentLifecycleNote(lifecycle.status, parseDeprecation(lifecycle.deprecation));
    if (note.refuse) return asError(note.message);
    lifecycleWarning = note.warning;
  }
  const workflow = await prisma.deploymentWorkflow.findFirst({ where: { id: input.workflowId, tenantId: entity.tenantId, active: true, ...workflowWhere(entity) }, include: { connection: true } });
  if (!workflow || !workflow.connection.active || workflow.connection.tenantId !== entity.tenantId) return asError("Workflow or connection not found");
  if (!entity.domain || !entity.product) return asError("Git deployment uses a tenant/domain/product/schema hierarchy; assign this entity to a product first");
  const targets = workflowTargets(workflow);
  const format = input.format ?? (targets.length === 1 ? targets[0] : asError("Select the exact target for this workflow"));
  if (!targets.includes(format)) return asError("This workflow does not support the selected target");
  if (entity.subjectKind === "event" && format !== "asyncapi") return asError("Events deploy their published AsyncAPI contract");
  if (entity.subjectKind === "entity" && format === "asyncapi") return asError("AsyncAPI delivery requires an event");
  if (workflow.connection.method === "git" && input.connectionId && input.connectionId !== workflow.connectionId) return asError("The Git repository is defined by the saved workflow");
  const version = entity.subjectKind === "event" ? undefined : (await loadTargetVersions(prisma, entity.id, format)).find((v) => v.version === input.version);
  if (entity.subjectKind !== "event" && !version) return asError("The selected schema version was not found");
  let bundle: ArtifactBundle;
  try { bundle = entity.subjectKind === "event" ? await freezeEventArtifact(entity, input.version, ctx) : freezeArtifact({ id: entity.id, name: entity.name, tenant: entity.tenant.slug, domain: entity.domain.slug, product: entity.product.slug, schema: entity.slug }, format, version!); }
  catch (error) { return asError(error instanceof Error ? error.message : "Invalid artifact"); }
  await readableBundle(bundle, ctx, entity.tenantId);
  const id = randomUUID();
  const connection = input.connectionId && input.connectionId !== workflow.connectionId
    ? await prisma.deploymentConnection.findFirst({ where: { id: input.connectionId, tenantId: entity.tenantId, active: true, method: workflow.connection.method } })
    : workflow.connection;
  if (!connection) return asError("Choose an active tenant connection for this deployment method");
  validateTargetMethod(format, methodOf(connection), entity.tenant.deploymentTargetMethods);
  const environment = input.environment ?? workflow.environment;
  const gitOps=await gitOpsWorkflowPolicy(workflow.id,environment);
  validateEnvironment(gitOps?.environments ?? entity.tenant.deploymentEnvironments, environment);
  // Production takes released versions only: a snapshot (an open, still-changing version) is refused there, whatever the method.
  // Development, QA and staging environments (and their registries) take any version.
  if (isProductionEnvironment(environment, environmentDetails(entity.tenant.deploymentEnvironmentDetails))) {
    const label = entity.subjectKind === "event" ? bundle.versionLabel : await entityVersionLabel(entity.id, version!.entityVersion);
    if (label?.endsWith("_snapshot")) return asError(snapshotInProductionMessage(label, environment));
  }
  // An event moves along its workflow's path (environment lifecycle): new content enters the first environment only, as a snapshot; every
  // later environment takes a released version that is already on the environment before it, and a promotion that chooses no generators
  // carries the selection of the delivery that put the version there.
  let promotedCodegen: WorkflowSettings["codegen"] | undefined;
  if (entity.subjectKind === "event") {
    const pipeline = workflowPipeline(gitOps?.environments ?? entity.tenant.deploymentEnvironments, workflow.environment);
    const position = pipeline.indexOf(environment);
    if (position < 0) return asError(`${environment} comes before ${workflow.environment}, where this workflow starts: deliver to ${workflow.environment} or a later environment`);
    if (position > 0) {
      const label = bundle.versionLabel ?? String(input.version);
      if (label.endsWith("_snapshot")) return asError(snapshotBeyondFirstMessage(label, environment, workflow.environment));
      const previous = pipeline[position - 1];
      // Git promotions are squashed from the commits tested on the environment before; regenerating and delivering would skip that selection.
      if (methodOf(connection) === "git") return asError(`Promote v${label} to ${environment} from the Deployments tab: Git promotions carry the changes tested on ${previous}`);
      const there = await prisma.environmentDeployment.findFirst({ where: { eventSpecId: entity.id, environment: previous, eventSpecVersion: { sequence: input.version } }, select: { run: { select: { snapshot: true } } } });
      if (!there) return asError(`v${label} is not on ${previous} yet: promote it to ${previous} before ${environment}`);
      promotedCodegen = (there.run?.snapshot as unknown as PreparedPlan | undefined)?.settings?.codegen;
    }
  }
  const settings = WorkflowSettingsSchema.parse({ ...WorkflowSettingsSchema.parse(workflow.settings), ...input.variables });
  // The destination version follows the published version unless the deployer overrides it: an entity's own contract and a
  // reference to it (pinned by that label) then share one directory.
  if (!input.variables?.contractVersion) {
    if (entity.subjectKind === "event") settings.contractVersion = bundle.versionLabel!;
    else { const label = await entityVersionLabel(entity.id, version!.entityVersion); if (label) settings.contractVersion = label; }
  }
  const baseConfig = destination(connection.config, methodOf(connection));
  let config: ConnectionConfig = baseConfig;
  let fallbackBaseBranch: string | undefined;
  let customBase: { branch: string; from: string } | undefined;
  if (gitOps) {
    if (input.baseBranch && input.baseBranch !== gitOps.baseBranch) return asError(`GitOps delivers ${environment} to its stage branch ${gitOps.baseBranch}`);
    config = { ...baseConfig, url: gitOps.url, baseBranch: gitOps.baseBranch, gitRoot: gitOps.gitRoot };
  } else if (methodOf(connection) === "git") {
    const target = await gitDeliveryTarget(workflow.id, baseConfig, entity.tenant, environment, null);
    // The deployer may target another base branch for this PR; the PR itself is still reviewed in the repository.
    config = { ...baseConfig, url: target.url, baseBranch: input.baseBranch ?? target.branch, gitRoot: target.gitRoot };
    // A branch merely named after the environment is a guess: without it, the PR targets the connection's base branch.
    if (!input.baseBranch && target.source === "environment-name" && target.url === baseConfig.url) fallbackBaseBranch = baseConfig.baseBranch;
    // Another base branch than the environment's is the deployer's own: a dead-end PR (created from the environment's branch if missing).
    if (input.baseBranch && input.baseBranch !== target.branch) customBase = { branch: input.baseBranch, from: target.branch };
  } else if (input.baseBranch) return asError("A base branch applies only to Git deployments");
  // Code generation applies to an event's Git PR only; the platform settings must still enable every selected generator. A delivery that
  // does not choose (Publish, a saved workflow without a choice) generates with the enabled, installed Java generators, as the deploy
  // panel preselects them; a promotion that does not choose carries the previous environment's selection; an explicit empty choice
  // generates nothing.
  let codegenNote: string | undefined;
  const copiesCodegen = !!promotedCodegen && input.variables?.codegen === undefined;
  if (copiesCodegen) settings.codegen = promotedCodegen!;
  if (entity.subjectKind === "event" && methodOf(connection) === "git" && !copiesCodegen && input.variables?.codegen === undefined && !settings.codegen.length) {
    const generators = await enabledCodeGenerators(await loadCodegenSettings());
    settings.codegen = defaultCodegenSelection(generators, (await eventVersionPayloads(entity.id, ctx)).kinds[String(input.version)]);
    if (!settings.codegen.length) codegenNote = generators.length
      ? "No enabled code generator is installed; this PR carries no generated code (Admin › Code Generation › Code generators)"
      : "No code generator is enabled; this PR carries no generated code (Admin › Code Generation › Code generators)";
  }
  const codegen = entity.subjectKind === "event" && methodOf(connection) === "git" && settings.codegen.length
    ? await eventCodegen(entity, input.version, settings.codegen, bundle)
    : undefined;
  // The positional Git layout also writes level files, logical sources and referenced contracts (repository-layout spec).
  if (methodOf(connection) === "git") {
    try {
      await assertSchemaDirectoryAvailable(entity.product.id, bundle.entity.schema, { kind: entity.subjectKind, id: entity.id });
      bundle.layout = entity.subjectKind === "event"
        ? await eventLayoutContext(entity, input.version, bundle.files.find((f) => f.path === bundle.primaryFile)?.content ?? "")
        : await entityLayoutContext({ id: entity.id, slug: entity.slug, tenantId: entity.tenantId, domainId: entity.domain.id, productId: entity.product.id, tenant: entity.tenant }, version!.entityVersion, version!.resolution);
    } catch (error) { return asError(error instanceof Error ? error.message : "The repository layout could not be prepared"); }
  }
  // An event registers each message's value and key schema under subjects derived from its channels (subject naming strategy).
  let registryNotes: string[] = [];
  if (methodOf(connection) === "registry" && entity.subjectKind === "event") {
    try {
      const derived = await eventRegistryPlan(entity, input.version, settings.subjectStrategy);
      bundle.registryNodes = derived.nodes;
      registryNotes = derived.notes;
    } catch (error) { return asError(error instanceof Error ? error.message : "The registry subjects could not be derived"); }
  }
  // The registry enforces the compatibility policy: the workflow's mode, else the subject's effective one (own, product, domain, tenant). Frozen into
  // the plan, so delivery sets on every subject exactly what this preview showed.
  if (methodOf(connection) === "registry") {
    const policy = entity.subjectKind === "event" ? await eventPolicy(prisma, entity.id) : await entityPolicy(prisma, entity.id);
    const mode = settings.registryCompatibility || policy?.mode;
    if (mode) bundle.registryCompatibility = mode;
  }
  // Publishing while an earlier delivery's PR is open: the publisher chose to add a commit to it or to open a new PR. Either way the
  // earlier run stops being waited on once this delivery succeeds (processDeploymentRun), so one version per PR is ever recorded.
  let appendTo: { prNumber: number; branch: string } | undefined;
  let supersedesRunId: string | undefined;
  if (input.pullRequest) {
    const earlier = await prisma.deploymentRun.findFirst({ where: { id: input.pullRequest.runId, tenantId: entity.tenantId, ...subjectWhere(entity), environment, method: "git", status: "SUCCEEDED", prState: "open" }, select: { id: true, receipt: true, connectionId: true } });
    const receipt = earlier?.receipt as unknown as DeliveryReceipt | null;
    if (!earlier || typeof receipt?.prNumber !== "number" || !receipt.branch) return asError("That pull request is no longer waited on; publish again");
    if (methodOf(connection) !== "git" || earlier.connectionId !== connection.id) return asError(`PR #${receipt.prNumber} went through another repository connection; open a new PR instead`);
    supersedesRunId = earlier.id;
    if (input.pullRequest.mode === "append") appendTo = { prNumber: receipt.prNumber, branch: receipt.branch };
  }
  // The version this run delivers: copied into environment_deployments once the delivery is confirmed.
  const deliveredVersion = entity.subjectKind === "event"
    ? { eventSpecVersionId: (await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: entity.id, sequence: input.version }, select: { id: true } }))?.id ?? null }
    : { entityVersionId: (await prisma.entityVersion.findFirst({ where: { entityId: entity.id, sequence: version!.entityVersion }, select: { id: true } }))?.id ?? null };
  const credentials = await credentialsOf(connection, ctx.userId, config.url);
  // A Git preview is reused when nothing that shapes it changed (see previewFingerprint) and the repository still matches; a PR append
  // depends on the open PR's head, so it is always prepared afresh.
  const previewFingerprint = methodOf(connection) === "git" && !input.pullRequest
    ? digest({ connectionId: connection.id, connectionRevision: connection.revision, workflowId: workflow.id, workflowRevision: workflow.revision, gitOpsRevision: gitOps?.revision ?? null, format, environment, bundle, config, settings, codegen: codegen ? { selection: codegen.selection, sourceDateEpoch: codegen.sourceDateEpoch } : null, fallbackBaseBranch: fallbackBaseBranch ?? null, customBase: customBase ?? null, notes: [...registryNotes, codegenNote ?? null, lifecycleWarning ?? null], deliveredVersion })
    : undefined;
  if (previewFingerprint) {
    const reused = await reusableGitPreview(entity, { workflowId: workflow.id, connectionId: connection.id, environment, artifactVersion: bundle.version }, previewFingerprint, config.baseBranch, credentials, ctx);
    if (reused) return reused;
  }
  const plan = await prepareDelivery({ id, method: methodOf(connection), bundle, config, settings, revision: workflow.revision, environment, ...(codegen ? { codegen } : {}), ...(fallbackBaseBranch ? { fallbackBaseBranch } : {}), ...(customBase ? { customBase } : {}), ...(appendTo ? { appendTo } : {}) }, credentials);
  if (supersedesRunId) plan.supersedesRunId = supersedesRunId;
  if(gitOps)plan.gitOpsRevision=gitOps.revision;
  plan.validation.push(...registryNotes);
  if (codegenNote) plan.validation.push(codegenNote);
  if (lifecycleWarning) plan.validation.push(lifecycleWarning);
  plan.requestHash = requestHash;
  if (previewFingerprint) plan.previewFingerprint = previewFingerprint;
  const row = await prisma.$transaction(async (tx) => {
    // The plan froze paths, packages and namespaces from the tenant slug. A slug change (tenant-details.service) locks the tenant row
    // and refuses while previews are pending; sharing that lock here means a preview either lands before it (and blocks it) or sees the new slug.
    const [tenant] = await tx.$queryRaw<{ slug: string }[]>`SELECT slug FROM "tenants" WHERE id=${entity.tenantId} FOR SHARE`;
    if (tenant?.slug !== entity.tenant.slug) asError("The tenant slug changed while this deployment was prepared; preview it again");
    return tx.deploymentRun.create({ data: { id, tenantId: entity.tenantId, ...subjectWhere(entity), ...deliveredVersion, workflowId: workflow.id, connectionId: connection.id, connectionRevision: connection.revision, method: connection.method, format, artifactVersion: bundle.version, artifactVersionLabel: bundle.versionLabel, environment, snapshot: json(plan), planHash: digest(plan), idempotencyKey: input.idempotencyKey, createdBy: ctx.userId, expiresAt: new Date(Date.now() + PREVIEW_TTL_MS) } });
  });
  return { run: runView(row), plan };
}

export const PREVIEW_TTL_MS = 30 * 60 * 1000;

/**
 * The deployer's newest stored Git preview with the same fingerprint, when the repository still matches it (gitPreviewStillCurrent):
 * returned instead of generating the code and diff again, its expiry renewed. Any doubt (a tampered snapshot, an unreachable repository)
 * prepares afresh.
 */
export async function reusableGitPreview(
  entity: { id: string; subjectKind: "entity" | "event"; tenantId: string; tenant: { slug: string } },
  scope: { workflowId: string; connectionId: string; environment: string; artifactVersion: number },
  fingerprint: string, requestedBaseBranch: string, credentials: Credentials, ctx: ServiceContext,
): Promise<{ run: RunView; plan: PreparedPlan; reused: true } | null> {
  const match = await prisma.deploymentRun.findFirst({
    where: { tenantId: entity.tenantId, ...subjectWhere(entity), ...scope, method: "git", status: "PREVIEWED", createdBy: ctx.userId, snapshot: { path: ["previewFingerprint"], equals: fingerprint } },
    orderBy: { createdAt: "desc" },
  });
  if (!match || digest(match.snapshot) !== match.planHash) return null;
  const plan = match.snapshot as unknown as PreparedPlan;
  try { if (!(await gitPreviewStillCurrent(plan, requestedBaseBranch, credentials))) return null; } catch { return null; }
  const row = await prisma.$transaction(async (tx) => {
    // The same tenant-slug lock as a new preview (previewDeployment): renewing makes this a pending preview again.
    const [tenant] = await tx.$queryRaw<{ slug: string }[]>`SELECT slug FROM "tenants" WHERE id=${entity.tenantId} FOR SHARE`;
    if (tenant?.slug !== entity.tenant.slug) return null;
    const { count } = await tx.deploymentRun.updateMany({ where: { id: match.id, status: "PREVIEWED" }, data: { expiresAt: new Date(Date.now() + PREVIEW_TTL_MS) } });
    return count ? tx.deploymentRun.findUnique({ where: { id: match.id } }) : null;
  });
  return row ? { run: runView(row), plan, reused: true } : null;
}

/**
 * Discards the deployer's stored Git preview and every identical one (same fingerprint), so the next preview generates from scratch. A
 * preview writes nothing to the repository, so this deletes only the stored review; a run that was queued or delivered is never touched.
 */
export async function discardDeploymentPreview(subject: DeploymentSubject, runId: string, ctx: ServiceContext): Promise<{ discarded: number }> {
  const entity = await subjectFor(subject, ctx, "deploy.run");
  const mine = { tenantId: entity.tenantId, ...subjectWhere(entity), createdBy: ctx.userId, status: "PREVIEWED" };
  if (typeof runId !== "string" || !runId || runId.length > 100) return asError("Preview not found");
  const run = await prisma.deploymentRun.findFirst({ where: { ...mine, id: runId }, select: { id: true, snapshot: true } });
  if (!run) return asError("This preview was already discarded or delivered");
  const fingerprint = (run.snapshot as unknown as PreparedPlan).previewFingerprint;
  const { count } = await prisma.deploymentRun.deleteMany({ where: fingerprint ? { ...mine, OR: [{ id: run.id }, { snapshot: { path: ["previewFingerprint"], equals: fingerprint } }] } : { ...mine, id: run.id } });
  return { discarded: count };
}

type QueueableRun = Prisma.DeploymentRunGetPayload<{ include: { workflow: true; connection: true } }>;

/** Everything that can refuse a queued delivery, so a caller with side effects of its own (a release) can check first and queue after. */
export async function assertQueueable(subject: DeploymentSubject, run: QueueableRun, input: { acknowledgeOverwrites?: boolean }, ctx: ServiceContext): Promise<void> {
  const entity = await subjectFor(subject, ctx, "deploy.run");
  // A promotion overwrites files edited directly on the environment's branch; those edits are lost silently unless the publisher agreed.
  if ((run.snapshot as unknown as PreparedPlan).promotion?.hotPatches.length && !input.acknowledgeOverwrites) return asError(`Confirm replacing the changes made directly on ${run.environment}`);
  if (!workflowApplies(run.workflow, entity) || !workflowTargets(run.workflow).includes(run.format)) return asError("Workflow is no longer available for this schema or target");
  if (run.method === "git" && run.connectionId !== run.workflow.connectionId) return asError("The Git repository is defined by the saved workflow");
  if (run.method === "git" && (run.snapshot as unknown as PreparedPlan).fileChanges?.every((f) => f.status === "unchanged")) return asError("The preview contains no file changes");
  validateTargetMethod(run.format, methodOf(run), entity.tenant.deploymentTargetMethods);
  assertCodegenStillEnabled(run.snapshot as unknown as PreparedPlan, methodOf(run), await loadCodegenSettings());
  const gitOps=await gitOpsWorkflowPolicy(run.workflowId,run.environment);
  validateEnvironment(gitOps?.environments ?? entity.tenant.deploymentEnvironments, run.environment);
  await assertGitOpsWorkflowRevision(run.workflowId,run.environment,(run.snapshot as unknown as PreparedPlan).gitOpsRevision);
  await readableBundle((run.snapshot as unknown as PreparedPlan).bundle, ctx, entity.tenantId);
  if (!run.workflow.active || !run.connection.active || run.workflow.revision !== (run.snapshot as unknown as PreparedPlan).workflowRevision || run.connection.revision !== run.connectionRevision) asError("Workflow or connection changed; create a new preview");
  if (run.status === "PREVIEWED" && run.expiresAt < new Date()) asError("This preview expired; create a new validated preview");
}

export async function queueDeployment(subject: DeploymentSubject, raw: unknown, ctx: ServiceContext): Promise<RunView> {
  const entity = await subjectFor(subject, ctx, "deploy.run");
  const input = ExecuteSchema.parse(raw);
  const run = await prisma.deploymentRun.findFirst({ where: { id: input.runId, ...subjectWhere(entity), tenantId: entity.tenantId, createdBy: ctx.userId }, include: { workflow: true, connection: true } });
  if (!run || run.planHash !== input.planHash || digest(run.snapshot) !== run.planHash) return asError("Validated preview not found");
  await assertQueueable(subject, run, input, ctx);
  // A repeated execute is a read, never a second external side effect.
  if (run.status === "PREVIEWED") await prisma.deploymentRun.updateMany({ where: { id: run.id, status: "PREVIEWED" }, data: { status: "QUEUED", nextAttemptAt: new Date() } });
  else if (run.status === "UNKNOWN" && run.method !== "http") await prisma.deploymentRun.updateMany({ where: { id: run.id, status: "UNKNOWN" }, data: { status: "QUEUED", nextAttemptAt: new Date() } });
  return runView((await prisma.deploymentRun.findUnique({ where: { id: run.id } }))!);
}

export async function refreshDeploymentReceipt(subject: DeploymentSubject, id: string, ctx: ServiceContext): Promise<RunView> {
  const entity = await subjectFor(subject, ctx, "deploy.read");
  const run = await prisma.deploymentRun.findFirst({ where: { id, ...subjectWhere(entity), tenantId: entity.tenantId }, include: { connection: true } });
  if (!run) return asError("Run not found");
  const receipt = run.receipt as unknown as DeliveryReceipt | null;
  if (run.method === "git" && receipt?.prNumber) {
    if (!run.connection.active) asError("The connection is disabled");
    if (run.connection.revision !== run.connectionRevision) asError("The connection changed; use the recorded PR link or configure a new delivery");
    // A run publishing waits on goes through the same check as the worker, so a merge seen here also records the environment.
    if (await confirmPullRequest(run.id)) {
      const checked = (await prisma.deploymentRun.findUnique({ where: { id }, select: RUN_VIEW_SELECT_WITH_CHECK }))!;
      if (checked.prCheckError) asError(checked.prCheckError);
      return runView(checked);
    }
    const result = await new GitHubClient(ConnectionConfigSchema.parse(run.connection.config).url, await credentialsOf(run.connection, ctx.userId)).prHealth(receipt.prNumber);
    // Only pr-confirmation turns a PR into merged or closed, because it also sets prState and records the environment; a receipt that says
    // "merged" without those would show a version live that no environment record backs. This path refreshes checks and mergeability only.
    const health = result.state === "merged" || result.state === "closed" ? { ...result, state: receipt.state ?? "open" } : result;
    return runView(await prisma.deploymentRun.update({ where: { id }, data: { receipt: json(receiptWithHealth(receipt, health)) } }));
  }
  return runView(run);
}

export async function processDeploymentRun(id: string): Promise<void> {
  const token = randomUUID();
  const claim = await prisma.deploymentRun.updateMany({ where: { id, status: "QUEUED", nextAttemptAt: { lte: new Date() } }, data: { status: "RUNNING", leaseToken: token, leaseUntil: new Date(Date.now() + 15 * 60 * 1000), attemptCount: { increment: 1 } } });
  if (claim.count !== 1) return;
  const run = await prisma.deploymentRun.findUnique({ where: { id }, include: { workflow: true, connection: true } });
  if (!run) return;
  const attempt = await prisma.deploymentAttempt.create({ data: { runId: id, number: run.attemptCount, status: "RUNNING" } });
  const heartbeat = setInterval(() => { void prisma.deploymentRun.updateMany({ where: { id, leaseToken: token, status: "RUNNING" }, data: { leaseUntil: new Date(Date.now() + 15 * 60 * 1000) } }).catch(() => undefined); }, 30000);
  heartbeat.unref();
  let receipt: DeliveryReceipt | undefined, error: string | undefined;
  let status = "SUCCEEDED", nextAttemptAt = new Date();
  try {
    const user = await prisma.user.findUnique({ where: { id: run.createdBy }, select: { id: true, disabledAt: true, roles: { select: ROLE_ROW_SELECT } } });
    const principal = user && !user.disabledAt ? { assignments: assignmentsFromRows(user.roles) } : null;
    const scopeSelect = { id: true, tenantId: true, domainId: true, productId: true, tenant: { select: { deploymentEnvironments: true, deploymentTargetMethods: true } } } as const;
    const subjectRow = run.eventSpecId
      ? await prisma.eventSpec.findUnique({ where: { id: run.eventSpecId }, select: scopeSelect })
      : run.entityId ? await prisma.entity.findUnique({ where: { id: run.entityId }, select: scopeSelect }) : null;
    const entity = subjectRow && { ...subjectRow, subjectKind: run.eventSpecId ? "event" as const : "entity" as const };
    if (!principal || !entity || entity.tenantId !== run.tenantId || !can(principal.assignments, "deploy.run", entity)) asError("Deployment permission was revoked");
    if (!run.connection.active || !run.workflow.active || run.connection.tenantId !== run.tenantId || run.workflow.tenantId !== run.tenantId || (!workflowApplies(run.workflow, entity!) || !workflowTargets(run.workflow).includes(run.format)) || (run.method === "git" && run.connectionId !== run.workflow.connectionId)) asError("The workflow or connection is no longer available");
    validateTargetMethod(run.format, methodOf(run), entity!.tenant.deploymentTargetMethods);
    assertCodegenStillEnabled(run.snapshot as unknown as PreparedPlan, methodOf(run), await loadCodegenSettings());
    const gitOps=await gitOpsWorkflowPolicy(run.workflowId,run.environment);
    validateEnvironment(gitOps?.environments ?? entity!.tenant.deploymentEnvironments, run.environment);
    await assertGitOpsWorkflowRevision(run.workflowId,run.environment,(run.snapshot as unknown as PreparedPlan).gitOpsRevision);
    const plan = run.snapshot as unknown as PreparedPlan;
    if (digest(plan) !== run.planHash || run.connection.revision !== run.connectionRevision || run.workflow.revision !== plan.workflowRevision) asError("Workflow or connection changed; create a new preview");
    await readableBundle(plan.bundle, principal!, run.tenantId);
    receipt = await deliverPrepared(id, methodOf(run), plan, await credentialsOf(run.connection, run.createdBy), run.idempotencyKey, actorTrailers(await resolveCommitActor(prisma, run.createdBy)));
  } catch (e) {
    const failure = e instanceof DeliveryError ? e : new DeliveryError("Deployment could not be completed; verify configuration and create a new preview");
    error = failure.message;
    const canRetry = failure.retryable && run.attemptCount < 5 && (!failure.uncertain || run.method !== "http" || ConnectionConfigSchema.parse(run.connection.config).supportsIdempotency);
    status = canRetry ? "QUEUED" : failure.uncertain ? "UNKNOWN" : "FAILED";
    nextAttemptAt = new Date(Date.now() + (failure.retryAfterMs ?? Math.min(60000 * 2 ** (run.attemptCount - 1), 3600000)));
  } finally { clearInterval(heartbeat); }
  await prisma.$transaction(async (tx) => {
    // A Git delivery opened a PR: it counts once the PR merges (pr-confirmation). Any other method counts now.
    const prOpened = status === "SUCCEEDED" && run.method === "git" && typeof receipt?.prNumber === "number";
    const changed = await tx.deploymentRun.updateMany({ where: { id, status: "RUNNING", leaseToken: token }, data: { status, error: error ?? null, receipt: receipt ? json(receipt) : Prisma.DbNull, leaseUntil: null, leaseToken: null, nextAttemptAt, ...(prOpened ? { prState: "open" } : {}) } });
    if (changed.count === 1) await tx.deploymentAttempt.update({ where: { id: attempt.id }, data: { status, error: error ?? null, receipt: receipt ? json(receipt) : Prisma.DbNull, finishedAt: new Date() } });
    const record = changed.count === 1 && status === "SUCCEEDED" && run.method !== "git" ? runRecord(run) : null;
    if (record) await recordEnvironmentDeployment(tx, record);
    // Once a PR is open, the Git previews made before it for the same subject and environment are spent: they are deleted so the run
    // history shows the PR, not the drafts leading up to it. Previews made after this one, or for another environment, stay.
    if (changed.count === 1 && prOpened) {
      await tx.deploymentRun.deleteMany({ where: { tenantId: run.tenantId, entityId: run.entityId, eventSpecId: run.eventSpecId, environment: run.environment, method: "git", status: "PREVIEWED", createdAt: { lt: run.createdAt } } });
    }
    // The open-PR run this one replaces (a commit on its PR, or the new PR chosen instead) is no longer waited on, nor is any older one
    // still open for the same subject and environment: only this delivery's PR decides what the environment gets.
    const supersedes = (run.snapshot as unknown as PreparedPlan).supersedesRunId;
    if (changed.count === 1 && status === "SUCCEEDED" && supersedes) {
      const subjectOf = run.eventSpecId ? { eventSpecId: run.eventSpecId } : { entityId: run.entityId };
      await tx.deploymentRun.updateMany({ where: { ...subjectOf, environment: run.environment, method: "git", prState: "open", id: { not: id } }, data: { prState: "superseded" } });
    }
  });
}

export async function processDueDeployments(limit = 10): Promise<number> {
  // An interrupted worker leaves an uncertain handoff. Only idempotent providers are automatically reconciled.
  const abandoned = await prisma.deploymentRun.findMany({ where: { status: "RUNNING", leaseUntil: { lt: new Date() } }, take: limit, include: { connection: true } });
  for (const run of abandoned) {
    const repeatable = run.method !== "http" || ConnectionConfigSchema.parse(run.connection.config).supportsIdempotency;
    await prisma.$transaction(async (tx) => {
      const recovered = await tx.deploymentRun.updateMany({ where: { id: run.id, status: "RUNNING", leaseToken: run.leaseToken, leaseUntil: { lt: new Date() } }, data: { status: repeatable && run.attemptCount < 5 ? "QUEUED" : "UNKNOWN", leaseToken: null, leaseUntil: null, error: "Worker interrupted; reconciling the previous attempt", nextAttemptAt: new Date() } });
      if (recovered.count === 1) await tx.deploymentAttempt.updateMany({ where: { runId: run.id, number: run.attemptCount, status: "RUNNING" }, data: { status: "UNKNOWN", finishedAt: new Date(), error: "Worker interrupted before a receipt was recorded" } });
    });
  }
  const due = await prisma.deploymentRun.findMany({ where: { status: "QUEUED", nextAttemptAt: { lte: new Date() } }, select: { id: true }, orderBy: { nextAttemptAt: "asc" }, take: limit });
  // Process sequentially to bound external API and repository-toolchain load.
  for (const run of due) await processDeploymentRun(run.id);
  return due.length + await confirmPullRequests(limit);
}
