"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { PublishAnalysis, PublishBlocker } from "@/lib/entity-versioning/publish-plan";
import { getPublishPreviewAction } from "../version-actions";

/** Check the saved draft without opening the publish or reference-picking dialogs. */
export function usePublishEligibility(entityId: string, revision: object, enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ entityId, revision, enabled, attempt }), [entityId, revision, enabled, attempt]);
  const [result, setResult] = useState<{
    request: typeof request;
    blockers: PublishBlocker[];
    nextLabel: string | null;
    error: string | null;
  } | null>(null);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  useEffect(() => {
    if (!request.enabled) return;
    let cancelled = false;
    async function check() {
      try {
        const response = await getPublishPreviewAction(request.entityId);
        if (cancelled) return;
        setResult("error" in response
          ? { request, blockers: [], nextLabel: null, error: response.error }
          : { request, blockers: response.preview.blockers, nextLabel: nextVersionLabel(response.preview), error: null });
      } catch {
        if (!cancelled) setResult({ request, blockers: [], nextLabel: null, error: "Could not check whether this entity can be published." });
      }
    }
    void check();
    return () => { cancelled = true; };
  }, [request]);

  const current = result?.request === request ? result : null;
  return {
    checking: enabled && current === null,
    blockers: current?.blockers ?? [],
    /** The label the saved draft would publish as at the suggested bump. */
    nextLabel: current?.nextLabel ?? null,
    error: current?.error ?? null,
    retry,
  };
}

/** The label a publish at the suggested bump would produce: the first snapshot before any release. */
function nextVersionLabel(preview: PublishAnalysis): string {
  if (preview.isFirstPublish || !preview.candidateLabels) return preview.openSnapshotLabel ?? preview.initialLabel;
  return preview.candidateLabels[preview.suggestedBump ?? "MINOR"];
}
