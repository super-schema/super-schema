"use client";

// src/features/events/event-page/VersionsTab.tsx
// The Versions tab: the event's published versions, newest first, and the stored AsyncAPI code of the one the user views (read-only,
// YAML or JSON, same look as the code panel). The page owns which version is shown (it writes ?version=); a version that cannot be
// loaded shows its error under the list and leaves the list as it is.
import { useEffect, useRef, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ReleaseSnapshotPanel } from "@/components/custom/ReleaseSnapshotPanel/ReleaseSnapshotPanel";
import { JsonEditor } from "@/features/events/builder/template/controls/JsonEditor";
import { EventVersionList } from "@/features/events/shared/EventVersionList";
import { CompatibilitySetting } from "@/components/custom/CompatibilitySetting";
import { promoteEventAction, updateEventCompatibilityAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";
import type { CompatibilityMode } from "@/lib/compatibility/types";
import { useEventVersionCode, useEventVersions } from "./use-event-versions";

type Format = "yaml" | "json";
const FORMAT_LABEL: Record<Format, string> = { yaml: "YAML", json: "JSON" };

export interface VersionsTabProps {
  eventId: string;
  productId: string;
  /** The event's latest published label: a change (a publish from the page header) reloads the list. */
  latestLabel: string | null;
  /** The version being viewed (`?version=`); null = none. */
  version: string | null;
  onVersionChange: (label: string) => void;
  onDeploy?: (label: string) => void;
  /** The event's own compatibility mode and what applies now; the control is shown only when the page passes it. */
  compatibility?: { own: CompatibilityMode | null; effective: string };
  /** A release made from this tab: the page reloads what it shows of the event (its latest version). */
  onReleased?: () => void;
  /** The default workflow's path goes past its first environment: the first promotion (`from` → `to`) releases the snapshot, so this tab offers no Release. */
  releaseOnPromotion?: { from: string; to: string };
}

export function VersionsTab({ eventId, productId, latestLabel, version, onVersionChange, onDeploy, compatibility, onReleased, releaseOnPromotion }: VersionsTabProps) {
  const { versions, error, reload } = useEventVersions({ eventId, productId, latestLabel });
  return (
    <div data-testid="event-versions" className="space-y-space-6">
      {compatibility && (
        // Checked when a version is published, so it sits above the versions it governs.
        <CompatibilitySetting
          id="event-compatibility"
          value={compatibility.own}
          inheritLabel="Inherit from the product, domain or tenant"
          effective={compatibility.effective}
          onSave={async (mode) => {
            const result = await updateEventCompatibilityAction(eventId, productId, mode);
            return result.success ? null : result.error;
          }}
        />
      )}
      <section className="space-y-space-3">
        <h2 className="text-heading-2 text-foreground">Published versions</h2>
        {versions !== null && error === null && versions[0]?.stage === "SNAPSHOT" && releaseOnPromotion && (
          <p data-testid="event-release-on-promotion" className="text-body-small text-muted-foreground">
            {`Promoting from ${releaseOnPromotion.from} to ${releaseOnPromotion.to} releases v${versions[0].label}: promote it from the Deployments tab.`}
          </p>
        )}
        {versions !== null && error === null && versions[0]?.stage === "SNAPSHOT" && !releaseOnPromotion && (
          <ReleaseSnapshotPanel
            label={versions[0].label}
            changeKind={versions[0].changeKind}
            onRelease={async () => {
              const result = await promoteEventAction(eventId, productId);
              if (result.success) return { success: true };
              const details = result.details as { requestId?: string | null } | undefined;
              return { success: false, error: result.error, code: result.code, requestId: details?.requestId ?? null };
            }}
            onReleased={() => {
              toast.success("Released");
              reload();
              onReleased?.();
            }}
          />
        )}
        {error ? (
          <p role="alert" data-testid="event-versions-error" className="text-body-small text-destructive">
            Could not load published versions: {error} <RetryButton testId="event-versions-retry" onClick={reload} />
          </p>
        ) : versions === null ? (
          <p data-testid="event-versions-loading" className="flex items-center gap-2 text-body-small text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Loading published versions…
          </p>
        ) : (
          <EventVersionList versions={versions} emptyText="Not published yet." onView={onVersionChange} selectedLabel={version} />
        )}
      </section>
      {version !== null && <>
        {onDeploy && versions?.some((v) => v.label === version && v.stage === "RELEASED") && <div className="flex justify-end"><Button variant="outline" onClick={() => onDeploy(version)}>Deploy this version…</Button></div>}
        <VersionCode eventId={eventId} productId={productId} label={version} />
      </>}
    </div>
  );
}

/** The "Retry" link at the end of a load error: asks the same question again (the error clears while it runs). */
function RetryButton({ testId, onClick }: { testId: string; onClick: () => void }) {
  return (
    <Button
      type="button" variant="link" size="xs" data-testid={testId} onClick={onClick}
      className="h-auto p-0 align-baseline text-inherit underline"
    >
      Retry
    </Button>
  );
}

/** One stored version's code. The YAML / JSON choice stays when the user views another version, so two versions compare in one format. */
function VersionCode({ eventId, productId, label }: { eventId: string; productId: string; label: string }) {
  const code = useEventVersionCode({ eventId, productId, label });
  const [format, setFormat] = useState<Format>("yaml");
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copiedTimer.current !== null) clearTimeout(copiedTimer.current); }, []);

  const text = code.status === "ready" ? code[format] : "";

  async function copy() {
    if (code.status !== "ready") return;
    try {
      if (!navigator.clipboard) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
    } catch {
      toast.error("Could not copy the code");
      return;
    }
    toast.success(`${FORMAT_LABEL[format]} copied`);
    setCopied(true);
    if (copiedTimer.current !== null) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section data-testid="event-version-code" aria-label={`AsyncAPI of version ${label}`} className="space-y-space-2">
      <div className="flex flex-wrap items-center justify-between gap-space-2">
        <h3 className="text-heading-3 text-foreground">AsyncAPI · v{label}</h3>
        <div className="flex items-center gap-space-2">
          <div role="group" aria-label="Code format" className="flex items-center gap-0.5 rounded-lg border border-border p-0.5">
            {(["yaml", "json"] as const).map((f) => (
              <Button
                key={f} type="button" size="xs" variant={format === f ? "secondary" : "ghost"} aria-pressed={format === f}
                data-testid={`version-code-format-${f}`} onClick={() => setFormat(f)}
              >
                {FORMAT_LABEL[f]}
              </Button>
            ))}
          </div>
          <Button type="button" size="xs" variant="outline" disabled={code.status !== "ready"} onClick={() => { void copy(); }} data-testid="version-code-copy" className="gap-1">
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
      {code.status === "error" && (
        <p role="alert" data-testid="event-version-code-error" className="text-body-small text-destructive">
          Could not load v{label}: {code.message} <RetryButton testId="event-version-code-retry" onClick={code.retry} />
        </p>
      )}
      {code.status === "loading" && (
        <p data-testid="event-version-code-loading" className="flex items-center gap-2 text-body-small text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Loading v{label}…
        </p>
      )}
      {code.status === "ready" && (
        <div className="h-[28rem] overflow-hidden rounded-lg border border-border p-space-2">
          <JsonEditor
            id="event-version-code-text" value={text} language={format} readOnly height="100%"
            ariaLabel={`AsyncAPI document of version ${label} as ${FORMAT_LABEL[format]}`}
          />
        </div>
      )}
    </section>
  );
}
