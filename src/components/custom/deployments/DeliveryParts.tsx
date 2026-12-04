"use client";

import { useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import ArrowUpRight from "lucide-react/icons/arrow-up-right";
import GitBranch from "lucide-react/icons/git-branch";
import GitMerge from "lucide-react/icons/git-merge";
import GitPullRequest from "lucide-react/icons/git-pull-request";
import GitPullRequestClosed from "lucide-react/icons/git-pull-request-closed";
import GitPullRequestDraft from "lucide-react/icons/git-pull-request-draft";
import Loader2 from "lucide-react/icons/loader-circle";
import Maximize2 from "lucide-react/icons/maximize-2";
import Minimize2 from "lucide-react/icons/minimize-2";
import Pencil from "lucide-react/icons/pencil";
import RefreshCw from "lucide-react/icons/refresh-cw";
import Send from "lucide-react/icons/send";
import Trash2 from "lucide-react/icons/trash-2";
import History from "lucide-react/icons/history";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GitPrPreview } from "@/components/custom/deployments/GitPrPreview";
import { DEPLOYMENT_METHODS } from "@/components/custom/deployments/DeploymentFields";
import type { PreparedPlan, PullRequestState, RunView } from "@/lib/deployments/contracts";

// Pieces shared by the entity and event deployment pages: the base branch chip, a run's PR state, the review dialog and a history row.

export type GitTargetView = { branch: string; source: "gitops-stage" | "environment-override" | "environment-name" | string };

/**
 * The PR's base branch: each environment has one (GitOps stage branch, configured branch, or a branch named after it), shown as a branch
 * chip. "Override" swaps in an input for this PR only; GitOps stage branches cannot be overridden.
 */
export function BaseBranch({ environment, target, override, onOverride }: { environment: string; target: GitTargetView; override: string; onOverride: (branch: string) => void }) {
  const [editing, setEditing] = useState(false);
  const overridden = !!override.trim() && override.trim() !== target.branch;
  const locked = target.source === "gitops-stage";
  const source = locked ? `GitOps stage branch for ${environment}` : overridden ? `Overrides ${target.branch} for this PR only` : target.source === "environment-override" ? `Configured branch for ${environment}` : `Named after ${environment}; set another in deployment settings`;
  const reset = () => { onOverride(""); setEditing(false); };
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="git-base-branch-row">
    <span className="font-medium text-foreground">Base branch</span>
    {editing || overridden
      ? <span className="inline-flex min-w-0 items-center gap-1"><GitBranch className="size-3.5 shrink-0" aria-hidden="true" /><Input aria-label="Base branch" className="h-7 w-48 max-w-full px-2 font-mono text-xs" spellCheck={false} maxLength={200} autoFocus={editing && !overridden} value={override} onChange={(e) => onOverride(e.target.value)} onBlur={() => { if (!overridden) reset(); }} /><Button type="button" variant="ghost" size="xs" onClick={reset}>Reset</Button></span>
      : <span className="inline-flex min-w-0 items-center gap-1"><span data-testid="git-base-branch" className="inline-flex min-w-0 items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-foreground"><GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="break-all">{target.branch}</span></span>{!locked && <Button type="button" variant="ghost" size="xs" aria-label="Override base branch" onClick={() => { onOverride(target.branch); setEditing(true); }}><Pencil data-icon="inline-start" />Override</Button>}</span>}
    <span data-testid="git-branch-source">{source}.</span>
  </div>;
}

const PR_STATUS: Record<PullRequestState, { label: string; variant: "success" | "secondary" | "info" | "destructive"; Icon: typeof GitPullRequest }> = {
  open: { label: "Open", variant: "success", Icon: GitPullRequest },
  draft: { label: "Draft", variant: "secondary", Icon: GitPullRequestDraft },
  merged: { label: "Merged", variant: "info", Icon: GitMerge },
  closed: { label: "Closed", variant: "destructive", Icon: GitPullRequestClosed },
};

export function PrStatusBadge({ state }: { state: PullRequestState }) {
  const status = PR_STATUS[state] ?? PR_STATUS.open;
  return <Badge variant={status.variant} data-testid="deployment-pr-status"><status.Icon data-icon="inline-start" />PR {status.label}</Badge>;
}

type DialogSize = { width: number; height: number };
const MIN_PREVIEW_SIZE: DialogSize = { width: 480, height: 360 };
const VIEWPORT_GUTTER = 16;

/**
 * The preview dialog's size: null is the default (max-w-5xl, content height up to 90vh); dragging the corner handle or maximizing sets an
 * explicit size, kept across opens. The dialog is centred, so the handle grows it by twice the pointer's travel to stay under the pointer.
 * `--preview-h` carries the height to the file tree and editor so they grow with it.
 */
