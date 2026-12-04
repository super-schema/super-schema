---
title: "CloudEvents headers are named once per published document, after its channel protocol"
author: Jsenjaliya
date: 2026-12-04
branch: docs/gitops-sync-layout
cost: { minutes: 1, tokens: 1246 }
id: l-4212b45c
scope: repo
status: active
src: agent
touches:
  - src/lib/event-specs/effective-headers.ts
  - src/lib/event-specs/assemble.ts
  - src/lib/events/import/header-lift.ts
  - src/lib/repository-layout/event-validate.ts
---

## Decided
- A published AsyncAPI document names its CloudEvents headers one way, after the protocol of the channels that carry CloudEvents messages (binary mode only): Kafka and Pulsar `ce_id` and `content-type`; HTTP `ce-id` and `Content-Type`; AMQP `cloudEvents_`; MQTT bare. Pulsar has no CloudEvents binding, so it follows Kafka's (our own convention).
- Trait components (`components.messageTraits`) use the same names as the messages, so applying the trait (JSON Merge Patch) adds nothing.
- An event whose CloudEvents messages go out on protocols that name the headers differently (Kafka + HTTP) is blocked from publishing (`CLOUDEVENTS_PROTOCOL_CONFLICT`). The user chose this over per-protocol messages.
- Every attribute-named header of a trait that has any CloudEvents source is a CloudEvents header (the built-in's `subject`), and so is a header the message leaves to the caller.

## Tried and ruled out
- Per-prefix message variants (`OrderCreated_json_ce`) with unprefixed trait components: the merge kept the trait's `id`/`type` next to the message's `ce_id`/`ce_type`, so tools that apply traits saw 17 headers instead of 10. Both prefixes were also labelled `ce`, so names clashed. The user found separate messages per protocol too heavy.

## Watch out
- Anything that reads emitted trait components back must undo the naming with `liftHeaderSources` (the importer, and the GitOps validation, which otherwise takes `content-type` / `ce-id` for CloudEvents extensions).
- ESC's `wire.py` already writes `datacontenttype` as `content-type`, so this matches ESC.

In the code: src/lib/event-specs/effective-headers.ts (cloudEventsHeaderName, cloudEventsDialect), src/lib/event-specs/assemble.ts (ceProtocol, traitHeaders), src/lib/events/import/header-lift.ts (envelopePrefix), src/lib/repository-layout/event-validate.ts.
