// src/services/deployments/promotion.service.ts
// A Git promotion opens one squashed PR into the next environment that carries only this version's changes from the environment below
// (spec docs/superpowers/specs/2026-12-03-event-deployments-board-design.md §Building the squashed content). The first promotion also
// releases the snapshot: its label is rewritten in the PR's paths and contents, and the version row is released when the PR is opened.
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { gitOpsWorkflowPolicy } from "@/lib/gitops/workflow-policy";
import { digest, validateFiles } from "@/lib/deployments/artifact";
import { assertNoTreeCollisions, availableBranch } from "@/lib/deployments/adapters";
import { ConnectionConfigSchema, DeliveryError, ExecuteSchema, type ArtifactFile, type PreparedPlan, type RunPromotionView, type RunView } from "@/lib/deployments/contracts";
import { workflowPipeline } from "@/lib/deployments/environments";
import { branchDate } from "@/lib/deployments/git-branch";
import { GitHubClient } from "@/lib/deployments/github";
import { generatedGitPrTitle } from "@/lib/deployments/pr-title";
import { hotPatches, leftoverLabel, pickSquash, promotedBaseline, relabel, type SourceCommit } from "@/lib/deployments/promotion-squash";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import type { ServiceContext } from "@/types/service-context";
import { assertQueueable, gitDeliveryTarget, PREVIEW_TTL_MS, queueDeployment, reusableGitPreview, runView, subjectFor, subjectWhere, workflowWhere, type DeploymentSubject } from "../deployment-workflow.service";
import { promoteEvent } from "../events/event-publish.service";
import { credentialsOf } from "./connection-credentials";

/** `environment` is the one promoted into; the source is the environment before it in the workflow's pipeline. */
export type Target = { workflowId: string; version: number; environment: string };
export interface PromotionSources {
  sourceEnvironment: string; targetEnvironment: string; releasedFrom?: string; releaseLabel: string;
  commits: { sha: string; message: string; author: string; date: string; prNumber: number; files: number }[];
}

const SNAPSHOT_SUFFIX = "_snapshot";
const refuse = (message: string): never => { throw new DeliveryError(message); };
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
/** Commit file lists are read in small batches, which keeps a long PR from bursting GitHub's rate limit. */
const BATCH = 8;

/** Access, the Git workflow and the version, with the environment the version comes from. */
async function context(subject: DeploymentSubject, target: Target, ctx: ServiceContext, action: "deploy.read" | "deploy.run") {
  if (typeof subject === "string") return refuse("Only events are promoted");
  const entity = await subjectFor(subject, ctx, action);
  const workflow = await prisma.deploymentWorkflow.findFirst({ where: { id: target.workflowId, tenantId: entity.tenantId, active: true, ...workflowWhere(entity) }, include: { connection: true } });
  if (!workflow || !workflow.connection.active || workflow.connection.tenantId !== entity.tenantId) return refuse("Workflow or connection not found");
  if (workflow.connection.method !== "git") return refuse("Promotion by squash applies to Git workflows");
  const policy = await gitOpsWorkflowPolicy(workflow.id, target.environment);
  const pipeline = workflowPipeline(policy?.environments ?? entity.tenant.deploymentEnvironments, workflow.environment);
  const position = pipeline.indexOf(target.environment);
  if (position < 1) return refuse(`Promotion goes to an environment after the first environment of this workflow (${workflow.environment})`);
  const version = await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: entity.id, sequence: target.version }, select: { id: true, major: true, minor: true, patch: true, stage: true } });
  if (!version) return refuse("The selected event version was not found");
  return { entity, workflow, policy, version, sourceEnvironment: pipeline[position - 1] };
}

/** The target has neither a PR open for the version (the run being confirmed excepted) nor a record of it. */
async function assertTargetFree(entity: { id: string; tenantId: string }, versionId: string, environment: string, label: string, exceptRunId?: string): Promise<void> {
  const onTarget = { tenantId: entity.tenantId, eventSpecId: entity.id, eventSpecVersionId: versionId, environment };
  const inFlight = await prisma.deploymentRun.findMany({ where: { ...onTarget, method: "git", ...(exceptRunId ? { id: { not: exceptRunId } } : {}), OR: [{ status: { in: ["QUEUED", "RUNNING"] } }, { status: "SUCCEEDED", prState: "open" }] }, select: { snapshot: true } });
  if (inFlight.some((r) => !(r.snapshot as unknown as PreparedPlan).customBaseBranch)) refuse(`A PR for v${label} is already open on ${environment}`);
  if (await prisma.environmentDeployment.findFirst({ where: onTarget, select: { id: true } })) refuse(`${environment} already has v${label}`);
}

