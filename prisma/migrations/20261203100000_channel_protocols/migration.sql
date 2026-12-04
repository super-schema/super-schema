-- An event channel holds a list of protocol entries ("boxes", docs/superpowers/specs/2026-12-03-channel-protocols-design.md): every stored
-- event document moves its channels from
--   { key, address, protocol, serverKeys, bindings: { <protocol>: {…, bindingVersion} }, parameters, … }
-- to
--   { key, protocols: [{ protocol, address, parameters, serverKeys, bindings: {…} }], … }
-- A box's bindings hold only its own protocol's fields (the resolver adds the protocol key and bindingVersion back). Any other protocol an old
-- `bindings` object named becomes one more box with the same address and parameters and no servers. Channels that already hold `protocols`
-- are left alone. Mechanical: nothing is repaired.
--
-- Rewritten: drafts (`event_specs.document`), every version's `sourceDocument` (input of the next bump classification; the immutability trigger
-- is disabled around it), and the event documents inside GitOps change-set items. Published AsyncAPI (`document`, `resolvedSpec`) is untouched.
-- tests/integration/db/channel-protocols-migration-pglite.test.ts runs this file against old-shaped rows.

CREATE FUNCTION superschema_binding_fields(binding JSONB) RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(binding) = 'object' AND (binding - 'bindingVersion') <> '{}'::jsonb THEN binding - 'bindingVersion' END
$$;

CREATE FUNCTION superschema_channel_boxes(ch JSONB) RETURNS JSONB LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  protocol TEXT := COALESCE(ch->>'protocol', '');
  address JSONB := COALESCE(ch->'address', 'null'::jsonb);
  bindings JSONB := CASE WHEN jsonb_typeof(ch->'bindings') = 'object' THEN ch->'bindings' ELSE '{}'::jsonb END;
  parameters JSONB := CASE WHEN jsonb_typeof(ch->'parameters') = 'object' THEN ch->'parameters' END;
  boxes JSONB;
  other TEXT;
  fields JSONB;
BEGIN
  IF jsonb_typeof(ch) <> 'object' OR ch ? 'protocols' THEN RETURN ch; END IF;
  -- The protocol's own binding, matched without regard to case (as the importer does).
  fields := superschema_binding_fields((SELECT v FROM jsonb_each(bindings) AS b(k, v) WHERE lower(k) = lower(protocol) ORDER BY k = protocol DESC LIMIT 1));
  boxes := jsonb_build_array(
    jsonb_build_object('protocol', protocol, 'address', address, 'serverKeys', COALESCE(ch->'serverKeys', '[]'::jsonb))
    || CASE WHEN parameters IS NOT NULL THEN jsonb_build_object('parameters', parameters) ELSE '{}'::jsonb END
    || CASE WHEN fields IS NOT NULL THEN jsonb_build_object('bindings', fields) ELSE '{}'::jsonb END
  );
  FOR other IN SELECT k FROM jsonb_object_keys(bindings) AS k WHERE lower(k) <> lower(protocol) ORDER BY k LOOP
    fields := superschema_binding_fields(bindings->other);
    boxes := boxes || jsonb_build_array(
      jsonb_build_object('protocol', other, 'address', address, 'serverKeys', '[]'::jsonb)
      || CASE WHEN parameters IS NOT NULL THEN jsonb_build_object('parameters', parameters) ELSE '{}'::jsonb END
      || CASE WHEN fields IS NOT NULL THEN jsonb_build_object('bindings', fields) ELSE '{}'::jsonb END
    );
  END LOOP;
  RETURN (ch - 'address' - 'protocol' - 'serverKeys' - 'bindings' - 'parameters') || jsonb_build_object('protocols', boxes);
END;
$$;

CREATE FUNCTION superschema_channel_protocols(doc JSONB) RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(doc) = 'object' AND jsonb_typeof(doc->'channels') = 'array' THEN
      jsonb_set(doc, '{channels}', COALESCE((SELECT jsonb_agg(superschema_channel_boxes(c) ORDER BY i) FROM jsonb_array_elements(doc->'channels') WITH ORDINALITY AS t(c, i)), '[]'::jsonb))
    ELSE doc
  END
$$;

/** A GitOps change-set document: the event document sits at spec.record.document. */
CREATE FUNCTION superschema_change_set_channel_protocols(item JSONB) RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(item #> '{spec,record,document}') = 'object' THEN jsonb_set(item, '{spec,record,document}', superschema_channel_protocols(item #> '{spec,record,document}'))
    ELSE item
  END
$$;

-- BEGIN rewrite
-- Projection-level repair: it writes events of Git-stored tenants too.
SELECT set_config('superschema.gitops_projection_write', 'on', false);

UPDATE "event_specs" SET "document" = superschema_channel_protocols("document")
 WHERE superschema_channel_protocols("document") IS DISTINCT FROM "document";

ALTER TABLE "event_spec_versions" DISABLE TRIGGER "event_spec_versions_immutable";
UPDATE "event_spec_versions" SET "sourceDocument" = superschema_channel_protocols("sourceDocument")
 WHERE superschema_channel_protocols("sourceDocument") IS DISTINCT FROM "sourceDocument";
ALTER TABLE "event_spec_versions" ENABLE TRIGGER "event_spec_versions_immutable";

UPDATE "change_set_items" SET
  "document" = superschema_change_set_channel_protocols("document"),
  "baseDocument" = superschema_change_set_channel_protocols("baseDocument"),
  "submittedDocument" = superschema_change_set_channel_protocols("submittedDocument")
 WHERE "objectKind" = 'Event';

SELECT set_config('superschema.gitops_projection_write', 'off', false);
-- END rewrite

DROP FUNCTION superschema_change_set_channel_protocols(JSONB);
DROP FUNCTION superschema_channel_protocols(JSONB);
DROP FUNCTION superschema_channel_boxes(JSONB);
DROP FUNCTION superschema_binding_fields(JSONB);
