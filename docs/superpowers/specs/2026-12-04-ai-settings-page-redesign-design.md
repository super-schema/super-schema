# Admin > AI page redesign (short design)

## Intent

The Admin > AI page mixes three things at once: the on-device model download, the provider choice, and server
configuration. The download panel and benchmark link sit on top whatever provider is chosen. The page should flow from one
decision: pick a provider, then see only what that provider needs.

## Goals

- Provider choice comes first, as selectable cards, each showing what it needs before you pick it.
- On-device card carries a live tag for this browser: "Requires download", "Ready in this browser", or why it can't run.
- On-device selected: show the model (Gemini Nano, read-only), this browser's download/status, the server-only note, and the
  benchmark link. No URL, model, credentials, or Test connection.
- Server provider selected: URL, model, (custom: authentication & headers), Test connection, Save, as today.
- "Server environment" selected: no editable fields (a stored base URL without a provider has no effect), only what the
  environment provides.
- "In use now" shrinks to one summary line at the top.

## Non-goals

- No change to how settings are stored or resolved (`ai-config.service.ts`), or to server actions.
- No per-user download prompt elsewhere in the app (on-device engine is used only by the bench today).

## Constraints

- Download is per browser (Chrome profile), never tenant-wide: copy says "this browser".
- Credentials stay write-only; switching provider drops typed credentials (existing behavior, keep it).

## Approaches

1. **Radio cards + shared Nano hook (picked).** A `useNanoStatus` hook owns probe/download state; the provider card tag and
   the on-device section both read it. One probe, consistent tag and panel.
2. Keep the dropdown, add tag text to the option label. Options can't show a styled tag or progress; less clear.
3. Separate on-device page/tab. Splits one decision across two places; worse flow.

## Decided

- Cards are native radio inputs in a `fieldset` with legend "Provider" (keyboard and screen reader friendly).
- Order: On-device, Ollama, vLLM / OpenAI-compatible, Custom, Server environment.
- `NanoStatusPanel` becomes presentational over the hook; the page no longer renders it at top level.
- Bench link moves into the on-device section.

## Left to the builder

- Exact card styling with existing tokens and `Badge`.
- Test updates for the new structure (radio instead of select).
