-- MAJOR release governance for events as well as entities, and the release notification types (gap report G8, G9).
--
-- A governance request is about an entity or an event. `entityId` keeps its key for both kinds (an event request holds the event's id
-- there, exactly as an entity request holds the entity's), `subjectKind` says which, and `eventSpecId` names the event (CHECK below).

-- ── governance requests about events ─────────────────────────────────────────
CREATE TYPE "GovernanceSubjectKind" AS ENUM ('ENTITY', 'EVENT');
ALTER TABLE "governance_requests" ADD COLUMN "subjectKind" "GovernanceSubjectKind" NOT NULL DEFAULT 'ENTITY';
ALTER TABLE "governance_requests" ADD COLUMN "eventSpecId" TEXT;
ALTER TABLE "governance_requests" ADD CONSTRAINT "governance_requests_event_subject_check"
  CHECK ("subjectKind" = 'ENTITY' OR "eventSpecId" IS NOT NULL);
CREATE INDEX "governance_requests_eventSpecId_idx" ON "governance_requests"("eventSpecId");
CREATE INDEX "governance_requests_subject_idx" ON "governance_requests"("subjectKind", "entityId", "versionId");

-- ── notification types for releases and outdated dependencies ────────────────
-- Added inside this migration's transaction (src/lib/pglite-migrate.ts); no statement of this file uses either value.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'VERSION_RELEASED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'DEPENDENCY_OUTDATED';
