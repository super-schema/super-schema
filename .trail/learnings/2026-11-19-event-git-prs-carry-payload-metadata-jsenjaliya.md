---
title: "Event Git PRs carry payload, metadata and example inputs; one event is one topic with several messages"
author: Jsenjaliya
date: 2026-11-19
branch: main
cost: { minutes: 1, tokens: 1242 }
id: l-6a3a73d1
scope: repo
status: active
src: agent
touches:
  - src/services/events/event-deployment-artifact.ts
  - src/lib/repository-layout/render.ts
---

## Decided
- An event's version directory holds input files outside generated/: the payload per message (single message: <event>.schema.avsc|json; several: <event>.<message>.schema.*), <event>.metadata.yaml (CloudEvents extensions plus a message map) and per-message example files. generated/<event>.event.yaml is the consolidated AsyncAPI built from the same published event, with payloads embedded.
- One event = one topic: at most one channel and one protocol, and several messages are allowed. Event Schema Central (ESC) acts as a schema registry and catalog. Topic and registry provisioning is left to a later infrastructure workflow.
- ESC owns the CloudEvents identity attributes (source, type, dataschema). Super Schema never writes them to metadata.
- Git event delivery supports Avro or JSON Schema 2020-12 only, one format per event. Protobuf and draft-07 are refused.

## Tried and ruled out
- Writing only generated/<event>.event.yaml, with x-superschema-payload pointing at the entity's own contract path (PR acme/event-schema-central#12). Reviewers saw no inputs, and the pointer dangled because event PRs never wrote the entity contract.
- Dropping <topic>.metadata.yaml from ESC (the first ESC proposal draft). Withdrawn.

## Watch out
- Build the inputs from EventSpecVersion.resolvedSpec. Do not re-render. A null resolvedSpec (versions published before document v2) is refused.
- The tenant eventAuthoring.singleChannel guard is dead code: the strict save schema rejects the key.
- The default tenant (slug "default") is found by id, so renaming its slug is safe in code. Git paths, codegen packages and GitOps scope all embed the slug, though.

In the code: docs/superpowers/specs/2026-11-18-event-version-inputs-design.md; src/services/events/event-deployment-artifact.ts; src/lib/repository-layout/render.ts; ESC companion docs/proposal-superschema-layout-alignment.md
