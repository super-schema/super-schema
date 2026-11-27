// src/features/events/builder/extension-advice.ts
// What the properties table of a MESSAGE trait says under a field that Git delivery would refuse: each property becomes a CloudEvents
// extension (`<event>.metadata.yaml`) unless it is a core attribute or its value comes from the payload or a supplier. Pure — client-safe.
// The rules are the delivery's own (`extensionPropertyIssues`): advice never blocks a save.
import type { JsonObject } from "@/lib/event-specs/types";
import { HEADER_SOURCES_KEY, readHeaderSources } from "@/lib/events/header-sources";
import { becomesExtension, extensionPropertyIssues, suggestExtensionName, unprefixed } from "@/lib/repository-layout/cloudevents-extensions";

/** Advice for one column of one row; `fix` renames the property in one click. */
export type RowAdvice = { field: "name" | "type" | "description"; message: string; fix?: { label: string; name: string } };
export type RowAdvisor = { check: (name: string, schema: unknown) => RowAdvice[]; note: string };

export const EXTENSION_ADVICE_NOTE =
  "Each property becomes a CloudEvents extension when the event is delivered to Git, unless its value comes from the payload or a supplier.";

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** The advisor for a message trait's spec: reads its value sources, so a property filled from the payload or a supplier gets no advice. */
export function extensionAdvisor(spec: JsonObject): RowAdvisor {
  const sources = readHeaderSources(spec[HEADER_SOURCES_KEY] ?? {}, "").sources;
  return {
    note: EXTENSION_ADVICE_NOTE,
    check(name, schema) {
      if (!becomesExtension(name, sources)) return [];
      return extensionPropertyIssues(unprefixed(name), isObject(schema) ? schema : {}).map(({ field, message }): RowAdvice => {
        if (field === "name") {
          const suggestion = suggestExtensionName(name);
          return {
            field,
            message: "Use 2–20 lowercase letters and digits, starting with a letter.",
            ...(suggestion && suggestion !== name ? { fix: { label: `Use ${suggestion}`, name: suggestion } } : {}),
          };
        }
        if (field === "type") return { field, message: message.startsWith("format") ? `Git delivery: ${message}.` : "Use Text, Date-time or Link: CloudEvents extensions are strings." };
        return { field, message: "Add a description: Git delivery needs one." };
      });
    },
  };
}
