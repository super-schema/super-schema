"use client";

// src/features/events/builder/sections/RepresentationSelect.tsx
// The message's "Payload representation": Auto (recommended) / Avro / JSON Schema / Protobuf, and always, under it, one line saying
// what that means for this message right now (what Auto resolved to and why, or what the user chose). Auto is the absence of the
// property; the sentence comes from `representationNote`, which asks the same resolver the server uses (round-2 R4).
import type { PayloadFormat } from "@/lib/event-specs/types";
import type { RepresentationAvailability, RepresentationNote } from "./representation-note";

import { NativeSelect } from "@/components/ui/native-select";
import { requireTargetSpec } from "@/lib/schema-targets/spec-versions";
// Avro and Protobuf name the version they are generated in; JSON Schema's dialect depends on the channel, so the note under the select names it.
const CHOICES: Array<{ value: "" | PayloadFormat; label: string }> = [
  { value: "", label: "Auto (recommended)" },
  { value: "avro", label: requireTargetSpec("avro").label },
  { value: "json-schema", label: "JSON Schema" },
  { value: "protobuf", label: requireTargetSpec("protobuf").label },
];

const LABELS: Record<PayloadFormat, string> = { avro: requireTargetSpec("avro").label, "json-schema": requireTargetSpec("json-schema").label, protobuf: requireTargetSpec("protobuf").label };
const SCHEMA_NOUNS: Record<PayloadFormat, string> = { avro: `${requireTargetSpec("avro").label} schema`, "json-schema": "JSON Schema", protobuf: `${requireTargetSpec("protobuf").label} schema` };

/**
 * `availability` (when known) limits the choices to the representations the pinned payload version has a published generated schema
 * for: the others are shown disabled ("generate first"), and when the message resolves to one of them a warning links to the entity's
 * Schemas tab, where that schema is generated and published.
 *
 * `id` is the id and test id of the select; `${id}-explanation` is the sentence (linked with `aria-describedby`) and `${id}-error`
 * a problem the document reports for the property. `value` is "" for Auto. `onChange` gets "" for Auto, else the format.
 */
export function RepresentationSelect({ id, value, onChange, note, error, availability }: {
  id: string; value: "" | PayloadFormat; onChange: (next: "" | PayloadFormat) => void; note: RepresentationNote; error?: string;
  availability?: RepresentationAvailability | null;
}) {
  const noteId = `${id}-explanation`;
  const errorId = `${id}-error`;
  const missingId = `${id}-missing`;
  const missing = availability?.missing;
  const version = availability?.versionLabel ? ` v${availability.versionLabel}` : "";
  return (
    <div className="space-y-space-1">
      <label htmlFor={id} className="block text-caption text-muted-foreground">Payload representation</label>
      <NativeSelect
        id={id} data-testid={id} value={value} aria-invalid={error ? true : undefined}
        aria-describedby={[error ? errorId : null, missing ? missingId : null, noteId].filter(Boolean).join(" ")}
        onChange={(e) => onChange(e.target.value as "" | PayloadFormat)}
      >
        {CHOICES.map((c) => {
          // A representation without a published schema of the pinned version cannot be chosen (the current value stays shown).
          const unavailable = !!availability && c.value !== "" && !availability.generated.has(c.value);
          return <option key={c.value} value={c.value} disabled={unavailable && c.value !== value}>{c.label}{unavailable ? " (generate first)" : ""}</option>;
        })}
      </NativeSelect>
      <p
        id={noteId} data-testid={noteId} data-tone={note.tone}
        className="text-[11px] leading-relaxed text-muted-foreground"
      >
        {note.text}
      </p>
      {missing && availability && (
        <p id={missingId} data-testid={missingId} role="status" className="rounded-md border border-warning/40 bg-warning/10 px-space-2 py-1 text-[11px] leading-relaxed text-foreground">
          No {SCHEMA_NOUNS[missing]} is published for {availability.entityName}{version}. Generate and publish it first, so this message carries a known schema version
          {availability.schemasHref ? <>: <a href={availability.schemasHref} className="font-medium text-primary underline-offset-2 hover:underline">open {availability.entityName} schemas</a>.</> : " (the entity's Schemas tab)."}
          {availability.generated.size > 0 && <> Published: {[...availability.generated].map((f) => LABELS[f]).join(", ")}.</>}
        </p>
      )}
      {error && <p id={errorId} data-testid={errorId} className="text-body-small text-destructive">{error}</p>}
    </div>
  );
}
