---
title: "Event Git PRs create level files only when they carry configuration, and .superschema holds TypeSpec, not manifests"
author: Jsenjaliya
date: 2026-11-27
branch: feat/product-configuration-tab
cost: { minutes: 1, tokens: 1110 }
id: l-ecbd8170
scope: repo
status: active
src: agent
touches:
  - ".github/actions/gitops-validate/validate.cjs"
  - src/lib/repository-layout/level-files.ts
  - src/lib/deployments/adapters.ts
  - src/services/deployment-workflow.service.ts
---

## Decided
- Tenant, domain, product and <schema>.yaml files are created only when they set a configuration key (domain policyTemplate, product owners/tier, schema codegen.packages). Name and description alone never create a file; the tenant file is never created. A copy the repository already has is still merged and kept in sync. The user wants files only for non-default config. Supersedes the 2026-11-19 learning that kept them because Event Schema Central (ESC) needed them: ESC now treats them as optional (ESC branch feat/optional-hierarchy-files).
- asyncapi.source: authored is no longer written. ESC treats a committed generated/asyncapi/<event>.event.yaml with no <event>.yaml as authored.
- An event version's .superschema/ holds the logical schema as TypeSpec: the pinned payload entity version's resolvedSource, at <event>.tsp (one message) or <event>.<message>.tsp (several). asyncapi.manifest.json and <event>.event-source.yaml are gone. Each message in the generated document carries x-superschema-key, so checks read messages and keys from that document. Entity versions keep <format>.manifest.json, because several formats share one version directory.
- Publish (publishAndDeployEvent) sends no codegen choice. previewDeployment then preselects every tenant-enabled, installed generator, as the deploy panel does, and adds a validation note when there is none. Before this, PRs opened from Publish had no Java code.

- Event Schema Central accepts a Super Schema PR exactly as written. ESC's style rules (pypl extension prefix, field case, required pypl extensions, derived Avro names, required example and channel) do not apply to authored versions; ESC checks only that the delivered files agree with each other, plus evolution with messages matched by x-superschema-key. ESC promote refuses authored contracts because Super Schema delivers releases itself, so scripts/prepare-event-contract.py no longer refuses released versions. The user's call: ESC must take the content in the format Super Schema provides.

## Watch out
- ESC keeps fixtures of Super Schema's real PR output in tests/fixtures/superschema. Regenerate them from the renderer when the layout changes; never hand-edit them to pass a check.
- Everything under a version's generated/ sits in a folder of its kind: generated/asyncapi/<event>.event.yaml, generated/java/…. The user asked for it; ESC reads the same path.
- The immutability marker for an event version is now generated/asyncapi/<event>.event.yaml, not the manifest.
- Rebuild .github/actions/gitops-validate/validate.cjs (npm run gitops:build-validator) after changing event-validate.ts.

In the code: src/lib/repository-layout/level-files.ts (CONFIG_KEYS, hasLevelConfiguration), render.ts, event-inputs.ts (KEY_EXTENSION, eventLogicalSources), event-validate.ts, src/lib/deployments/adapters.ts, src/lib/codegen/defaults.ts, src/services/deployment-workflow.service.ts (previewDeployment).
