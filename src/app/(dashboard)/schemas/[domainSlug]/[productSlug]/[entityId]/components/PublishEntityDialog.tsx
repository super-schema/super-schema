"use client";

import { useState, type ReactNode } from "react";
import { AlertTriangle, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PublishAnalysis } from "@/lib/entity-versioning/publish-plan";
import type { BumpKind, PublishInput } from "@/lib/entity-versioning/types";
import type { PullRequestChoice } from "@/lib/publish/status";
import type { CompatibilityReport } from "@/lib/compatibility/types";
import type { EffectiveCompatibility } from "@/lib/compatibility/policy";
import type { DiffResult } from "@/services/version-history/version.types";
import { CompatibilityReportView, rowsOf, type CompatibilityRow } from "@/components/custom/compatibility/CompatibilityReportView";
import { FieldDiffTable } from "@/components/custom/compatibility/FieldDiffTable";

const BUMPS: BumpKind[] = ["PATCH", "MINOR", "MAJOR"];
const RANK: Record<BumpKind, number> = { PATCH: 0, MINOR: 1, MAJOR: 2 };
const BUMP_LABEL: Record<BumpKind, string> = { PATCH: "Patch", MINOR: "Minor", MAJOR: "Major" };

/**
 * The subset of a publish analysis the dialog renders — entity, message and event spec analyses
 * all satisfy it. `warnings` is optional because only entity publishes produce them.
 */
export type PublishPreview = Pick<
  PublishAnalysis,
  "isFirstPublish" | "latestLabel" | "suggestedBump" | "candidateLabels" | "initialLabel" | "reasons"
> & {
  blockers: ReadonlyArray<{ kind: string; message: string }>;
  warnings?: ReadonlyArray<{ kind: string; message: string }>;
  /** The field-level diff against the latest release (entities). */
  diff?: DiffResult | null;
  /** The effective compatibility mode and where it comes from. */
  policy?: EffectiveCompatibility;
  /** Format-native verdicts per target (entities). */
  formatCompatibility?: Record<string, CompatibilityReport>;
  /** Format-native verdicts as labelled rows (events: one per message payload / key / headers and format). */
  compatibility?: ReadonlyArray<CompatibilityRow>;
};

interface PublishEntityFormProps {
  entityName: string;
  preview: PublishPreview;
  isPublishing: boolean;
  publishError: string | null;
  /** Every blocker of a publish the server refused, listed under `publishError` (the plan changed after the preview). */
  publishBlockers?: ReadonlyArray<{ kind: string; message: string }>;
  /** Set when a blocker is an ambiguous reference: a button under the blockers asks which entity it means. */
  onPickReference?: () => void;
  onCancel: () => void;
  onConfirm: (input: PublishInput) => void | Promise<void>;
  /** Replaces "Publish v…" on the confirm button, given the version it produces (a reviewed publish: "Review PR · v1.1"). */
  confirmLabel?: (targetLabel: string) => string;
}

