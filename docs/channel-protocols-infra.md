# Channel protocols for infra

How an event's channel is published now that one topic can flow on several protocols, and which parts of the published AsyncAPI an
infra automation should read to provision topics. Design: `docs/superpowers/specs/2026-12-03-channel-protocols-design.md`. Address
conventions: [channel-naming.md](channel-naming.md).

## What changed

An event has one channel: the topic it flows on. In the builder, the author picks the protocols that topic flows on (Kafka, Pulsar, …)
and fills one box per protocol: an address, plus any topic-level settings they choose to add. AsyncAPI 3 allows one address per
channel, so **each box is published as its own AsyncAPI channel, keyed by the protocol name**, and every operation is published once
per box.

For infra: **one published channel = one topic on one protocol.**

## Published shape

```yaml
channels:
  kafka:                                      # key = protocol name
    address: jay-test.onescm.scm-case-resolved  # the Kafka topic
    title: SCM case resolved                    # shared fields, copied to every box
    messages:
      CaseResolved: { $ref: '#/components/messages/CaseResolved' }
    bindings:
      kafka:                                    # only this protocol's settings
        partitions: 6
        replicas: 3
        topicConfiguration: { retention.ms: 604800000, cleanup.policy: [delete] }
        bindingVersion: '0.5.0'
    x-owner-team: case-platform                 # metadata attributes, copied to every box
  pulsar:
    address: persistent://jay-test/onescm/scm-case-resolved
    title: SCM case resolved
    messages:
      CaseResolved: { $ref: '#/components/messages/CaseResolved' }
    bindings:
      pulsar: { namespace: onescm, persistence: persistent, retention: { time: 7, size: 1000 }, bindingVersion: '0.1.0' }
    x-owner-team: case-platform
  kafka-2:                                    # a second Kafka box, e.g. a mirror topic
    address: mirror.onescm.scm-case-resolved
    bindings:
      kafka: { bindingVersion: '0.5.0' }       # no settings, but the protocol is still stated

operations:
  sendCaseResolved-kafka:
    action: send                              # send = producer, receive = consumer
    channel: { $ref: '#/channels/kafka' }
    bindings: { kafka: { … } }                # only the matching protocol's binding
  sendCaseResolved-pulsar:
    action: send
    channel: { $ref: '#/channels/pulsar' }
  sendCaseResolved-kafka-2:
    action: send
    channel: { $ref: '#/channels/kafka-2' }
```

## Keys

| Item | Key | Notes |
|------|-----|-------|
| Channel, first box of a protocol | `kafka`, `pulsar`, `amqp` | Lowercase AsyncAPI protocol id. |
| Channel, repeated protocol | `kafka-2`, `kafka-3` | Author's order. A custom protocol can't be named `x-2`, so a trailing `-N` always means a repeat. |
| Operation | `<operation>-<channel key>` | Always suffixed, even with one box. |
| Older events with several channels | `<channel>-<protocol>` (`orders-kafka`) | Events created before this change may still have several channels. |

## Field map (under `channels.<key>` unless noted)

| Path | What it holds | Use it for |
|------|---------------|------------|
| `address` | The topic as the protocol writes it (`a.b.c` for Kafka, `persistent://tenant/ns/topic` for Pulsar). Can be `null`. | Topic or queue name. |
| `parameters` | One entry per `{name}` in the address. | An address with `{…}` is a family of topics: skip it, or expand it from `enum`. |
| `bindings.<protocol>` | Always present for a known AsyncAPI protocol: its one key **is** the channel's protocol (standard AsyncAPI). Holds the topic-level settings the author set, plus `bindingVersion` (`{}` for protocols that define no channel binding, e.g. `mqtt`). | The protocol, and partitions, replication, retention, namespace, … |
| `messages` | Messages allowed on the topic; shared by every box. | Schema registry subjects, ACL scope. |
| `servers` | `$ref`s to `#/servers/…`; only on events that already had servers (not edited in the builder for now). | Not a reliable cluster signal yet. |
| `x-…` | Tenant metadata attributes; copied to every box. | Labels and tags on the resource. |
| `title`, `summary`, `description`, `tags`, `externalDocs` | Documentation; shared. | Descriptions, catalog entries. |
| `operations.<key>.action` | `send` / `receive`, per box. | Producer or consumer ACLs on that box's topic. |
| `operations.<key>.bindings` | The operation's binding for the box's protocol only (Kafka `groupId`, `clientId`, …). | Consumer group and client ACLs. |

