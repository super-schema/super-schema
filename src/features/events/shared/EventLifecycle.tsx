"use client";

// The event's lifecycle (gap report G11) in the workspace: a banner on a deprecated or retired event, and the control that deprecates,
// edits, retires or reactivates it. The rules are in src/lib/events/lifecycle.ts; the server action re-checks every change.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Archive } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { EventDeprecation, EventLifecycleStatus } from "@/lib/events/lifecycle";
import { setEventLifecycleAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";
import { actionErrorText, GENERIC_ACTION_ERROR } from "@/types/action-result";

/** The banner of a deprecated or retired event; nothing for an active one. */
export function EventLifecycleBanner({ status, deprecation }: { status: EventLifecycleStatus; deprecation: EventDeprecation | null }) {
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
            {deprecation.replacementEventId ? " A replacement event is named in the record." : ""}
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
}

/**
 * The control in the header: "Deprecate" for an active event; for a deprecated one, the dialog edits its sunset date and reason, retires it,
 * or reactivates it. A retired event has no control: its state is final.
 */
export function EventLifecycleControl({ eventId, productId, status, deprecation }: EventLifecycleControlProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sunset, setSunset] = useState(deprecation?.sunset ?? "");
  const [reason, setReason] = useState(deprecation?.reason ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (status === "RETIRED") return null;

  function openDialog() {
    setSunset(deprecation?.sunset ?? "");
    setReason(deprecation?.reason ?? "");
    setError(null);
    setOpen(true);
  }

  async function change(input: { status: EventLifecycleStatus; sunset?: string; reason?: string }) {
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

  return (
    <>
      <Button type="button" variant="outline" onClick={openDialog} data-testid="event-lifecycle" className="gap-1.5">
        <Archive className="size-4" aria-hidden="true" /> {status === "ACTIVE" ? "Deprecate" : "Lifecycle"}
      </Button>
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
              void change({ status: "DEPRECATED", sunset, reason });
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
    </>
  );
}
