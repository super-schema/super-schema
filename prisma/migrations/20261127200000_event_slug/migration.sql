-- Event pages are addressed by a URL name (`<product>/events/<slug>`) instead of the row id. The slug is the kebab-case of the name, unique in
-- the product (the service suffixes `-2`, `-3`… on a clash). Existing rows get it here; a clash among them takes the end of the row id instead,
-- which cannot meet another row's natural slug.

ALTER TABLE "event_specs" ADD COLUMN "slug" TEXT;

WITH base AS (
  SELECT "id", "productId", "createdAt",
    COALESCE(NULLIF(TRIM(BOTH '-' FROM REGEXP_REPLACE(
      TRANSLATE(LOWER(REGEXP_REPLACE(REGEXP_REPLACE("name", '([A-Z]+)([A-Z][a-z])', '\1-\2', 'g'), '([a-z0-9])([A-Z])', '\1-\2', 'g')),
        'àáâãäåāçćčèéêëēěìíîïīñńòóôõöøōùúûüūýÿžźżšśłđ', 'aaaaaaaccceeeeeeiiiiinnooooooouuuuuyyzzzssld'),
      '[^a-z0-9]+', '-', 'g')), ''), 'event') AS "base"
  FROM "event_specs"
), ranked AS (
  SELECT "id", "base", ROW_NUMBER() OVER (PARTITION BY "productId", "base" ORDER BY "createdAt", "id") AS "n" FROM base
)
UPDATE "event_specs" e
SET "slug" = CASE WHEN r."n" = 1 THEN r."base" ELSE r."base" || '-' || RIGHT(e."id", 6) END
FROM ranked r
WHERE e."id" = r."id";

-- The service always writes the slug; the default only covers rows inserted straight into the table (tests, fixtures).
ALTER TABLE "event_specs" ALTER COLUMN "slug" SET NOT NULL, ALTER COLUMN "slug" SET DEFAULT (gen_random_uuid())::text;

CREATE UNIQUE INDEX "event_specs_productId_slug_key" ON "event_specs"("productId", "slug");
