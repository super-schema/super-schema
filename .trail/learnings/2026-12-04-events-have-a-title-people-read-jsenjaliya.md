---
title: Events have a title people read and a lowercase identifier generated from it; the identifier is the event name everywhere
author: Jsenjaliya
date: 2026-12-04
branch: main
cost: { minutes: 30, tokens: 220989 }
id: l-d98943b2
scope: repo
status: active
src: agent
touches:
  - src/lib/events/identifier.ts
  - src/features/events/shared/IdentifierInput.tsx
  - src/lib/events/inputs.ts
  - src/features/events/event-page/EventPage.tsx
---

## Decided
On 2026-12-04 the user asked to split an event's name in two:
- The title is what people read. It is stored in the document's info.title and shown in the page header, lists, the breadcrumb and the command palette.
- The identifier is the event's catalog name: lowercase words joined by "-", "_" or ".". It is generated from the title (kebab-case by default; the user can pick snake or dot) and used for the URL, the Git folder and the channel convention's {event_name}.

Messages follow the same split. A message's title is what people read and its name is the identifier, which follows the title until the user types their own. The event's first message starts with the event's title and identifier.

The identifier never changes by itself after creation, because it moves the Git folder and the topic. Metadata shows a "Use it…" suggestion when the title would give a different identifier, and changing it is an explicit rename.

All existing names were migrated (camel/Pascal → kebab, existing separators kept, -2/-3 on clashes). This supersedes "names exactly as written" (2026-11-27): folders still use the name as written, but names are lowercase now.

## Watch out
- The identifier rule (lowercase only) makes parser-unsafe keys like hasOwnProperty impossible as event names, so tests that expected the reserved-name message for events now expect only VALIDATION_ERROR.
- The old Git folders stay in delivery repos; the next publish writes the new lowercase folder.
- Library traits and entities still use the catalog name rule (letters any case).

In the code: src/lib/events/identifier.ts (toIdentifier, eventIdentifierProblem, eventTitle), normalizeEventIdentifier in src/lib/events/inputs.ts, src/features/events/shared/IdentifierInput.tsx, followTitle in MessagesSection.tsx, migration 20261204150000_event_identifier_lowercase.
