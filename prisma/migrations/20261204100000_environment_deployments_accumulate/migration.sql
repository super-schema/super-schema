-- DropIndex
DROP INDEX "environment_deployments_entity_environment_key";

-- DropIndex
DROP INDEX "environment_deployments_event_environment_key";

-- CreateIndex
CREATE UNIQUE INDEX "environment_deployments_entity_environment_version_key" ON "environment_deployments"("entityId", "environment", "entityVersionId") WHERE "entityId" IS NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "environment_deployments_event_environment_version_key" ON "environment_deployments"("eventSpecId", "environment", "eventSpecVersionId") WHERE "eventSpecId" IS NOT NULL;
