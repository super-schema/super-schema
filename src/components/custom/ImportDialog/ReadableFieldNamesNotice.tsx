"use client";

// Offered on an import review when the schema names fields the way people write them ("Payment Status Code"): convert those names
// into field names in a chosen style and keep the original as each field's display name (src/lib/importers/readable-field-names.ts).
// Nothing changes until the reviewer clicks Convert; names the source wrote as identifiers are never touched.

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { DEFAULT_FIELD_NAME_STYLE, FIELD_NAME_STYLE_LABELS, FIELD_NAME_STYLES, type FieldNameStyle } from "@/lib/field-name-style";
import { pluralize } from "@/lib/pluralize";

/** The styles that convert (keeping the names as written is what not clicking Convert does). */
const CONVERTING_STYLES = FIELD_NAME_STYLES.filter((s) => s !== "keep");

export function ReadableFieldNamesNotice({ count, onConvert }: { count: number; onConvert: (style: FieldNameStyle) => void }) {
  const [style, setStyle] = useState<FieldNameStyle>(DEFAULT_FIELD_NAME_STYLE);
  const id = useId();
  if (count === 0) return null;
  return (
    <div
      role="status"
      data-testid="readable-field-names-notice"
      className="flex flex-wrap items-center gap-space-2 rounded-lg border border-border bg-muted/40 p-space-3 text-body-small"
    >
      <p className="min-w-0 flex-1">
        {pluralize(count, "field name")} {count === 1 ? "is" : "are"} written for people (with spaces), not as{" "}
        {count === 1 ? "an identifier" : "identifiers"}. Convert {count === 1 ? "it" : "them"} and keep the original as the display name?
      </p>
      <label htmlFor={`${id}-style`} className="sr-only">
        Field name style
      </label>
      <NativeSelect
        id={`${id}-style`}
        value={style}
        onChange={(e) => setStyle(e.target.value as FieldNameStyle)}
        className="w-auto"
        data-testid="readable-field-names-style"
      >
        {CONVERTING_STYLES.map((s) => (
          <option key={s} value={s}>
            {FIELD_NAME_STYLE_LABELS[s]}
          </option>
        ))}
      </NativeSelect>
      <Button type="button" size="sm" variant="outline" onClick={() => onConvert(style)} data-testid="readable-field-names-convert">
        Convert
      </Button>
    </div>
  );
}
