import { requirePageAccess } from "@/lib/access/page-access";
import { CodeGeneratorSettings } from "@/components/custom/deployments/CodeGeneratorSettings";

/** Admin › Emitters › Code generation: one setting for every tenant (platform administrators; the Emitters tab is theirs). */
export default async function EmittersCodegenPage() {
  await requirePageAccess();
  return <CodeGeneratorSettings />;
}