/**
 * The runs that put the version on the source environment, oldest first, and what the promotion would call it. Only a PR merged into the
 * environment's own branch counts (a custom-base PR is a dead end), and the target must not already have the version or a PR for it.
 */
async function sources(c: Awaited<ReturnType<typeof context>>, target: Target) {
  const { entity, workflow, version, sourceEnvironment } = c;
  const rows = await prisma.deploymentRun.findMany({
    where: { tenantId: entity.tenantId, eventSpecId: entity.id, eventSpecVersionId: version.id, workflowId: workflow.id, environment: sourceEnvironment, method: "git", status: "SUCCEEDED", prState: "merged" },
    orderBy: { createdAt: "asc" },
  });
  const runs = rows.map((row) => ({ row, plan: row.snapshot as unknown as PreparedPlan, prNumber: (row.receipt as { prNumber?: unknown } | null)?.prNumber, deadEnd: Boolean((row.receipt as { customBaseBranch?: unknown } | null)?.customBaseBranch) }))
    .filter((r): r is typeof r & { prNumber: number } => !r.plan.customBaseBranch && !r.deadEnd && typeof r.prNumber === "number");
  const label = runs.at(-1)?.row.artifactVersionLabel ?? formatVersionLabel(version, version.stage);
  if (!runs.length) return refuse(`v${label} is not on ${sourceEnvironment} yet`);
  // The delivered label says whether this is the first promotion: the version row may have been released by an earlier, closed attempt.
  const releasedFrom = label.endsWith(SNAPSHOT_SUFFIX) ? label : undefined;
  const releaseLabel = releasedFrom ? label.slice(0, -SNAPSHOT_SUFFIX.length) : label;
  await assertTargetFree(entity, version.id, target.environment, releaseLabel);
  return { runs, label, releasedFrom, releaseLabel };
}

/** Every commit of the source PRs, oldest to newest, with the files each changed. */
async function commitsOf(client: GitHubClient, runs: { prNumber: number }[]): Promise<SourceCommit[]> {
  const seen = new Set<string>();
  const commits: SourceCommit[] = [];
  for (const { prNumber } of runs) {
    const fresh = (await client.pullCommits(prNumber)).filter((c) => !seen.has(c.sha));
    for (let i = 0; i < fresh.length; i += BATCH) {
      const batch = fresh.slice(i, i + BATCH);
      const files = await Promise.all(batch.map((c) => client.commitFiles(c.sha)));
      batch.forEach((c, n) => { seen.add(c.sha); commits.push({ ...c, prNumber, files: files[n] }); });
    }
  }
  return commits;
}

export async function listPromotionSources(subject: DeploymentSubject, target: Target, ctx: ServiceContext): Promise<PromotionSources> {
  const c = await context(subject, target, ctx, "deploy.read");
  const found = await sources(c, target);
  const url = found.runs.at(-1)!.plan.connectionConfig.url;
  const commits = await commitsOf(new GitHubClient(url, await credentialsOf(c.workflow.connection, ctx.userId, url)), found.runs);
  return {
    sourceEnvironment: c.sourceEnvironment, targetEnvironment: target.environment, ...(found.releasedFrom ? { releasedFrom: found.releasedFrom } : {}), releaseLabel: found.releaseLabel,
    commits: commits.map(({ sha, message, author, date, prNumber, files }) => ({ sha, message, author, date, prNumber, files: files.length })),
  };
}

