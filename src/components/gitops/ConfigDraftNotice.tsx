import type { ChangeSet } from "@/generated/prisma/client";
import { Badge } from "@/components/ui/badge";

type Props = { draft: Pick<ChangeSet, "state" | "prUrl" | "prNumber"> | null };

/**
 * The notice on a configuration screen of a Git-mode tenant: what was saved is a draft in a change set, not yet in force. Shows the pull
 * request (link and state) once the change set has one; renders nothing when there is no draft. Server- and client-safe (no hooks).
 */
export function ConfigDraftNotice({ draft }: Props) {
  if (!draft) return null;
  const merged = draft.state === "MERGED";
  return (
    <div role="status" data-testid="config-draft-notice" className="flex flex-wrap items-center gap-space-2 rounded-lg border border-border bg-muted/40 px-space-4 py-space-3 text-sm">
      <span>Saved as a draft. Changes take effect after the pull request merges.</span>
      {draft.prUrl ? (
        <>
          <a href={draft.prUrl} target="_blank" rel="noreferrer" className="text-primary underline">
            {draft.prNumber ? `Pull request #${draft.prNumber}` : "Pull request"}
          </a>
          <Badge variant={merged ? "success" : "secondary"}>{draft.state}</Badge>
        </>
      ) : (
        <Badge variant="secondary">Not submitted</Badge>
      )}
    </div>
  );
}
