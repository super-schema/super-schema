// src/lib/events/document/trait-spec-problems.ts
// The problems the event document parser reports for a trait's spec (`createObjectReaders().traitSpec`), for a library trait's page,
// which has no document around it. Pointers are relative to the spec ("/correlationId/location"). Pure — client-safe.
import type { JsonObject, TraitKind } from "@/lib/event-specs/types";
import { createObjectReaders } from "./parse-objects";
import type { DocumentProblem } from "./types";

export function traitSpecProblems(kind: TraitKind, spec: JsonObject): DocumentProblem[] {
  const problems: DocumentProblem[] = [];
  const readers = createObjectReaders((pointer, message) => problems.push({ pointer, message }));
  readers.traitSpec(kind)(spec, "");
  return problems;
}
