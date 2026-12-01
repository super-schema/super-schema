"use client";

// src/features/events/event-page/EventCodePanel.tsx
// The live Code view in the shell's right Detail Panel: the AsyncAPI document of the draft being built, as YAML or JSON.
// The code follows every edit at once (placeholder payload schemas, built in the browser) and is swapped for the server's full
// render (real schemas) when that arrives for the same document. Diagnostics sit above the code. The code itself is shown in a
// read-only JsonEditor (CodeMirror: line numbers, highlighting, selection, find-by-keyboard; a plain textarea until it has loaded).
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { JsonEditor } from "@/features/events/builder/template/controls/JsonEditor";
import { DiagnosticsList } from "@/features/events/event-specs/DiagnosticsList";
import { useEventCodeSource, type EventCodeSource } from "./event-code-source";
import { useEventCode, type CodeStatus } from "./use-event-code";
import { AsyncApiVisual } from "./AsyncApiVisual";

type Format = "visual" | "yaml" | "json";
const FORMAT_LABEL: Record<Format, string> = { visual: "Visual", yaml: "YAML", json: "JSON" };
const FORMAT_KEY = "event-code-format";
/** The view last chosen in this browser; Visual the first time. */
function storedFormat(): Format {
  try { const v = localStorage.getItem(FORMAT_KEY); return v === "yaml" || v === "json" || v === "visual" ? v : "visual"; } catch { return "visual"; }
}

const CHIP: Record<CodeStatus, { label: string; title: string; variant: "secondary" | "success" | "outline" }> = {
  draft: { label: "Draft preview", title: "Payload schemas are placeholders (Entity@version).", variant: "secondary" },
  rendering: { label: "Draft preview", title: "Payload schemas are placeholders (Entity@version) while the full schemas render…", variant: "secondary" },
  full: { label: "Full schemas", title: "The real payload schemas of your entities, rendered on the server.", variant: "success" },
  error: { label: "Draft preview", title: "The full schemas could not be loaded, so the payload schemas are placeholders.", variant: "outline" },
};

/**
 * Props are the page's unsaved draft (see `event-code-source.tsx`). Everything this does (the instant build, the debounced server
 * call) lives here, so it runs only while the shell actually renders the panel: a collapsed right panel does not mount its content.
 */
