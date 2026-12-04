# Channel naming

New channels in the event builder start with an address built from a **tenant naming convention**, written the way the **domain's
event platform** expects it. The address is a starting point: authors may override it, and the builder flags a channel whose address
differs from the convention (with a one-click "Use convention").

| Where | Setting | Stored in |
|-------|---------|-----------|
| Admin → Tenant → Authoring → Channel naming | Template (default `{domain}/{product}/{event_name}`) and event-name case (default kebab-case) | `Tenant.eventAuthoring.channelNaming` (database only, like the other authoring switches) |
| Admin → Tenant → Domains → policy template → Event platform | Platform type, broker host, platform settings | `Domain.policyTemplate.eventPlatform` (synced to the domain level file in Git) |

## Template

`/`-separated segments with the placeholders `{tenant}`, `{domain}`, `{product}` and `{event_name}`. `{event_name}` is required.
Slugs are already lowercase kebab-case; the event name is converted with the chosen case (`ScmCaseClosed` → `scm-case-closed`).

## How each platform writes the segments

For domain `compliance`, product `onescm`, event `ScmCaseClosed` and the default template:

| Platform | Address | Rule |
|----------|---------|------|
| Pulsar | `persistent://compliance/onescm/scm-case-closed` | `{persistence}://{tenant}/{namespace}/{topic}`. 3+ segments: first = tenant, second = namespace, rest joined with `-` = topic. 2 segments: namespace + topic. 1: topic. The domain's Pulsar tenant / namespace replace or fill in those parts. |
| Kafka | `compliance.onescm.scm-case-closed` | Segments joined with the domain's separator (`.` default, `-`, `_`), optional prefix. Must match `[A-Za-z0-9._-]`, at most 249 characters. |
| MQTT | `compliance/onescm/scm-case-closed` | Joined with `/`. |
| AMQP, NATS | `compliance.onescm.scm-case-closed` | Joined with `.`. |

Any other protocol joins with `/`. Platform settings apply only when the channel's protocol is the domain's platform.

## What a new channel starts with

- **Protocol:** the domain's platform, else the first server's protocol, else Kafka.
- **Address:** the convention for that protocol. **Key:** the topic part (`scm-case-closed`).
- **Bindings:** Pulsar `namespace` + `persistence`; Kafka `partitions` / `replicas` when the domain sets them.
- **Server:** when the domain sets a broker host and the Servers editor is on, the channel is placed on a server with that host
  (added, with a Pulsar `tenant` server binding, when the event has none).

Changing a channel's protocol rewrites its address only while it still follows the convention (or is empty); a custom address is
never rewritten. Nothing is enforced at save or publish.

Code: `src/lib/events/channel-naming.ts` (rendering), `src/types/schemas/event-platform.ts` (domain settings),
`src/features/events/builder/channel-suggestion.ts` (builder behaviour).
