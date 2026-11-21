---
title: "MAJOR release gate: where the request is opened"
author: Jsenjaliya
date: 2026-11-21
branch: feat/schema-change-safety-g8-g9
cost: { minutes: 53, tokens: 726680 }
id: l-4f9e40a2
scope: repo
status: active
src: agent
touches:
  - src/services/entity-version.service.ts
  - src/services/events/event-publish.service.ts
---

Before this change nothing called promoteEntityVersion or promoteEvent outside tests: a release had no UI or REST caller, so the governance gate (requireMajorApproval) is the first. The gate must check inside the promote transaction, after the promote's own checks (no request for a snapshot that could not be released anyway), and it must not create the PENDING request inside that transaction: a thrown refusal rolls the request back. So the transaction only reports NEEDS_REQUEST (entity: a thrown marker; event: a closure flag, because auditedWrite maps unknown throws to a generic DB error), the transaction rolls back before any write, and openReleaseRequestFor opens the request outside it. A request counts for a snapshot only when created at or after the snapshot's last save (publishedAt), so a re-save asks again. Ruled out: opening the request in a separate pre-check before the promote, which leaves requests behind for refused promotes.
