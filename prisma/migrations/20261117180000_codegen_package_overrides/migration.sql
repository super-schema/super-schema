-- Per-language package / namespace overrides for generated code, per entity or event (deployment data, both storage modes).
CREATE TABLE "codegen_package_overrides" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entityId" TEXT,
    "eventSpecId" TEXT,
    "language" TEXT NOT NULL,
    "packageName" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "codegen_package_overrides_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "codegen_package_overrides_one_subject" CHECK (("entityId" IS NULL) <> ("eventSpecId" IS NULL))
);

CREATE UNIQUE INDEX "codegen_package_overrides_entityId_language_key" ON "codegen_package_overrides"("entityId", "language");
CREATE UNIQUE INDEX "codegen_package_overrides_eventSpecId_language_key" ON "codegen_package_overrides"("eventSpecId", "language");
CREATE INDEX "codegen_package_overrides_tenantId_idx" ON "codegen_package_overrides"("tenantId");

ALTER TABLE "codegen_package_overrides" ADD CONSTRAINT "codegen_package_overrides_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "codegen_package_overrides" ADD CONSTRAINT "codegen_package_overrides_entityId_fkey" FOREIGN KEY ("entityId") REFERENCES "entities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "codegen_package_overrides" ADD CONSTRAINT "codegen_package_overrides_eventSpecId_fkey" FOREIGN KEY ("eventSpecId") REFERENCES "event_specs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
