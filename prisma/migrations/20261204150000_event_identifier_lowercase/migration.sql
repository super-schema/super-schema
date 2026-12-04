-- An event's name is now its IDENTIFIER: lowercase words joined by "-", "_" or "." (src/lib/events/identifier.ts), generated from the
-- title people read (the document's `info.title`). Every existing name is rewritten: camel/Pascal case is split into kebab words
-- (`AccountActivationDecisionEvent` → `account-activation-decision-event`), existing ".", "_" and "-" separators are kept, everything is
-- lowercased and cut to 100 characters (the Git layout's limit). A name that would clash in its product gets `-2`, `-3`, ….
-- The URL name (`slug`) follows the name, and a document without a title gets the old name as its title, so nothing people read is lost.
-- Published versions are not touched; Git delivery writes the event's folder under the new identifier from the next publish on.

DO $$
DECLARE
  r RECORD;
  base TEXT;
  candidate TEXT;
  n INT;
BEGIN
  FOR r IN SELECT "id", "name", "productId", "document" FROM "event_specs" ORDER BY "createdAt", "id" LOOP
    base := regexp_replace(r."name", '([a-z0-9])([A-Z])', '\1-\2', 'g');
    base := regexp_replace(base, '([A-Z]+)([A-Z][a-z])', '\1-\2', 'g');
    base := lower(base);
    base := regexp_replace(base, '[^a-z0-9._-]+', '-', 'g');
    base := regexp_replace(base, '([._-])[._-]+', '\1', 'g');
    base := regexp_replace(base, '^[._-]+|[._-]+$', '', 'g');
    base := regexp_replace(left(base, 100), '[._-]+$', '');
    IF base = '' THEN base := 'event'; END IF;
    IF split_part(base, '.', 1) ~ '^(con|prn|aux|nul|com[1-9]|lpt[1-9])$' THEN base := base || '-event'; END IF;

    candidate := base;
    n := 2;
    WHILE EXISTS (
      SELECT 1 FROM "event_specs" e
      WHERE e."productId" IS NOT DISTINCT FROM r."productId" AND e."id" <> r."id"
        AND (lower(e."name") = candidate OR e."slug" = candidate)
    ) LOOP
      candidate := regexp_replace(left(base, 100 - length('-' || n)), '[._-]+$', '') || '-' || n;
      n := n + 1;
    END LOOP;

    UPDATE "event_specs"
    SET "name" = candidate,
        "slug" = candidate,
        "document" = CASE
          WHEN coalesce(btrim(r."document" #>> '{info,title}'), '') = '' AND jsonb_typeof(r."document"::jsonb -> 'info') = 'object'
            THEN jsonb_set(r."document"::jsonb, '{info,title}', to_jsonb(r."name"))
          ELSE r."document"::jsonb
        END
    WHERE "id" = r."id" AND ("name" <> candidate OR "slug" <> candidate OR coalesce(btrim(r."document" #>> '{info,title}'), '') = '');
  END LOOP;
END $$;
