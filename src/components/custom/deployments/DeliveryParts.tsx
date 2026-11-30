"use client";

import { useState } from "react";
import ArrowUpRight from "lucide-react/icons/arrow-up-right";
import GitBranch from "lucide-react/icons/git-branch";
import GitMerge from "lucide-react/icons/git-merge";
import GitPullRequest from "lucide-react/icons/git-pull-request";
import GitPullRequestClosed from "lucide-react/icons/git-pull-request-closed";
import GitPullRequestDraft from "lucide-react/icons/git-pull-request-draft";
import Loader2 from "lucide-react/icons/loader-circle";
import Pencil from "lucide-react/icons/pencil";
import RefreshCw from "lucide-react/icons/refresh-cw";
import Send from "lucide-react/icons/send";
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

/** The reviewed plan: exactly what will be written, nothing written until the deployer confirms. */
export function DeploymentPreviewDialog({ preview, busy, error, canRun, onCancel, onExecute }: {
  preview: { run: RunView; plan: PreparedPlan } | null; busy: string | null; error: string | null; canRun: boolean;
  onCancel: () => void; onExecute: (run: RunView) => void;
}) {
  return <Dialog open={!!preview} onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
    {preview && <DialogContent className="sm:max-w-5xl max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden" data-testid="deployment-preview">
      <DialogHeader>
        <DialogTitle className="flex flex-wrap items-center gap-2">Review {preview.run.method === "git" ? "Git PR" : preview.run.method === "registry" ? "schema registration" : "API delivery"}<Badge variant="info">{preview.run.environment}</Badge></DialogTitle>
        <DialogDescription>Validated against the pinned destination. Nothing is written until you confirm.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 min-w-0 overflow-y-auto">
        {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
        {preview.run.method === "git" ? <GitPrPreview key={preview.run.id} plan={preview.plan} /> : <div className="flex min-w-0 flex-col gap-3">
          <h3 className="text-sm font-semibold">{preview.plan.bundle.format} v{preview.plan.bundle.versionLabel ?? preview.plan.bundle.version}</h3>
          <p className="break-all text-xs text-muted-foreground">{preview.plan.bundle.contentHash}</p>
          <p className="break-all text-sm">Destination: {preview.plan.connectionConfig.url}</p>
          <ul className="list-inside list-disc text-sm text-muted-foreground">{preview.plan.validation.map((v) => <li key={v}>{v}</li>)}</ul>
          <div className="max-h-96 overflow-auto rounded-md bg-muted/30 p-3"><pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(preview.plan.files ?? { destination: preview.plan.connectionConfig.url, artifact: preview.plan.bundle }, null, 2)}</pre></div>
        </div>}
      </div>
      <DialogFooter>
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
