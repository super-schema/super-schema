---
title: "One compatibility verdict before release: the effective policy decides, format checks raise the bump only when enforced"
author: Jsenjaliya
date: 2026-11-21
branch: feat/schema-change-safety
cost: { minutes: 64, tokens: 800990 }
id: l-84d73b89
scope: repo
status: active
src: agent
touches:
  - tests/unit/app/update-actions-whitelist.test.ts
  - tests/unit/services/governance.service.test.ts
  - tests/unit/lib/schema-change-lifecycle/event-pin-scenarios.test.ts
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/entity-workspace.tsx"
  - src/components/custom/ReleaseSnapshotPanel/ReleaseSnapshotPanel.tsx
  - src/features/events/event-page/EventPage.tsx
  - src/features/events/event-page/VersionsTab.tsx
  - src/features/governance/GovernanceDashboard/GovernanceDashboard.tsx
  - src/features/governance/GovernanceRequestCard/GovernanceRequestCard.tsx
  - "src/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/version-actions.ts"
---

## Decided
- The effective compatibility mode is the first set of: entity (metadata.compatibility) or event (event_specs.compatibilityMode), product, domain (policyTemplate.compatibility), tenant (tenants.schemaPolicy). None set = advisory BACKWARD, never refused. requireMajorApproval: domain overrides tenant, default off.
- Before every entity save and in the publish dialog, the draft's Avro/Protobuf/JSON Schema is generated and checked against the published schema versions of the latest release's MAJOR. Enforced + incompatible raises the suggested bump to MAJOR (raise-only, so lower bumps are refused); advisory only warns. Stored on the version as compatReport.formats + policy.
- suggestBump is mode- and target-aware: under BACKWARD removing an optional field and widening a number are MINOR; under FORWARD adding a required field is MINOR; per-target heuristics run only for targets the entity has schema versions for; Avro heuristics give way when a mode is set. No mode = conservative.
- GitOps minimumVersion uses the same field rules: re-pin MINOR, retarget or entity rename MAJOR, other record edits MINOR.
- A rename keeps the field id (diff pairs by id first). A released entity's rename keeps the old name as an alias by default; Avro emits it as a field alias.
- The registry gets the mode set per subject at delivery (frozen into the plan at preview).

## Tried and ruled out
- Checking format compatibility only at schema-version publish: the entity version was already released, so an author released 1.1.0 and then had to cut 2.0.0.

## Watch out
- JSON Schema stays strict (open content model: adding an optional property is not BACKWARD). Under an enforced BACKWARD policy that forces MAJOR for JSON Schema targets; user decision to keep it.
- Re-pinning a reference to a newer referenced MAJOR stays MINOR for the referencing entity (user decision); an event pin moved BACK within a major is MAJOR.
- Mocks that emit every target need entityVersion.findMany (Protobuf reserved numbers, draft verdict).

In the code: src/lib/compatibility/policy.ts, src/services/compatibility-policy.service.ts, src/services/entity-compat-preview.service.ts, src/lib/entity-versioning/bump-suggestion.ts, publish-plan.ts (analyzePublish), src/lib/gitops/versioning.ts, tests/unit/lib/schema-change-lifecycle/.
