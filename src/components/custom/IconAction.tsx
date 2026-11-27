"use client";

// src/components/custom/IconAction.tsx
// An icon-only header action: the label is the accessible name and the tooltip (spec 2026-11-26-publish-is-deploy-design.md §Header).
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function IconAction({ label, icon, onClick, testId, pressed, disabled, className }: {
  label: string; icon: ReactNode; onClick: () => void; testId?: string; pressed?: boolean; disabled?: boolean; className?: string;
}) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button" aria-label={label} data-testid={testId} onClick={onClick} disabled={disabled}
              aria-pressed={pressed} className={cn(buttonVariants({ variant: "outline", size: "icon" }), "text-muted-foreground", className)}
            >
              {icon}
            </button>
          }
        />
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