## Topic settings by protocol

| Protocol | bindingVersion | Channel binding fields |
|----------|----------------|------------------------|
| `kafka` | `0.5.0` | `topic` (when it differs from the address), `partitions`, `replicas`, `topicConfiguration` (`cleanup.policy`, `retention.ms`, `retention.bytes`, `delete.retention.ms`, `max.message.bytes`, …) |
| `pulsar` | `0.1.0` | `namespace`, `persistence`, `compaction`, `geo-replication`, `retention` (`time`, `size`), `ttl`, `deduplication` |
| `amqp` | `0.3.0` | `is`, `exchange`, `queue` |
| `googlepubsub` | `0.2.0` | `labels`, `messageRetentionDuration`, `messageStoragePolicy`, `schemaSettings` |
| `sns` | `0.2.0` | `name`, `ordering`, `policy`, `tags` |
| `sqs` | `0.3.0` | `queue`, `deadLetterQueue` |
| `ibmmq` | `0.1.0` | `destinationType`, `queue`, `topic`, `maxMsgLength` |
| `anypointmq` | `0.0.1` | `destination`, `destinationType` |
| `ws` | `0.1.0` | `method`, `query`, `headers` |
| mqtt, nats, solace, custom | — | No channel binding; a custom protocol's settings arrive as free JSON under `bindings.<protocol>`. |

New boxes start from the domain's event platform: the naming convention gives the address, and the platform's Kafka partitions and
replicas or Pulsar namespace and persistence pre-fill the binding.

## Suggested automation

1. Read the published AsyncAPI of each released event version (the version's AsyncAPI document from the API, or
   `generated/asyncapi/<event>.event.yaml` in a Git delivery).
2. For every entry in `channels`, take the protocol from the single key under `bindings` (standard AsyncAPI; any AsyncAPI-aware tool
   reads it the same way). Only a custom, non-AsyncAPI protocol with no settings has no `bindings`; fall back to the channel key with
   any trailing `-N` removed.
3. Skip channels whose `address` is `null` or contains `{…}`, or expand them from the parameter's `enum`.
4. Create or update the topic from `address` and `bindings.<protocol>`; apply `x-…` attributes as labels.
5. From `operations`, grant producer rights for `send` and consumer rights for `receive` on the referenced channel; use the
   operation's protocol binding for group and client ids.
6. Key your own state by event + channel key + address; a channel key alone can move (see below).

## Version bumps that signal infra work

| Change | Bump | Infra impact |
|--------|------|--------------|
| Protocol box added | minor | New topic on that protocol. |
| Protocol box removed | major | Topic no longer described; decommission per policy. |
| Address changed | major | New topic name; migrate consumers. |
| Binding settings changed | minor | Update partitions, retention, … |
| Docs or metadata changed | patch | Labels and descriptions only. |

## Open items

- **Git delivery still accepts one protocol per event.** It refuses an event with more than one published channel or protocol
  (`src/lib/repository-layout/event-inputs.ts`), so a Kafka + Pulsar event can't be delivered to Git yet; read it from the API.
- **Schema registry delivery treats every channel as a topic** (`src/lib/deployments/event-registry.ts`), Pulsar boxes included. A
  Kafka-only registry should filter to Kafka channels.
- **Cluster details are not modelled yet.** Servers aren't edited in the channel pane; the automation picks the cluster (by domain or
  environment) until they return.
- **Keys can shift when a repeated box is removed.** Adding a protocol never renames anything; removing the first of two Kafka boxes
  turns `kafka-2` into `kafka` (a major bump). Match on address before deleting a topic.