export async function previewPromotion(subject: DeploymentSubject, input: Target & { selectedCommits: string[]; idempotencyKey: string }, ctx: ServiceContext): Promise<{ run: RunView; plan: PreparedPlan; reused?: true }> {
  const c = await context(subject, input, ctx, "deploy.run");
  const { entity, workflow, policy, version } = c;
  const selectedCommits = [...new Set(input.selectedCommits)];
  const requestHash = digest({ workflowId: workflow.id, version: input.version, environment: input.environment, selectedCommits: [...selectedCommits].sort() });
  const old = await prisma.deploymentRun.findUnique({ where: { tenantId_idempotencyKey: { tenantId: entity.tenantId, idempotencyKey: input.idempotencyKey } } });
  if (old) {
    const plan = old.snapshot as unknown as PreparedPlan;
    if (old.eventSpecId !== entity.id || old.workflowId !== workflow.id || old.environment !== input.environment || old.createdBy !== ctx.userId || plan.requestHash !== requestHash) return refuse("This promotion intent belongs to another request");
    return { run: runView(old), plan };
  }
  if (!selectedCommits.length) return refuse("Select at least one commit to promote");
  const found = await sources(c, input);
  const newest = found.runs.at(-1)!;
  const credentials = await credentialsOf(workflow.connection, ctx.userId, newest.plan.connectionConfig.url);
  const sourceClient = new GitHubClient(newest.plan.connectionConfig.url, credentials);
  const commits = await commitsOf(sourceClient, found.runs);
  const known = new Set(commits.map((commit) => commit.sha));
  if (selectedCommits.some((sha) => !known.has(sha))) return refuse(`A selected commit is not part of v${found.label} on ${c.sourceEnvironment}`);

  // The target is resolved the way a delivery to it is (the GitOps stage policy, else the environment's branch).
  const destination = await gitDeliveryTarget(workflow.id, ConnectionConfigSchema.parse(workflow.connection.config), entity.tenant, input.environment, policy);
  const client = destination.url === newest.plan.connectionConfig.url ? sourceClient : new GitHubClient(destination.url, await credentialsOf(workflow.connection, ctx.userId, destination.url));
  await client.verify();
  const baseSha = await client.base(destination.branch);
  const previewFingerprint = digest({ connectionRevision: workflow.connection.revision, workflowRevision: workflow.revision, gitOpsRevision: policy?.revision ?? null, version: input.version, environment: input.environment, selectedCommits: [...selectedCommits].sort(), baseSha });
  const reused = await reusableGitPreview(entity, { workflowId: workflow.id, connectionId: workflow.connectionId, environment: input.environment, artifactVersion: newest.row.artifactVersion }, previewFingerprint, destination.branch, credentials, ctx);
  if (reused) return reused;

  const owned = new Set(found.runs.flatMap((r) => (r.plan.fileChanges ?? []).map((f) => f.path)));
  const { picks, skippedPaths } = pickSquash(commits, new Set(selectedCommits), owned);
  let files: ArtifactFile[] = [];
  let deletions: string[] = [];
  for (const pick of picks) {
    if (pick.deleted) { deletions.push(pick.path); continue; }
    const content = await sourceClient.fileAt(pick.fromSha, pick.path);
    if (content === null) return refuse(`${pick.path} is missing from commit ${pick.fromSha.slice(0, 7)}`);
    files.push({ path: pick.path, content });
  }
  if (found.releasedFrom) ({ files, deletions } = relabel(files, deletions, found.releasedFrom, found.releaseLabel));
  if (found.releasedFrom) {
    // The squash may differ from its source only by the label replacements; a mention relabel left alone would release content that still names the snapshot.
    const leftover = leftoverLabel(files, deletions, found.releasedFrom);
    if (leftover) return refuse(`The promotion still mentions ${found.releasedFrom} in ${leftover}; it cannot be released as ${found.releaseLabel}`);
  }
  if (!files.length) return refuse("The promotion contains no file changes");
  try { validateFiles(files); } catch (e) { return refuse(e instanceof Error ? e.message : "The promotion's files are not valid"); }

  // Every squashed path against the target's tree: what the PR would add, change, or delete there.
  const tree = await client.tree(baseSha);
  // The source delivery was checked against its own tree; the target may hold another case, a symlink, or a file where a directory is needed.
  assertNoTreeCollisions(files, tree);
  const present = new Set(tree.filter((e) => e.type === "blob").map((e) => e.path));
  const wanted = new Set([...files.map((f) => f.path), ...deletions]);
  const current = new Map((await client.readFiles(baseSha, (p) => present.has(p) && wanted.has(p))).map((f) => [f.path, f.content]));
  const fileChanges: NonNullable<PreparedPlan["fileChanges"]> = [
    ...files.map((file) => {
      const before = current.get(file.path);
      return { path: file.path, status: before === undefined ? "added" as const : before === file.content ? "unchanged" as const : "modified" as const, ...(before === undefined ? {} : { before }) };
    }),
    ...deletions.filter((path) => current.has(path)).map((path) => ({ path, status: "deleted" as const, before: current.get(path)! })),
  ];
  if (fileChanges.every((f) => f.status === "unchanged")) return refuse("The promotion contains no file changes");

  // Files someone edited on the target since the last promotion wrote them; the PR replaces them, so the promoter must agree first.
  // A path's baseline is what the newest recorded promotion that wrote it left there; a later promotion of other files says nothing about it.
  const recorded = await prisma.environmentDeployment.findMany({ where: { eventSpecId: entity.id, environment: input.environment, runId: { not: null } }, orderBy: { recordedAt: "desc" }, select: { run: { select: { snapshot: true } } } });
  const patched = hotPatches([...wanted], current, promotedBaseline(recorded.flatMap((r) => (r.run ? [r.run.snapshot as unknown as PreparedPlan] : []))));

  const { settings, bundle } = newest.plan;
  const validation = [`Promotes ${selectedCommits.length} ${selectedCommits.length === 1 ? "commit" : "commits"} of v${found.label} from ${c.sourceEnvironment}`];
  if (found.releasedFrom) validation.push(`Releases ${found.releasedFrom} as ${found.releaseLabel}`);
  if (skippedPaths.length) validation.push(`Left out ${skippedPaths.length} ${skippedPaths.length === 1 ? "file" : "files"} this event does not own: ${skippedPaths.join(", ")}`);
  if (patched.length) validation.push(`Replaces ${patched.length} ${patched.length === 1 ? "file" : "files"} changed directly on ${input.environment}`);
  const plan: PreparedPlan = {
    bundle: { ...bundle, versionLabel: found.releaseLabel },
    // Nothing is generated: generated files come from the source commits, so a generator setting can never block a promotion.
    settings: { ...settings, contractVersion: found.releaseLabel, title: generatedGitPrTitle({ name: bundle.entity.name, version: found.releaseLabel, environment: input.environment }), codegen: [] },
    workflowRevision: workflow.revision, environment: input.environment,
    connectionConfig: { ...newest.plan.connectionConfig, url: destination.url, baseBranch: destination.branch, ...(destination.gitRoot !== undefined ? { gitRoot: destination.gitRoot } : {}) },
    baseSha, branch: await availableBranch(client, { schema: bundle.entity.schema, contractVersion: found.releaseLabel, date: branchDate() }), files, fileChanges,
    promotion: { sourceEnvironment: c.sourceEnvironment, sourceRunIds: found.runs.map((r) => r.row.id), selectedCommits, skippedPaths, ...(found.releasedFrom ? { releasedFrom: found.releasedFrom } : {}), hotPatches: patched },
    validation, requestHash, previewFingerprint, ...(policy ? { gitOpsRevision: policy.revision } : {}),
  };
  const id = randomUUID();
  const row = await prisma.$transaction(async (tx) => {
    // The same tenant-slug lock as a delivery preview: a slug change refuses while previews are pending, and the plan froze paths from it.
    const [tenant] = await tx.$queryRaw<{ slug: string }[]>`SELECT slug FROM "tenants" WHERE id=${entity.tenantId} FOR SHARE`;
    if (tenant?.slug !== entity.tenant.slug) refuse("The tenant slug changed while this promotion was prepared; preview it again");
    return tx.deploymentRun.create({ data: {
      id, tenantId: entity.tenantId, ...subjectWhere(entity), eventSpecVersionId: version.id, workflowId: workflow.id, connectionId: workflow.connectionId, connectionRevision: workflow.connection.revision,
      method: "git", format: newest.row.format, artifactVersion: newest.row.artifactVersion, artifactVersionLabel: found.releaseLabel, environment: input.environment,
      snapshot: json(plan), planHash: digest(plan), idempotencyKey: input.idempotencyKey, createdBy: ctx.userId, expiresAt: new Date(Date.now() + PREVIEW_TTL_MS),
    } });
  });
  return { run: runView(row), plan };
}

