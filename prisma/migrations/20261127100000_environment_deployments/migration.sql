-- Publish is deploy (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md): one "version on environment" table for
-- schemas and events, the run's delivered version and PR state, and a tenant default workflow.

CREATE TABLE "environment_deployments" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "entityId" TEXT,
  "eventSpecId" TEXT,
  "environment" TEXT NOT NULL,
  "entityVersionId" TEXT,
  "eventSpecVersionId" TEXT,
  "source" TEXT NOT NULL,
  "runId" TEXT,
  "recordedBy" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "environment_deployments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "environment_deployments_subject_check" CHECK (("entityId" IS NOT NULL)::int + ("eventSpecId" IS NOT NULL)::int = 1),
  CONSTRAINT "environment_deployments_version_check" CHECK (
    ("entityId" IS NOT NULL AND "entityVersionId" IS NOT NULL AND "eventSpecVersionId" IS NULL)
    OR ("eventSpecId" IS NOT NULL AND "eventSpecVersionId" IS NOT NULL AND "entityVersionId" IS NULL)
  ),
  CONSTRAINT "environment_deployments_source_check" CHECK ("source" IN ('RUN', 'MANUAL'))
);
CREATE UNIQUE INDEX "environment_deployments_entity_environment_key" ON "environment_deployments"("entityId", "environment") WHERE "entityId" IS NOT NULL;
CREATE UNIQUE INDEX "environment_deployments_event_environment_key" ON "environment_deployments"("eventSpecId", "environment") WHERE "eventSpecId" IS NOT NULL;
CREATE INDEX "environment_deployments_tenantId_idx" ON "environment_deployments"("tenantId");
ALTER TABLE "environment_deployments" ADD CONSTRAINT "environment_deployments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "environment_deployments" ADD CONSTRAINT "environment_deployments_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "entities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "environment_deployments" ADD CONSTRAINT "environment_deployments_eventSpecId_fkey" FOREIGN KEY ("eventSpecId") REFERENCES "event_specs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "environment_deployments" ADD CONSTRAINT "environment_deployments_entityVersionId_fkey" FOREIGN KEY ("entityVersionId") REFERENCES "entity_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "environment_deployments" ADD CONSTRAINT "environment_deployments_eventSpecVersionId_fkey" FOREIGN KEY ("eventSpecVersionId") REFERENCES "event_spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The run's delivered version and its PR state.
ALTER TABLE "deployment_runs" ADD COLUMN "entityVersionId" TEXT;
ALTER TABLE "deployment_runs" ADD COLUMN "eventSpecVersionId" TEXT;
ALTER TABLE "deployment_runs" ADD COLUMN "prState" TEXT;
ALTER TABLE "deployment_runs" ADD COLUMN "prCheckedAt" TIMESTAMP(3);
ALTER TABLE "deployment_runs" ADD COLUMN "prCheckError" TEXT;
ALTER TABLE "deployment_runs" ADD CONSTRAINT "deployment_runs_entityVersionId_fkey" FOREIGN KEY ("entityVersionId") REFERENCES "entity_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "deployment_runs" ADD CONSTRAINT "deployment_runs_eventSpecVersionId_fkey" FOREIGN KEY ("eventSpecVersionId") REFERENCES "event_spec_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "deployment_runs_method_prState_idx" ON "deployment_runs"("method", "prState");
ALTER TABLE "environment_deployments" ADD CONSTRAINT "environment_deployments_runId_fkey" FOREIGN KEY ("runId") REFERENCES "deployment_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Manually recorded event environments move over as MANUAL rows; the old table goes (beta: no compatibility copy).
INSERT INTO "environment_deployments" ("id", "tenantId", "eventSpecId", "environment", "eventSpecVersionId", "source", "recordedBy", "recordedAt")
SELECT r."id", e."tenantId", r."eventSpecId", r."environment", r."versionId", 'MANUAL', r."recordedBy", r."recordedAt"
FROM "event_deployment_records" r JOIN "event_specs" e ON e."id" = r."eventSpecId";
DROP TABLE "event_deployment_records";

-- A workflow belongs to a product, a schema, or (the tenant default) neither; never both.
ALTER TABLE "deployment_workflows" DROP CONSTRAINT "deployment_workflows_owner_check";
ALTER TABLE "deployment_workflows" ADD CONSTRAINT "deployment_workflows_owner_check" CHECK (NOT ("entityId" IS NOT NULL AND "productId" IS NOT NULL));
CREATE UNIQUE INDEX "deployment_workflows_one_default_per_tenant" ON "deployment_workflows"("tenantId") WHERE "isDefault" AND "productId" IS NULL AND "entityId" IS NULL;