export function EventCodePanel({ eventId, productId, productSlug, doc, problems, entityLabels, versionLabels, libraryTraits, internalKeys }: EventCodeSource) {
  const code = useEventCode({ eventId, productId, productSlug, doc, blocked: problems.length > 0, entityLabels, versionLabels, libraryTraits, internalKeys });
  const [format, setFormatState] = useState<Format>(storedFormat);
  const setFormat = (f: Format) => { setFormatState(f); try { localStorage.setItem(FORMAT_KEY, f); } catch { /* per-browser convenience only */ } };
  // Visual has no text of its own: Copy copies the YAML.
  const copyFormat: Exclude<Format, "visual"> = format === "json" ? "json" : "yaml";
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copiedTimer.current !== null) clearTimeout(copiedTimer.current); }, []);

  const text = copyFormat === "yaml" ? code.yaml : code.json;
  const hasCode = code.document !== null && text !== "";

  async function copy() {
    if (!hasCode) return;
    try {
      if (!navigator.clipboard) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
    } catch {
      toast.error("Could not copy the code");
      return;
    }
    toast.success(`${FORMAT_LABEL[copyFormat]} copied`);
    setCopied(true);
    if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), 2000);
  }

  // Diagnostics: collapsed unless something is an error; a click overrides that for as long as the panel stays mounted.
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const diagnosticCount = code.diagnostics.length;
  const hasError = code.diagnostics.some((d) => d.severity === "error");
  const open = diagnosticCount > 0 && (userOpen ?? hasError);
  const chip = CHIP[code.status];

  return (
    <div data-testid="event-code-panel" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-space-2 border-b border-border/50 px-space-3 py-space-2">
        <div className="flex items-center gap-space-2">
          <h2 className="text-body-small font-medium text-foreground">AsyncAPI</h2>
          {hasCode && (
            <Badge variant={chip.variant} data-testid="code-status" data-state={code.status} title={chip.title}>
              {code.status === "rendering" && <Loader2 className="animate-spin" aria-hidden="true" />}
              {chip.label}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-space-2">
          {/* An L4 view switch (tab hierarchy scheme): grey track, raised pill. */}
          <div role="group" aria-label="Code format" data-testid="code-format" className="flex items-center gap-0.5 rounded-lg bg-muted p-[3px]">
            {(["visual", "yaml", "json"] as const).map((f) => (
              <button
                key={f} type="button" aria-pressed={format === f} data-testid={`code-format-${f}`} onClick={() => setFormat(f)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  format === f ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {FORMAT_LABEL[f]}
              </button>
            ))}
          </div>
          <Button type="button" size="xs" variant="outline" disabled={!hasCode} onClick={() => { void copy(); }} data-testid="code-copy" className="gap-1">
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied ? "Copied" : format === "visual" ? "Copy YAML" : "Copy"}
          </Button>
        </div>
      </div>

      <section data-testid="code-diagnostics" aria-label="Diagnostics" className="shrink-0 border-b border-border/50">
        {diagnosticCount === 0 ? (
          <p className="px-space-3 py-space-2 text-caption text-muted-foreground">No problems</p>
        ) : (
          <>
            <button
              type="button" data-testid="code-diagnostics-toggle" aria-expanded={open} aria-controls="event-code-diagnostics"
              onClick={() => setUserOpen(!open)}
              className="flex w-full items-center gap-space-2 px-space-3 py-space-2 text-left text-body-small text-foreground outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
              Diagnostics
              <Badge variant={hasError ? "destructive" : "secondary"} data-testid="code-diagnostics-count">{diagnosticCount}</Badge>
            </button>
            {open && (
              <div id="event-code-diagnostics" className="max-h-56 space-y-space-2 overflow-auto px-space-3 pb-space-3">
                <p className="text-caption text-muted-foreground">A pointer refers either to your draft or to the generated AsyncAPI document.</p>
                <DiagnosticsList diagnostics={code.diagnostics} unpublishedMessages={[]} />
              </div>
            )}
          </>
        )}
      </section>

      {hasCode && format === "visual" && code.document ? (
        <div role="region" aria-label="AsyncAPI overview" className="min-h-0 flex-1 overflow-auto">
          <AsyncApiVisual document={code.document} />
        </div>
      ) : hasCode ? (
        <div role="region" aria-label="AsyncAPI code" className="relative min-h-0 flex-1">
          {/* absolutely placed so the editor has a definite height to fill; it scrolls inside itself */}
          <div className="absolute inset-0 p-space-2">
            <JsonEditor
              id="event-code-text" value={text} language={copyFormat} readOnly height="100%"
              ariaLabel={`AsyncAPI document as ${FORMAT_LABEL[copyFormat]}`}
            />
          </div>
        </div>
      ) : (
        <div data-testid="code-empty" className="flex flex-1 items-start p-space-4">
          <p className="text-body-small text-muted-foreground">Fix the problems in Design to see the code. The diagnostics above say what is missing.</p>
        </div>
      )}

      {code.status === "error" && (
        <p role="status" data-testid="code-error-note" className="shrink-0 border-t border-border/50 px-space-3 py-space-2 text-caption text-muted-foreground">
          Full schemas are unavailable ({code.error}). Showing the draft preview.{" "}
          <Button type="button" variant="link" size="xs" data-testid="code-retry" onClick={code.retry} className="h-auto p-0 align-baseline text-inherit underline">
            Retry
          </Button>
        </p>
      )}
    </div>
  );
}

/** What the page pushes into the shell: the panel wired to the page's draft store. */
export function ConnectedEventCodePanel() {
  return <EventCodePanel {...useEventCodeSource()} />;
}
