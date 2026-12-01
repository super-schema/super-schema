-- Code generation becomes one platform-wide setting (Admin › Emitters › Code generation) instead of one per tenant.
CREATE TABLE "codegen_config" (
  "id" TEXT NOT NULL,
  "settings" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "codegen_config_pkey" PRIMARY KEY ("id")
);

-- Keep one tenant's settings: one that enables a generator first, then any other saved settings (a saved form with nothing enabled is
-- '{"enabled":{},"defaults":{},"locked":{}}', not '{}'), the system tenant preferred, then by name.
INSERT INTO "codegen_config" ("id", "settings", "updatedAt")
SELECT 'global', t."deploymentCodeGenerators", CURRENT_TIMESTAMP
FROM "tenants" t
ORDER BY jsonb_path_exists(t."deploymentCodeGenerators", '$.enabled.* ? (@ == true)') DESC,
  (t."deploymentCodeGenerators" = '{}'::jsonb), t."isSystem" DESC, t."name"
LIMIT 1
ON CONFLICT ("id") DO NOTHING;

-- The tenant content guard (superschema_guard_tenant_content) still lists this key among operational settings; subtracting an absent
-- key from a JSONB document is a no-op, so the guard needs no change.
ALTER TABLE "tenants" DROP COLUMN "deploymentCodeGenerators";
