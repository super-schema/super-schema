-- AlterTable
ALTER TABLE "products" ADD COLUMN "requiredRoles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
