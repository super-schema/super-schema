---
title: "Git delivery rules are warnings at trait save and publish, refusals only at Create PR"
author: Jsenjaliya
date: 2026-11-26
branch: main
cost: { minutes: 1, tokens: 1169 }
id: l-ce227eed
scope: repo
status: active
src: agent
---

## Decided
- What a Git delivery refuses (CloudEvents extension rules on trait headers, one channel/protocol, Avro or JSON Schema 2020-12, ce_ prefix, file segments) is shown as a WARNING in the trait editor and the publish dialog, never as a blocker. The deployment target is picked after publish, and a registry-only event does not need these rules.
- One analysis produces every issue at once; Git delivery throws all of them joined in one error, instead of stopping at the first header that fails.

## Watch out
- A trait header named in camelCase (caseType, tenantId) is refused unless its value source is payload or supplier: only those become plain transport headers.
- Delivery reads the published version, so a trait fix only reaches Git through a new publish.

In the code: src/lib/repository-layout/cloudevents-extensions.ts (scanHeaderExtensions, client-safe), event-inputs.ts (deliveryAnalysis, gitDeliveryIssues), event-publish.service.ts prepare() adds GIT_DELIVERY warnings, TraitEditor.tsx (trait-editor-delivery-warnings).
