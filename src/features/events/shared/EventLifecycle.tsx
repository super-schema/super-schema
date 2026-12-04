"use client";

// The event's lifecycle (gap report G11) in the workspace: a banner on a deprecated or retired event, and the control that deprecates,
// edits, retires or reactivates it. The rules are in src/lib/events/lifecycle.ts; the server action re-checks every change.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Archive } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { EventDeprecation, EventLifecycleStatus } from "@/lib/events/lifecycle";
import { listExternalEventCandidatesAction, setEventLifecycleAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";
import { NativeSelect } from "@/components/ui/native-select";
import type { ExternalEventCandidate } from "@/lib/events/external-refs";
import { actionErrorText, GENERIC_ACTION_ERROR } from "@/types/action-result";
import { IconAction } from "@/components/custom/IconAction";

/** The banner of a deprecated or retired event; nothing for an active one. */
export function EventLifecycleBanner({ status, deprecation, replacement }: {
  status: EventLifecycleStatus;
  deprecation: EventDeprecation | null;
  /** The replacement event, resolved by the page when the reader may see it. */
  replacement?: { name: string; href: string } | null;
}) {
  if (status === "ACTIVE") return null;
  const retired = status === "RETIRED";
  return (
    <div
      role="status"
      data-testid="event-lifecycle-banner"
      data-status={status}
      className={cn(
        "flex items-start gap-space-2 rounded-lg border p-space-3",
        retired ? "border-destructive/30 bg-destructive/5" : "border-warning/30 bg-warning/5"
      )}
    >
      <AlertTriangle className={cn("mt-0.5 size-4 shrink-0", retired ? "text-destructive" : "text-warning")} aria-hidden="true" />
      <div className="min-w-0 space-y-space-1 text-body-small">
        <p className="font-medium text-foreground">
          {retired ? "This event is retired. Deployments are refused." : "This event is deprecated. It still deploys, with a warning."}
        </p>
        {deprecation && (
          <p className="text-caption text-muted-foreground">
            Deprecated {deprecation.since}. Sunset {deprecation.sunset}.{deprecation.reason ? ` ${deprecation.reason}` : ""}
            {replacement ? (
              <> Use <Link href={replacement.href} className="underline" data-testid="event-lifecycle-replacement">{replacement.name}</Link> instead.</>
            ) : deprecation.replacementEventId ? " A replacement event is named." : ""}
          </p>
        )}
      </div>
    </div>
  );
}

interface EventLifecycleControlProps {
  eventId: string;
  productId: string;
  status: EventLifecycleStatus;
  deprecation: EventDeprecation | null;
  /** The current replacement's name, when the page resolved it (the picker starts from it). */
  replacementName?: string | null;
}

/**
 * The lifecycle dialog and the action that opens it: "Deprecate" for an active event; for a deprecated one ("Lifecycle"), the dialog edits
 * its sunset date and reason, retires it, or reactivates it. A retired event has none (`available` false): its state is final. The page
 * puts `openDialog` wherever it likes (the header's "More actions" menu) and renders `dialog` outside that menu, so it outlives the menu.
 */
export function useEventLifecycleDialog({ eventId, productId, status, deprecation, replacementName }: EventLifecycleControlProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sunset, setSunset] = useState(deprecation?.sunset ?? "");
  const [reason, setReason] = useState(deprecation?.reason ?? "");
  const [replacementId, setReplacementId] = useState(deprecation?.replacementEventId ?? "");
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<ExternalEventCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The replacement picker lists the tenant's published events (not this one) the caller may read, filtered by the search text.
  useEffect(() => {
    if (!open) return;
    let live = true;
    const timer = setTimeout(() => {
      void listExternalEventCandidatesAction(productId, eventId, query.trim() || undefined).then((result) => {
        if (live && result.success) setCandidates(result.data);
      });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [open, query, productId, eventId]);

  function openDialog() {
    setSunset(deprecation?.sunset ?? "");
    setReason(deprecation?.reason ?? "");
    setReplacementId(deprecation?.replacementEventId ?? "");
    setQuery("");
    setError(null);
    setOpen(true);
  }

  async function change(input: { status: EventLifecycleStatus; sunset?: string; reason?: string; replacementEventId?: string | null }) {
    setBusy(true);
    setError(null);
    try {
      const result = await setEventLifecycleAction(eventId, productId, input);
      if (!result.success) {
        setError(actionErrorText(result));
        return;
      }
      setOpen(false);
      toast.success(
        result.data.status === "DEPRECATED" ? "Event deprecated" : result.data.status === "RETIRED" ? "Event retired" : "Deprecation undone"
      );
      router.refresh();
    } catch {
      setError(GENERIC_ACTION_ERROR);
    } finally {
      setBusy(false);
    }
  }

  const dialog = status === "RETIRED" ? null : (
      <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{status === "ACTIVE" ? "Deprecate this event" : "Event lifecycle"}</DialogTitle>
            <DialogDescription>
              {status === "ACTIVE"
                ? "A deprecated event still deploys, with a warning. Set the date it stops being supported."
                : "Change the sunset date or reason, retire the event so deployments are refused, or undo the deprecation."}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-space-3"
            onSubmit={(e) => {
              e.preventDefault();
              void change({ status: "DEPRECATED", sunset, reason, replacementEventId: replacementId || null });
            }}
          >
            <label className="block space-y-space-1">
              <span className="text-caption text-muted-foreground">Sunset date</span>
              <Input type="date" required value={sunset} onChange={(e) => setSunset(e.target.value)} disabled={busy} data-testid="event-lifecycle-sunset" />
            </label>
            <label className="block space-y-space-1">
              <span className="text-caption text-muted-foreground">Reason (optional)</span>
              <Textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} disabled={busy} data-testid="event-lifecycle-reason" />
            </label>
            <div className="space-y-space-1">
              <span className="text-caption text-muted-foreground">Replacement event (optional)</span>
              <Input
                type="search"
                value={query}
                placeholder="Search published events"
                onChange={(e) => setQuery(e.target.value)}
                disabled={busy}
                aria-label="Search replacement events"
                data-testid="event-lifecycle-replacement-search"
              />
              <NativeSelect
                value={replacementId}
                onChange={(e) => setReplacementId(e.target.value)}
                disabled={busy}
                aria-label="Replacement event"
                data-testid="event-lifecycle-replacement-select"
              >
                <option value="">No replacement</option>
                {replacementId && !candidates.some((c) => c.eventId === replacementId) && (
                  <option value={replacementId}>{replacementName ?? "Current replacement"}</option>
                )}
                {candidates.map((c) => (
                  <option key={c.eventId} value={c.eventId}>{c.eventName} ({c.domainName} / {c.productName})</option>
                ))}
              </NativeSelect>
            </div>
            {error && <p role="alert" data-testid="event-lifecycle-error" className="text-caption text-destructive">{error}</p>}
            <div className="flex flex-wrap justify-end gap-space-2">
              {status === "DEPRECATED" && (
                <>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void change({ status: "ACTIVE" })} data-testid="event-lifecycle-reactivate">
                    Undo deprecation
                  </Button>
                  <Button type="button" variant="destructive" disabled={busy} onClick={() => void change({ status: "RETIRED" })} data-testid="event-lifecycle-retire">
                    Retire
                  </Button>
                </>
              )}
              <Button type="submit" disabled={busy || !sunset} data-testid="event-lifecycle-save">
                {status === "ACTIVE" ? "Deprecate" : "Save"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
  );
  return { available: status !== "RETIRED", label: status === "ACTIVE" ? "Deprecate" : "Lifecycle", openDialog, dialog };
}

/** The lifecycle action as a standalone icon button with its dialog; nothing for a retired event. */
export function EventLifecycleControl(props: EventLifecycleControlProps) {
  const { available, label, openDialog, dialog } = useEventLifecycleDialog(props);
  if (!available) return null;
  return (
    <>
      <IconAction label={label} testId="event-lifecycle" onClick={openDialog} icon={<Archive className="size-4" aria-hidden="true" />} />
      {dialog}
    </>
  );
}
