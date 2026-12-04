# Channel Protocols Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One channel per event, holding a list of protocol entries ("boxes"); publish fans each box out to an AsyncAPI channel keyed by the box name and every operation to `<operation>-<box>`; the builder pane becomes protocol picker → boxes → "+ Add field" rows.

**Architecture:** `DocChannel.protocols: DocChannelProtocol[]` replaces the single address/protocol/serverKeys/bindings/parameters. Box names are derived by one helper. `resolveDocument` does the fan-out, so assemble/validator/registry stay single-protocol. One SQL migration rewrites stored documents.

**Tech Stack:** TypeScript, Next.js (React client components), Prisma + PostgreSQL/PGlite, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-03-channel-protocols-design.md`

## Global Constraints

- Box name: first entry of a protocol = lowercase protocol; repeats = `<protocol>-2`, `<protocol>-3` in list order. Label: protocol label, then ` 2`, ` 3`.
- Published channel key = box name. Published operation key on the local channel = `<operation key>-<box name>` (always suffixed).
- `documentVersion` stays 2. No compatibility readers for the old channel shape (beta rule).
- One-channel rule is a resolve problem at `/channels/<i>` for i ≥ 1, text: `An event has one channel. Remove this one or move its protocols into the first channel.`
- Per-entry problem pointers: `/channels/<i>/protocols/<j>/(protocol|address|parameters|serverKeys|bindings)`.
- Test ids keep the `channel-` prefix.

## Review Focus

- A channel with two Kafka entries: keys `kafka`, `kafka-2`; reply on the same channel pairs `kafka-2` ↔ `kafka-2` (Task 2 test).
- Protocol typed in mixed case ("Kafka"): box name is lowercase `kafka` (Task 1 test).
- Operation bindings `{ kafka, pulsar }` on a Kafka+Pulsar channel: each copy keeps only its own key (Task 2 test).
- Box name colliding with an external channel ref key `kafka`: reported, not silently overwritten (Task 2 test).
- Old stored document with `bindings: { kafka, amqp }`: migration yields two entries, the second with a null address (Task 4 test).

---

### Task 1: Document model, box names, parser

**Files:** Create `src/lib/events/document/channel-protocols.ts`; modify `src/lib/events/document/types.ts`, `parse.ts`; tests `tests/unit/lib/events/document/channel-protocols.test.ts`, `parse.test.ts`, fixtures under `tests/unit/lib/events/document/fixtures/`.

**Interfaces — Produces:**
- `interface DocChannelProtocol { protocol: string; address: string | null; parameters?: Record<string, DocChannelParameter>; serverKeys: string[]; bindings?: JsonObject }`
- `DocChannel` without `address/protocol/serverKeys/bindings/parameters`, with `protocols: DocChannelProtocol[]`.
- `boxNames(protocols: ReadonlyArray<{ protocol: string }>): string[]`
- `boxLabel(protocols: ReadonlyArray<{ protocol: string }>, index: number): string` (uses `bindingProtocolLabel` for known protocols)
- `channelServerKeys(c: DocChannel): string[]` (union, in order)

- [ ] Test `boxNames([{protocol:"kafka"},{protocol:"Pulsar"},{protocol:"kafka"}])` → `["kafka","pulsar","kafka-2"]`; `boxLabel(..., 2)` → `"Kafka 2"`.
- [ ] Parser tests: missing/empty `protocols` → problem at `/channels/0/protocols`; `{name}` without parameter → `/channels/0/protocols/0/parameters`; entry without protocol → `/channels/0/protocols/0/protocol`.
- [ ] Implement; update fixtures to the new shape; run `npx vitest run tests/unit/lib/events/document` — PASS for parse/channel-protocols.

### Task 2: Resolve fan-out, one-channel rule, representation, bump, keys, import

**Files:** `resolve.ts`, `representation.ts`, `bump.ts`, `keys.ts`, `src/lib/events/import/map-document.ts`, `instant-asyncapi.ts`, `src/features/events/event-page/load-events-list.ts`; tests `resolve.test.ts`, `bump.test.ts`, `map-document.test.ts`.

**Consumes:** Task 1. **Produces:** resolved channel ids = box names; resolved operation keys `<op>-<box>`.

- [ ] Tests: 1-box channel → channels `["kafka"]`, operation `send-kafka`; Kafka+Pulsar+Kafka → `["kafka","pulsar","kafka-2"]`, three ops with `channelRef`s; bindings filtered; reply pairing; second local channel → problem at `/channels/1`; collision with external ref key → problem; each channel's `bindings` = `{ [protocol]: {...fields, bindingVersion} }`.
- [ ] Representation: protocol default from first entry's protocol.
- [ ] Bump per box name (added = minor, removed = major, address/protocol change = major, servers/bindings/parameters = minor).
- [ ] Import: one entry per imported channel.
- [ ] `npx vitest run tests/unit/lib/events` — PASS.

### Task 3: Builder

**Files:** Create `src/features/events/builder/sections/AddFieldPicker.tsx`, `src/features/events/builder/sections/ProtocolBox.tsx`; rewrite `ChannelsSection.tsx`; modify `channel-suggestion.ts`, `graph-parts.tsx`, `ServersSection.tsx`, `OperationsSection.tsx`; tests `tests/unit/components/events/builder-channels.test.tsx`, `builder-channel-naming.test.tsx`.

**Produces:**
- `AddFieldPicker({ fields: FieldTemplate[]; onPick(key: string): void; testId: string; label?: string })`
- `addProtocolEntry(doc, channelKey, protocol, naming)`; `conventionState(entry, naming)`; `followConvention(before: DocChannelProtocol, after: DocChannelProtocol, naming)`.

- [ ] Tests: picker adds "Kafka" box; adding Kafka again shows "Kafka 2"; removing last box disabled; "+ Add field" in the Kafka box lists "Partitions", picking it shows a row, ✕ removes it; channel "+ Add field" adds Summary; second channel shows the one-channel notice with Remove.
- [ ] Implement; `npx vitest run tests/unit/components/events` — PASS.

### Task 4: Data migration

**Files:** Create `prisma/migrations/20261203100000_channel_protocols/migration.sql`; test `tests/integration/db/channel-protocols-migration-pglite.test.ts`.

- [ ] SQL function `superschema_channel_protocols(doc jsonb) RETURNS jsonb` rewrites `channels[]` lacking `protocols`; applied to `event_specs.document`, `event_spec_versions.sourceDocument` (trigger `event_spec_versions_immutable` disabled/enabled around it), `change_set_items` `baseDocument/submittedDocument/document` where the object is an Event document; then dropped.
- [ ] Test: function on fixtures (single protocol; extra bindings key → extra entry with null address; already-migrated untouched).

### Task 5: Sweep remaining tests and types

- [ ] `npx tsc --noEmit` — 0 errors. `npx vitest run` on unit + integration suites touching events — PASS (pre-existing failures noted in `docs/testing/ci-status.md` excepted).
