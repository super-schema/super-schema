import { requirePageAccess } from "@/lib/access/page-access";
import { CodeGeneratorSettings } from "@/components/custom/deployments/CodeGeneratorSettings";

export default async function WorkflowsCodegenPage() {
  await requirePageAccess();
  return <CodeGeneratorSettings />;
}
