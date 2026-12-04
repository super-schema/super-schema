---
title: Event alerts tab gathers every inline warning; new builder warnings must be added to it too
author: Jsenjaliya
date: 2026-12-04
branch: main
cost: { minutes: 1, tokens: 927 }
id: l-a8119348
scope: repo
status: active
src: agent
touches:
  - src/lib/navigation/asset-href.ts
---

## Decided
The event page has an Alerts tab (after Design) that lists every open problem about the draft: parser errors, warnings (Git delivery rules, library sets no longer offered, extra channels) and suggestions (channel address off the naming convention, missing descriptions/summaries/examples). The Design sections keep showing the same things inline; the tab only gathers them. It is computed from the unsaved draft, so an alert disappears as soon as the edit addresses it, and each row opens the builder section/item that fixes it.

## Watch out
- Inline warnings and the alerts list are two places. A new warning in a builder section (text-warning / Notice) should also get a check in the alerts collector, or the tab silently misses it.
- Warnings that need async data (representation availability, external ref status, headers-entity orphans) are not in the tab yet; only checks computable from the draft plus page data are.
- The filter inside the tab is a second tablist: tests that collect role="tab" must scope to the "<name> sections" tablist.

In the code: src/features/events/builder/alerts.ts (collectEventAlerts), src/features/events/event-page/AlertsTab.tsx, EVENT_TABS in src/lib/navigation/asset-href.ts.
