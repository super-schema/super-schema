// src/services/deployments/pr-confirmation.ts
// A Git delivery counts once its PR merges (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md §When a record is
// written): open Git runs are checked by the deployment worker and, for one subject, when its page loads. A merge writes the
// environment row; a closed PR writes nothing; a failed check keeps the run open and says so.
import { prisma } from "@/lib/db";
import { ConnectionConfigSchema, type Credentials } from "@/lib/deployments/contracts";
import { GitHubClient } from "@/lib/deployments/github";
import type { PublishSubject } from "@/lib/publish/status";
import type { ServiceContext } from "@/types/service-context";
import { credentialsOf } from "../deployment-workflow.service";
import { recordEnvironmentDeployment, runRecord } from "./environment-deployments";

const CHECK_FAILED = "Could not check the pull request status";
const OPEN_GIT = { method: "git", status: "SUCCEEDED", prState: "open" } as const;
const RUN_INCLUDE = { connection: true } as const;
type OpenRun = NonNullable<Awaited<ReturnType<typeof prisma.deploymentRun.findFirst<{ include: typeof RUN_INCLUDE }>>>>;

async function check(run: OpenRun, credentialsFor: (run: OpenRun) => Promise<Credentials>): Promise<void> {
  const prNumber = (run.receipt as { prNumber?: unknown } | null)?.prNumber;
  if (typeof prNumber !== "number") {
    await prisma.deploymentRun.update({ where: { id: run.id }, data: { prCheckedAt: new Date(), prCheckError: CHECK_FAILED } });
    return;
  }
  let state: string;
  try {
    state = (await new GitHubClient(ConnectionConfigSchema.parse(run.connection.config).url, await credentialsFor(run)).prStatus(prNumber)).state;
  } catch {
    await prisma.deploymentRun.update({ where: { id: run.id }, data: { prCheckedAt: new Date(), prCheckError: CHECK_FAILED } });
    return;
  }
  const checked = { prCheckedAt: new Date(), prCheckError: null };
  if (state === "merged") {
    await prisma.$transaction(async (tx) => {
      const changed = await tx.deploymentRun.updateMany({ where: { id: run.id, prState: "open" }, data: { prState: "merged", ...checked } });
      const record = runRecord(run);
      if (changed.count === 1 && record) await recordEnvironmentDeployment(tx, record);
    });
  } else if (state === "closed") {
    await prisma.deploymentRun.updateMany({ where: { id: run.id, prState: "open" }, data: { prState: "closed", ...checked } });
  } else {
    await prisma.deploymentRun.update({ where: { id: run.id }, data: checked });
  }
}

/** The worker's pass: the least recently checked open Git runs, with their creator's credentials (as delivery uses). */
export async function confirmPullRequests(limit = 10): Promise<number> {
  const runs = await prisma.deploymentRun.findMany({ where: OPEN_GIT, include: RUN_INCLUDE, orderBy: [{ prCheckedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }], take: limit });
  for (const run of runs) await check(run, (r) => credentialsOf(r.connection, r.createdBy));
  return runs.length;
}

/** One subject's open Git runs, checked now with the viewer's credentials, so a merge shows without a running worker. */
export async function refreshSubjectPullRequests(subject: PublishSubject, ctx: ServiceContext): Promise<void> {
  const where = subject.kind === "event" ? { eventSpecId: subject.id } : { entityId: subject.id };
  const runs = await prisma.deploymentRun.findMany({ where: { ...OPEN_GIT, ...where }, include: RUN_INCLUDE });
  for (const run of runs) await check(run, (r) => credentialsOf(r.connection, ctx.userId));
}
