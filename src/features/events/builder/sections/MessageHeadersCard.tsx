"use client";

// src/features/events/builder/sections/MessageHeadersCard.tsx
// The message's EFFECTIVE headers: what its traits and its own headers entity define, merged, one row per header with its type, whether
// it is required, where its value comes from and which trait that comes from. Each row has a control that overrides the source for THIS
// message (`DocMessage.headerSources`). "Set by caller" removes the override: a trait's source can only be replaced by another source.
import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import type { JsonObject } from "@/lib/event-specs/types";
import { isLibraryTrait, type DocMessage, type EventDocument } from "@/lib/events/document/types";
import { describeHeaderSource, HEADER_SOURCES_KEY, readHeaderSources, type HeaderSource } from "@/lib/events/header-sources";
import { HeaderSourceSelect } from "@/features/events/shared/HeaderSourceSelect";
import type { LibraryTraitOption } from "../EventBuilder";
import { effectiveHeaders, type HeaderContributor } from "@/lib/event-specs/effective-headers";
import { payloadPointers, pruneSources, withHeaderSource } from "../header-source-rows";
import { optionOf, traitLabel } from "../traits";

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** The header schemas the message's traits contribute, in `traitKeys` order, then its own pinned headers (when loaded). */
export function messageContributors(
  doc: EventDocument, message: DocMessage, library: LibraryTraitOption[], ownHeaders: JsonObject | null,
): HeaderContributor[] {
  const out: HeaderContributor[] = [];
  for (const key of message.traitKeys) {
    const trait = doc.traits.find((t) => t.key === key);
    if (!trait || trait.kind !== "MESSAGE") continue;
    const spec = isLibraryTrait(trait) ? optionOf(trait, library)?.spec : trait.spec;
    if (!spec) continue;
    const schema = isObject(spec.headers) ? spec.headers : null;
    const sources = readHeaderSources(spec[HEADER_SOURCES_KEY] ?? {}, "").sources;
    if (schema || Object.keys(sources).length > 0) out.push({ name: traitLabel(trait, library), schema: schema ?? {}, sources });
  }
  if (ownHeaders) out.push({ name: "message", schema: ownHeaders });
  return out;
}

export function MessageHeadersCard({ doc, message, library, payloadSchema, headersSchema, protocol, onChange }: {
  doc: EventDocument;
  message: DocMessage;
  library: LibraryTraitOption[];
  /** JSON Schema of the pinned payload, once loaded. */
  payloadSchema: JsonObject | null;
  /** JSON Schema of the message's own headers entity, once loaded. */
  headersSchema: JsonObject | null;
  /** Protocol of the channel the message is sent on (decides the CloudEvents prefix); "" when it is on none. */
  protocol: string;
  onChange: (sources: Record<string, HeaderSource> | undefined) => void;
}) {
  // One precedence for the card and the assembler: the card reads the rows `effectiveHeaders` returns.
  const rows = useMemo(
    () => effectiveHeaders({ contributors: messageContributors(doc, message, library, headersSchema), overrides: message.headerSources, protocol, pointer: "" }).rows,
    [doc, message, library, headersSchema, protocol],
  );
  const fields = useMemo(() => payloadPointers(payloadSchema), [payloadSchema]);
  if (rows.length === 0) return null;
  const overrides = message.headerSources ?? {};
  // A pinned headers entity whose schema has not loaded yet hides some header names: nothing is pruned until it has.
  const canPrune = !message.headers || headersSchema !== null;
  const set = (header: string, source: HeaderSource | undefined) => {
    // "Set by caller": over a trait's source it is an override of its own (`caller`); otherwise it just removes the override.
    const stored = source === undefined && rows.find((r) => r.header === header)?.inherited ? ({ kind: "caller" } as const) : source;
    let next = withHeaderSource(overrides, header, stored);
    // A header the message no longer has leaves no orphan override behind.
    if (canPrune) next = pruneSources(next, rows.map((r) => r.header));
    onChange(Object.keys(next).length === 0 ? undefined : next);
  };
  return (
    <section aria-label="Effective headers" data-testid="message-effective-headers" className="space-y-space-2">
      <p className="text-caption text-muted-foreground">
        The headers this message carries, from its message traits and headers entity. Choose where a value comes from for this message; the caller can always override it.
      </p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {rows.map((r) => (
          <li key={r.header} data-testid={`message-header-row-${r.header}`} className="space-y-space-1 px-space-3 py-space-2">
            <div className="flex flex-wrap items-center gap-space-2">
              <code className="break-all font-mono text-caption font-medium text-foreground">{r.emitted}</code>
              <span className="text-caption text-muted-foreground">{r.type}</span>
              {r.required && <Badge variant="outline">required</Badge>}
              <span className="text-caption text-muted-foreground">from {r.definedBy}</span>
              <span data-testid={`message-header-source-${r.header}`} className="ml-auto text-caption text-muted-foreground">
                {r.source
                  ? `${describeHeaderSource(r.source)} (${r.sourceOrigin === "message" ? "this message" : r.sourceOrigin})`
                  : r.sourceOrigin === "message" ? "set by caller (this message)" : "set by caller"}
              </span>
            </div>
            <HeaderSourceSelect header={r.header} value={r.source} payloadFields={fields} onChange={(s) => set(r.header, s)} />
          </li>
        ))}
      </ul>
    </section>
  );
}