function useResizableDialog() {
  const [size, setSize] = useState<DialogSize | null>(null);
  const [maximized, setMaximized] = useState(false);
  const clamp = (w: number, h: number): DialogSize => ({
    width: Math.round(Math.max(MIN_PREVIEW_SIZE.width, Math.min(w, window.innerWidth - VIEWPORT_GUTTER))),
    height: Math.round(Math.max(MIN_PREVIEW_SIZE.height, Math.min(h, window.innerHeight - VIEWPORT_GUTTER))),
  });
  const onHandlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!box || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const start = { x: e.clientX, y: e.clientY, width: box.width, height: box.height };
    setMaximized(false);
    const move = (ev: PointerEvent) => setSize(clamp(start.width + 2 * (ev.clientX - start.x), start.height + 2 * (ev.clientY - start.y)));
    const up = () => { handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); handle.removeEventListener("pointercancel", up); };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const shown = maximized ? { width: window.innerWidth - VIEWPORT_GUTTER, height: window.innerHeight - VIEWPORT_GUTTER } : size;
  const style = shown
    ? ({ width: shown.width, height: shown.height, maxWidth: `calc(100vw - ${VIEWPORT_GUTTER}px)`, maxHeight: `calc(100vh - ${VIEWPORT_GUTTER}px)`, "--preview-h": `${shown.height}px` } as CSSProperties)
    : undefined;
  return { style, maximized, toggleMaximized: () => setMaximized((m) => !m), reset: () => { setSize(null); setMaximized(false); }, onHandlePointerDown };
}

/** A prepared delivery's content: a Git PR's files and diffs, or the artifact and destination of a registry or API delivery. */
export function DeliveryPlanPreview({ run, plan }: { run: RunView; plan: PreparedPlan }) {
  if (run.method === "git") return <GitPrPreview key={run.id} plan={plan} />;
  return <div className="flex min-w-0 flex-col gap-3">
    <h3 className="text-sm font-semibold">{plan.bundle.format} v{plan.bundle.versionLabel ?? plan.bundle.version}</h3>
    <p className="break-all text-xs text-muted-foreground">{plan.bundle.contentHash}</p>
    <p className="break-all text-sm">Destination: {plan.connectionConfig.url}</p>
    <ul className="list-inside list-disc text-sm text-muted-foreground">{plan.validation.map((v) => <li key={v}>{v}</li>)}</ul>
    <div className="max-h-96 overflow-auto rounded-md bg-muted/30 p-3"><pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(plan.files ?? { destination: plan.connectionConfig.url, artifact: plan.bundle }, null, 2)}</pre></div>
  </div>;
}

/** The label of the button that delivers a reviewed plan. */
export function deliverLabel(run: RunView, plan: PreparedPlan): string {
  if (run.method === "git") return plan.pullRequest ? `Add commit to PR #${plan.pullRequest.number}` : "Open PR";
  return run.method === "registry" ? "Register schema" : "Send to API";
}

