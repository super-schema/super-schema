// src/services/deployments/pr-confirmation.ts
// A Git delivery counts once its PR merges (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md §When a record is
// written): open Git runs (and abandoned ones: Stop waiting) are checked by the deployment worker and, for one subject, when its page
// loads. A merge writes the environment row unless a newer delivery already did; a closed PR writes nothing; a failed check keeps the
// run open and says so.
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { ConnectionConfigSchema, type Credentials, type DeliveryReceipt, type PreparedPlan, type PullRequestHealth } from "@/lib/deployments/contracts";
import { GitHubClient } from "@/lib/deployments/github";
import type { PublishSubject } from "@/lib/publish/status";
import { credentialsOf } from "./connection-credentials";
import { recordEnvironmentDeployment, runRecord } from "./environment-deployments";

const CHECK_FAILED = "Could not check the pull request status";
/** A page load does not ask GitHub again about a run checked this recently (the worker keeps its own pace). */
const RECHECK_AFTER_MS = 15_000;
const WATCHED = ["open", "abandoned"];
const OPEN_GIT = { method: "git", status: "SUCCEEDED", prState: { in: WATCHED } } as const;
const RUN_INCLUDE = { connection: true } as const;
type OpenRun = NonNullable<Awaited<ReturnType<typeof prisma.deploymentRun.findFirst<{ include: typeof RUN_INCLUDE }>>>>;

/** The receipt with what GitHub last said about the PR: its state, checks and mergeability, which the board's status chips read. */
export function receiptWithHealth(receipt: DeliveryReceipt, health: PullRequestHealth): DeliveryReceipt {
  const { state, checks, mergeable, mergeableState, headSha, mergeCommitSha, mergedAt } = health;
  return { ...receipt, state, checks, mergeable, mergeableState, headSha, mergeCommitSha, mergedAt };
}

/** One run's check; never throws, so one bad run (GitHub, credentials, the database) never stops the others. */
async function checkSafely(run: OpenRun): Promise<void> {
  try {
    await check(run);
  } catch {
    await prisma.deploymentRun.update({ where: { id: run.id }, data: { prCheckedAt: new Date(), prCheckError: CHECK_FAILED } }).catch(() => undefined);
  }
}

/** With the credentials of whoever delivered the run, as the delivery itself used: a viewer's own (or missing) access never decides it. */
async function check(run: OpenRun): Promise<void> {
  const credentialsFor = (r: OpenRun): Promise<Credentials> => credentialsOf(r.connection, r.createdBy);
  const prNumber = (run.receipt as { prNumber?: unknown } | null)?.prNumber;
  if (typeof prNumber !== "number") {
    await prisma.deploymentRun.update({ where: { id: run.id }, data: { prCheckedAt: new Date(), prCheckError: CHECK_FAILED } });
    return;
  }
  let health: PullRequestHealth;
  try {
    health = await new GitHubClient(ConnectionConfigSchema.parse(run.connection.config).url, await credentialsFor(run)).prHealth(prNumber);
  } catch {
    await prisma.deploymentRun.update({ where: { id: run.id }, data: { prCheckedAt: new Date(), prCheckError: CHECK_FAILED } });
    return;
  }
  // The receipt keeps what GitHub said last (draft included), which the deployments tab shows; `prState` is what publishing waits on.
  const { state } = health;
  const receipt = receiptWithHealth(run.receipt as unknown as DeliveryReceipt, health) as unknown as Prisma.InputJsonValue;
  const checked = { prCheckedAt: new Date(), prCheckError: null, receipt };
  if (state === "merged") {
    await prisma.$transaction(async (tx) => {
      const changed = await tx.deploymentRun.updateMany({ where: { id: run.id, prState: { in: WATCHED } }, data: { prState: "merged", ...checked } });
      // A PR into the deployer's own base branch is a dead end: merging it does not put the version on the environment.
      const record = (run.snapshot as unknown as PreparedPlan | null)?.customBaseBranch ? null : runRecord(run);
      // Environments accumulate versions, so a PR merged late (an abandoned one) adds its own version's row beside the newer ones.
      if (changed.count === 1 && record) await recordEnvironmentDeployment(tx, record);
    });
  } else if (state === "closed") {
    await prisma.deploymentRun.updateMany({ where: { id: run.id, prState: { in: WATCHED } }, data: { prState: "closed", ...checked } });
  } else {
    await prisma.deploymentRun.update({ where: { id: run.id }, data: checked });
  }
}

/** One open Git run checked now, whatever its last check (the deployments tab's refresh). False when the run is not an open Git run. */
export async function confirmPullRequest(runId: string): Promise<boolean> {
  const run = await prisma.deploymentRun.findFirst({ where: { id: runId, ...OPEN_GIT }, include: RUN_INCLUDE });
  if (!run) return false;
  await checkSafely(run);
  return true;
}

/** The worker's pass: the least recently checked open Git runs, with their creator's credentials (as delivery uses). */
export async function confirmPullRequests(limit = 10): Promise<number> {
  const runs = await prisma.deploymentRun.findMany({ where: OPEN_GIT, include: RUN_INCLUDE, orderBy: [{ prCheckedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }], take: limit });
  for (const run of runs) await checkSafely(run);
  return runs.length;
}

/** One subject's open Git runs not checked in the last few seconds, checked now, so a merge shows without a running worker. */
export async function refreshSubjectPullRequests(subject: PublishSubject): Promise<void> {
  const where = subject.kind === "event" ? { eventSpecId: subject.id } : { entityId: subject.id };
  const stale = { OR: [{ prCheckedAt: null }, { prCheckedAt: { lt: new Date(Date.now() - RECHECK_AFTER_MS) } }] };
  const runs = await prisma.deploymentRun.findMany({ where: { ...OPEN_GIT, ...where, ...stale }, include: RUN_INCLUDE });
  for (const run of runs) await checkSafely(run);
}
