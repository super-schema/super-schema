# Channel protocols: one channel, a box per protocol

Date: 2026-12-03 · Status: approved 2026-12-03 · implemented 2026-12-03

## Intent

The channel pane in the event builder (`src/features/events/builder/sections/ChannelsSection.tsx`) is long and hard to scan: a
"Where it lives" card (address, parameters, protocol, servers, a bindings form whose protocol picker sits at the bottom) and a
"What it carries" card (docs fields, allowed messages, Advanced format override). The user wants it compact: pick the protocols the
event's topic flows on at the top, get one small box per protocol with its address, and add any other value only when wanted, as a
key/value row chosen from the AsyncAPI fields.

An event has **one channel** (one topic). The topic can flow on several protocols, each with its own address format (Kafka
`jay-test.onescm.scm-case-resolved`, Pulsar `persistent://jay-test/onescm/scm-case-resolved`). AsyncAPI 3 allows one `address`
per channel object, so each protocol box is published as its own AsyncAPI channel, **named after the protocol**, and every
operation is published once per box ("fan-out").

## Published shape

```yaml
channels:
  kafka:
    address: jay-test.onescm.scm-case-resolved
    title: SCM case resolved                 # shared fields copied to each box's channel
    messages: { CaseResolved: { $ref: '#/components/messages/CaseResolved' } }
    bindings: { kafka: { partitions: 6, replicas: 3, bindingVersion: '0.5.0' } }
  pulsar:
    address: persistent://jay-test/onescm/scm-case-resolved
    title: SCM case resolved
    messages: { CaseResolved: { $ref: '#/components/messages/CaseResolved' } }
    bindings: { pulsar: { namespace: onescm, persistence: persistent, bindingVersion: '0.1.0' } }
  kafka-2:                                   # a second Kafka box
    address: …
operations:
  sendCaseResolved-kafka:  { action: send, channel: { $ref: '#/channels/kafka' } }
  sendCaseResolved-pulsar: { action: send, channel: { $ref: '#/channels/pulsar' } }
```

## Goals

- Protocols chosen first, at the top of the pane, as a multi-select. A protocol may be added more than once.
- One box per protocol entry, titled by the protocol only ("Kafka", "Pulsar", "Kafka 2"). Address is always shown in the box.
- Everything else is optional and absent until added through a "+ Add field" picker; an added field is one compact row with a
  remove button.
- Publish fans out: N boxes → N AsyncAPI channels keyed `kafka`, `pulsar`, `kafka-2`; each operation → N operations keyed
  `<operation>-<box name>`.
- The saved document stores the channel once, the way the user wrote it.

## Non-goals

- Servers in the channel pane (cluster details come later). Existing saved server links are carried, not shown.
- Fanning out external channel references (channels of another event): they are already single published channels.

## Anti-goals

- Copies that can drift: no duplicated operations or channels in the saved document.
- A pane that still shows every AsyncAPI field up front.
- Losing the naming convention address / convention bindings that a new channel gets today.

## Constraints

- AsyncAPI 3 channel: `address`, `title`, `summary`, `description`, `servers`, `parameters`, `messages`, `bindings`, `tags`,
  `externalDocs`. `bindings` is keyed by protocol.
- Beta rule: no backward-compatibility code. Existing data is migrated forward once.
- Released `EventSpecVersion` rows are immutable (DB trigger). Their `sourceDocument` is parsed for the next bump classification and
  for publish facts (parse failure = `DATA_CORRUPT`), so it must parse in the new shape.
- Both DB providers (PGlite, PostgreSQL); migrations authored as PostgreSQL SQL.

## Approaches

1. **Channel holds a protocol list; fan-out at resolve time (chosen).** The document's channel stores `protocols: [...]`.
   Operations keep pointing at the channel key. `resolveDocument` emits one resolved channel and one resolved operation per box.
2. **One saved channel per protocol, grouped in the editor.** Operations copied per protocol and kept in sync by the editor.
   Rejected: duplicates in the saved document can drift.
3. **Editor-only fan-out without a group id.** Rejected: cannot tell a protocol copy from an unrelated channel.

The user picked 1, then (same day) narrowed it: one channel per event, published channel keys are the box names.

## Design

### Document model (`src/lib/events/document/types.ts`)

