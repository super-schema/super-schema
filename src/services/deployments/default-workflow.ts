// src/services/deployments/default-workflow.ts
// The workflow a Publish delivers to (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md): the subject's product
// default, else the tenant default; a tenant-level schema uses the tenant default. Its `environment` is the first environment,
// where a version counts as published. Publish, the header, the environment menu and the pin rule all ask this one resolver.
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { gitOpsStageDestinations } from "@/lib/gitops/workflow-policy";
import type { PublishSubject } from "@/lib/publish/status";

type Db = PrismaClient | Prisma.TransactionClient;

export type DefaultWorkflow = {
  id: string;
  name: string;
  /** The first environment: a version is published once it is here. */
  environment: string;
  method: string;
  source: "product" | "tenant";
  /** Every environment in delivery order: the GitOps stages of a GitOps-managed workflow, else the tenant's environments. */
  environments: string[];
};

export async function resolveDefaultWorkflow(db: Db, subject: PublishSubject): Promise<DefaultWorkflow | null> {
  const owner = subject.kind === "event"
    ? await db.eventSpec.findUnique({ where: { id: subject.id }, select: { tenantId: true, productId: true, tenant: { select: { deploymentEnvironments: true } } } })
    : await db.entity.findUnique({ where: { id: subject.id }, select: { tenantId: true, productId: true, tenant: { select: { deploymentEnvironments: true } } } });
  if (!owner) return null;
  const select = { id: true, name: true, environment: true, connection: { select: { method: true } } } as const;
  const product = owner.productId
    ? await db.deploymentWorkflow.findFirst({ where: { tenantId: owner.tenantId, productId: owner.productId, entityId: null, isDefault: true, active: true }, select })
    : null;
  const tenant = product ? null : await db.deploymentWorkflow.findFirst({ where: { tenantId: owner.tenantId, productId: null, entityId: null, isDefault: true, active: true }, select });
  const row = product ?? tenant;
  if (!row) return null;
  const stages = (await gitOpsStageDestinations([row.id])).get(row.id);
  return {
    id: row.id, name: row.name, environment: row.environment, method: row.connection.method, source: product ? "product" : "tenant",
    environments: stages ? Object.keys(stages.branches) : [...owner.tenant.deploymentEnvironments],
  };
}
