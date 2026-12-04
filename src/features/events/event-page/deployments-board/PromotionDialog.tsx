"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Loader2 from "lucide-react/icons/loader-circle";
import TriangleAlert from "lucide-react/icons/triangle-alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DeliveryPlanPreview } from "@/components/custom/deployments/DeliveryParts";
import { FileDiffTable, MAX_DIFF_ROWS } from "@/components/custom/deployments/FileDiffTable";
import { deploymentVariables } from "@/components/custom/deployments/DeploymentFields";
import { WorkflowSettingsSchema, type PreparedPlan, type RunView, type WorkflowView } from "@/lib/deployments/contracts";
import { fileDiff } from "@/lib/deployments/file-diff";
import type { BoardCard } from "@/lib/deployments/promotion-board";
import type { PromotionSources } from "@/services/deployments/promotion.service";
import { promoteEventAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";
import {
  confirmEventPromotionAction, executeEventDeploymentAction, listEventPromotionSourcesAction, previewEventDeploymentAction, previewEventPromotionAction,
} from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";

const SNAPSHOT_SUFFIX = "_snapshot";
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
type Preview = { run: RunView; plan: PreparedPlan };

/**
 * Promotes one version to the environment after its own. Git: pick which of the version's source commits go up, then review the squashed
 * PR (hot patches on the target must be acknowledged). Registry and API: release the snapshot on its first promotion, then review and
 * deliver the same payload preview the Publish step shows. Git writes nothing until the final button, and a registry or API release is written
 * when it is confirmed, before its delivery; a failed action keeps the dialog open.
 */
export function PromotionDialog({ eventId, productId, card, target, workflow, targetLiveLabel, onClose, onPromoted }: {
  eventId: string; productId: string; card: BoardCard; target: string; workflow: WorkflowView;
  /** The label of the newest merged card on the target column: what a hot patch on the target is measured against. */
  targetLiveLabel?: string;
  onClose: () => void; onPromoted: () => void;
}) {
  const git = card.run.method === "git";
  const needsRelease = !git && card.label.endsWith(SNAPSHOT_SUFFIX);
  const releaseLabel = card.label.replace(new RegExp(`${SNAPSHOT_SUFFIX}$`), "");
  const [sources, setSources] = useState<PromotionSources | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [released, setReleased] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState<"load" | "release" | "preview" | "confirm" | null>(git ? "load" : needsRelease ? null : "preview");
  const [error, setError] = useState<string | null>(null);
  // Which step the Git promoter is on; a single source commit starts straight on the review.
  const [step, setStep] = useState<"pick" | "review">("pick");
  const started = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const failure = (e: unknown) => setError(e instanceof Error ? e.message : "The promotion request failed.");

  async function previewGit(commits: string[]) {
    setBusy("preview"); setError(null);
    try {
      const r = await previewEventPromotionAction(eventId, productId, { workflowId: workflow.id, version: card.sequence, environment: target, selectedCommits: commits, idempotencyKey: crypto.randomUUID() });
      if (!alive.current) return;
      if ("error" in r) throw new Error(r.error);
      setPreview({ run: r.data.run, plan: r.data.plan }); setAcknowledged(false); setStep("review");
    } catch (e) { if (alive.current) failure(e); } finally { if (alive.current) setBusy(null); }
  }

  async function previewDelivery(label: string) {
    setBusy("preview"); setError(null);
    try {
      const settings = { ...WorkflowSettingsSchema.parse(workflow.settings ?? {}), contractVersion: label };
      const r = await previewEventDeploymentAction(eventId, productId, { workflowId: workflow.id, format: "asyncapi", version: card.sequence, environment: target, connectionId: workflow.connectionId, variables: deploymentVariables(settings), idempotencyKey: crypto.randomUUID() });
      if (!alive.current) return;
      if ("error" in r) throw new Error(r.error);
      setPreview({ run: r.data.run, plan: r.data.plan });
    } catch (e) { if (alive.current) failure(e); } finally { if (alive.current) setBusy(null); }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // The first preview starts when the dialog opens; it updates state only after the server action resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!git) { if (!needsRelease) void previewDelivery(card.label); return; }
    void (async () => {
      try {
        const r = await listEventPromotionSourcesAction(eventId, productId, { workflowId: workflow.id, version: card.sequence, environment: target });
        if (!alive.current) return;
        if ("error" in r) throw new Error(r.error);
        setSources(r.data); setTicked(new Set(r.data.commits.map((c) => c.sha)));
        if (r.data.commits.length === 1) await previewGit([r.data.commits[0].sha]);
        else if (alive.current) setBusy(null);
      } catch (e) { if (alive.current) { failure(e); setBusy(null); } }
    })();
    // The dialog is mounted per promotion, so the load runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function release() {
    setBusy("release"); setError(null);
    try {
      const r = await promoteEventAction(eventId, productId);
      if (!alive.current) return;
      if ("error" in r) throw new Error(typeof r.error === "string" ? r.error : (r.error as { message?: string }).message ?? "Releasing failed.");
      setReleased(true);
    } catch (e) { if (alive.current) { failure(e); setBusy(null); } return; }
    await previewDelivery(releaseLabel);
  }

  async function confirm() {
    if (!preview) return;
    setBusy("confirm"); setError(null);
    try {
      const r = git
        ? await confirmEventPromotionAction(eventId, productId, { runId: preview.run.id, planHash: preview.run.planHash, ...(preview.plan.promotion?.hotPatches.length ? { acknowledgeOverwrites: true } : {}) })
        : await executeEventDeploymentAction(eventId, productId, { runId: preview.run.id, planHash: preview.run.planHash });
      if ("error" in r) throw new Error(r.error);
      onPromoted(); onClose();
    } catch (e) { if (alive.current) { failure(e); setBusy(null); } }
  }

  const commits = sources?.commits ?? [];
  const everyTicked = commits.length > 0 && commits.every((c) => ticked.has(c.sha));
  const hotPatches = preview?.plan.promotion?.hotPatches ?? [];
  const skipped = preview?.plan.promotion?.skippedPaths ?? [];
  const sourceName = sources?.sourceEnvironment ?? card.environment;
  const callout = git && sources?.releasedFrom ? `Releases ${sources.releasedFrom} as ${sources.releaseLabel}.` : null;
  const showPicker = git && step === "pick" && !preview && commits.length > 1;
  const showRelease = needsRelease && !released && !preview;
  // Git writes nothing until the PR is confirmed; the first registry or API promotion releases the snapshot before its delivery is confirmed.
  const writeNote = needsRelease ? "Releasing writes the release now; delivery waits for your confirmation." : "Nothing is written until you confirm.";
  const readyLabel = git ? `Open PR to ${target}` : `Deliver to ${target}`;
  const title = showPicker ? "What goes up" : showRelease ? `Release ${card.label}` : git ? "Review PR" : `Deliver to ${target}`;

  return <Dialog open onOpenChange={(open) => { if (!open && busy !== "confirm" && busy !== "release") onClose(); }}>
    <DialogContent className="sm:max-w-5xl max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden" data-testid="promotion-dialog">
      <DialogHeader>
        <DialogTitle className="flex flex-wrap items-center gap-2">{title}</DialogTitle>
        <DialogDescription>Promote {card.label} from {sourceName} to {target}. {writeNote}</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto">
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {busy === "load" && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Reading the commits on {sourceName}…</p>}
        {callout && <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm" data-testid="promotion-release-callout">{callout}</p>}
        {showPicker && <>
          {/* The service returns oldest first (the squash needs that order); the list reads newest first. */}
          <ul className="flex min-w-0 flex-col gap-2" aria-label="Commits to promote">
            {[...commits].reverse().map((c) => <li key={c.sha}>
              <label className="flex min-w-0 cursor-pointer items-start gap-2 text-sm">
                <Checkbox className="mt-0.5" checked={ticked.has(c.sha)} onChange={(e) => setTicked((t) => { const next = new Set(t); if (e.target.checked) next.add(c.sha); else next.delete(c.sha); return next; })} />
                <span className="flex min-w-0 flex-col">
                  <span className="break-words font-medium">{c.message}</span>
                  <span className="text-xs text-muted-foreground">PR #{c.prNumber} · {c.author} · {new Date(c.date).toLocaleDateString()} · {c.files} {c.files === 1 ? "file" : "files"}</span>
                </span>
              </label>
            </li>)}
          </ul>
          {!everyTicked && <p className="flex items-center gap-2 text-sm text-warning" data-testid="promotion-combination-warning"><TriangleAlert className="size-4 shrink-0" aria-hidden="true" />{capitalize(target)} will get a combination that was never on {sourceName}.</p>}
        </>}
        {showRelease && <p className="text-sm text-muted-foreground">The first promotion releases the snapshot: {card.label} becomes {releaseLabel}, and that is what {target} receives.</p>}
        {busy === "preview" && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Preparing the review…</p>}
        {preview && <>
          {skipped.length > 0 && <div className="text-sm" data-testid="promotion-skipped">
            <p className="font-medium">Skipped: not owned by this event</p>
            <ul className="list-inside list-disc font-mono text-xs text-muted-foreground">{skipped.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>}
          {hotPatches.length > 0 && <HotPatches patches={hotPatches} target={target} since={targetLiveLabel} acknowledged={acknowledged} onAcknowledge={setAcknowledged} />}
          <DeliveryPlanPreview run={preview.run} plan={preview.plan} />
        </>}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={busy === "confirm"} onClick={onClose}>Cancel</Button>
        {git && preview && commits.length > 1 && <Button variant="ghost" disabled={!!busy} onClick={() => { setPreview(null); setStep("pick"); setError(null); }}>Back</Button>}
        {showPicker && <Button disabled={!!busy || ticked.size === 0} onClick={() => void previewGit(commits.filter((c) => ticked.has(c.sha)).map((c) => c.sha))}>Review PR</Button>}
        {showRelease && <Button disabled={!!busy} onClick={() => void release()}>{busy === "release" && <Loader2 className="animate-spin" data-icon="inline-start" />}{`Release ${card.label} as ${releaseLabel}`}</Button>}
        {!git && released && !preview && !busy && <Button variant="outline" onClick={() => void previewDelivery(releaseLabel)}>Try again</Button>}
        {preview && <Button disabled={!!busy || (hotPatches.length > 0 && !acknowledged)} onClick={() => void confirm()}>{busy === "confirm" && <Loader2 className="animate-spin" data-icon="inline-start" />}{readyLabel}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/** Files someone edited directly on the target's branch: each with the diff of that edit, and the acknowledgement the PR waits for. */
function HotPatches({ patches, target, since, acknowledged, onAcknowledge }: {
  patches: { path: string; before: string; promoted: string }[]; target: string; since?: string; acknowledged: boolean; onAcknowledge: (value: boolean) => void;
}) {
  return <section className="flex min-w-0 flex-col gap-3 rounded-md border border-warning/50 bg-warning/5 p-3" aria-label="Changes made directly on the target" data-testid="promotion-hot-patches">
    <p className="flex items-center gap-2 text-sm font-medium"><TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />{`${target} changed these files since ${since ?? "the last promotion"}; this PR replaces them`}</p>
    {patches.map((p) => <HotPatch key={p.path} patch={p} />)}
    <label className="flex cursor-pointer items-center gap-2 text-sm"><Checkbox checked={acknowledged} onChange={(e) => onAcknowledge(e.target.checked)} />Replace these changes</label>
  </section>;
}

function HotPatch({ patch }: { patch: { path: string; before: string; promoted: string } }) {
  // The diff reads from what the promotion writes to what the target has now: the hot patch's own edit.
  const diff = useMemo(() => fileDiff(patch.promoted, patch.before), [patch.promoted, patch.before]);
  return <div className="flex min-w-0 flex-col gap-1">
    <p className="break-all font-mono text-xs">{patch.path}</p>
    {diff
      ? <><FileDiffTable path={patch.path} before={patch.promoted} after={patch.before} diff={diff} />{diff.length > MAX_DIFF_ROWS && <p className="text-xs text-muted-foreground">Showing the first 2,000 diff lines.</p>}</>
      : <p className="text-xs text-muted-foreground">This file is too large to diff here.</p>}
  </div>;
}