```ts
export interface DocChannelProtocol {
  protocol: string;                       // may repeat within the channel
  address: string | null;
  parameters?: Record<string, DocChannelParameter>;   // one per {name} in THIS address
  serverKeys: string[];                   // carried as-is; not edited in the channel pane yet
  bindings?: JsonObject;                  // this protocol's binding fields only (no protocol key); bindingVersion added at resolve
}
export interface DocChannel {
  key: string; origin?: Origin;
  protocols: DocChannelProtocol[];        // at least one
  format?: PayloadFormat; formatDialect?: JsonSchemaDialect;
  title?: string; summary?: string; description?: string; tags?: DocTag[]; externalDocs?: DocExternalDocs;
  messageKeys: string[];
  extensions?: Record<string, JsonValue>;
}
```

`address`, `protocol`, `serverKeys`, `bindings`, `parameters` leave the channel top level. `documentVersion` stays 2 (the product
is in beta; the migration rewrites every stored document, so no reader needs to tell shapes apart).

An entry's **box name** is derived, never stored: the lowercase protocol for its first entry of that protocol, then
`<protocol>-2`, `<protocol>-3`, … in list order (labels "Kafka", "Kafka 2"). It names the protocol the topic flows on, not a server.

Parser (`parse.ts`): `protocols` required, non-empty array of objects; each `protocol` required. Address and parameter checks move
to `/channels/i/protocols/j/address|parameters`. Server keys are reference-checked as today, per entry.

### One channel per event

The builder edits only the first channel. An event that still has several channels (older or imported events, the demo seed) keeps
working: nothing is an error, and its channels publish as `<channel>-<box>` (`orders-kafka`) so they cannot clash. The builder lists
the extra channels in a notice with a Remove button each. (Changed during implementation: a hard resolve-time error would have
blocked publishing every existing multi-channel event.)

### Fan-out (`src/lib/events/document/resolve.ts`)

- The local channel resolves to one `ResolvedChannel` per box, keyed by the box name (`kafka`, `pulsar`, `kafka-2`) when it is the
  event's only channel, else `<channel>-<box>`. Each carries
  its entry's address, parameters, servers and `bindings: { [protocol]: { …fields, bindingVersion } }` — always for a known
  AsyncAPI protocol, since that key is how AsyncAPI states a channel's protocol (a custom protocol only when it has settings),
  plus the shared title/summary/description/tags/externalDocs/messages/extensions and the channel's profile.
- Each operation on the local channel resolves to one `ResolvedOperation` per box, keyed `<operation>-<box name>`, with
  `channelRef` to that box's channel. Messages, traits, docs, `security` and the reply `address` are copied verbatim; the
  operation's protocol-keyed `bindings` are filtered to that box's protocol. Operations on an external channel are not fanned out
  and keep their key.
- Reply: an operation's reply on a local channel goes to the box of the same name; when the reply channel has no such box it takes
  that channel's first box (never an error). A reply on an external channel is copied as is.
- Messages are not fanned out: one message is referenced by every box's channel, and its protocol-keyed bindings stay whole.
- Representation: unchanged engine, evaluated per document channel; the default comes from the **first box's protocol** (Kafka →
  Avro, else JSON Schema). Every box carries the same payload format. A channel-level format override applies to every box.
