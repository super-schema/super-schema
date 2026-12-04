import { OpenConfigDraftNotice } from "@/components/gitops/OpenConfigDraftNotice";
import { WorkflowsNav } from "@/components/custom/admin/WorkflowsNav";

/** Admin › Tenant › Workflows: how this tenant's schemas reach their destinations — environments, connections, target routing and GitOps. */
export default function WorkflowsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-space-4 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-space-6">
      <WorkflowsNav />
      <div className="flex min-w-0 flex-col gap-space-4">
        <p className="text-body-small text-muted-foreground">How this tenant&apos;s schemas move from authoring to their destinations.</p>
        <OpenConfigDraftNotice />
        {children}
      </div>
    </div>
  );
}
