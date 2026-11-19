/**
 * Registry subject naming, as Kafka serializers compute it (spec
 * docs/superpowers/specs/2026-11-18-format-native-compatibility-and-subject-naming-design.md, part 2). Pure.
 *
 * - `topic` (Confluent `TopicNameStrategy`, the default): `<topic>-value`, `<topic>-key`.
 * - `record` (`RecordNameStrategy`): the fully-qualified record name.
 * - `topic-record` (`TopicRecordNameStrategy`): `<topic>-<fully-qualified record name>`.
 */
import { parse, Type, Namespace, type ReflectionObject } from "protobufjs";
import { DeliveryError } from "./errors";
import type { RegistrySchemaType, SubjectStrategy } from "./contracts";

export type SubjectRole = "key" | "value";

/** The Kafka client setting that matches each strategy, for operators configuring producers and consumers. */
export const STRATEGY_CLASS: Record<SubjectStrategy, string> = {
  topic: "io.confluent.kafka.serializers.subject.TopicNameStrategy",
  record: "io.confluent.kafka.serializers.subject.RecordNameStrategy",
  "topic-record": "io.confluent.kafka.serializers.subject.TopicRecordNameStrategy",
};

function firstMessage(ns: ReflectionObject): Type | undefined {
  if (ns instanceof Type) return ns;
  if (ns instanceof Namespace) for (const child of ns.nestedArray) { const found = firstMessage(child); if (found) return found; }
  return undefined;
}

/**
 * The record name a serializer uses: the Avro full name (`namespace.name`), the first Protobuf message's full name
 * (`package.Message`), or the JSON Schema `title`.
 */
export function recordName(schemaType: RegistrySchemaType, schema: string): string {
  if (schemaType === "PROTOBUF") {
    let message: Type | undefined;
    try { message = firstMessage(parse(schema, { keepCase: true }).root); } catch { /* reported below */ }
    if (!message) throw new DeliveryError("The Protobuf schema declares no message, so it has no record name");
    return message.fullName.replace(/^\./, "");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(schema); } catch { throw new DeliveryError("The schema is invalid JSON"); }
  const value = parsed as Record<string, unknown>;
  if (schemaType === "AVRO") {
    if (typeof value?.name !== "string" || !value.name) throw new DeliveryError("The Avro schema is not a named type, so it has no record name");
    return value.name.includes(".") || typeof value.namespace !== "string" || !value.namespace ? value.name : `${value.namespace}.${value.name}`;
  }
  if (typeof value?.title !== "string" || !value.title.trim()) throw new DeliveryError("The JSON Schema has no title, which the record name strategies use as its record name; give it a title or use the topic strategy");
  return value.title.trim();
}

/** True when a channel address can be a Kafka topic name in a subject: fixed (no `{parameter}`) and non-empty. */
export function fixedTopic(address: string | null | undefined): address is string {
  return typeof address === "string" && address.trim() !== "" && !/[{}]/.test(address);
}

export function strategySubject(strategy: SubjectStrategy, input: { topic?: string | null; record: () => string; role: SubjectRole }): string {
  if (strategy === "record") return input.record();
  if (!fixedTopic(input.topic)) throw new DeliveryError("The topic name strategies need a fixed channel address (no {parameters}); set the address or use the record strategy");
  return strategy === "topic" ? `${input.topic}-${input.role}` : `${input.topic}-${input.record()}`;
}
