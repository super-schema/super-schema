---
title: "Schema compatibility is checked when a schema version is published, per entity MAJOR, and only blocks when the domain sets a mode; events register to a registr…"
author: Jsenjaliya
date: 2026-11-19
branch: feat/event-version-inputs
cost: { minutes: 1, tokens: 1303 }
id: l-deec938c
scope: repo
status: active
src: agent
touches:
  - src/services/events/event-deployment-artifact.ts
---

## Decided
- The format-native compatibility gate runs at schema-version publish (per target), not at entity promote: only schema versions hold the generated Avro/Protobuf/JSON text. Entity promote has no artifacts to check.
- Compatibility groups follow the entity MAJOR version (Confluent compatibilityGroup = major_version). A MAJOR entity version is how a deliberate breaking change ships. A schema version whose MAJOR is unknown is compared with every group.
- The mode lives in Domain.policyTemplate.compatibility (a Super Schema key, written to the Git domain level file). Without it the check is advisory (BACKWARD vs latest, stored on the version as `compatibility`, never refused), so existing tenants see no new refusals.
- JSON Schema follows Confluent's content-model rules: adding a property to an open model is not BACKWARD compatible. This is deliberate, because the registry rejects the same change at deploy.
- Event registry delivery derives subjects (topic / record / topic-record strategy, set per workflow) from resolvedSpec channels and messages. The nodes are frozen into the plan as bundle.registryNodes. AsyncAPI gets the registry method only when an admin enables it (defaults unchanged).
- Unmapped dependency files register under their reference name (Confluent DefaultReferenceSubjectNameStrategy) instead of being refused.

## Watch out
- A checker that can't parse a version reports a warning, never breaking. A malformed legacy artifact must not block a publish.
- Tests that mock prisma for publishSchemaAction need entityVersion.findMany.

In the code: src/lib/compatibility/ (avro.ts uses avsc createResolver, protobuf.ts, json-schema.ts, check.ts, schema-versions.ts); src/services/schema-compatibility.service.ts; publishSchemaAction in the entity actions.ts; src/lib/deployments/subject-naming.ts, event-registry.ts, registry.ts (nodesOf); eventRegistryPlan in src/services/events/event-deployment-artifact.ts. Spec docs/superpowers/specs/2026-11-18-format-native-compatibility-and-subject-naming-design.md.
