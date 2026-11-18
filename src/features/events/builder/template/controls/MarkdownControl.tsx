"use client";

// src/features/events/builder/template/controls/MarkdownControl.tsx
// All Markdown inputs share the same inline preview action.
import { MarkdownEditor } from "@/components/custom/MarkdownEditor";
import type { ControlProps } from "./types";

export function MarkdownControl({ id, value, onChange, disabled, required, invalid, describedBy, placeholder }: ControlProps) {
  const text = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return (
      <MarkdownEditor
        id={id} data-testid={id} value={text} disabled={disabled} placeholder={placeholder}
        aria-required={required || undefined} aria-invalid={invalid ? true : undefined} aria-describedby={describedBy}
        toggleTestId={`${id}-preview-toggle`} previewTestId={`${id}-preview`}
        onChange={(e) => onChange(e.target.value)}
      />
  );
}
