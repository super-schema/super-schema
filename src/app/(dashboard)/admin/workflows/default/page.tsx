import { requirePageAccess } from "@/lib/access/page-access";
import { ProductDeploymentWorkflows } from "@/components/custom/deployments/ProductDeploymentWorkflows";

/** Admin › Workflows › Default workflow: the tenant's workflows, one of which publishing uses when a product has no default. */
export default async function WorkflowsDefaultPage() {
  await requirePageAccess();
  return <ProductDeploymentWorkflows owner={{ kind: "tenant" }} />;
}
