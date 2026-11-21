---
title: Snapshots never go to production; an entity can be retired until production uses it
author: Jsenjaliya
date: 2026-11-21
branch: feat/schema-change-safety
cost: { minutes: 8, tokens: 69185 }
id: l-48dffa09
scope: repo
status: active
src: agent
touches:
  - src/services/entity.service.ts
  - src/services/events/event-guards.ts
  - src/services/production-use.service.ts
  - tests/unit/services/entity.service.test.ts
  - src/components/custom/deployments/EnvironmentPipelineEditor.tsx
  - src/lib/deployments/contracts.ts
  - src/lib/deployments/environments.ts
  - src/services/deployment-workflow.service.ts
  - src/services/events/event-deployment-records.service.ts
  - tests/integration/db/deployment-workflows-pglite.test.ts
---

## Decided
- Snapshots (open, still-changing versions) are for development, QA and staging; their registries take any version. A production environment takes released versions only: a snapshot deployment preview to it is refused for every method, and so is recording an event snapshot as deployed there. Tenants mark production per environment; unmarked, "production"/"prod" are production by name.
- An entity production never used can be retired at any time; an event pinning it is then held back from its next release until it re-pins (the retired-pin block stays). An entity production uses (a successful run or a deployment record in a production environment, or an event whose version pinning it is deployed or recorded there) cannot be retired: deprecate with a sunset date and take it out of production first.
- The Protobuf field-number backfill stays as written. The project is not in production, so renumbering would be allowed, but editing an applied migration makes every local PGlite database refuse to start (checksum guard), and renumbering now would overwrite numbers that came from Protobuf imports.

In the code: src/lib/deployments/environments.ts, previewDeployment in src/services/deployment-workflow.service.ts, src/services/events/event-deployment-records.service.ts, src/services/production-use.service.ts, updateEntity in src/services/entity.service.ts.
