---
title: A message offers only payload representations its pinned entity version has a published generated schema for; deploy errors name the published version
author: Jsenjaliya
date: 2026-11-25
branch: main
cost: { minutes: 1, tokens: 1541 }
id: l-4ca289fd
scope: repo
status: active
src: agent
touches:
  - src/features/events/builder/sections/representation-note.ts
  - src/features/events/load-options.ts
  - src/services/schema-versions.store.ts
  - src/services/events/event-deployment-artifact.ts
---

## Decided
- The Payload representation select offers only the formats (Avro / JSON Schema / Protobuf) that the pinned entity version has a published or deployed generated schema for, as shown on the entity's Schemas tab. The other formats are disabled and marked "generate first". If the message resolves to a missing format (an explicit choice or Auto), a warning links to the entity's Schemas tab. The user wanted the pinned schema version to be explicit.
- The gate is in the builder only. The server renders payloads on the fly from the pinned entity version.
- Event deployment always sends a PUBLISHED version. The deploy panel shows the payload format each version was published with and warns when the draft has unpublished changes. Git delivery errors are prefixed "Event version <label>:".

## Decided (JSON Schema dialect)
- A JSON Schema payload follows the entity's dialect, 2020-12, unless the channel names one. Entities always render 2020-12 (artifact-renderer), and the old draft-07 fallback down-converted the payload, which Git delivery refuses. A channel set to JSON Schema in the builder also starts on 2020-12. Kafka keys stay draft-07.
- @asyncapi/parser accepts 2020-12 payloads but does not validate their content. The parser validator adds a PAYLOAD_NOT_VALIDATED warning, which does not block publish. Real validation needs ajv@8 (ajv/dist/2020) as a declared dependency.

## Watch out
- A "draft-07" Git delivery error means the selected published version was published before this change, or its channel names draft-07.
- When one message is emitted in several formats, its JSON variant is now named <Message>_json2020 (the formatSuffix of 2020-12).

In the code: src/features/events/builder/sections/representation-note.ts (representationAvailability), RepresentationSelect.tsx, src/features/events/load-options.ts (generatedFormats), src/services/schema-versions.store.ts (loadPublishedTargets), src/services/events/event-deployment-artifact.ts (eventVersionPayloadLabels), src/lib/events/document/representation.ts (ENTITY_JSON_SCHEMA_DIALECT).
