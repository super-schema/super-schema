-- Schema compatibility policy at every level (gap report G7). The effective mode of an entity or event is the first one set of:
-- the entity's own (entities.metadata.compatibility) or the event's own (event_specs.compatibilityMode), its product's
-- (products.compatibilityMode), its domain's (domains.policyTemplate.compatibility) and the tenant default
-- (tenants.schemaPolicy.compatibility). None set: advisory (checked against BACKWARD, never refused).
-- tenants.schemaPolicy also holds requireMajorApproval (MAJOR releases need an approved governance request), which a domain's
-- policyTemplate.requireMajorApproval overrides.

ALTER TABLE "tenants" ADD COLUMN "schemaPolicy" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "products" ADD COLUMN "compatibilityMode" TEXT;
ALTER TABLE "products" ADD CONSTRAINT "products_compatibility_mode_check" CHECK ("compatibilityMode" IS NULL OR "compatibilityMode" IN
  ('NONE','BACKWARD','BACKWARD_TRANSITIVE','FORWARD','FORWARD_TRANSITIVE','FULL','FULL_TRANSITIVE'));

ALTER TABLE "event_specs" ADD COLUMN "compatibilityMode" TEXT;
ALTER TABLE "event_specs" ADD CONSTRAINT "event_specs_compatibility_mode_check" CHECK ("compatibilityMode" IS NULL OR "compatibilityMode" IN
  ('NONE','BACKWARD','BACKWARD_TRANSITIVE','FORWARD','FORWARD_TRANSITIVE','FULL','FULL_TRANSITIVE'));

-- The tenant default is a governance setting the application database keeps in both content storage modes (like the deployment settings).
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
  -- Operational tenant settings stay in the application database in both content modes.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'tenants' AND
    (before_document - ARRAY['updatedAt','contentStorage','storageRevision','deploymentEnvironments','deploymentEnvironmentDetails','deploymentTargetMethods','deploymentCodeGenerators','schemaPolicy']) =
    (after_document - ARRAY['updatedAt','contentStorage','storageRevision','deploymentEnvironments','deploymentEnvironmentDetails','deploymentTargetMethods','deploymentCodeGenerators','schemaPolicy'])
    THEN RETURN NEW;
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
