-- Event URL names (`<product>/events/<slug>`) are the event's name exactly as written, no longer its kebab-case. Names are unique in the
-- product case-insensitively, so the new slugs cannot clash. Two steps: a row's new slug may still be another row's old one, and the unique
-- index is checked row by row. Names outside the catalog rule (letters, digits, ".", "_", "-") keep their slug until the next rename.

UPDATE "event_specs" SET "slug" = 'tmp-' || "id" WHERE "name" ~ '^[A-Za-z0-9._-]{1,128}$' AND "slug" <> "name";
UPDATE "event_specs" SET "slug" = "name" WHERE "slug" = 'tmp-' || "id";