/**
 * Opens the promotion: the first one releases the snapshot first (the point where Publish cuts its version too), then the run is queued.
 * Everything that could refuse the delivery is checked before the release, so a refused confirm never leaves a release behind.
 */
export async function confirmPromotion(subject: DeploymentSubject, input: unknown, ctx: ServiceContext): Promise<RunView> {
  if (typeof subject === "string") return refuse("Only events are promoted");
  const entity = await subjectFor(subject, ctx, "deploy.run");
  const parsed = ExecuteSchema.parse(input);
  const run = await prisma.deploymentRun.findFirst({ where: { id: parsed.runId, ...subjectWhere(entity), tenantId: entity.tenantId, createdBy: ctx.userId }, include: { workflow: true, connection: true } });
  if (!run || run.planHash !== parsed.planHash || digest(run.snapshot) !== run.planHash) return refuse("Validated preview not found");
  const promotion = (run.snapshot as unknown as PreparedPlan).promotion;
  if (!promotion) return refuse("This preview is not a promotion");
  // Everything that can refuse happens before the release, so a refused confirm never leaves a snapshot released without a PR.
  await assertQueueable(subject, run, parsed, ctx);
  if (run.status === "PREVIEWED") {
    if (run.eventSpecVersionId) await assertTargetFree(entity, run.eventSpecVersionId, run.environment, run.artifactVersionLabel ?? "", run.id);
    const versionId = run.eventSpecVersionId;
    // A closed first promotion already released the version: promoting again must not release twice.
    if (promotion.releasedFrom && versionId && (await prisma.eventSpecVersion.findUnique({ where: { id: versionId }, select: { stage: true } }))?.stage === "SNAPSHOT") {
      // The database allows one open snapshot, so this normally cannot fire; it stays as a guard against promoting a replaced snapshot.
      if (await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: entity.id, stage: "SNAPSHOT", id: { not: versionId } }, select: { id: true } })) refuse(`v${promotion.releasedFrom} is no longer the open snapshot`);
      const released = await promoteEvent(entity.id, subject.productId, ctx);
      if (!released.success) refuse(released.error.message);
    }
  }
  return queueDeployment(subject, parsed, ctx);
}

