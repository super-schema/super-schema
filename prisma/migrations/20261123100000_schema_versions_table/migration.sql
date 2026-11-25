-- Generated schema versions get their own table (spec docs/superpowers/specs/2026-11-21-schema-versions-table-design.md). They lived in one JSON
-- key, entities.metadata.schemaVersions, which every writer rewrote whole: a published version (a contract consumers and registries depend on)
-- was not immutable, concurrent generate / publish / deploy lost each other's change, and every entity read carried every generated file.
-- The project is pre-production: the data moves in one step and the key is removed (no dual write, no fallback reader).

CREATE TABLE "schema_versions" (
  "id" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "entityVersion" INTEGER NOT NULL,
  "output" TEXT NOT NULL,
  "files" JSONB,
  "primaryFile" TEXT,
  "resolution" JSONB,
  "fieldTypeMappings" JSONB,
  "typeOverrideSnapshot" JSONB,
  "overrideDriftSummary" JSONB,
  "compatibility" JSONB,
  -- A version built from the Git canonical source (Git-stored tenants): the commit and the canonical version it was built from.
  "gitCanonicalCommit" TEXT,
  "gitCanonicalVersion" TEXT,
  "generatedAt" TIMESTAMP(3) NOT NULL,
  "publishedAt" TIMESTAMP(3),
  "deployedAt" TIMESTAMP(3),
  CONSTRAINT "schema_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "schema_versions_status_check" CHECK ("status" IN ('draft', 'published', 'deployed')),
  CONSTRAINT "schema_versions_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "entities"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "schema_versions_entityId_target_version_key" ON "schema_versions"("entityId", "target", "version");
CREATE INDEX "schema_versions_entityId_target_status_idx" ON "schema_versions"("entityId", "target", "status");

-- A published (or deployed) version is frozen: only its status may move between published and deployed (with deployedAt). A draft is
-- rewritten by the next generation and may be published.
CREATE OR REPLACE FUNCTION superschema_schema_version_immutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'draft' THEN RETURN NEW; END IF;
  IF NEW."status" = 'draft' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SCHEMA_VERSION_IMMUTABLE: a published schema version cannot become a draft again';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'deployedAt']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'deployedAt']) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'SCHEMA_VERSION_IMMUTABLE: a published schema version is immutable (only published <-> deployed may change)';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER schema_versions_immutable BEFORE UPDATE ON "schema_versions" FOR EACH ROW EXECUTE FUNCTION superschema_schema_version_immutable();

-- Git-stored tenants write their content through GitOps, schema versions included (as the entity metadata write was guarded before).
CREATE OR REPLACE FUNCTION superschema_content_tenant(table_name TEXT, row_data JSONB) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE tenant_id TEXT;
BEGIN
  CASE table_name
    WHEN 'tenants' THEN RETURN row_data->>'id';
    WHEN 'domains', 'entities', 'event_specs', 'traits', 'shared_enums', 'custom_scalars', 'union_types', 'service_definitions'
      THEN RETURN row_data->>'tenantId';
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
CREATE TRIGGER tenant_content_storage_guard BEFORE INSERT OR UPDATE OR DELETE ON "schema_versions" FOR EACH ROW EXECUTE FUNCTION superschema_guard_tenant_content();

-- Move the stored versions: one row per element of metadata.schemaVersions[target][] (a malformed element is skipped), then drop the key.
SELECT set_config('superschema.gitops_projection_write', 'on', false);

INSERT INTO "schema_versions" ("id", "entityId", "target", "version", "status", "entityVersion", "output", "files", "primaryFile", "resolution",
  "fieldTypeMappings", "typeOverrideSnapshot", "overrideDriftSummary", "compatibility", "gitCanonicalCommit", "gitCanonicalVersion", "generatedAt", "publishedAt", "deployedAt")
SELECT
  'sv_' || md5(e.id || '/' || t.key || '/' || (v.value ->> 'version')),
  e.id, t.key, (v.value ->> 'version')::int,
  CASE WHEN v.value ->> 'status' IN ('draft', 'published', 'deployed') THEN v.value ->> 'status' ELSE 'draft' END,
  COALESCE((v.value ->> 'entityVersion')::int, 0),
  COALESCE(v.value ->> 'output', ''),
  v.value -> 'files', v.value ->> 'primaryFile', v.value -> 'resolution',
  v.value -> 'fieldTypeMappings', v.value -> 'typeOverrideSnapshot', v.value -> 'overrideDriftSummary', v.value -> 'compatibility',
  v.value ->> 'gitCanonicalCommit', v.value ->> 'gitCanonicalVersion',
  COALESCE(NULLIF(v.value ->> 'generatedAt', '')::timestamptz, now()),
  NULLIF(v.value ->> 'publishedAt', '')::timestamptz,
  NULLIF(v.value ->> 'deployedAt', '')::timestamptz
FROM "entities" e
CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(e."metadata" -> 'schemaVersions') = 'object' THEN e."metadata" -> 'schemaVersions' ELSE '{}'::jsonb END) AS t
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.value) = 'array' THEN t.value ELSE '[]'::jsonb END) AS v
WHERE jsonb_typeof(v.value) = 'object' AND (v.value ->> 'version') ~ '^[0-9]+$'
ON CONFLICT ("entityId", "target", "version") DO NOTHING;

-- Older stores could hold several drafts or deployed versions of one target. Only the newest draft is kept (a generation always rewrote the
-- head draft; older ones were superseded), and only the newest deployed version stays deployed (the others go back to published).
DELETE FROM "schema_versions" s
WHERE s."status" = 'draft'
  AND EXISTS (SELECT 1 FROM "schema_versions" n WHERE n."entityId" = s."entityId" AND n."target" = s."target" AND n."status" = 'draft' AND n."version" > s."version");
UPDATE "schema_versions" s SET "status" = 'published'
WHERE s."status" = 'deployed'
  AND EXISTS (SELECT 1 FROM "schema_versions" n WHERE n."entityId" = s."entityId" AND n."target" = s."target" AND n."status" = 'deployed' AND n."version" > s."version");

UPDATE "entities" SET "metadata" = "metadata" - 'schemaVersions' WHERE "metadata" ? 'schemaVersions';

-- At most one deployed version per target, at most one draft (the head a generation rewrites).
CREATE UNIQUE INDEX "schema_versions_one_deployed" ON "schema_versions"("entityId", "target") WHERE "status" = 'deployed';
CREATE UNIQUE INDEX "schema_versions_one_draft" ON "schema_versions"("entityId", "target") WHERE "status" = 'draft';


SELECT set_config('superschema.gitops_projection_write', 'off', false);
