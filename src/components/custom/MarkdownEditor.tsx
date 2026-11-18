"use client";

import { useState, type ComponentProps } from "react";
import { Eye, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/features/events/builder/template/markdown";
import { cn } from "@/lib/utils";

type MarkdownEditorProps = Omit<ComponentProps<typeof Textarea>, "value" | "defaultValue"> & {
  value: string;
  previewLabel?: string;
  toggleTestId?: string;
  previewTestId?: string;
};

/** One editor frame for Markdown inputs, with the preview action inside its top right corner. */
export function MarkdownEditor({
  value, className, rows = 4, previewLabel = "Markdown preview", toggleTestId, previewTestId, ...props
}: MarkdownEditorProps) {
  const [preview, setPreview] = useState(false);
  const actionLabel = preview ? "Edit Markdown" : previewLabel === "Description preview" ? "Preview description" : "Preview Markdown";
  return (
    <div className="relative min-w-0" data-markdown-editor="">
      <Textarea {...props} value={value} rows={rows} hidden={preview} className={cn("pr-12", preview && "hidden", className)} />
      <Button
        type="button" variant="ghost" size="icon-sm"
        className="absolute right-1.5 top-1.5 z-10 size-7 bg-background/90 text-muted-foreground"
        aria-label={actionLabel}
        title={actionLabel}
        aria-pressed={preview} data-testid={toggleTestId}
        onClick={() => setPreview(!preview)}
      >
        {preview ? <Pencil aria-hidden="true" className="size-3.5" /> : <Eye aria-hidden="true" className="size-3.5" />}
      </Button>
      {preview && (
        <div
          role="region" aria-label={previewLabel} data-testid={previewTestId}
          aria-describedby={props["aria-describedby"]}
          className="min-w-0 break-words rounded-md border border-border bg-muted/20 p-3 pt-10"
          style={{ minHeight: `${rows * 1.5 + 1}rem` }}
        >
          {value.trim() ? <Markdown source={value} /> : <p className="text-body-small text-muted-foreground">Nothing to preview yet.</p>}
        </div>
      )}
    </div>
  );
}
