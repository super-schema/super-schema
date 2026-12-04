"use client";

// src/features/events/builder/sections/MetadataSection.tsx
// Metadata: the AsyncAPI info object as a template form (every property the spec defines except the enterprise-wide license, the
// title required, the rest under "More properties") plus the document's default content type. Nothing here asks the user for a key or a version: the version is
// set when the event is published.
import type { EventSpecInfo } from "@/lib/event-specs/types";
import { TEMPLATES, type ObjectTemplate } from "@/lib/events/templates";
import { setOptionalString } from "../controls";
import type { SectionProps } from "../EventBuilder";
import { uniqueProblems } from "../problems";
import { TemplateForm } from "../template";

/** The license is set enterprise-wide, not per API: the form hides it (a license already in the document is kept as it is). */
const HIDDEN_INFO_KEYS = ["license"];

/** Suggestions only: any media type is accepted. */
const COMMON_CONTENT_TYPES = ["application/json", "application/avro", "application/vnd.apache.avro+json", "application/x-protobuf", "text/plain"];

/** `defaultContentType` lives on the document, not on `info`, so it is a tiny template of its own. */
const DEFAULTS_TEMPLATE: ObjectTemplate = {
  id: "info",
  label: "Defaults",
  fields: [{
    key: "defaultContentType", label: "Default content type", kind: "text", group: "basics",
    help: "Used by every message that does not set its own content type.",
    placeholder: "application/json", suggestions: COMMON_CONTENT_TYPES,
  }],
};

/** The form gives back the info object with empty fields removed; the title always stays (as "" while it is empty) so the draft keeps its shape. */
function toInfo(next: Record<string, unknown>): EventSpecInfo {
  const { title, ...rest } = next;
  return { title: typeof title === "string" ? title : "", ...rest } as EventSpecInfo;
}

/** Every info property but the title: the first form shows only the title (unknown keys are listed by the second), the second everything else (the Identifier row sits between). */
const INFO_KEYS_BUT_TITLE = TEMPLATES.info.fields.map((f) => f.key).filter((k) => k !== "title");

export function MetadataSection({ draft, options }: SectionProps) {
  const { doc, update } = draft;
  // The client parse and a failed save usually report the same problems: show each once.
  const problems = uniqueProblems(draft.problems.concat(draft.serverProblems));

  return (
    <section aria-labelledby="metadata-heading" data-testid="section-metadata" className="space-y-space-6">
      <header className="space-y-space-1">
        <h2 id="metadata-heading" className="text-heading-3 text-foreground">Metadata</h2>
        <p className="text-body-small text-muted-foreground">Describes the whole event. The title is what people read; the identifier is generated from it and names the event everywhere else. Its version is set when you publish.</p>
      </header>

      <div className="max-w-2xl space-y-space-6">
        <div className="space-y-space-4">
          {/* Title is what people read; the Identifier under it is the event's name everywhere else (generated from the title). */}
          <TemplateForm
            template={TEMPLATES.info} value={{ ...doc.info }} idPrefix="metadata" errors={problems} errorPrefix="/info" hideKeys={[...INFO_KEYS_BUT_TITLE, ...Object.keys(doc.info).filter((k) => k !== "title")]} keyValueRows
            onChange={(next) => update((d) => ({ ...d, info: toInfo(next) }))}
          />
          {options.identifierRow}
          <TemplateForm
            template={TEMPLATES.info} value={{ ...doc.info }} idPrefix="metadata" errors={problems} errorPrefix="/info" hideKeys={["title", ...HIDDEN_INFO_KEYS]} keyValueRows
            onChange={(next) => update((d) => ({ ...d, info: toInfo(next) }))}
          />
        </div>
        <div className="space-y-space-3 border-t border-border pt-space-4">
          <h3 className="text-body font-medium text-foreground">Defaults</h3>
          <TemplateForm
            template={DEFAULTS_TEMPLATE} value={doc.defaultContentType === undefined ? {} : { defaultContentType: doc.defaultContentType }}
            idPrefix="metadata" errors={problems} keyValueRows
            onChange={(next) => update((d) => setOptionalString(d, "defaultContentType", typeof next.defaultContentType === "string" ? next.defaultContentType : ""))}
          />
        </div>
      </div>
    </section>
  );
}
