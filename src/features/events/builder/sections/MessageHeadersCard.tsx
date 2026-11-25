"use client";

// src/features/events/builder/sections/MessageHeadersCard.tsx
// The message's EFFECTIVE headers: what its traits and its own headers entity define, merged, one row per header with its type, whether
// it is required, where its value comes from and which trait that comes from. Each row has a control that overrides the source for THIS
// message (`DocMessage.headerSources`). "Set by caller" removes the override: a trait's source can only be replaced by another source.
import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import type { JsonObject } from "@/lib/event-specs/types";
import type { DocMessage, EventDocument } from "@/lib/events/document/types";
import { describeHeaderSource, type HeaderSource } from "@/lib/events/header-sources";
import { HeaderSourceSelect } from "@/features/events/shared/HeaderSourceSelect";
import type { LibraryTraitOption } from "../EventBuilder";
import { effectiveHeaders } from "@/lib/event-specs/effective-headers";
import { messageContributors, orphanOverrides, payloadPointers, pruneSources, traitsPinHeaders, traitsResolve, withHeaderSource } from "../header-source-rows";
import { Button } from "@/components/ui/button";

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
  // A pinned headers entity whose schema has not loaded (the message's own, or a trait's) hides some header names: nothing is pruned
  // and no override is called an orphan until the names are known.
  const canPrune = traitsResolve(doc, message, library) && (!message.headers || headersSchema !== null);
  const missing = orphanOverrides(message.headerSources, rows.map((r) => r.header));
  const unknownNames = traitsPinHeaders(doc, message, library);
  const orphans = unknownNames ? [] : missing;
  if (rows.length === 0 && missing.length === 0) return null;
  const overrides = message.headerSources ?? {};
  const set = (header: string, source: HeaderSource | undefined) => {
    // "Set by caller": over a trait's source it is an override of its own (`caller`); otherwise it just removes the override.
    const stored = source === undefined && rows.find((r) => r.header === header)?.inherited ? ({ kind: "caller" } as const) : source;
    let next = withHeaderSource(overrides, header, stored);
    // A header the message no longer has leaves no orphan override behind.
    if (canPrune) next = pruneSources(next, rows.map((r) => r.header));
    onChange(Object.keys(next).length === 0 ? undefined : next);
  };
  const remove = (name: string) => {
    const next = withHeaderSource(overrides, name, undefined);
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
      {unknownNames && missing.length > 0 && (
        <p data-testid="message-headers-unresolved" className="text-caption text-muted-foreground">
          Some headers come from a pinned headers entity that is not loaded here, so {missing.join(", ")} cannot be checked. Overrides are kept.
        </p>
      )}
      {orphans.length > 0 && (
        <ul aria-label="Overrides without a header" className="space-y-space-1">
          {orphans.map((name) => (
            <li key={name} data-testid={`message-header-orphan-${name}`} className="flex flex-wrap items-center gap-space-2 rounded-md border border-warning/50 px-space-3 py-space-1 text-body-small">
              <code className="break-all font-mono text-caption text-foreground">{name}</code>
              <span className="text-warning">no such header on this message</span>
              <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => remove(name)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
