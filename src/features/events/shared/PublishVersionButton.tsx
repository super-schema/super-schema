"use client";

import { useEffect, useId, useState, type ReactNode, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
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
}

/** Publish button + the shared raise-only publish dialog (same UX as entities, spec §5.3 / §7.4). */
export function PublishVersionButton({
  subjectName, description, loadPreview, publish, onPublished, disabled, title, testId = "publish-version-button", trigger, deliversTo, deliveryTitle, pullRequestChoice, openRef,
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

  async function openDialog() {
    setOpen(true);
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

  async function confirm(input: PublishInput) {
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
        isPublishing={publishing}
        publishError={publishError}
        publishBlockers={publishBlockers}
        onOpenChange={setOpen}
        onConfirm={confirm}
        deliversTo={deliversTo}
        deliveryTitle={deliveryTitle}
        pullRequestChoice={pullRequestChoice}
      />
    </>
  );
}
