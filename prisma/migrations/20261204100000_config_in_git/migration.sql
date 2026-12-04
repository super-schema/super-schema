-- Configuration in Git: tables and columns for the configuration files a Git-mode tenant keeps in its repository.

CREATE TABLE "git_config_documents" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "bindingId" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "productId" TEXT,
  "kind" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "blobSha" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "commitSha" TEXT NOT NULL,
  "body" JSONB NOT NULL
);

CREATE UNIQUE INDEX "git_config_documents_bindingId_path_key" ON "git_config_documents"("bindingId", "path");

CREATE INDEX "git_config_documents_tenantId_productId_idx" ON "git_config_documents"("tenantId", "productId");

ALTER TABLE "git_config_documents" ADD CONSTRAINT "git_config_documents_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "tenant_git_bindings"("id") ON DELETE CASCADE;

CREATE TABLE "tenant_secrets" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "updatedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE UNIQUE INDEX "tenant_secrets_tenantId_name_key" ON "tenant_secrets"("tenantId", "name");

ALTER TABLE "tenant_secrets" ADD CONSTRAINT "tenant_secrets_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Change sets: a tenant-scope change set has no product.
ALTER TABLE "change_sets" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'PRODUCT';
ALTER TABLE "change_sets" ALTER COLUMN "productId" DROP NOT NULL;

-- Deployment connections and webhook endpoints: a secret may be a reference to a tenant secret.
ALTER TABLE "deployment_connections" ALTER COLUMN "credentials" DROP NOT NULL;
ALTER TABLE "deployment_connections" ADD COLUMN "credentialRef" TEXT;

ALTER TABLE "webhook_endpoints" ALTER COLUMN "secret" DROP NOT NULL;
ALTER TABLE "webhook_endpoints" ADD COLUMN "secretRef" TEXT;
ALTER TABLE "webhook_endpoints" ADD COLUMN "name" TEXT;

CREATE UNIQUE INDEX "webhook_endpoints_tenantId_name_key" ON "webhook_endpoints"("tenantId", "name");

-- Tiers and classification levels: NULL tenant is a built-in, otherwise the tenant's own.
ALTER TABLE "product_tiers" ADD COLUMN "tenantId" TEXT;
DROP INDEX "product_tiers_name_key";
CREATE UNIQUE INDEX "product_tiers_tenantId_name_key" ON "product_tiers"("tenantId", "name");
CREATE UNIQUE INDEX "product_tiers_builtin_name_key" ON "product_tiers"("name") WHERE "tenantId" IS NULL;
ALTER TABLE "product_tiers" ADD CONSTRAINT "product_tiers_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "classification_levels" ADD COLUMN "tenantId" TEXT;
DROP INDEX "classification_levels_name_key";
CREATE UNIQUE INDEX "classification_levels_tenantId_name_key" ON "classification_levels"("tenantId", "name");
CREATE UNIQUE INDEX "classification_levels_builtin_name_key" ON "classification_levels"("name") WHERE "tenantId" IS NULL;
ALTER TABLE "classification_levels" ADD CONSTRAINT "classification_levels_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Rows the app makes itself (a binding's repository connection and its workflow); configuration in Git never writes or removes them.
ALTER TABLE "deployment_connections" ADD COLUMN "system" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "deployment_workflows" ADD COLUMN "system" BOOLEAN NOT NULL DEFAULT false;
UPDATE "deployment_connections" SET "system" = true WHERE "name" LIKE 'GitOps repository %';
UPDATE "deployment_workflows" SET "system" = true WHERE "name" = 'GitOps · same repository';
