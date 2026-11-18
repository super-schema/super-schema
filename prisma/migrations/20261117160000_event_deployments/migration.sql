ALTER TABLE "deployment_runs" ALTER COLUMN "entityId" DROP NOT NULL;
ALTER TABLE "deployment_runs" ADD COLUMN "eventSpecId" TEXT;
ALTER TABLE "deployment_runs" ADD COLUMN "artifactVersionLabel" TEXT;
ALTER TABLE "deployment_runs" ADD CONSTRAINT "deployment_runs_eventSpecId_fkey"
  FOREIGN KEY ("eventSpecId") REFERENCES "event_specs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "deployment_runs" ADD CONSTRAINT "deployment_runs_subject_check"
  CHECK (("entityId" IS NOT NULL)::int + ("eventSpecId" IS NOT NULL)::int = 1);
CREATE INDEX "deployment_runs_tenantId_eventSpecId_createdAt_idx" ON "deployment_runs"("tenantId", "eventSpecId", "createdAt");

CREATE TABLE "event_deployment_records" (
  "id" TEXT NOT NULL,
  "eventSpecId" TEXT NOT NULL,
  "versionId" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "recordedBy" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_deployment_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_deployment_records_eventSpecId_fkey" FOREIGN KEY ("eventSpecId") REFERENCES "event_specs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_deployment_records_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "event_spec_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "event_deployment_records_eventSpecId_environment_key" ON "event_deployment_records"("eventSpecId", "environment");
