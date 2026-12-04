---
title: Git delivery accepts one channel on several protocols
author: Jsenjaliya
date: 2026-12-04
branch: docs/gitops-sync-layout
cost: { minutes: 1, tokens: 1777 }
id: l-3b32dce6
scope: repo
status: active
src: agent
touches:
  - src/lib/repository-layout/event-inputs.ts
  - src/lib/repository-layout/event-validate.ts
  - src/lib/events/document/resolve.ts
---

## Decided
An event delivered to Git is still one topic, but its one channel may list several protocols (Kafka, Pulsar, a second Kafka). The user wants authors to be able to state the platforms when they need to, so the old "one protocol per event" Git rule was dropped (2026-12-03). A second channel (another document channel or an external channel ref) is still refused.

## Watch out
Publish splits each protocol box into its own AsyncAPI channel, so counting channels in the published document gives the wrong answer. Count topics by `ResolvedChannel.group` (the document channel key, never emitted). External channel copies drop `group`, so each one counts as a topic of its own. Versions published before `group` existed still fail the Git preview with "declares 2 channels" until they are republished (beta: no compatibility work).
The repository check (Super Schema and ESC authored mode) cannot see `group`. It only requires every channel in the generated document to carry exactly the event's messages.

In the code: src/lib/repository-layout/event-inputs.ts deliveryAnalysis (D2), src/lib/repository-layout/event-validate.ts rule 4, src/lib/events/document/resolve.ts toLocalChannels/externalChannelCopy, ESC event_schema_central_action/authored_validation.py rule 1.
