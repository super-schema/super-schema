-- A published event version's documents keep their key order (KD-049). As `jsonb`, PostgreSQL stored object keys sorted by length then bytes,
-- so a payload schema's properties came back as `note, lines, orderId, currency…` instead of the order the entity declares them: in the Git
-- files of an event delivery, the generated code, the Docs tab and GET /api/v1/event-specs/:id. `json` keeps the text as written.
--
-- Only the two columns the delivered artifacts are read from change. The draft (`event_specs.document`), `sourceDocument`, `frozenTraits` and
-- `traits.spec` stay `jsonb`: the delete and usage guards search them with `@>` (Prisma `array_contains`), which `json` does not have.
-- Rows written before this migration already lost their order; publishing a new version writes it in order.
-- ALTER COLUMN TYPE rewrites the table without firing row triggers, so the immutability trigger does not refuse it.

ALTER TABLE "event_spec_versions" ALTER COLUMN "document" TYPE JSON USING "document"::json;
ALTER TABLE "event_spec_versions" ALTER COLUMN "resolvedSpec" TYPE JSON USING "resolvedSpec"::json;
