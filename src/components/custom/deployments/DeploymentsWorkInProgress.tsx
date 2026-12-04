import Rocket from "lucide-react/icons/rocket";

/**
 * The Deployments tab of an entity or event, still to be designed. Publishing opens a PR; the repository's own pipeline deploys once it
 * merges. This tab will follow those deployments.
 */
export function DeploymentsWorkInProgress({ subjectName }: { subjectName: string }) {
  return (
    <div data-testid="deployments-wip" className="flex flex-col items-start gap-space-2 rounded-lg border border-dashed border-border p-space-6">
      <span className="inline-flex items-center gap-space-2 text-body font-medium text-foreground">
        <Rocket className="size-4 text-muted-foreground" aria-hidden="true" /> Deployments
        <span className="rounded-md border border-border px-1.5 py-0.5 text-caption font-normal text-muted-foreground">Work in progress</span>
      </span>
      <p className="max-w-prose text-body-small text-muted-foreground">
        Publishing {subjectName} opens a pull request. After it merges, the repository&apos;s pipeline deploys it. This tab will show those
        deployments per environment.
      </p>
    </div>
  );
}
