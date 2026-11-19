---
title: "Git PRs write level files only when missing or changed, and code generation is chosen per PR, on by default"
author: Jsenjaliya
date: 2026-11-19
branch: main
cost: { minutes: 1, tokens: 1270 }
id: l-4fb64bf6
scope: repo
status: active
src: agent
touches:
  - src/services/events/event-deployment-artifact.ts
  - src/lib/repository-layout/level-files.ts
  - src/lib/deployments/adapters.ts
---

## Decided
- Tenant, domain and product level files stay in event Git PRs only when the repository lacks them or a managed value changes. Event Schema Central needs them to exist: it finds products by globbing */*/*/*.product.yaml and its scaffolder requires all three. Dropping them entirely was rejected because it would need ESC changes and would lose ownership/tier/schemaPolicy in Git.
- The tenant file carries name and description only. Code generation is not a level setting: an event Git PR preselects every tenant-enabled, installed generator, the deployer can untick any per PR, and the choice is recorded in .superschema/codegen.manifest.json. Reason: the user wants code generated on every change.
- Event version inputs (payload per message, metadata, examples) are built from EventSpecVersion.resolvedSpec. resolvedSpec.messages[].id equals the source document message key, which is how a message is matched to its payload entity.

## Watch out
- Existing events published with a JSON Schema draft-07 message profile (the default dialect) are now refused for Git delivery (spec D4). Fix: switch the message representation to JSON Schema 2020-12 and republish.
- Consistency rule 1 compares the embedded payload (refs un-rebased) with the stripped resolved artifact. A key that was internal at publish time but is no longer internal makes them differ, and the preview asks for a republish.

In the code: src/lib/repository-layout/event-inputs.ts (buildEventInputs), src/services/events/event-deployment-artifact.ts (eventLayoutContext), src/lib/repository-layout/level-files.ts (MANAGED_KEYS), DeploymentWorkflowsTab.tsx (withDefaultCodegen), src/lib/deployments/adapters.ts (unchanged level files dropped from the PR).
