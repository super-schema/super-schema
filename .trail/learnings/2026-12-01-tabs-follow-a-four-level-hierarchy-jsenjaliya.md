---
title: "Tabs follow a four-level hierarchy: folder, underline, side list, pill"
author: Jsenjaliya
date: 2026-12-01
branch: feat/exact-event-names
cost: { minutes: 1, tokens: 1193 }
id: l-d8d0f87e
scope: repo
status: active
src: agent
touches:
  - src/components/ui/tabs.tsx
  - src/components/custom/admin/TenantShell.tsx
---

## Decided
Nested tabs are styled by depth so users can tell from the shape alone how deep they are, lighter and smaller the deeper they go:
- L1 context (whose data you see, e.g. tenant): folder tab on a white card.
- L2 section (main areas inside the context): text with the accent underline. This is the only level that uses the accent colour.
- L3 sub-section: vertical side list, active row grey fill plus grey edge mark. Only L3 is vertical.
- L4 view (same content, another slice): small segmented pill, 12px, grey track, white pill.
Levels may be skipped, never reordered. Pick the level by what the tabs do, not by where they sit on the page. The Administration top bar is page navigation above the scheme and keeps its own look.
A list of items to edit (event builder messages/channels/operations/servers) is a dropdown, not a fifth tab row.

## Tried and ruled out
- Chrome-style browser tabs with a dark strip: too loud; the user wanted something soft and connected.
- One tab look everywhere: nested levels became indistinguishable.
- A second vertical rail for event builder parts beside the builder outline: two verticals side by side confused the hierarchy.

## Watch out
- Line and folder lists scroll sideways, so their rule is an inset shadow (or the list overlaps the card by 1px) to keep the active underline from being clipped. Don't add `border-b` on a `variant="line"` list; it doubles the rule.
- Pages that change the URL use `TabsNav`/`TabsNavLink` (real links), not the Tabs primitive.

In the code: src/components/ui/tabs.tsx (comment at top lists the levels; TabsList variants folder/line/rail/default, TabsFolderPanel, TabsNav), src/components/custom/admin/TenantShell.tsx, src/features/events/builder/sections/ItemPicker.tsx.
