---
title: "Keep the codegen manifest in event PRs: it is the only record of generator versions and options in Git"
author: Jsenjaliya
date: 2026-11-27
branch: main
cost: { minutes: 1, tokens: 877 }
id: l-d7a7b263
scope: repo
status: active
src: agent
touches:
  - src/lib/codegen/plan.ts
  - src/lib/deployments/file-groups.ts
  - src/lib/codegen/plan-manifest.ts
---

## Decided
Keep `.superschema/codegen.manifest.json` in every event version that has generated code. It is the only place in Git that records which generator and version produced `generated/`, and the resolved options (role, style flags, date-time type, tenant defaults, per-delivery tweaks). Package overrides are the one exception: they also live in `<schema>.yaml` `codegen.packages`.

## Tried and ruled out
Removing the file to cut PR noise (2026-11-27). The hashes and output dirs could be rebuilt from the files and folders, but the generator id (when the folder is just the language), the version and the options cannot. The user kept the file because the generator options are needed.

## Watch out
Nothing reads the file back from Git. Our validator and sync-back ignore it, and Event Schema Central ignores `.superschema/`. Inside Super Schema its only reader is the PR review grouping.

In the code: written by generateCodeFiles (src/lib/codegen/plan.ts); read by readManifest/groupPlanFiles (src/lib/deployments/file-groups.ts) for GitPrPreview; constant in src/lib/codegen/plan-manifest.ts.
