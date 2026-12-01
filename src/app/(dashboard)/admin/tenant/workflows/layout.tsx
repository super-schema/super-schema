import { WorkflowsNav } from "@/components/custom/admin/WorkflowsNav";

/** Admin › Tenant › Workflows: how this tenant's schemas reach their destinations — environments, connections, target routing and GitOps. */
export default function WorkflowsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-space-4">
      <p className="text-body-small text-muted-foreground">How this tenant&apos;s schemas move from authoring to their destinations.</p>
      <WorkflowsNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
