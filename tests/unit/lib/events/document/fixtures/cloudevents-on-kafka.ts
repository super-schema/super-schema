import { BUNDLED_TRAITS } from "@/lib/events/bundled-traits";

/** Kafka binding names (CloudEvents Kafka protocol binding 1.0.2, binary mode): `ce_` prefix, `datacontenttype` in `content-type`. */
const KAFKA_NAMES: Record<string, string> = {
  specversion: "ce_specversion", id: "ce_id", source: "ce_source", type: "ce_type", subject: "ce_subject",
  time: "ce_time", datacontenttype: "content-type", dataschema: "ce_dataschema",
};
const SUPPLIERS: Record<string, string> = { id: "$cloudEventsIdSupplier", time: "$cloudEventsTimeSupplier" };

type Headers = { type: string; required: string[]; properties: Record<string, Record<string, unknown>> };

/**
 * The built-in CloudEvents trait's headers as a document published on Kafka carries them in `components.messageTraits`: every attribute
 * under its Kafka name, in the definition's order, and the id and time suppliers stamped (the values every message shares).
 */
export function cloudEventsTraitHeadersOnKafka(): Headers {
  const spec = BUNDLED_TRAITS.find((t) => t.name === "CloudEvents")!.spec.headers as unknown as Headers;
  const properties = Object.fromEntries(Object.entries(spec.properties).map(([name, def]) => [
    KAFKA_NAMES[name],
    SUPPLIERS[name] ? { ...def, "x-runtime-expression": SUPPLIERS[name] } : { ...def },
  ]));
  return { ...structuredClone(spec), required: spec.required.map((r) => KAFKA_NAMES[r]), properties };
}
