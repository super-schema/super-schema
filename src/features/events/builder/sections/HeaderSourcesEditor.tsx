"use client";

// src/features/events/builder/sections/HeaderSourcesEditor.tsx
// "Value sources" of a message trait: one row per header the trait defines, each with where its value comes from. Writes the trait's
// `spec["x-header-sources"]` (header name → source; "set by caller" is never stored). Built-in sets show theirs read-only. A pointer
// is typed here: a trait is not tied to one payload, so there is no field list to choose from.
import type { JsonObject } from "@/lib/event-specs/types";
import { HEADER_SOURCES_KEY, readHeaderSources, type HeaderSource } from "@/lib/events/header-sources";
import { HeaderSourceSelect } from "@/features/events/shared/HeaderSourceSelect";
import { withHeaderSource } from "../header-source-rows";

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** The header names a trait's `headers` schema defines. */
export const traitHeaderNames = (headers: unknown): string[] => (isObject(headers) && isObject(headers.properties) ? Object.keys(headers.properties) : []);

export function HeaderSourcesEditor({ idPrefix, spec, onChange, disabled }: {
  idPrefix: string;
  spec: JsonObject;
  /** The spec with `x-header-sources` updated (absent when no source is left). */
  onChange?: (next: JsonObject) => void;
  disabled?: boolean;
}) {
  const names = traitHeaderNames(spec.headers);
  if (names.length === 0) return null;
  const sources = readHeaderSources(spec[HEADER_SOURCES_KEY] ?? {}, "").sources;
  const set = (header: string, source: HeaderSource | undefined) => {
    const next = withHeaderSource(sources, header, source);
    const out = { ...spec };
    if (Object.keys(next).length === 0) delete out[HEADER_SOURCES_KEY]; else out[HEADER_SOURCES_KEY] = next as unknown as JsonObject;
    onChange?.(out);
  };
  return (
    <section aria-label="Value sources" data-testid={`${idPrefix}-sources`} className="space-y-space-2">
      <h3 className="text-body-small font-medium text-foreground">Value sources</h3>
      <ul className="space-y-space-2">
        {names.map((name) => (
          <li key={name} className="flex flex-wrap items-start gap-space-3">
            <code className="w-40 shrink-0 break-all pt-1.5 font-mono text-caption text-foreground">{name}</code>
            <HeaderSourceSelect header={name} value={Object.prototype.hasOwnProperty.call(sources, name) ? sources[name] : undefined} payloadFields={[]} disabled={disabled || !onChange} onChange={(s) => set(name, s)} />
          </li>
        ))}
      </ul>
    </section>
  );
}