/** Dialog body: suggested bump, raise-only control (spec Q6), summary, blockers. */
export function PublishEntityForm({
  entityName,
  preview,
  isPublishing,
  publishError,
  publishBlockers = [],
  onPickReference,
  onCancel,
  onConfirm,
  confirmLabel,
}: PublishEntityFormProps) {
  const [bump, setBump] = useState<BumpKind>(preview.suggestedBump ?? "MINOR");
  const [summary, setSummary] = useState("");
  const blocked = preview.blockers.length > 0;
  const targetLabel = preview.candidateLabels ? preview.candidateLabels[bump] : preview.initialLabel;
  const compatibilityRows = preview.compatibility ? [...preview.compatibility] : rowsOf(preview.formatCompatibility);

  return (
    <div className="space-y-space-4">
      {blocked && (
        <div role="alert" data-testid="publish-blockers" className="rounded-lg border border-destructive/30 bg-destructive/5 p-space-3">
          <p className="flex items-center gap-1.5 text-body-small font-medium text-destructive">
            <AlertTriangle className="size-4" aria-hidden="true" /> Cannot publish yet
          </p>
          <ul className="mt-space-1 list-disc pl-5 text-caption text-foreground">
            {preview.blockers.map((b, i) => (
              <li key={`${b.kind}-${i}`} data-testid="publish-blocker" data-kind={b.kind}>{b.message}</li>
            ))}
          </ul>
          {onPickReference && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-space-2"
              onClick={onPickReference}
              disabled={isPublishing}
              data-testid="publish-pick-reference"
            >
              Choose the referenced entity
            </Button>
          )}
        </div>
      )}

      {(preview.warnings?.length ?? 0) > 0 && (
        <div
          data-testid="publish-warnings"
          className="rounded-lg border border-warning/30 bg-warning/5 p-space-3"
        >
          <p className="flex items-center gap-1.5 text-body-small font-medium text-warning">
            <AlertTriangle className="size-4" aria-hidden="true" /> Warnings
          </p>
          <ul className="mt-space-1 list-disc pl-5 text-caption text-foreground">
            {preview.warnings?.map((w, i) => (
              <li key={`${w.kind}-${i}`}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}

      {preview.isFirstPublish ? (
        <p data-testid="publish-first" className="text-body-small text-foreground">
          First publish of <span className="font-mono">{entityName}</span>. It becomes{" "}
          <strong>v{preview.initialLabel}</strong>.
        </p>
      ) : (
        <div className="space-y-space-2">
          <p data-testid="publish-latest" className="text-body-small text-foreground">
            Latest published: <strong>v{preview.latestLabel}</strong> · suggested bump:{" "}
            <strong>{preview.suggestedBump}</strong>
          </p>
          <div className="flex flex-wrap gap-space-2" role="radiogroup" aria-label="Version bump">
            {BUMPS.filter((kind) => kind !== "PATCH" || preview.suggestedBump === "PATCH").map((kind) => {
              // Raise-only: a bump below the suggested one is refused by the server, so it is not offered.
              const wouldLower = RANK[kind] < RANK[preview.suggestedBump ?? "MINOR"];
              return (
                <Button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={bump === kind}
                  variant={bump === kind ? "default" : "outline"}
                  size="sm"
                  disabled={wouldLower || isPublishing}
                  onClick={() => setBump(kind)}
                  data-testid={`bump-${kind.toLowerCase()}`}
                >
                  {BUMP_LABEL[kind]} · v{preview.candidateLabels?.[kind]}
                </Button>
              );
            })}
          </div>
          {preview.suggestedBump === "MAJOR" && (
            <p data-testid="publish-breaking-note" className="text-caption text-muted-foreground">
              These changes are breaking, so they can only be published as a major version.
            </p>
          )}
          {preview.reasons.length > 0 && (
            <ul data-testid="publish-reasons" className="max-h-32 list-disc overflow-y-auto pl-5 text-caption text-muted-foreground">
              {preview.reasons.map((reason, i) => (
                <li key={`${i}-${reason}`}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!preview.isFirstPublish && preview.diff && (
        <details data-testid="publish-diff" className="rounded-lg border border-border p-space-3" open={preview.diff.fields.some((f) => f.changeType !== "unchanged") && preview.diff.fields.length <= 30}>
          <summary className="cursor-pointer text-body-small font-medium">Changes since v{preview.latestLabel}</summary>
          <div className="mt-space-2"><FieldDiffTable diff={preview.diff} /></div>
        </details>
      )}

      {(preview.policy || compatibilityRows.length > 0) && (
        <div className="rounded-lg border border-border p-space-3" data-testid="publish-compatibility">
          <h3 className="mb-space-1 text-body-small font-medium">Compatibility</h3>
          <CompatibilityReportView
            policy={preview.policy}
            rows={compatibilityRows}
            emptyText={preview.isFirstPublish ? "First version: nothing to be compatible with yet." : "No published Avro, Protobuf or JSON Schema version to check against."}
          />
        </div>
      )}

      <section aria-label="Publication impact" data-testid="publish-impact" className="flex flex-col gap-space-2 rounded-lg border border-border p-space-3">
        <h3 className="text-body-small font-medium">What this publish changes</h3>
        <p className="text-body-small text-muted-foreground">
          {preview.isFirstPublish
            ? `Creates the first published contract for ${entityName}.`
            : `Creates v${targetLabel} from the saved draft as a ${BUMP_LABEL[bump].toLowerCase()} version.`}
        </p>
        <p className="text-caption text-muted-foreground">Existing published versions remain unchanged. Review consumers before adopting the new version.</p>
      </section>

      <label className="block">
        <span className="mb-1 block text-caption text-muted-foreground">Change summary (optional)</span>
        <Textarea
          data-testid="publish-change-summary"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          rows={2}
          maxLength={500}
          disabled={isPublishing}
        />
      </label>

      {publishError && (
        <p role="alert" data-testid="publish-error" className="text-body-small text-destructive">
          {publishError}
        </p>
      )}
      {publishError && publishBlockers.length > 0 && (
        <ul data-testid="publish-error-blockers" className="list-disc pl-5 text-caption text-foreground">
          {publishBlockers.map((b, i) => (
            <li key={`${b.kind}-${i}`}>{b.message}</li>
          ))}
        </ul>
      )}

      <div className="flex justify-end gap-space-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={isPublishing} data-testid="publish-cancel">
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={blocked || isPublishing}
          onClick={() =>
            onConfirm({
              bump: preview.isFirstPublish ? undefined : bump,
              changeSummary: summary.trim() || undefined,
            })
          }
          data-testid="confirm-publish"
        >
          {isPublishing ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
          {confirmLabel ? confirmLabel(targetLabel ?? "") : `Publish v${targetLabel}`}
        </Button>
      </div>
    </div>
  );
}

export interface PublishEntityDialogProps {
  /** Entity publishes may include authorized existing consumers in the impact preview. */
  consumerPreview?: ReactNode;
  onRetry?: () => void;
  open: boolean;
  entityName: string;
  /** Overrides the default explanation (entity wording) — used by message and event spec publishes. */
  description?: string;
  preview: PublishPreview | null;
  loadError: string | null;
  isPublishing: boolean;
  publishError: string | null;
  publishBlockers?: ReadonlyArray<{ kind: string; message: string }>;
  /** Set when a blocker is an ambiguous reference: see `PublishEntityForm`. */
  onPickReference?: () => void;
  /**
   * A dialog that opens over this one (the reference pick dialog). Rendered INSIDE this dialog so it is a nested dialog: clicking in it
   * or pressing Escape does not dismiss this one.
   */
  nested?: ReactNode;
  onOpenChange: (open: boolean) => void;
  onConfirm: (input: PublishInput) => void | Promise<void>;
  /** Publish = deploy: where the version is delivered (the default workflow and its first environment). */
  deliversTo?: { workflow: string; environment: string };
  /** The delivery's PR title override (Git), under "Delivery settings"; empty = the generated title. */
  deliveryTitle?: { value: string; onChange: (next: string) => void };
  /** An earlier delivery's PR is still open: add a commit to it, or open a new one. */
  pullRequestChoice?: { prNumber: number | null; prUrl: string | null; value: PullRequestChoice; onChange: (next: PullRequestChoice) => void };
  /** See `PublishEntityForm`. */
  confirmLabel?: (targetLabel: string) => string;
  /**
   * A later step of a reviewed publish (the prepared PR): replaces the form, the delivery note and the description, and widens the
   * dialog for the file tree and diffs.
   */
  step?: { title: string; description: string; content: ReactNode };
}

export function PublishEntityDialog({
  consumerPreview,
  onRetry,
  open,
  entityName,
  description,
  preview,
  loadError,
  isPublishing,
  publishError,
  publishBlockers,
  onPickReference,
  nested,
  onOpenChange,
  onConfirm,
  deliversTo,
  deliveryTitle,
  pullRequestChoice,
  confirmLabel,
  step,
}: PublishEntityDialogProps) {
  return (
    <Dialog
      open={open}
      modal
      disablePointerDismissal={isPublishing}
      onOpenChange={(next) => {
        if (!isPublishing) onOpenChange(next);
      }}
    >
      <DialogContent
        showCloseButton={!isPublishing}
        className={cn("max-h-[85dvh] overflow-y-auto", step ? "sm:max-w-5xl" : consumerPreview ? "sm:max-w-2xl" : "sm:max-w-md")}
        data-testid="publish-dialog" data-step={step ? "review" : "publish"}
      >
        <DialogHeader>
          <DialogTitle className="text-heading-3 text-foreground">{step?.title ?? `Publish ${entityName}`}</DialogTitle>
          <DialogDescription className="text-body-small text-muted-foreground">
            {step?.description ?? description ?? "Publishing freezes the current draft as an immutable version that messages and other entities can pin."}
          </DialogDescription>
        </DialogHeader>
        {step ? step.content : <>
        {deliversTo && (
          <div data-testid="publish-delivers-to" className="space-y-space-2 rounded-lg border border-border bg-muted/20 p-space-3 text-body-small">
            <p className="text-foreground">
              Delivers to <span className="font-medium">{deliversTo.environment}</span> through <span className="font-medium">{deliversTo.workflow}</span>.
              <span className="block text-caption text-muted-foreground">It counts as published once the delivery is confirmed: registered, or its pull request merged.</span>
            </p>
            {pullRequestChoice && <PullRequestChoiceField choice={pullRequestChoice} disabled={isPublishing} />}
            {deliveryTitle && (
              <details>
                <summary className="cursor-pointer text-caption text-muted-foreground">Delivery settings</summary>
                <label className="mt-space-2 block space-y-space-1">
                  <span className="block text-caption text-muted-foreground">Pull request title (optional)</span>
                  <input
                    data-testid="publish-delivery-title" maxLength={250} value={deliveryTitle.value} placeholder="Generated from the event and version"
                    onChange={(e) => deliveryTitle.onChange(e.target.value)}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-body-small"
                  />
                </label>
              </details>
            )}
          </div>
        )}
        {loadError ? (
          <div className="flex flex-col items-start gap-space-2">
            <p role="alert" className="text-body-small text-destructive">{loadError}</p>
            {onRetry && <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={isPublishing}>Retry publish preview</Button>}
          </div>
        ) : preview === null ? (
          <p className="flex items-center gap-2 text-body-small text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Checking changes…
          </p>
        ) : (
          <PublishEntityForm
            key={preview.latestLabel ?? "initial"}
            entityName={entityName}
            preview={preview}
            isPublishing={isPublishing}
            publishError={publishError}
            publishBlockers={publishBlockers}
            onPickReference={onPickReference}
            onCancel={() => onOpenChange(false)}
            onConfirm={onConfirm}
            confirmLabel={confirmLabel}
          />
        )}
        </>}
        {consumerPreview && !step && preview !== null && !loadError && (
          <section data-testid="publish-consumers" className="flex flex-col gap-space-2 border-t border-border pt-space-4">
            {consumerPreview}
            <p className="text-caption text-muted-foreground">Publishing does not update existing consumers. Pinned versions stay fixed until their references are explicitly updated.</p>
          </section>
        )}
        {nested}
      </DialogContent>
    </Dialog>
  );
}

/** Publishing while an earlier PR is open: one commit more on that PR (the default), or a new PR. */
function PullRequestChoiceField({ choice, disabled }: { choice: NonNullable<PublishEntityDialogProps["pullRequestChoice"]>; disabled: boolean }) {
  const pr = choice.prNumber !== null ? `PR #${choice.prNumber}` : "the open PR";
  const options: { value: PullRequestChoice; label: string; hint: string }[] = [
    { value: "append", label: `Add a commit to ${pr}`, hint: "Its files become this version's; reviewers keep one PR." },
    { value: "new", label: "Open a new PR", hint: `${pr} stays open on GitHub; close it there if it is no longer needed. Only the new PR is waited on.` },
  ];
  return (
    <fieldset data-testid="publish-pr-choice" className="space-y-space-1" disabled={disabled}>
      <legend className="text-caption text-muted-foreground">
        {choice.prUrl ? <a href={choice.prUrl} target="_blank" rel="noreferrer" className="text-primary underline">{pr}</a> : pr} is still open
      </legend>
      {options.map((o) => (
        <label key={o.value} className="flex cursor-pointer items-start gap-2 rounded-md p-1 hover:bg-muted/40">
          <input
            type="radio" name="publish-pr-choice" value={o.value} checked={choice.value === o.value} onChange={() => choice.onChange(o.value)}
            data-testid={`publish-pr-choice-${o.value}`} className="mt-0.5 accent-primary"
          />
          <span>
            <span className="block text-foreground">{o.label}</span>
            <span className="block text-caption text-muted-foreground">{o.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
