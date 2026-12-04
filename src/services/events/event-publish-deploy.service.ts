// src/services/events/event-publish-deploy.service.ts
// Publish = deploy for events (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md §Publish): one action versions the
// saved draft (the existing publish) and delivers that version to the first environment of the default workflow (the existing
// preview + queue). A version counts as published once that delivery is confirmed (pr-confirmation, processDeploymentRun).
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { ctxCan } from "@/lib/access/context";
import { DeliveryError, type PreparedPlan, type RunView } from "@/lib/deployments/contracts";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import type { PublishInput } from "@/lib/entity-versioning/types";
import type { EventVersionSummary } from "@/lib/events/types";
import { displayLabel, type PublishSubject, type PullRequestChoice } from "@/lib/publish/status";
import { err, ok, type Result } from "@/types/result";
import type { ServiceContext } from "@/types/service-context";
import { previewDeployment, queueDeployment } from "../deployment-workflow.service";
import { resolveDefaultWorkflow } from "../deployments/default-workflow";
import { deliveredIsCurrent } from "../deployments/environment-deployments";
import type { EmitDeps } from "./event-emit.service";
import { planEventPublishLabel, publishEvent } from "./event-publish.service";
import { assertOwnedEvent } from "./service-guards";

export type PublishAndDeployResult = { version: EventVersionSummary | null; run: RunView | null; deliveryError: string | null };
/**
 * The first step of a reviewed publish: the version is cut and its delivery prepared (a PREVIEWED run: nothing written to Git or a
 * registry yet). `preview` is null when preparing failed (`deliveryError`); the version stands either way and the next Publish delivers it.
 */
export type PreparedEventPublish = {
  version: EventVersionSummary | null;
  /** The delivered version's label (the new one, or the latest going out again). */
  label: string;
  preview: { run: RunView; plan: PreparedPlan; reused?: true } | null;
  deliveryError: string | null;
};
export type { PullRequestChoice };

/** A delivery of this event to `environment` still in flight: queued or running, or a Git PR not merged yet. */
async function inFlight(eventId: string, environment: string) {
  return prisma.deploymentRun.findFirst({
    where: { eventSpecId: eventId, environment, OR: [{ status: { in: ["QUEUED", "RUNNING"] } }, { method: "git", status: "SUCCEEDED", prState: "open" }] },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Publishes in flight on this server, by event: a second publish of the same event while one runs (a double click, two tabs) answers
 * PUBLISH_PENDING at once instead of racing it to a second version or a second delivery. Deliveries already queued are caught by
 * `inFlight`; across several app servers, the version write's own row lock refuses the loser (CONFLICT).
 */
const publishing = new Set<string>();

type PublishRequest = PublishInput & { title?: string; pullRequest?: PullRequestChoice };

async function exclusive<T>(eventId: string, run: () => Promise<Result<T>>): Promise<Result<T>> {
  if (publishing.has(eventId)) return err({ code: "PUBLISH_PENDING", message: "This event is being published; wait for it to finish" });
  publishing.add(eventId);
  try {
    return await run();
  } finally {
    publishing.delete(eventId);
  }
}

/** Publish without a review: versions the draft and queues its delivery at once. */
export async function publishAndDeployEvent(
  eventId: string, productId: string, input: PublishRequest, ctx: ServiceContext, deps: EmitDeps = {},
): Promise<Result<PublishAndDeployResult>> {
  return exclusive<PublishAndDeployResult>(eventId, async () => {
    const prepared = await prepare(eventId, productId, input, ctx, deps);
    if (!prepared.success) return prepared;
    const { version, preview, deliveryError } = prepared.data;
    if (!preview) return ok({ version, run: null, deliveryError });
    try {
      return ok({ version, run: await queueDeployment({ kind: "event", id: eventId, productId }, { runId: preview.run.id, planHash: preview.run.planHash }, ctx), deliveryError: null });
    } catch (e) {
      if (e instanceof DeliveryError) return ok({ version, run: null, deliveryError: e.message });
      throw e;
    }
  });
}

/** A reviewed publish, step 1: versions the draft and prepares its delivery for review (the PR's files and diffs); nothing is delivered. */
export async function prepareEventPublish(
  eventId: string, productId: string, input: PublishRequest, ctx: ServiceContext, deps: EmitDeps = {},
): Promise<Result<PreparedEventPublish>> {
  return exclusive(eventId, () => prepare(eventId, productId, input, ctx, deps));
}

/** A reviewed publish, step 2: delivers the prepared, reviewed plan (opens the PR, or adds the commit to the open one). */
export async function confirmEventPublish(
  eventId: string, productId: string, input: { runId: string; planHash: string }, ctx: ServiceContext,
): Promise<Result<RunView>> {
  const owned = await assertOwnedEvent(prisma, eventId, productId);
  if (!owned.success) return owned;
  try {
    return ok(await queueDeployment({ kind: "event", id: eventId, productId }, input, ctx));
  } catch (e) {
    if (e instanceof DeliveryError) return err({ code: "DELIVERY_FAILED", message: e.message, suggestedFix: "Publish again to prepare a fresh review." });
    throw e;
  }
}

async function prepare(
  eventId: string, productId: string, input: PublishRequest, ctx: ServiceContext, deps: EmitDeps,
): Promise<Result<PreparedEventPublish>> {
  const owned = await assertOwnedEvent(prisma, eventId, productId);
  if (!owned.success) return owned;
  const subject = { kind: "event" as const, id: eventId, productId };
  const workflow = await resolveDefaultWorkflow(prisma, subject);
  if (!workflow) return err({ code: "NO_DEFAULT_WORKFLOW", message: "Set up a default deployment workflow to publish", suggestedFix: "Choose a default workflow for this product, or a tenant default workflow." });

  const pending = await inFlight(eventId, workflow.environment);
  // A PR still open takes the publisher's choice: a commit on it, or a new PR. A delivery still queued or running is waited for.
  let openPr: { mode: PullRequestChoice; runId: string } | undefined;
  if (pending) {
    const label = displayLabel(pending.artifactVersionLabel ?? String(pending.artifactVersion));
    const prNumber = (pending.receipt as { prNumber?: unknown } | null)?.prNumber;
    const waitingOnPr = pending.prState === "open" && typeof prNumber === "number";
    if (!waitingOnPr) return err({ code: "PUBLISH_PENDING", message: `Version ${label} is being delivered to ${workflow.environment}` });
    if (!input.pullRequest) {
      return err({ code: "PUBLISH_PENDING", message: `Version ${label} is waiting for PR #${prNumber} to merge`, suggestedFix: `Choose to add a commit to PR #${prNumber} or to open a new PR.` });
    }
    openPr = { mode: input.pullRequest, runId: pending.id };
  }

  const planned = await planEventPublishLabel(prisma, eventId);
  if (!planned.success) return planned;
  let version: EventVersionSummary | null = null;
  let sequence: number;
  let label: string;
  if (planned.data.hasChanges) {
    const published = await publishEvent(eventId, productId, { bump: input.bump, changeSummary: input.changeSummary }, ctx, deps);
    if (!published.success) return published;
    version = published.data;
    sequence = published.data.sequence;
    label = published.data.label;
  } else {
    // No changes: the latest version goes out again when the first environment does not have it (a refused delivery, a closed PR).
    const latest = await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: eventId }, orderBy: { sequence: "desc" }, select: { id: true, sequence: true, major: true, minor: true, patch: true, stage: true, updatedAt: true, releasedAt: true } });
    const row = latest && await prisma.environmentDeployment.findFirst({ where: { eventSpecId: eventId, environment: workflow.environment, eventSpecVersionId: latest.id }, select: { recordedAt: true, run: { select: { createdAt: true } } } });
    // A snapshot rewritten after its delivery goes out again (its Git folder is replaced; see prepareDelivery).
    const there = latest && row && deliveredIsCurrent(latest, row);
    if (!latest || there) return err({ code: "NO_CHANGES", message: latest ? `Nothing to publish: ${workflow.environment} already has v${displayLabel(formatVersionLabel(latest, latest.stage))}` : "Nothing to publish yet" });
    sequence = latest.sequence;
    label = formatVersionLabel(latest, latest.stage);
  }

  try {
    const preview = await previewDeployment(subject, { workflowId: workflow.id, format: "asyncapi", version: sequence, idempotencyKey: randomUUID(), ...(input.title?.trim() ? { variables: { title: input.title.trim() } } : {}), ...(openPr ? { pullRequest: openPr } : {}) }, ctx);
    return ok({ version, label, preview, deliveryError: null });
  } catch (e) {
    // The version stands (it was cut from the saved draft); the next Publish delivers it again.
    if (e instanceof DeliveryError) return ok({ version, label, preview: null, deliveryError: e.message });
    throw e;
  }
}

