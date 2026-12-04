"use client";

import { useEffect, useId, useState, type ReactNode, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  PublishEntityDialog,
  type PublishEntityDialogProps,
  type PublishPreview,
} from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/PublishEntityDialog";
import type { PublishInput } from "@/lib/entity-versioning/types";
import { blockersOfFailedPublish } from "@/lib/events/publish-blockers";
import { actionErrorText, GENERIC_ACTION_ERROR, type ActionResult } from "@/types/action-result";
import type { PreparedPlan, RunView } from "@/lib/deployments/contracts";
import { DeliveryPlanPreview, deliverLabel } from "@/components/custom/deployments/DeliveryParts";

/** A prepared delivery to review: the version it carries and its plan; `preview` null when preparing failed (`deliveryError`). */
export interface PreparedDelivery {
  label: string;
  preview: { run: RunView; plan: PreparedPlan; reused?: boolean } | null;
  deliveryError: string | null;
}

/**
 * Publish with a review: the confirm button versions the draft and prepares its delivery (`prepare`, nothing delivered); the dialog then
 * shows the PR's files and diffs, and its button delivers that plan (`confirm`: opens the PR, or adds the commit to the open one).
 */
export interface PublishReview {
  /** The first step's button, e.g. "Review PR". */
  label: string;
  prepare: (input: PublishInput) => Promise<ActionResult<PreparedDelivery>>;
  confirm: (run: RunView) => Promise<ActionResult<RunView>>;
  /** After the version was cut (step 1), whatever happens next: the page refreshes its publish state. */
  onPrepared?: () => void;
  /** After the reviewed plan was handed to delivery. */
  onDelivered?: (run: RunView, label: string) => void;
}

export interface PublishVersionButtonProps {
  subjectName: string;
  description: string;
  loadPreview: () => Promise<ActionResult<PublishPreview>>;
  publish: (input: PublishInput) => Promise<ActionResult<{ label: string }>>;
  onPublished?: (label: string) => void;
  disabled?: boolean;
  /**
   * Why the button is disabled (or its tooltip). A disabled button takes no pointer events and no focus, so its own `title` never
   * shows: the same text is also the title of the wrapper (which does receive the hover) and visible text that describes the button.
   */
  title?: string;
  testId?: string;
  /** Replaces the default button: renders the trigger, given the function that opens the dialog (the event header's split button). */
  trigger?: (open: () => void) => ReactNode;
  /** Publish = deploy: the dialog says where the version goes and offers the PR title. */
  deliversTo?: { workflow: string; environment: string };
  deliveryTitle?: { value: string; onChange: (next: string) => void };
  /** An earlier delivery's PR is still open: the dialog asks whether to add a commit to it or open a new one. */
  pullRequestChoice?: PublishEntityDialogProps["pullRequestChoice"];
  /** Set to the function that opens the dialog, for a caller elsewhere on the page (the event's Deployments tab). */
  openRef?: RefObject<(() => void) | null>;
  /** Review the prepared delivery (the PR) before it is delivered; without it, the confirm button publishes and delivers at once. */
  review?: PublishReview;
}