- Key collisions (a box name equal to an external channel ref key, or a fanned-out operation key equal to another operation's key)
  are reported as problems. The parser reports two boxes with one name (a custom protocol called `kafka-2` beside two Kafka boxes);
  the builder's custom-protocol entry refuses names ending in `-<number>`.
- Everything downstream of `ResolvedEventSpec` (assemble, validator, event-registry) sees ordinary single-protocol channels and
  needs no fan-out logic. Each fanned-out channel carries `group` (the document channel key; never emitted) so Git delivery
  counts the boxes of one channel as one topic (amended 2026-12-03: Git delivery accepts several protocols on one channel).

### Builder UI (`ChannelsSection.tsx`)

```
┌ Channel ───────────────────────────────────────────────────┐
│ Protocols  [Kafka ✕] [Pulsar ✕] [+ Add protocol ▾]           │
│ ┌ Kafka ─────────────────────────────────────────────── ✕ ┐ │
│ │ Address   jay-test.onescm.scm-case-resolved   ✓ naming   │ │
│ │ Partitions        6                                    ✕ │ │
│ │ + Add field                                              │ │
│ └──────────────────────────────────────────────────────────┘ │
│ ┌ Pulsar ────────────────────────────────────────────── ✕ ┐ │
│ │ Address   persistent://jay-test/onescm/scm-case-resolved  │ │
│ │ + Add field                                              │ │
│ └──────────────────────────────────────────────────────────┘ │
│ Allowed messages   [x] CaseResolved                          │
│ + Add field   (title, summary, description, tags, docs, …)   │
│ Metadata · Remove channel                                    │
└──────────────────────────────────────────────────────────────┘
```

- No channel list on the left of the pane: the event has one channel. With no channel, the empty state's "Add channel" creates it.
- **Protocol picker** at the top replaces both the Protocol input and the BindingsForm's bottom protocol select. Options:
  `BINDING_PROTOCOLS` plus "Other…" (free name, same validation as BindingsForm). A protocol can be picked again. Adding a box
  fills the naming convention's address and convention bindings for that protocol. Removing a box asks for confirmation when it has
  content; the last box cannot be removed (remove the channel instead).
- **Protocol box**: title = box label (boxes are removed from their chip's ✕ at the top). Always shows Address, the existing `ConventionHint` for that protocol, and
  parameter cards for `{name}` expressions. "+ Add field" offers that protocol's channel binding fields
  (`bindingTemplate(protocol, "channel")`); a protocol without a template offers a JSON settings row.
- **Channel "+ Add field"** below the boxes offers title, summary, description, tags, external docs and the payload format
  override. Allowed messages stays always visible: operations depend on it.
- **Added field row**: the existing `FieldControl` for the field's template kind, plus a remove ✕. A field with a value or a
  problem is always shown; removing clears the value.
- **Picker**: one shared `AddFieldPicker` on the Popover + Command pattern used by `AttributeKeyCombobox` / `PropertiesChooser`:
  searchable, lists only fields not yet shown, each with its help text.
- The channel key is internal now (published keys are box names): the Identifier disclosure is removed from the channel pane.
- Operations section: the channel select shows the channel's title, else its protocols ("kafka, pulsar").

### Other code that reads the old shape

- `channel-suggestion.ts`: builds a `DocChannelProtocol` per protocol; `conventionState` / `followConvention` work per entry.
- `ServersSection.tsx`, `graph-parts.tsx`, `keys.ts`, `AsyncApiVisual.tsx`, `load-events-list.ts`, `representation.ts`,
  `validator.ts`: read `protocols[]`.
- `bump.ts` (diffs the previous released `sourceDocument` against the draft): per box name — box added = minor, box removed =
  major, address / protocol changed = major, servers / bindings changed = minor, as today for the single fields.
- `import/map-document.ts`: each imported AsyncAPI channel becomes a channel with one entry (protocol from its first server, else
  its first binding key; other binding keys become more boxes). An import with several channels keeps them (see One channel per event).

### Data migration

One Prisma migration (PostgreSQL SQL, also run by `pglite-migrate.ts`) rewrites every stored EventDocument JSON — drafts,
snapshots and released `sourceDocument` (the immutability trigger is disabled inside the migration and re-enabled after) — from
`{ address, protocol, serverKeys, bindings, parameters }` to `protocols: [{ protocol, address, parameters, serverKeys,
bindings: bindings[protocol] }]`. Other keys of an old `bindings` object become extra entries with the same address and parameters
and no servers (import does the same). The rewrite is
mechanical `jsonb` SQL and repairs nothing; channels already holding `protocols` are left alone. Published AsyncAPI `document` and
`resolvedSpec` are not touched.

### Tests

Unit: parser (shape, per-entry address/parameter problems), resolve fan-out (1 vs 2 boxes, repeated protocol, keys, reply pairing,
operation bindings filter, collisions, multi-channel keys), bump per box, import. PGlite integration: migration on fixture rows.
Component: protocol picker, box add/remove, add-field picker, field row remove. Existing tests move to the new shape.

## Calls made by the designer

- Fan-out happens in `resolveDocument`, not `assemble`.
- The one-channel rule is a builder rule only; multi-channel events publish with `<channel>-<box>` keys.
- Servers and bindings are per box; docs fields, messages, format override and metadata are shared.
- One payload format across boxes, defaulted from the first box's protocol.
- Allowed messages stays always visible.
- Operation bindings filtered per box; messages and their bindings not fanned out.
- `documentVersion` stays 2; the migration rewrites everything.
- Migration rewrites released `sourceDocument`s in place (beta rule).
- Request/reply on a separate local reply channel is no longer possible (one channel per event); replies go on the same channel,
  an external channel, or a runtime reply address.

## Left to the builder

Component split and file names, test ids (keep `channel-*` prefixes), styling within the design tokens, migration SQL details.
