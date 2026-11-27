// src/services/deployments/environment-deployments.ts
// Writes the one "version on environment" row (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md §Data).
import type { PrismaClient, Prisma } from "@/generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export type EnvironmentDeploymentInput = {
  tenantId: string;
  subject: { entityId: string } | { eventSpecId: string };
  environment: string;
  versionId: string;
  source: "RUN" | "MANUAL";
  runId?: string;
  userId: string;
};

/** Replaces the subject's row for `environment` (one per subject and environment; a partial unique index, so no Prisma upsert key). */
export async function recordEnvironmentDeployment(tx: Db, input: EnvironmentDeploymentInput): Promise<void> {
  const subject = "entityId" in input.subject ? { entityId: input.subject.entityId } : { eventSpecId: input.subject.eventSpecId };
  const version = "entityId" in input.subject ? { entityVersionId: input.versionId } : { eventSpecVersionId: input.versionId };
  await tx.environmentDeployment.deleteMany({ where: { ...subject, environment: input.environment } });
  await tx.environmentDeployment.create({
    data: { tenantId: input.tenantId, ...subject, ...version, environment: input.environment, source: input.source, runId: input.runId ?? null, recordedBy: input.userId },
  });
}

/** The row a confirmed run writes: the run's subject, environment and version. Null when the run carries no version (older runs). */
export function runRecord(run: { tenantId: string; id: string; entityId: string | null; eventSpecId: string | null; entityVersionId: string | null; eventSpecVersionId: string | null; environment: string; createdBy: string }): EnvironmentDeploymentInput | null {
  if (run.eventSpecId && run.eventSpecVersionId) return { tenantId: run.tenantId, subject: { eventSpecId: run.eventSpecId }, environment: run.environment, versionId: run.eventSpecVersionId, source: "RUN", runId: run.id, userId: run.createdBy };
  if (run.entityId && run.entityVersionId) return { tenantId: run.tenantId, subject: { entityId: run.entityId }, environment: run.environment, versionId: run.entityVersionId, source: "RUN", runId: run.id, userId: run.createdBy };
  return null;
}
