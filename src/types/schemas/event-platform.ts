import { z } from "zod";

/**
 * The messaging platform a domain's events are delivered on, with what the builder needs to suggest a channel for it: how a topic
 * address is written there and the bindings a new channel starts with. Stored in the domain's `policyTemplate.eventPlatform`.
 */
export const EVENT_PLATFORM_TYPES = ["pulsar", "kafka", "amqp", "mqtt", "nats"] as const;
export type EventPlatformType = (typeof EVENT_PLATFORM_TYPES)[number];

export const EVENT_PLATFORM_LABELS: Record<EventPlatformType, string> = {
  pulsar: "Apache Pulsar",
  kafka: "Apache Kafka",
  amqp: "AMQP (RabbitMQ)",
  mqtt: "MQTT",
  nats: "NATS",
};

/** Pulsar and Kafka name parts: letters, digits and `-`, `_`, `.` (Kafka's legal set; Pulsar also accepts `=` and `:`, not suggested). */
const namePart = z.string().trim().max(120).regex(/^[A-Za-z0-9._-]*$/, "Use letters, digits, '-', '_' or '.'.");

export const PulsarPlatformSchema = z.object({
  persistence: z.enum(["persistent", "non-persistent"]).optional(),
  /** Overrides the Pulsar tenant taken from the naming convention (its first segment). */
  tenant: namePart.optional(),
  /** Overrides the Pulsar namespace taken from the naming convention (its second segment). */
  namespace: namePart.optional(),
}).strict();

export const KafkaPlatformSchema = z.object({
  separator: z.enum([".", "-", "_"]).optional(),
  /** Put in front of every topic, e.g. an environment or cluster name. */
  prefix: namePart.optional(),
  partitions: z.number().int().min(1).max(100_000).optional(),
  replicas: z.number().int().min(1).max(32).optional(),
}).strict();

export const EventPlatformSchema = z.object({
  type: z.enum(EVENT_PLATFORM_TYPES),
  /** The broker a new channel is placed on (AsyncAPI server `host`, e.g. `pulsar.example.com:6651`). Empty = no server is suggested. */
  host: z.string().trim().max(500).optional(),
  pulsar: PulsarPlatformSchema.optional(),
  kafka: KafkaPlatformSchema.optional(),
}).strict();

export type PulsarPlatform = z.infer<typeof PulsarPlatformSchema>;
export type KafkaPlatform = z.infer<typeof KafkaPlatformSchema>;
export type EventPlatform = z.infer<typeof EventPlatformSchema>;

/** The stored value when it is a valid platform, otherwise undefined: a malformed setting never breaks the builder. */
export function parseEventPlatform(value: unknown): EventPlatform | undefined {
  const parsed = EventPlatformSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