/**
 * Stops waiting for a delivery so publishing works again: a Git delivery's PR is no longer waited for (the PR itself is left on the
 * repository), and a delivery still queued (no worker picked it up, or a retry waits for its backoff) is cancelled before it starts.
 */
export async function stopWaiting(subject: PublishSubject, runId: string, ctx: ServiceContext): Promise<Result<void>> {
  const where = subject.kind === "event" ? { eventSpecId: subject.id } : { entityId: subject.id };
  const run = await prisma.deploymentRun.findFirst({ where: { id: runId, ...where, OR: [{ prState: "open" }, { status: "QUEUED" }] }, select: { id: true, tenantId: true, status: true, eventSpec: { select: { domainId: true, productId: true } }, entity: { select: { domainId: true, productId: true } } } });
  if (!run) return err({ code: "NOT_FOUND", message: "No delivery is waiting" });
  const place = run.eventSpec ?? run.entity;
  if (!ctxCan(ctx, "deploy.run", { tenantId: run.tenantId, domainId: place?.domainId ?? undefined, productId: place?.productId ?? undefined })) {
    return err({ code: "FORBIDDEN", message: "Deployment access to this product is required" });
  }
  if (run.status === "QUEUED") {
    // Only an unclaimed run: a worker claims QUEUED → RUNNING atomically, so a delivery already under way is never cut off.
    const cancelled = await prisma.deploymentRun.updateMany({ where: { id: run.id, status: "QUEUED" }, data: { status: "FAILED", error: "Cancelled before delivery started", nextAttemptAt: new Date() } });
    if (cancelled.count === 1) return ok(undefined);
    return err({ code: "PUBLISH_PENDING", message: "The delivery has started; wait for it to finish" });
  }
  // `abandoned`, not `closed`: Publish stops waiting for the PR, but it is still checked, so a merge later is still recorded.
  await prisma.deploymentRun.updateMany({ where: { id: run.id, prState: "open" }, data: { prState: "abandoned", prCheckError: null } });
  return ok(undefined);
}
