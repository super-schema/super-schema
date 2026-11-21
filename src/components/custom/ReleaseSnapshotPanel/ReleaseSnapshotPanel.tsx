"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";

/** What a release answered: released, or refused (GOVERNANCE_REQUIRED carries the request that now waits for a steward). */
export type ReleaseOutcome = { success: true } | { success: false; error: string; code?: string; requestId?: string | null };

interface ReleaseSnapshotPanelProps {
  /** The open snapshot's label, e.g. "2.0.0_snapshot". */
  label: string;
  /** What the snapshot is against the last release: MAJOR snapshots may need an approval first. */
  changeKind: string;
  /** Why the release cannot be asked for right now (the same reason the publish button gives), or null. */
  disabledReason?: string | null;
  /** Promotes the snapshot. Called once per click. */
  onRelease: () => Promise<ReleaseOutcome>;
  /** Called after a release succeeded (the parent reloads what it shows). */
  onReleased: () => void;
}

/**
 * The release control of an open snapshot. A MAJOR release that the policy holds for approval answers "Approval required" with a link to the
 * governance request: it waits for a steward, and the release is asked for again once it is approved. Shared by entity and event version lists.
 */
export function ReleaseSnapshotPanel({ label, changeKind, disabledReason, onRelease, onReleased }: ReleaseSnapshotPanelProps) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ code: string | null; text: string; requestId: string | null } | null>(null);

  async function release() {
    setBusy(true);
    setRefusal(null);
    try {
      const result = await onRelease();
      if (result.success) {
        onReleased();
        return;
      }
      setRefusal({ code: result.code ?? null, text: result.error, requestId: result.requestId ?? null });
    } catch (error) {
      setRefusal({ code: null, text: error instanceof Error ? error.message : "Release failed", requestId: null });
    } finally {
      setBusy(false);
    }
  }

  const approvalRequired = refusal?.code === "GOVERNANCE_REQUIRED";
  return (
    <section aria-label="Release" data-testid="release-snapshot-panel" className="flex flex-col gap-space-2 rounded-lg border border-border/50 p-space-4">
      <div className="flex flex-wrap items-center justify-between gap-space-3">
        <div className="min-w-0">
          <p className="text-body-small text-foreground">
            Snapshot <span className="font-mono">v{label}</span> is not released yet.
          </p>
          {changeKind === "MAJOR" && (
            <p className="text-caption text-muted-foreground">A MAJOR release can need a steward&apos;s approval first.</p>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant={approvalRequired ? "outline" : "default"}
          onClick={() => void release()}
          disabled={busy || Boolean(disabledReason)}
          title={disabledReason ?? undefined}
          data-testid="release-snapshot-button"
        >
          {busy ? "Releasing…" : approvalRequired ? "Approval required" : "Release"}
        </Button>
      </div>
      {disabledReason && <p className="text-caption text-muted-foreground">{disabledReason}</p>}
      {refusal && approvalRequired && (
        <p role="status" data-testid="release-approval-required" className="text-body-small text-foreground">
          Approval required: {refusal.text}{" "}
          <Link href="/governance" className="text-primary underline" data-testid="release-approval-link">
            Open governance requests
          </Link>
        </p>
      )}
      {refusal && !approvalRequired && (
        <p role="alert" data-testid="release-error" className="text-body-small text-destructive">
          {refusal.text}
        </p>
      )}
    </section>
  );
}
