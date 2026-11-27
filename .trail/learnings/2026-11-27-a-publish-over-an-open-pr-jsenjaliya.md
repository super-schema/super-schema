---
title: "A publish over an open PR either adds a commit to it or opens a new one, and the app never closes the old PR"
author: Jsenjaliya
date: 2026-11-27
branch: main
cost: { minutes: 1, tokens: 1490 }
id: l-f213d423
scope: repo
status: active
src: agent
touches:
  - src/lib/deployments/github.ts
  - src/lib/deployments/adapters.ts
  - src/services/deployment-workflow.service.ts
  - src/services/events/event-publish-deploy.service.ts
---

## Decided
- A publish over an earlier delivery's open PR lets the user choose: add a commit to that PR (default) or open a new PR. The user chose this over refusing or auto-closing.
- Either way the earlier run (and any older open run for the same subject and environment) becomes prState "superseded" once the new delivery succeeds, so only one PR decides what the environment gets.
- The app never closes the old PR on GitHub; the dialog tells the user to close it there.
- The waiting state shows no spinner: it waits on a person merging, not on the app.

## Watch out
- An appended commit's tree is built on the PR's merge base, not the head, so files of the earlier delivery that the new one lacks are dropped and a moved base branch never leaks into the PR diff.
- Changes published to a snapshot rewrite the same snapshot version (same label and sequence), so the appended commit usually replaces files in the same version folder.

In the code: src/lib/deployments/github.ts (openPullRequest, appendToPullRequest), src/lib/deployments/adapters.ts (appendTo), src/services/deployment-workflow.service.ts (previewDeployment pullRequest, processDeploymentRun superseded), src/services/events/event-publish-deploy.service.ts.
