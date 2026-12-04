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


-- A stage is a name and a branch: stored stages no longer carry the output `path` they once had (the settings parser is strict).
-- Before the write guard below, which refuses unprojected writes to a Git tenant's rows.
UPDATE "product_git_settings"
SET "stages" = (
  SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(e.elem) = 'object' THEN e.elem - 'path' ELSE e.elem END ORDER BY e.ord), '[]'::jsonb)
  FROM jsonb_array_elements("stages") WITH ORDINALITY AS e(elem, ord)
)
WHERE jsonb_typeof("stages") = 'array' AND "stages"::text LIKE '%"path"%';

UPDATE "tenant_git_bindings"
SET "workflowDefaults" = jsonb_set("workflowDefaults", '{stages}', (
  SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(e.elem) = 'object' THEN e.elem - 'path' ELSE e.elem END ORDER BY e.ord), '[]'::jsonb)
  FROM jsonb_array_elements("workflowDefaults"->'stages') WITH ORDINALITY AS e(elem, ord)
))
WHERE jsonb_typeof("workflowDefaults") = 'object' AND jsonb_typeof("workflowDefaults"->'stages') = 'array' AND "workflowDefaults"->>'stages' LIKE '%"path"%';

-- Configuration in Git: the Git-mode write guard now covers the configuration tables and the tenant columns the files own.
-- Latest definitions: content_tenant from 20261123100000_schema_versions_table, guard from 20261121100000_compatibility_policy.
CREATE OR REPLACE FUNCTION superschema_content_tenant(table_name TEXT, row_data JSONB) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE tenant_id TEXT;
BEGIN
  CASE table_name
    WHEN 'tenants' THEN RETURN row_data->>'id';
    WHEN 'domains', 'entities', 'event_specs', 'traits', 'shared_enums', 'custom_scalars', 'union_types', 'service_definitions',
      'deployment_connections', 'deployment_workflows', 'product_git_settings', 'webhook_endpoints', 'metadata_attribute_definitions',
      'field_dictionary_entries', 'codegen_package_overrides', 'product_tiers', 'classification_levels'
      THEN RETURN row_data->>'tenantId'; -- NULL for a built-in tier or classification level: the platform's, never guarded
    WHEN 'products', 'model_definitions', 'decorator_definitions', 'interface_definitions'
      THEN SELECT "tenantId" INTO tenant_id FROM "domains" WHERE id = row_data->>'domainId';
    WHEN 'fields', 'entity_versions', 'schema_versions'
      THEN SELECT "tenantId" INTO tenant_id FROM "entities" WHERE id = row_data->>'entityId';
    WHEN 'event_spec_versions'
      THEN SELECT "tenantId" INTO tenant_id FROM "event_specs" WHERE id = row_data->>'eventSpecId';
    WHEN 'model_field_definitions'
      THEN SELECT d."tenantId" INTO tenant_id FROM "model_definitions" m JOIN "domains" d ON d.id=m."domainId" WHERE m.id=row_data->>'modelId';
    WHEN 'operations'
      THEN SELECT "tenantId" INTO tenant_id FROM "service_definitions" WHERE id=row_data->>'serviceId';
    WHEN 'operation_parameters', 'operation_responses'
      THEN SELECT s."tenantId" INTO tenant_id FROM "operations" o JOIN "service_definitions" s ON s.id=o."serviceId" WHERE o.id=row_data->>'operationId';
    WHEN 'schema_references' THEN
      CASE row_data->>'fromKind'
        WHEN 'ENTITY_VERSION' THEN SELECT e."tenantId" INTO tenant_id FROM "entity_versions" v JOIN "entities" e ON e.id=v."entityId" WHERE v.id=row_data->>'fromId';
        WHEN 'EVENT_SPEC_VERSION' THEN SELECT e."tenantId" INTO tenant_id FROM "event_spec_versions" v JOIN "event_specs" e ON e.id=v."eventSpecId" WHERE v.id=row_data->>'fromId';
        WHEN 'EVENT_SPEC' THEN SELECT "tenantId" INTO tenant_id FROM "event_specs" WHERE id=row_data->>'fromId';
        WHEN 'TRAIT' THEN SELECT "tenantId" INTO tenant_id FROM "traits" WHERE id=row_data->>'fromId';
        ELSE tenant_id := NULL; -- legacy/orphan reference-cache records have no live content owner
      END CASE;
    ELSE tenant_id := NULL;
  END CASE;
  RETURN tenant_id;
END;
$$;

CREATE OR REPLACE FUNCTION superschema_guard_tenant_content() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  before_document JSONB;
  after_document JSONB;
  owner_id TEXT;
  storage TEXT;
BEGIN
  IF current_setting('superschema.gitops_projection_write', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME = 'tenants' THEN
    IF TG_OP <> 'DELETE' THEN
      IF NEW."contentStorage" IS NULL THEN NEW."contentStorage" := 'database'; END IF;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN before_document := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN after_document := to_jsonb(NEW); END IF;

  -- Hierarchy inserts are provisioning; a nested content insert still fires its own guard.
  IF TG_OP = 'INSERT' AND TG_TABLE_NAME IN ('tenants','domains','products') THEN RETURN NEW; END IF;
  -- Operational tenant settings stay in the application database in both content modes (environments, target methods, schema policy and event authoring are configuration files in Git mode).
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'tenants' AND
    (before_document - ARRAY['updatedAt','contentStorage','storageRevision','deploymentCodeGenerators']) =
    (after_document - ARRAY['updatedAt','contentStorage','storageRevision','deploymentCodeGenerators'])
    THEN RETURN NEW;
  END IF;

  -- Rows the app makes itself (a binding's repository connection and workflow) are derived state, not configuration files.
  IF TG_TABLE_NAME IN ('deployment_connections','deployment_workflows') AND
    (before_document IS NULL OR before_document->>'system' = 'true') AND (after_document IS NULL OR after_document->>'system' = 'true')
    THEN IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  FOREACH owner_id IN ARRAY ARRAY[
    superschema_content_tenant(TG_TABLE_NAME, before_document),
    superschema_content_tenant(TG_TABLE_NAME, after_document)
  ] LOOP
    IF owner_id IS NULL THEN CONTINUE; END IF;
    -- The shared row lock lasts until the content write commits, serializing a storage cutover
    -- against in-flight writes while allowing concurrent database-tenant authoring.
    SELECT "contentStorage" INTO storage FROM "tenants" WHERE id=owner_id FOR SHARE;
    IF storage = 'git' THEN
      RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='GITOPS_AUTHORING_REQUIRED: This tenant stores contracts in Git. Use GitOps authoring and a pull request.';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'deployment_connections','deployment_workflows','product_git_settings','webhook_endpoints','metadata_attribute_definitions',
    'field_dictionary_entries','codegen_package_overrides','product_tiers','classification_levels'
  ] LOOP
    EXECUTE format('CREATE TRIGGER tenant_content_storage_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION superschema_guard_tenant_content()',table_name);
  END LOOP;
END;
$$;
