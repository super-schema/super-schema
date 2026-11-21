-- Event lifecycle (gap report G11). An event is ACTIVE, DEPRECATED (it still deploys, with a warning) or RETIRED (deployments refuse it).
-- `deprecation` holds { since, sunset, replacementEventId?, reason? } while the event is DEPRECATED or RETIRED.
-- Additive only: every existing event starts ACTIVE with no deprecation record.

CREATE TYPE "EventStatus" AS ENUM ('ACTIVE', 'DEPRECATED', 'RETIRED');

ALTER TABLE "event_specs" ADD COLUMN "status" "EventStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN "deprecation" JSONB;