/** The reviewed plan: exactly what will be written, nothing written until the deployer confirms. Resizable from its corner, or maximized. */
export function DeploymentPreviewDialog({ preview, busy, error, canRun, onCancel, onExecute, onDiscard, onRegenerate }: {
  preview: { run: RunView; plan: PreparedPlan; reused?: boolean } | null; busy: string | null; error: string | null; canRun: boolean;
  onCancel: () => void; onExecute: (run: RunView) => void;
  /** Deletes the stored preview (nothing was written to the repository) and closes the review. */
  onDiscard?: (run: RunView) => void;
  /** Discards the stored preview and prepares it again from scratch (fresh code generation and diff). */
  onRegenerate?: (run: RunView) => void;
}) {
  const resize = useResizableDialog();
  return <Dialog open={!!preview} onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
    {preview && <DialogContent className="sm:max-w-5xl max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden" style={resize.style} data-testid="deployment-preview">
      <Tooltip><TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="absolute top-2 right-10" aria-label={resize.maximized ? "Restore size" : "Maximize"} aria-pressed={resize.maximized} data-testid="deployment-preview-maximize" onClick={resize.toggleMaximized} />}>{resize.maximized ? <Minimize2 /> : <Maximize2 />}</TooltipTrigger><TooltipContent>{resize.maximized ? "Restore size" : "Maximize"}</TooltipContent></Tooltip>
      <div aria-hidden="true" title="Drag to resize; double-click to reset" data-testid="deployment-preview-resize" onPointerDown={resize.onHandlePointerDown} onDoubleClick={resize.reset}
        className="absolute right-0 bottom-0 z-10 hidden size-4 cursor-nwse-resize touch-none rounded-br-xl bg-[linear-gradient(135deg,transparent_50%,var(--color-border)_50%,var(--color-border)_60%,transparent_60%,transparent_70%,var(--color-border)_70%,var(--color-border)_80%,transparent_80%)] sm:block" />
      <DialogHeader className="pr-16">
        <DialogTitle className="flex flex-wrap items-center gap-2">Review {preview.run.method === "git" ? "Git PR" : preview.run.method === "registry" ? "schema registration" : "API delivery"}<Badge variant="info">{preview.run.environment}</Badge></DialogTitle>
        <DialogDescription>Validated against the pinned destination. Nothing is written until you confirm.</DialogDescription>
        {preview.reused && <p role="status" data-testid="deployment-preview-reused" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <History className="size-3.5" aria-hidden="true" />Reused the preview from {new Date(preview.run.createdAt).toLocaleString()}: nothing changed since, and the base branch is at the same commit.
          {onRegenerate && <Button variant="link" size="xs" className="h-auto p-0" disabled={!!busy} data-testid="deployment-preview-regenerate" onClick={() => onRegenerate(preview.run)}>{busy === "regenerate" ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}Regenerate</Button>}
        </p>}
      </DialogHeader>
      <div className="min-h-0 min-w-0 overflow-y-auto">
        {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
        <DeliveryPlanPreview run={preview.run} plan={preview.plan} />
      </div>
      <DialogFooter>
        {onDiscard && preview.run.status === "PREVIEWED" && <Tooltip><TooltipTrigger render={<Button variant="ghost" className="sm:mr-auto" disabled={!!busy} data-testid="deployment-preview-discard" onClick={() => onDiscard(preview.run)} />}>{busy === "discard" ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Trash2 data-icon="inline-start" />}Discard preview</TooltipTrigger><TooltipContent>Delete this stored preview so the next one generates from scratch. Nothing was written to the repository.</TooltipContent></Tooltip>}
        <Button variant="outline" disabled={!!busy} onClick={onCancel}>Cancel</Button>
        <Button disabled={!!busy || !canRun || (preview.run.method === "git" && preview.plan.fileChanges?.every((file) => file.status === "unchanged"))} data-testid="deployment-execute" onClick={() => onExecute(preview.run)}>{busy === "execute" ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Send data-icon="inline-start" />}{preview.run.method === "git" ? "Create Git PR" : preview.run.method === "registry" ? "Register schema" : "Send to API"}</Button>
      </DialogFooter>
    </DialogContent>}
  </Dialog>;
}

/** One delivery run: what went where, its state (the PR's own once there is a PR), and its PR link and refresh. */
export function DeliveryRunRow({ run, busy, canRun, showEnvironment = true, onRefresh, onReconcile }: {
  run: RunView; busy: string | null; canRun: boolean; showEnvironment?: boolean;
  onRefresh: (run: RunView) => void; onReconcile: (run: RunView) => void;
}) {
  return <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-3" data-testid="deployment-run">
    <span className="text-sm font-medium">{DEPLOYMENT_METHODS.find((m) => m.value === run.method)?.label} · {run.format} v{run.artifactVersionLabel ?? run.artifactVersion}</span>{showEnvironment && <span className="text-sm text-muted-foreground">{run.environment}</span>}
    {/* One status per run: a PR's own state once there is a PR, the run's state before (and for every other method). */}
    {run.receipt?.state ? <PrStatusBadge state={run.receipt.state} /> : <Badge variant={run.status === "SUCCEEDED" ? "success" : run.status === "FAILED" ? "destructive" : "secondary"}>{run.receipt?.outcome ?? run.status.toLowerCase()}</Badge>}
    {run.receipt?.customBaseBranch && <Badge variant="warning" data-testid="deployment-run-custom-branch" title="A PR into a custom base branch: its merge does not put the version on the environment, and nothing is promoted from it">into {run.receipt.customBaseBranch} · dead end</Badge>}
    <span className="ml-auto text-xs text-muted-foreground">{new Date(run.createdAt).toLocaleString()} · {run.attemptCount} attempt(s)</span>
    {run.receipt?.url?.startsWith("https://") && <a href={run.receipt.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-primary underline">Open PR<ArrowUpRight className="size-3" /></a>}
    {run.receipt?.prNumber && <Tooltip><TooltipTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Refresh PR status" data-testid="deployment-pr-refresh" disabled={!!busy} onClick={() => onRefresh(run)} />}><RefreshCw className={busy === `status:${run.id}` ? "animate-spin" : undefined} /></TooltipTrigger><TooltipContent>Refresh PR status</TooltipContent></Tooltip>}
    {run.status === "UNKNOWN" && run.method !== "http" && canRun && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onReconcile(run)}>Reconcile delivery</Button>}
    {run.error && <p className="w-full text-sm text-destructive">{run.error}</p>}
    {run.receipt?.registrations && <ul className="w-full text-xs text-muted-foreground">{run.receipt.registrations.map((r) => <li key={r.path}>{r.subject}: registry v{r.version}, schema ID {r.id}</li>)}</ul>}
  </div>;
}
