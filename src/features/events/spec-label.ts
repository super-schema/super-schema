// src/features/events/spec-label.ts
// The label of an event's spec type ("asyncapi@3.0", the family the event was created in) as the version its documents are generated in:
// every AsyncAPI 3 document is written as the AsyncAPI version of the specification registry (`spec-versions.ts`, "AsyncAPI 3.1.0").
import { requireTargetSpec } from "@/lib/schema-targets/spec-versions";

/** "asyncapi@3.0" → "AsyncAPI 3.1.0"; another AsyncAPI family → "AsyncAPI <family>"; a spec type this build has no label for is shown as stored. */
export function eventSpecLabel(specType: string): string {
  const match = /^asyncapi@(.+)$/.exec(specType);
  if (!match) return specType;
  const generated = requireTargetSpec("asyncapi");
  return match[1].split(".")[0] === generated.version.split(".")[0] ? generated.label : `AsyncAPI ${match[1]}`;
}
