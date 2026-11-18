-- A product's default deployment workflow: preselected on the Deployments tab of its schemas and events (at most one per product).
ALTER TABLE "deployment_workflows" ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT false;
