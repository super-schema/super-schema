-- At most one default workflow per product, enforced by the database so concurrent saves cannot leave two defaults.
-- Keep the most recently updated default where duplicates already exist.
UPDATE "deployment_workflows" AS w SET "isDefault" = false
WHERE w."isDefault" AND w."entityId" IS NULL AND EXISTS (
  SELECT 1 FROM "deployment_workflows" AS o
  WHERE o."productId" = w."productId" AND o."isDefault" AND o."entityId" IS NULL
    AND (o."updatedAt" > w."updatedAt" OR (o."updatedAt" = w."updatedAt" AND o."id" > w."id"))
);

-- CreateIndex
CREATE UNIQUE INDEX "deployment_workflows_one_default_per_product" ON "deployment_workflows"("productId") WHERE ("isDefault" AND "entityId" IS NULL);
