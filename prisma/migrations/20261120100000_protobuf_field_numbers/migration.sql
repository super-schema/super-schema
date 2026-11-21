-- Protobuf identifies a field by its number. A field without a stored number was numbered by its position when a schema was generated,
-- so reordering or deleting a field renumbered every field after it and old data decoded into the wrong field. Every field now keeps a
-- number for life:
--   1. superschema_next_field_number(entity): one past every number the entity's fields hold or any of its versions froze (a deleted
--      field's number stays retired), skipping Protobuf's implementation-reserved range 19000-19999.
--   2. A trigger numbers a field written without a number (the wizard, imports, the GitOps projection, raw SQL); an update that clears
--      the number keeps the old one.
--   3. Backfill: an unnumbered field gets the number generation already gave it (its 1-based position by sortOrder), so published Protobuf
--      schemas keep their numbers; a field whose position another field's stored number already holds gets the next free number.

CREATE OR REPLACE FUNCTION superschema_next_field_number(entity_id TEXT) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
  highest INTEGER;
BEGIN
  SELECT GREATEST(
    COALESCE((SELECT MAX("fieldNumber") FROM "fields" WHERE "entityId" = entity_id), 0),
    COALESCE((
      SELECT MAX(floor((frozen ->> 'fieldNumber')::numeric)::int)
      FROM "entity_versions" v,
           jsonb_array_elements(CASE WHEN jsonb_typeof(v."fieldSnapshot") = 'array' THEN v."fieldSnapshot" ELSE '[]'::jsonb END) AS frozen
      WHERE v."entityId" = entity_id AND jsonb_typeof(frozen -> 'fieldNumber') = 'number'
    ), 0)
  ) INTO highest;
  IF highest + 1 BETWEEN 19000 AND 19999 THEN RETURN 20000; END IF;
  RETURN highest + 1;
END;
$$;

CREATE OR REPLACE FUNCTION superschema_number_field() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."fieldNumber" IS NULL THEN
    IF TG_OP = 'UPDATE' AND OLD."fieldNumber" IS NOT NULL THEN
      NEW."fieldNumber" := OLD."fieldNumber";
    ELSE
      NEW."fieldNumber" := superschema_next_field_number(NEW."entityId");
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- The backfill writes fields of Git-stored tenants too: it is a projection-level repair, not authoring.
SELECT set_config('superschema.gitops_projection_write', 'on', false);

WITH ordered AS (
  SELECT id, "entityId", ROW_NUMBER() OVER (PARTITION BY "entityId" ORDER BY "sortOrder", "createdAt", id)::int AS position
  FROM "fields"
)
UPDATE "fields" f
SET "fieldNumber" = o.position
FROM ordered o
WHERE f.id = o.id
  AND f."fieldNumber" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "fields" x WHERE x."entityId" = f."entityId" AND x."fieldNumber" = o.position);

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT id, "entityId" FROM "fields" WHERE "fieldNumber" IS NULL ORDER BY "entityId", "sortOrder", "createdAt", id LOOP
    UPDATE "fields" SET "fieldNumber" = superschema_next_field_number(r."entityId") WHERE id = r.id;
  END LOOP;
END;
$$;

SELECT set_config('superschema.gitops_projection_write', 'off', false);

CREATE TRIGGER fields_number_on_write BEFORE INSERT OR UPDATE OF "fieldNumber" ON "fields"
  FOR EACH ROW EXECUTE FUNCTION superschema_number_field();
