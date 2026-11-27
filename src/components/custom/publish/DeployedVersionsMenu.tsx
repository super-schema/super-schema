"use client";

// src/components/custom/publish/DeployedVersionsMenu.tsx
// The read-only list behind the Publish button's caret (spec 2026-11-26-publish-is-deploy-design.md §Header): one row per environment
// of the default workflow, in delivery order, with the version on it and how it got there.
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { displayLabel, type EnvironmentVersion, type PublishStatus } from "@/lib/publish/status";
import { cn } from "@/lib/utils";

/** "now", "5h", "2d", "3w", "4mo": how long ago, compact. */
export function compactAge(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (minutes < 60) return minutes < 1 ? "now" : `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.round(days / 7)}w`;
  return `${Math.round(days / 30)}mo`;
}

const viaText = (e: EnvironmentVersion) =>
  e.via === "pr" ? (e.prNumber !== null ? `PR #${e.prNumber} merged` : "PR merged") : e.via === "registry" ? "delivered" : e.via === "recorded" ? "recorded" : "";

export function DeployedVersionsMenu({ status, onStopWaiting, onOpenDeployments }: { status: PublishStatus; onStopWaiting: (runId: string) => void; onOpenDeployments: () => void }) {
  return (
    <>
      {status.pending && (
        <>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-caption text-muted-foreground">
              {status.pending.stage !== "pr" ? `${displayLabel(status.pending.label)} ${status.pending.stage === "queued" ? "queued for" : "being delivered to"} ${status.workflow?.environment ?? "its environment"}` : `${displayLabel(status.pending.label)} waiting for ${status.pending.prNumber !== null ? `PR #${status.pending.prNumber}` : "its PR"} to merge`}
            </DropdownMenuLabel>
            {/* A running delivery cannot be stopped; a queued one is cancelled, a PR is no longer waited for. */}
            {status.pending.stage !== "running" && <DropdownMenuItem data-testid="publish-stop-waiting" onClick={() => onStopWaiting(status.pending!.runId)}>Stop waiting</DropdownMenuItem>}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuGroup>
        <DropdownMenuLabel className="text-caption uppercase tracking-wide text-muted-foreground">{`Deployed versions · ${status.workflow?.name ?? ""}`}</DropdownMenuLabel>
        {status.environments.map((e) => (
          <div key={e.environment} data-testid={`deployed-version-${e.environment}`} className="grid grid-cols-[0.5rem_6rem_1fr_auto] items-center gap-space-2 px-2 py-1.5 text-body-small">
            <span aria-hidden="true" className={cn("size-2 rounded-full", e.label ? "bg-success" : "bg-muted-foreground/40")} />
            <span className="truncate font-medium text-foreground">
              {e.environment}
              {e.first && <span className="ml-1 text-caption font-normal text-muted-foreground">publishes here</span>}
            </span>
            <span className="min-w-0 truncate text-muted-foreground">
              {e.label ? <><span className="font-mono text-foreground">{e.label}</span>{viaText(e) && ` · ${viaText(e)}`}</> : "—"}
            </span>
            <span className="text-caption text-muted-foreground">{e.at ? compactAge(e.at) : ""}</span>
          </div>
        ))}
        {status.workflow?.note && <p data-testid="publish-workflow-note" className="max-w-80 px-2 py-1.5 text-caption text-muted-foreground">{status.workflow.note}</p>}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={onOpenDeployments}>Promote from the Deployments tab →</DropdownMenuItem>
    </>
  );
}
