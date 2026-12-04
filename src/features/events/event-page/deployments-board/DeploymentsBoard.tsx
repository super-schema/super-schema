"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, pointerWithin, rectIntersection, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import ChevronRight from "lucide-react/icons/chevron-right";
import Loader2 from "lucide-react/icons/loader-circle";
import GitCompare from "lucide-react/icons/git-compare";
import RefreshCw from "lucide-react/icons/refresh-cw";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { buildPromotionBoard, type BoardCard, type BoardColumn, type PromotionBoard } from "@/lib/deployments/promotion-board";
import type { DeploymentWorkspace } from "@/lib/deployments/contracts";
import { getEventDeploymentWorkspaceAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";
import { defaultWorkflow, deliverableWorkflows, NoWorkflow, WorkflowMenu } from "../EventDeployments";
import { BoardCardItem } from "./BoardCard";
import { CardDrawer } from "./CardDrawer";
import { CompareEnvironments } from "./CompareEnvironments";
import { PromotionDialog } from "./PromotionDialog";

/**
 * Only the next column is enabled while dragging, so "nearest" would resolve any release (empty space, back on the origin) to it and a
 * pointer drag could only be cancelled with Esc. A pointer drag must end inside the target (or overlap it); a keyboard drag has no
 * pointer, so it moves to the nearest enabled column.
 */
export const collisionDetection: CollisionDetection = (args) => {
  if (args.pointerCoordinates) {
    const within = pointerWithin(args);
    return within.length ? within : rectIntersection(args);
  }
  return closestCenter(args);
};

const columnId = (environment: string) => `column:${environment}`;

/** The environment a drop on `overId` would promote the dragged card to, or null when the drop is not legal (not its next column, or not promotable). */
export function dropTarget(board: PromotionBoard, activeKey: string, overId: string | undefined): { card: BoardCard; target: string } | null {
  if (!overId) return null;
  for (const [index, column] of board.columns.entries()) {
    const card = column.cards.find((c) => c.key === activeKey);
    const next = board.columns[index + 1];
    if (card?.promotable.ok && next && overId === columnId(next.environment)) return { card, target: next.environment };
  }
  return null;
}

/**
 * An event's Deployments tab (spec docs/superpowers/specs/2026-12-03-event-deployments-board-design.md): the selected workflow's
 * environments as columns, a card per version delivered there, and promotion to the next environment by dropping a card or pressing its
 * button. Nothing is written until the promotion dialog is confirmed.
 */
export function DeploymentsBoard({ eventId, productId, eventName }: { eventId: string; productId: string; eventName: string }) {
  const [data, setData] = useState<DeploymentWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [chosenWorkflow, setWorkflow] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [promoting, setPromoting] = useState<{ card: BoardCard; target: string } | null>(null);
  const [openCard, setOpenCard] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  // The number of the latest load: an answer overtaken by a newer load (poll, refresh, promotion) is dropped, never shown over it.
  const latestLoad = useRef(0);
  const load = useCallback(async () => {
    const loadId = ++latestLoad.current;
    const r = await getEventDeploymentWorkspaceAction(eventId, productId);
    if (loadId !== latestLoad.current) return;
    if ("error" in r) throw new Error(r.error);
    setData(r.data); setError(null);
  }, [eventId, productId]);
  useEffect(() => {
    // Loading updates state only after the server action resolves.
    void load().catch((e: Error) => setError(e.message));
  }, [load]);

  const workflows = useMemo(() => data ? deliverableWorkflows(data) : [], [data]);
  const workflow = defaultWorkflow(workflows, chosenWorkflow);
  const board = useMemo(() => data && workflow ? buildPromotionBoard(data, workflow.id) : null, [data, workflow]);
  const pending = board?.columns.some((c) => c.cards.some((card) => card.status.tone === "yellow"));
  useEffect(() => { if (!pending) return; const timer = setInterval(() => { void load().catch(() => undefined); }, 3000); return () => clearInterval(timer); }, [pending, load]);
  const refresh = () => { setRefreshing(true); void load().catch((e: Error) => setError(e.message)).finally(() => setRefreshing(false)); };

  if (!data) return <div className="flex min-w-0 flex-col gap-3" data-testid="deployments-board">
    {error ? <><p role="alert" className="text-sm text-destructive">{error}</p><Button size="sm" variant="outline" className="self-start" onClick={refresh}><RefreshCw data-icon="inline-start" />Retry</Button></>
      : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading deployments…</p>}
  </div>;

  const draggedNext = (() => {
    if (!board || !dragging) return null;
    for (const [index, column] of board.columns.entries()) {
      const card = column.cards.find((c) => c.key === dragging);
      if (card) return card.promotable.ok ? board.columns[index + 1]?.environment ?? null : null;
    }
    return null;
  })();
  const onDragStart = (e: DragStartEvent) => setDragging(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    if (board) setPromoting(dropTarget(board, String(e.active.id), e.over ? String(e.over.id) : undefined));
  };
  const drawerCard = board?.columns.flatMap((c) => c.cards).find((c) => c.key === openCard);
  // Every run behind the card except previews, newest first; recomputed from the workspace so a refresh shows in the open drawer.
  const drawerRuns = drawerCard ? data.runs.filter((r) => r.workflowId === workflow?.id && r.status !== "PREVIEWED" && r.artifactVersion === drawerCard.sequence && r.environment === drawerCard.environment)
    .sort((x, y) => y.createdAt.localeCompare(x.createdAt)) : [];
  const targetLive = (target: string) => board?.columns.find((c) => c.environment === target)?.cards.find((c) => c.live)?.label;

  return <div className="flex min-w-0 flex-col gap-4" data-testid="deployments-board">
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <h2 className="min-w-0 truncate text-sm font-semibold">{data.subjectName ?? eventName}</h2>
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">Workflow</span>
        <WorkflowMenu workflows={workflows} workflow={workflow} data={data} onChange={setWorkflow} />
        <Button size="sm" variant="outline" aria-label="Compare environments" disabled={!board || board.columns.length < 2} onClick={() => setComparing(true)}><GitCompare data-icon="inline-start" />Compare</Button>
        <Button size="icon-sm" variant="ghost" aria-label="Refresh deployments" title="Refresh" disabled={refreshing} onClick={refresh}><RefreshCw className={refreshing ? "animate-spin" : undefined} /></Button>
      </div>
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!workflow || !board ? <NoWorkflow data={data} /> : <DndContext sensors={sensors} collisionDetection={collisionDetection} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
      <div className="flex min-w-0 items-start gap-2 overflow-x-auto pb-2">
        {board.columns.map((column, index) => <Fragment key={column.environment}>
          {index > 0 && <ChevronRight className="mt-3 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <Column column={column} dragging={dragging !== null} droppable={draggedNext === column.environment}
            // dnd-kit swallows the click that ends a drag, so a drag never opens the drawer.
            onOpen={(card) => setOpenCard(card.key)}
            onPromote={(card) => { const next = board.columns[index + 1]; if (next) setPromoting({ card, target: next.environment }); }} />
        </Fragment>)}
      </div>
    </DndContext>}
    {drawerCard && <CardDrawer eventId={eventId} productId={productId} card={drawerCard} runs={drawerRuns} canRun={data.canRun} onClose={() => setOpenCard(null)} onChanged={() => { void load().catch((e: Error) => setError(e.message)); }} />}
    {comparing && board && <CompareEnvironments eventId={eventId} productId={productId} board={board} onClose={() => setComparing(false)} />}
    {promoting && workflow && <PromotionDialog eventId={eventId} productId={productId} card={promoting.card} target={promoting.target} workflow={workflow}
      targetLiveLabel={targetLive(promoting.target)} onClose={() => setPromoting(null)} onPromoted={() => { void load().catch((e: Error) => setError(e.message)); }} />}
  </div>;
}

/** A column is a drop target only while the dragged card could be promoted into it; the others dim so the one legal target stands out. */
function Column({ column, dragging, droppable, onPromote, onOpen }: { column: BoardColumn; dragging: boolean; droppable: boolean; onPromote: (card: BoardCard) => void; onOpen: (card: BoardCard) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: columnId(column.environment), disabled: !droppable });
  const count = column.cards.length;
  return <section ref={setNodeRef} aria-label={column.environment} data-testid={`board-column-${column.environment}`} data-droppable={droppable ? "true" : "false"}
    className={cn("flex min-w-56 flex-1 basis-0 flex-col gap-2 rounded-lg border border-transparent p-2 transition-opacity",
      dragging && !droppable && "opacity-40", droppable && "border-primary bg-primary/5", droppable && isOver && "bg-primary/10")}>
    <div className="flex min-w-0 flex-col">
      <h3 className="text-sm font-semibold">{column.environment}</h3>
      <p className="truncate text-xs text-muted-foreground">{column.branch ? <><span className="font-mono">{column.branch}</span> · </> : null}<span>{count} {count === 1 ? "version" : "versions"}</span></p>
    </div>
    {column.cards.map((card) => <BoardCardItem key={card.key} card={card} onPromote={() => onPromote(card)} onOpen={() => onOpen(card)} />)}
  </section>;
}