/** The promotion a run carries (its plan's `promotion`), or null for a run that is not a promotion; the board drawer lists its commits. */
export async function getRunPromotion(subject: DeploymentSubject, runId: string, ctx: ServiceContext): Promise<RunPromotionView | null> {
  if (typeof subject === "string") return refuse("Only events are promoted");
  const entity = await subjectFor(subject, ctx, "deploy.read");
  const run = await prisma.deploymentRun.findFirst({ where: { id: runId, tenantId: entity.tenantId, ...subjectWhere(entity) }, select: { snapshot: true } });
  if (!run) return refuse("Run not found");
  const promotion = (run.snapshot as unknown as PreparedPlan).promotion;
  if (!promotion) return null;
  // Read access shows which files were replaced, never what someone edited on the environment.
  const { sourceEnvironment, sourceRunIds, selectedCommits, skippedPaths, releasedFrom, hotPatches } = promotion;
  return { sourceEnvironment, sourceRunIds, selectedCommits, skippedPaths, ...(releasedFrom ? { releasedFrom } : {}), hotPatches: hotPatches.map((h) => h.path) };
}

/**
 * What differs between the newest versions recorded on two environments: the label each has and, per path, both contents (null where
 * a side lacks the file). "Newest" is the highest version sequence with a recorded row, and its files are the plan of the run that
 * delivered it, so the comparison is of what was written to each environment, never of the draft.
 */
export async function compareEnvironments(subject: DeploymentSubject, input: { workflowId: string; a: string; b: string }, ctx: ServiceContext): Promise<{ a: string | null; b: string | null; files: { path: string; a: string | null; b: string | null }[] }> {
  if (typeof subject === "string") return refuse("Only events are compared");
  const entity = await subjectFor(subject, ctx, "deploy.read");
  if (!await prisma.deploymentWorkflow.findFirst({ where: { id: input.workflowId, tenantId: entity.tenantId, ...workflowWhere(entity) }, select: { id: true } })) return refuse("Workflow not found");
  const newest = async (environment: string) => {
    const row = await prisma.environmentDeployment.findFirst({
      where: { tenantId: entity.tenantId, eventSpecId: entity.id, environment, run: { workflowId: input.workflowId } },
      orderBy: { eventSpecVersion: { sequence: "desc" } }, select: { run: { select: { artifactVersionLabel: true, snapshot: true } } },
    });
    const plan = row?.run?.snapshot as unknown as PreparedPlan | undefined;
    return { label: row?.run?.artifactVersionLabel ?? null, files: new Map((plan?.files ?? []).map((f) => [f.path, f.content])) };
  };
  const [a, b] = await Promise.all([newest(input.a), newest(input.b)]);
  const files = [...new Set([...a.files.keys(), ...b.files.keys()])].sort()
    .map((path) => ({ path, a: a.files.get(path) ?? null, b: b.files.get(path) ?? null }))
    .filter((f) => f.a !== f.b);
  return { a: a.label, b: b.label, files };
}
