"use client";

import { useDraggable } from "@dnd-kit/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DeliveryStatusChip } from "@/components/custom/deployments/DeliveryStatusChip";
import type { BoardCard } from "@/lib/deployments/promotion-board";

/** "2d ago" style age; coarse on purpose, the full timestamp is on the PR. */
export function relativeTime(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/**
 * The one-line detail under the label: check progress while the PR is open; once it is in, who put it there and when. A Git PR is
 * "merged" at GitHub's merge time; registry and API deliveries are never merged, so they say "delivered" at the run's creation.
 */
function detailLine(card: BoardCard): string | null {
  const { run, status } = card;
  const checks = run.receipt?.checks;
  const by = (text: string) => [text, run.actorName].filter(Boolean).join(" · ");
  if (run.method !== "git") return run.status === "SUCCEEDED" ? by(`delivered ${relativeTime(run.createdAt)}`) : null;
  if (run.receipt?.state === "merged") {
    return run.receipt.mergedAt ? by(`merged ${relativeTime(run.receipt.mergedAt)}`) : by(`delivered ${relativeTime(run.createdAt)}`);
  }
  if (status.tone !== "grey" && checks && checks.passed + checks.failed + checks.pending > 0) {
    return `${checks.passed}/${checks.passed + checks.failed + checks.pending} checks`;
  }
  return null;
}

/**
 * One version on one environment. Only a promotable card can be dragged (pointer or keyboard); every other card says why it cannot move
 * in its tooltip. The Promote button does what dropping does, for touch and for people who would rather not drag.
 */
export function BoardCardItem({ card, onPromote, onOpen }: { card: BoardCard; onPromote: () => void; onOpen: () => void }) {
  const draggable = card.promotable.ok;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id: card.key, disabled: !draggable });
  const detail = detailLine(card);
  const prNumber = card.run.receipt?.prNumber;
  const url = card.run.receipt?.url;
  return <div ref={(node) => { setNodeRef(node); setActivatorNodeRef(node); }} {...(draggable ? { ...attributes, ...listeners } : { "aria-disabled": true })}
    onClick={onOpen} data-testid={`board-card-${card.sequence}-${card.environment}`} title={card.promotable.ok ? undefined : card.promotable.reason}
    className={cn("flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-card p-3 text-sm shadow-sm outline-none transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring",
      draggable && "cursor-grab", !draggable && card.deadEnd && "opacity-70", isDragging && "opacity-50")}>
    <div className="flex min-w-0 items-center justify-between gap-2">
      <span className="min-w-0 truncate font-mono font-medium">{card.label}</span>
      <DeliveryStatusChip status={card.status} />
    </div>
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      {prNumber && (url?.startsWith("https://")
        ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-primary underline" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>#{prNumber}</a>
        : <span>#{prNumber}</span>)}
      {prNumber && detail && <span aria-hidden="true">·</span>}
      {detail && <span>{detail}</span>}
    </p>
    {card.next && <p className="text-xs text-muted-foreground">{card.next.state === "merged" ? `promoted to ${card.next.environment}` : `PR open on ${card.next.environment}`}</p>}
    {draggable && <Button type="button" size="sm" variant="outline" className="self-start" data-testid={`promote-${card.sequence}-${card.environment}`}
      onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onPromote(); }}>Promote →</Button>}
    {/* A draggable card uses Enter and Space to start a drag, so keyboard users open the details from here. */}
    <Button type="button" size="sm" variant="ghost" className="self-start" aria-label={`Details of ${card.label}`}
      onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onOpen(); }}>Details</Button>
  </div>;
}
