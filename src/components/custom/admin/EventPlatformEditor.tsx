"use client";

// The domain's event platform, edited inside the domain policy template: which broker its events go to and the settings the builder
// uses to suggest a channel (address format, starting bindings, the server a new channel is placed on).
import { NativeSelect } from "@/components/ui/native-select";
import { DEFAULT_CHANNEL_NAMING, renderChannelAddress } from "@/lib/events/channel-naming";
import {
  EVENT_PLATFORM_LABELS, EVENT_PLATFORM_TYPES, type EventPlatform, type EventPlatformType, type KafkaPlatform, type PulsarPlatform,
} from "@/types/schemas/event-platform";

const INPUT = "w-full bg-muted rounded-md px-space-3 py-1.5 text-body-small text-foreground outline-none placeholder:text-muted-foreground";
const LABEL = "block text-caption text-muted-foreground";

/** Drops empty strings and undefined so an untouched field is not stored. */
function compact<T extends Record<string, unknown>>(value: T): T | undefined {
  const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== "");
  return entries.length > 0 ? Object.fromEntries(entries) as T : undefined;
}

export function EventPlatformEditor({ value, domainSlug, onChange }: {
  value: EventPlatform | undefined;
  /** Used in the preview; the real convention is the tenant's (Tenant → Authoring). */
  domainSlug?: string;
  onChange: (next: EventPlatform | undefined) => void;
}) {
  function set(patch: Partial<EventPlatform>) {
    if (!value) return;
    const next = { ...value, ...patch };
    if (!next.host) delete next.host;
    if (!next.pulsar) delete next.pulsar;
    if (!next.kafka) delete next.kafka;
    onChange(next);
  }
  const setPulsar = (patch: Partial<PulsarPlatform>) => set({ pulsar: compact({ ...value?.pulsar, ...patch }) });
  const setKafka = (patch: Partial<KafkaPlatform>) => set({ kafka: compact({ ...value?.kafka, ...patch }) });
  const integer = (raw: string) => (raw.trim() === "" ? undefined : Math.max(1, parseInt(raw, 10) || 1));
  const preview = value
    ? renderChannelAddress(DEFAULT_CHANNEL_NAMING, { tenant: "tenant", domain: domainSlug || "domain", product: "product", eventName: "OrderPlaced" }, value.type, value)
    : null;

  return (
    <div className="space-y-space-2" data-testid="event-platform-editor">
      <label htmlFor="policy-event-platform" className="block text-body-small text-muted-foreground font-medium">Event platform</label>
      <p className="text-caption text-muted-foreground">
        Where this domain&apos;s events are delivered. New channels start on this protocol with an address written the way it expects.
      </p>
      <NativeSelect
        id="policy-event-platform" value={value?.type ?? ""} className="w-full"
        onChange={(e) => onChange(e.target.value === "" ? undefined : { ...(value ?? {}), type: e.target.value as EventPlatformType })}
      >
        <option value="">Not set: channels start on Kafka</option>
        {EVENT_PLATFORM_TYPES.map((t) => <option key={t} value={t}>{EVENT_PLATFORM_LABELS[t]}</option>)}
      </NativeSelect>

      {value && (
        <div className="space-y-space-3 rounded-md border border-border/50 px-space-3 py-space-3">
          <div className="space-y-space-1">
            <label htmlFor="policy-event-platform-host" className={LABEL}>Broker host (optional)</label>
            <input
              id="policy-event-platform-host" className={INPUT} value={value.host ?? ""} maxLength={500}
              placeholder={value.type === "pulsar" ? "pulsar.example.com:6651" : value.type === "kafka" ? "kafka.example.com:9092" : "broker.example.com"}
              onChange={(e) => set({ host: e.target.value })}
            />
            <p className="text-caption text-muted-foreground">When set and the Servers editor is on, a new channel is placed on a server with this host.</p>
          </div>

          {value.type === "pulsar" && (
            <div className="grid grid-cols-1 gap-space-3 sm:grid-cols-3">
              <div className="space-y-space-1">
                <label htmlFor="policy-pulsar-persistence" className={LABEL}>Persistence</label>
                <NativeSelect id="policy-pulsar-persistence" className="w-full" value={value.pulsar?.persistence ?? "persistent"}
                  onChange={(e) => setPulsar({ persistence: e.target.value === "persistent" ? undefined : e.target.value as PulsarPlatform["persistence"] })}>
                  <option value="persistent">persistent</option>
                  <option value="non-persistent">non-persistent</option>
                </NativeSelect>
              </div>
              <div className="space-y-space-1">
                <label htmlFor="policy-pulsar-tenant" className={LABEL}>Pulsar tenant</label>
                <input id="policy-pulsar-tenant" className={INPUT} value={value.pulsar?.tenant ?? ""} placeholder="From the template"
                  onChange={(e) => setPulsar({ tenant: e.target.value })} />
              </div>
              <div className="space-y-space-1">
                <label htmlFor="policy-pulsar-namespace" className={LABEL}>Namespace</label>
                <input id="policy-pulsar-namespace" className={INPUT} value={value.pulsar?.namespace ?? ""} placeholder="From the template"
                  onChange={(e) => setPulsar({ namespace: e.target.value })} />
              </div>
            </div>
          )}

          {value.type === "kafka" && (
            <div className="grid grid-cols-1 gap-space-3 sm:grid-cols-4">
              <div className="space-y-space-1">
                <label htmlFor="policy-kafka-separator" className={LABEL}>Separator</label>
                <NativeSelect id="policy-kafka-separator" className="w-full" value={value.kafka?.separator ?? "."}
                  onChange={(e) => setKafka({ separator: e.target.value === "." ? undefined : e.target.value as KafkaPlatform["separator"] })}>
                  <option value=".">. (dot)</option>
                  <option value="-">- (dash)</option>
                  <option value="_">_ (underscore)</option>
                </NativeSelect>
              </div>
              <div className="space-y-space-1">
                <label htmlFor="policy-kafka-prefix" className={LABEL}>Prefix</label>
                <input id="policy-kafka-prefix" className={INPUT} value={value.kafka?.prefix ?? ""} placeholder="None"
                  onChange={(e) => setKafka({ prefix: e.target.value })} />
              </div>
              <div className="space-y-space-1">
                <label htmlFor="policy-kafka-partitions" className={LABEL}>Partitions</label>
                <input id="policy-kafka-partitions" type="number" min={1} className={INPUT} value={value.kafka?.partitions ?? ""}
                  onChange={(e) => setKafka({ partitions: integer(e.target.value) })} />
              </div>
              <div className="space-y-space-1">
                <label htmlFor="policy-kafka-replicas" className={LABEL}>Replicas</label>
                <input id="policy-kafka-replicas" type="number" min={1} className={INPUT} value={value.kafka?.replicas ?? ""}
                  onChange={(e) => setKafka({ replicas: integer(e.target.value) })} />
              </div>
            </div>
          )}

          {preview && (
            <p className="text-caption text-muted-foreground" data-testid="event-platform-preview">
              Example with the default template: <code className="font-mono text-foreground">{preview.ok ? preview.address : preview.message}</code>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
