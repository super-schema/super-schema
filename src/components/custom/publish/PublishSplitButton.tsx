"use client";

// src/components/custom/publish/PublishSplitButton.tsx
// The header's Publish button (spec 2026-11-26-publish-is-deploy-design.md §Header, mockup A): the main part says what publishing
// produces and what the first environment has; the caret opens the deployed versions per environment. Publishing = delivering.
import Link from "next/link";
import { ChevronDown, GitPullRequest, Loader2, Settings2, Upload, Check } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ButtonState, PublishStatus } from "@/lib/publish/status";
import { cn } from "@/lib/utils";
import { DeployedVersionsMenu } from "./DeployedVersionsMenu";

const MAIN = "h-auto min-h-9 flex-col items-start gap-0 rounded-r-none px-3 py-1 text-left leading-tight";

function Face({ state }: { state: ButtonState }) {
  const Icon = state.working ? Loader2 : state.kind === "setup" ? Settings2 : state.kind === "pending" ? GitPullRequest : state.kind === "upToDate" ? Check : Upload;
  return (
    <>
      <span className="flex items-center gap-1.5 text-body-small font-semibold">
        <Icon aria-hidden="true" className={cn("size-4", state.working && "animate-spin")} />
        {state.label}
      </span>
      <span className="text-caption font-normal opacity-80">{state.sub}</span>
    </>
  );
}

export function PublishSplitButton({ state, status, onPublish, onStopWaiting, onOpenDeployments, testId, busy }: {
  state: ButtonState;
  status: PublishStatus;
  onPublish: () => void;
  onStopWaiting: (runId: string) => void;
  onOpenDeployments: () => void;
  testId: string;
  busy?: boolean;
}) {
  const primary = state.kind === "publish" || state.kind === "redeliver";
  const variant = primary ? "default" : "outline";
  if (state.kind === "setup") {
    return (
      <Link href={state.href ?? "#"} data-testid={testId} className={cn(buttonVariants({ variant: "outline" }), MAIN, "rounded-r-md")}>
        <Face state={state} />
      </Link>
    );
  }
  return (
    <span className="inline-flex items-stretch" data-testid={`${testId}-group`}>
      {state.kind === "pending" && state.href ? (
        <a href={state.href} target="_blank" rel="noreferrer" data-testid={testId} className={cn(buttonVariants({ variant: "outline" }), MAIN, "border-warning/50 text-warning")}>
          <Face state={state} />
        </a>
      ) : (
        <button type="button" data-testid={testId} disabled={!state.enabled || busy} onClick={onPublish} className={cn(buttonVariants({ variant }), MAIN)}>
          <Face state={state} />
        </button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          type="button" aria-label="Deployed versions" title="Deployed versions per environment" data-testid={`${testId}-environments`}
          className={cn(buttonVariants({ variant, size: "icon" }), "h-auto min-h-9 rounded-l-none border-l border-l-background/30")}
        >
          <ChevronDown aria-hidden="true" className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80">
          <DeployedVersionsMenu status={status} onStopWaiting={onStopWaiting} onOpenDeployments={onOpenDeployments} />
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
