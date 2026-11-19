/**
 * Schema registry nodes of a published event (spec docs/superpowers/specs/2026-11-18-format-native-compatibility-and-subject-naming-design.md,
 * part 2): the value schema of every message, and its key schema where it has one, under the subjects the strategy derives from
 * the channel address (the Kafka topic) and the record names. Built from the published `resolvedSpec`, never re-rendered. Pure.
 */
import type { JsonObject, PayloadFormat, ResolvedEventSpec, ResolvedMessage, SchemaArtifact, FormatProfile } from "@/lib/event-specs/types";
import { DeliveryError, type RegistryNode, type RegistrySchemaType, type SubjectStrategy } from "./contracts";
import { fixedTopic, recordName, strategySubject, type SubjectRole } from "./subject-naming";

const SCHEMA_TYPES: Record<PayloadFormat, RegistrySchemaType> = { avro: "AVRO", "json-schema": "JSON", protobuf: "PROTOBUF" };

export interface EventRegistryPlan {
  nodes: RegistryNode[];
  notes: string[];
}

function pick(artifacts: readonly SchemaArtifact[] | undefined, profile: FormatProfile): SchemaArtifact | undefined {
  const same = (artifacts ?? []).filter((a) => a.format === profile.format);
  if (profile.format !== "json-schema") return same[0];
  return same.find((a) => (a.dialect ?? "draft-07") === (profile.dialect ?? "draft-07")) ?? same[0];
}

function schemaText(artifact: SchemaArtifact, strip: <T>(v: T) => T): string {
  return typeof artifact.schema === "string" ? artifact.schema : JSON.stringify(strip(artifact.schema as JsonObject));
}

function assertSelfContained(message: string, artifact: SchemaArtifact, schema: string) {
  if (artifact.format !== "protobuf") return;
  const imports = [...schema.matchAll(/\bimport\s+(?:(?:public|weak)\s+)?"([^"\r\n]+)"\s*;/g)].map((m) => m[1]).filter((p) => !p.startsWith("google/protobuf/"));
  if (imports.length) throw new DeliveryError(`Message ${message}: its Protobuf payload imports ${imports.join(", ")}; an event registers self-contained schemas`);
}

/** The messages each channel carries: what operations send or receive on it, plus the messages it allows. */
function channelMessages(resolved: ResolvedEventSpec, channelId: string, explicit: readonly string[] | undefined): string[] {
  const ids = [...resolved.operations.filter((o) => o.channelRef === channelId).flatMap((o) => o.messageRefs), ...(explicit ?? [])];
  return [...new Set(ids)];
}

export function eventRegistryNodes(resolved: ResolvedEventSpec, strategy: SubjectStrategy, strip: <T>(v: T) => T = (v) => v): EventRegistryPlan {
  const byId = new Map(resolved.messages.map((m) => [m.id, m]));
  const nodes = new Map<string, RegistryNode>();
  const notes: string[] = [];
  const add = (node: RegistryNode) => {
    const existing = nodes.get(node.subject);
    if (existing && existing.schema !== node.schema) throw new DeliveryError(`Subject ${node.subject} would get two different schemas (${existing.path} and ${node.path}); use the ${strategy === "topic" ? "record or topic-record" : "topic-record"} strategy, or give the records distinct names`);
    if (!existing) nodes.set(node.subject, node);
  };
  for (const channel of resolved.channels) {
    const ids = channelMessages(resolved, channel.id, channel.messageRefs);
    if (!ids.length) continue;
    const topic = channel.address;
    if (strategy !== "record" && !fixedTopic(topic)) {
      throw new DeliveryError(`Channel ${channel.name} has ${topic ? `the parameterised address ${topic}` : "no address"}; the topic name strategies need a fixed topic. Set the address, or use the record strategy`);
    }
    const messages = ids.map((id) => byId.get(id)).filter((m): m is ResolvedMessage => !!m).map((message) => {
      const label = message.messageName ?? message.name;
      const profile = channel.messageProfiles?.[message.id] ?? message.profile ?? channel.profile;
      const value = pick(message.payloads, profile);
      if (!value) throw new DeliveryError(`Message ${label} has no ${profile.format} payload in the published event; republish this event version`);
      return { message, label, profile, value };
    });
    const values = new Set(messages.map((m) => schemaText(m.value, strip)));
    if (strategy === "topic" && values.size > 1) {
      throw new DeliveryError(`Channel ${channel.name} carries ${values.size} message types, but the topic strategy gives the topic one value subject (${topic}-value). Use the record or topic-record strategy`);
    }
    for (const { message, label, profile, value } of messages) {
      const register = (role: SubjectRole, artifact: SchemaArtifact) => {
        const schema = schemaText(artifact, strip);
        assertSelfContained(label, artifact, schema);
        const schemaType = SCHEMA_TYPES[artifact.format];
        const subject = strategySubject(strategy, { topic, role, record: () => recordName(schemaType, schema) });
        add({ path: `${topic ?? channel.name}/${label}/${role}`, subject, schema, schemaType, dependencies: [] });
        return schema;
      };
      register("value", value);
      const key = pick(message.keys, profile) ?? pick(message.keys, { format: "avro" }) ?? pick(message.keys, { format: "json-schema" });
      if (key) register("key", key);
    }
  }
  if (!nodes.size) notes.push("The event has no channel with messages; nothing would be registered");
  return { nodes: [...nodes.values()], notes };
}
