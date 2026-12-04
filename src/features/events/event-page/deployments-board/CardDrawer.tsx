"use client";

import { useEffect, useState } from "react";
import Loader2 from "lucide-react/icons/loader-circle";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DeliveryStatusChip } from "@/components/custom/deployments/DeliveryStatusChip";
import { deliveryStatus } from "@/lib/deployments/delivery-status";
import type { RunPromotionView, RunView } from "@/lib/deployments/contracts";
import type { BoardCard } from "@/lib/deployments/promotion-board";
import { getEventRunPromotionAction, refreshEventDeploymentReceiptAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";
import { stopWaitingEventDeliveryAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";
import { actionErrorText, GENERIC_ACTION_ERROR } from "@/types/action-result";
import { relativeTime } from "./BoardCard";

type Promotion = RunPromotionView;

/** A Git PR still being waited for, or a delivery not started yet: the runs Refresh and Stop waiting apply to (a running delivery cannot be stopped). */
const waitingOnPr = (run: RunView) => run.method === "git" && run.prState === "open";
const stoppable = (run: RunView) => run.prState === "open" || run.status === "QUEUED";

/**
 * Every run behind one card, newest first, so a redelivery or a closed PR is not hidden behind the card's latest chip. `onChanged`
 * reloads the board after Refresh or Stop waiting changed a run.
 */
export function CardDrawer({ eventId, productId, card, runs, canRun, onClose, onChanged }: {
  eventId: string; productId: string; card: BoardCard; runs: RunView[]; canRun: boolean; onClose: () => void; onChanged: () => void;
}) {
  return <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent className="overflow-y-auto sm:max-w-lg" data-testid="card-drawer">
      <SheetHeader>
        <SheetTitle className="font-mono">{card.label}</SheetTitle>
        <SheetDescription>{runs.length === 1 ? "1 run" : `${runs.length} runs`} on {card.environment}, newest first.</SheetDescription>
      </SheetHeader>
      <ul className="flex min-w-0 flex-col gap-3 px-4 pb-4">
        {runs.map((run) => <li key={run.id}><RunDetails eventId={eventId} productId={productId} run={run} canRun={canRun} live={card.live && run.id === card.run.id} onChanged={onChanged} /></li>)}
      </ul>
    </SheetContent>
  </Sheet>;
}

function RunDetails({ eventId, productId, run, live, canRun, onChanged }: { eventId: string; productId: string; run: RunView; live: boolean; canRun: boolean; onChanged: () => void }) {
  const [promotion, setPromotion] = useState<Promotion | null>(null);
  const [busy, setBusy] = useState<"refresh" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // The commits live in the run's plan, which RunView does not carry; null means the run is not a promotion.
    let cancelled = false;
    void getEventRunPromotionAction(eventId, productId, run.id).then((r) => { if (!cancelled && "success" in r) setPromotion(r.data ?? null); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [eventId, productId, run.id]);

  const act = async (kind: "refresh" | "stop") => {
    setBusy(kind); setError(null);
    try {
      const result = kind === "refresh" ? await refreshEventDeploymentReceiptAction(eventId, productId, run.id) : await stopWaitingEventDeliveryAction(eventId, productId, run.id);
      if ("error" in result) setError(actionErrorText(result));
      onChanged();
    } catch {
      setError(GENERIC_ACTION_ERROR);
    } finally {
      setBusy(null);
    }
  };

  const { receipt } = run;
  const checks = receipt?.checks;
  // Stopping a delivery needs deploy.run; Refresh only reads, so a viewer keeps it.
  const canStop = canRun && stoppable(run);
  const url = receipt?.url?.startsWith("https://") ? receipt.url : undefined;
  return <article className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3 text-sm" data-testid={`drawer-run-${run.id}`}>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <DeliveryStatusChip status={deliveryStatus(run, { live })} />
      <span className="min-w-0 truncate font-mono text-xs">{run.artifactVersionLabel ?? `v${run.artifactVersion}`}</span>
      {receipt?.prNumber && (url ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline">#{receipt.prNumber}</a> : <span className="text-xs">#{receipt.prNumber}</span>)}
    </div>
    <p className="text-xs text-muted-foreground">{[run.actorName, relativeTime(run.createdAt)].filter(Boolean).join(" · ")}</p>
    {checks && checks.passed + checks.failed + checks.pending > 0 && <p className="text-xs text-muted-foreground">{checks.passed} passed · {checks.failed} failed · {checks.pending} pending</p>}
    {run.error && <p role="alert" className="text-xs text-destructive">{run.error}</p>}
    {promotion && <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs font-medium">Promoted from {promotion.sourceEnvironment}: {promotion.selectedCommits.length} {promotion.selectedCommits.length === 1 ? "commit" : "commits"}</p>
      <ul className="flex flex-col gap-0.5">{promotion.selectedCommits.map((sha) => <li key={sha} className="font-mono text-xs" title={sha}>{sha.slice(0, 7)}</li>)}</ul>
    </div>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    {(waitingOnPr(run) || canStop) && <div className="flex flex-wrap gap-2">
      {waitingOnPr(run) && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void act("refresh")}>{busy === "refresh" && <Loader2 className="animate-spin" data-icon="inline-start" />}Refresh</Button>}
      {canStop && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void act("stop")}>{busy === "stop" && <Loader2 className="animate-spin" data-icon="inline-start" />}Stop waiting</Button>}
    </div>}
  </article>;
}
