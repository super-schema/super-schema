-- Editing server and channel definitions is opt-in for each tenant.
ALTER TABLE "tenants" ADD COLUMN "eventAuthoring" JSONB NOT NULL DEFAULT '{}';
