-- Tenant standard libraries (enterprise model import) and full types on field dictionary entries.
-- Generated with prisma migrate diff from the schema before this change; additive only (no data is changed or removed).

-- AlterTable
ALTER TABLE "field_dictionary_entries" ADD COLUMN     "maxLength" INTEGER,
ADD COLUMN     "precision" INTEGER,
ADD COLUMN     "scale" INTEGER;

-- CreateTable
CREATE TABLE "standard_libraries" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "version" TEXT NOT NULL DEFAULT '1',
    "sourceName" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "standard_libraries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "standard_library_entities" (
    "id" TEXT NOT NULL,
    "libraryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT,
    "fields" JSONB NOT NULL,

    CONSTRAINT "standard_library_entities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "standard_libraries_tenantId_slug_key" ON "standard_libraries"("tenantId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "standard_libraries_tenantId_name_key" ON "standard_libraries"("tenantId", "name");

-- CreateIndex
CREATE INDEX "standard_library_entities_libraryId_category_idx" ON "standard_library_entities"("libraryId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "standard_library_entities_libraryId_name_key" ON "standard_library_entities"("libraryId", "name");

-- AddForeignKey
ALTER TABLE "standard_libraries" ADD CONSTRAINT "standard_libraries_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "standard_library_entities" ADD CONSTRAINT "standard_library_entities_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "standard_libraries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

