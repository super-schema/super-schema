-- A field keeps its human-readable name apart from its field name (the identifier schemas use): `fields.displayName`. It is Super Schema
-- metadata; emitters use it only where the target format has a place for it.
ALTER TABLE "fields" ADD COLUMN "displayName" TEXT;

-- Tenant standard library fields (the enterprise model import) were named as the sheet spelled them ("Payment Status Code"). Each
-- becomes a camelCase field name (src/lib/field-name-style.ts, `formatFieldName(name, "camel")`) and keeps the sheet's spelling as its
-- `displayName`. A name already in camelCase is kept. A name that would repeat another field name of the same entity gets 2, 3, ….
-- The field dictionary (the enterprise attributes) keeps its readable names: library fields still link to their entry by
-- `dictionaryEntryName`. Entities already created from a library are not touched (renaming their fields would change published schemas).
DO $$
DECLARE
  e RECORD;
  f RECORD;
  original TEXT;
  spaced TEXT;
  base TEXT;
  candidate TEXT;
  n INT;
  taken TEXT[];
  out_fields JSONB;
  item JSONB;
BEGIN
  FOR e IN SELECT "id", "fields" FROM "standard_library_entities" WHERE jsonb_typeof("fields"::jsonb) = 'array' LOOP
    -- Names already in camelCase are reserved first, so a converted name never takes the name of a field that keeps its own.
    SELECT coalesce(array_agg(lower(x ->> 'name')), ARRAY[]::TEXT[]) INTO taken
    FROM jsonb_array_elements(e."fields"::jsonb) x
    WHERE btrim(x ->> 'name') ~ '^[a-z][A-Za-z0-9]*$';

    out_fields := '[]'::jsonb;
    FOR f IN SELECT value AS v, ordinality FROM jsonb_array_elements(e."fields"::jsonb) WITH ORDINALITY ORDER BY ordinality LOOP
      item := f.v;
      original := btrim(coalesce(item ->> 'name', ''));
      IF jsonb_typeof(item) = 'object' AND original <> '' AND original !~ '^[a-z][A-Za-z0-9]*$' THEN
        spaced := regexp_replace(original, '([a-z0-9])([A-Z])', '\1 \2', 'g');
        spaced := regexp_replace(spaced, '([A-Z]+)([A-Z][a-z])', '\1 \2', 'g');
        SELECT coalesce(string_agg(CASE WHEN o = 1 THEN lower(w) ELSE upper(left(w, 1)) || lower(substr(w, 2)) END, '' ORDER BY o), '')
          INTO base
        FROM unnest(array_remove(regexp_split_to_array(spaced, '[^A-Za-z0-9]+'), '')) WITH ORDINALITY AS t(w, o);
        IF base <> '' THEN
          candidate := left(base, 128);
          n := 2;
          WHILE lower(candidate) = ANY(taken) LOOP
            candidate := left(base, 128 - length(n::TEXT)) || n;
            n := n + 1;
          END LOOP;
          taken := taken || lower(candidate);
          item := jsonb_set(item, '{name}', to_jsonb(candidate));
          IF NOT (item ? 'displayName') THEN
            item := item || jsonb_build_object('displayName', left(regexp_replace(original, '\s+', ' ', 'g'), 256));
          END IF;
        END IF;
      END IF;
      out_fields := out_fields || jsonb_build_array(item);
    END LOOP;

    IF out_fields IS DISTINCT FROM e."fields"::jsonb THEN
      UPDATE "standard_library_entities" SET "fields" = out_fields WHERE "id" = e."id";
    END IF;
  END LOOP;
END $$;