/** Publish button + the shared raise-only publish dialog (same UX as entities, spec §5.3 / §7.4). */
export function PublishVersionButton({
  subjectName, description, loadPreview, publish, onPublished, disabled, title, testId = "publish-version-button", trigger, deliversTo, deliveryTitle, pullRequestChoice, openRef, review,
}: PublishVersionButtonProps) {
  const router = useRouter();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<PublishPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  // Every blocker of a refused publish (the plan changed between the preview and the confirm), listed under the error line.
  const [publishBlockers, setPublishBlockers] = useState<Array<{ kind: string; message: string }>>([]);
  // Step 2 of a reviewed publish: the version is cut and its delivery prepared.
  const [prepared, setPrepared] = useState<PreparedDelivery | null>(null);
  const [delivering, setDelivering] = useState(false);
  const [deliverError, setDeliverError] = useState<string | null>(null);

  async function openDialog() {
    setOpen(true);
    setPrepared(null);
    setDeliverError(null);
    setPreview(null);
    setLoadError(null);
    setPublishError(null);
    setPublishBlockers([]);
    try {
      const r = await loadPreview();
      if (r.success) setPreview(r.data);
      else setLoadError(actionErrorText(r));
    } catch {
      // Without this the dialog would spin on "Checking changes…" forever. A rejected action may carry anything: never print the cause.
      setLoadError(GENERIC_ACTION_ERROR);
    }
  }

  useEffect(() => {
    if (!openRef) return;
    openRef.current = () => { void openDialog(); };
    return () => { openRef.current = null; };
  });

  async function prepare(input: PublishInput, step: PublishReview) {
    setPublishing(true);
    setPublishError(null);
    setPublishBlockers([]);
    try {
      const r = await step.prepare(input);
      if (!r.success) {
        setPublishError(actionErrorText(r));
        setPublishBlockers(blockersOfFailedPublish(r));
        return;
      }
      setPrepared(r.data);
      step.onPrepared?.();
      router.refresh();
    } catch {
      setPublishError(GENERIC_ACTION_ERROR);
    } finally {
      setPublishing(false);
    }
  }

  async function deliver(step: PublishReview, ready: PreparedDelivery & { preview: NonNullable<PreparedDelivery["preview"]> }) {
    setDelivering(true);
    setDeliverError(null);
    try {
      const r = await step.confirm(ready.preview.run);
      if (!r.success) {
        setDeliverError(actionErrorText(r));
        return;
      }
      setOpen(false);
      step.onDelivered?.(r.data, ready.label);
      onPublished?.(ready.label);
      router.refresh();
    } catch {
      setDeliverError(GENERIC_ACTION_ERROR);
    } finally {
      setDelivering(false);
    }
  }

  async function confirm(input: PublishInput) {
    if (review) return prepare(input, review);
    setPublishing(true);
    setPublishError(null);
    setPublishBlockers([]);
    try {
      const r = await publish(input);
      if (!r.success) {
        setPublishError(actionErrorText(r)); // message + the service's suggested fix (a CONFLICT says to reload and publish again)
        setPublishBlockers(blockersOfFailedPublish(r)); // PUBLISH_BLOCKED only: no other code's details are read
        return;
      }
      setOpen(false);
      toast.success(`Published ${subjectName} v${r.data.label}`);
      onPublished?.(r.data.label);
      router.refresh();
    } catch {
      setPublishError(GENERIC_ACTION_ERROR);
    } finally {
      // The dialog refuses to close while `isPublishing`; a thrown action must not leave it stuck.
      setPublishing(false);
    }
  }

  return (
    <>
      {trigger ? trigger(() => { void openDialog(); }) : (
      /* The wrapper is always rendered, so the button is never remounted when the hint comes and goes. */
      <span title={title} className="inline-flex items-center gap-space-2">
        {title && <span id={hintId} data-testid={`${testId}-hint`} className="text-body-small text-muted-foreground">{title}</span>}
        <Button
          variant="outline" onClick={openDialog} disabled={disabled} title={title} aria-describedby={title ? hintId : undefined}
          className="gap-1.5" data-testid={testId}
        >
          <Upload className="w-4 h-4" />
          Publish
        </Button>
      </span>
      )}
      <PublishEntityDialog
        open={open}
        entityName={subjectName}
        description={description}
        preview={preview}
        loadError={loadError}
        isPublishing={publishing || delivering}
        publishError={publishError}
        publishBlockers={publishBlockers}
        onOpenChange={setOpen}
        confirmLabel={review ? (target) => `${review.label} · v${target}` : undefined}
        step={review && prepared ? reviewStep(review, prepared) : undefined}
        onConfirm={confirm}
        deliversTo={deliversTo}
        deliveryTitle={deliveryTitle}
        pullRequestChoice={pullRequestChoice}
      />
    </>
  );

  function reviewStep(step: PublishReview, ready: PreparedDelivery) {
    const preview = ready.preview;
    const isGit = preview?.run.method === "git";
    return {
      title: isGit ? `Review PR · ${subjectName} v${ready.label}` : `Review delivery · ${subjectName} v${ready.label}`,
      description: preview
        ? `v${ready.label} is saved. Nothing is written to ${preview.run.environment} until you confirm; closing leaves the version ready to deliver from the Publish button.`
        : `v${ready.label} is saved, but its delivery could not be prepared. Publish again to retry.`,
      content: (
        <div className="flex min-w-0 flex-col gap-space-4" data-testid="publish-review">
          {preview ? <DeliveryPlanPreview run={preview.run} plan={preview.plan} /> : (
            <p role="alert" data-testid="publish-review-error" className="text-body-small text-destructive">{ready.deliveryError ?? GENERIC_ACTION_ERROR}</p>
          )}
          {deliverError && <p role="alert" data-testid="publish-deliver-error" className="text-body-small text-destructive">{deliverError}</p>}
          <div className="flex justify-end gap-space-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={delivering} data-testid="publish-review-close">
              {preview ? "Cancel" : "Close"}
            </Button>
            {preview && (
              <Button
                type="button" size="sm" data-testid="publish-deliver"
                disabled={delivering || (isGit && !!preview.plan.fileChanges?.every((f) => f.status === "unchanged"))}
                onClick={() => { void deliver(step, { ...ready, preview }); }}
              >
                {delivering ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Send className="size-4" aria-hidden="true" />}
                {deliverLabel(preview.run, preview.plan)}
              </Button>
            )}
          </div>
        </div>
      ),
    };
  }
}
