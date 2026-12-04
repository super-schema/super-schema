// A Git-mode tenant keeps its schema policy and event authoring settings in `.config/governance.yaml`, and the tenant's name and description in
// its level file `<tenant>/<tenant>.tenant.yaml`. These helpers stage those edits as drafts.
import type { ChangeSet } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { validateDocument } from "@/lib/gitops/canonical";
import { GitOpsError } from "@/lib/gitops/contracts";
import type { ServiceContext } from "@/types/service-context";
import { readConfigBody, saveConfigDraft, saveLevelDraft } from "@/services/gitops/config-drafts";
import { tenantBinding } from "@/services/gitops/content-store";
import type { ConfigDraft } from "@/services/deployments/config-in-git";

/** Replace one governance setting, keeping the rest of governance.yaml (tiers, classifications and the other setting). */
export async function draftGovernanceSetting(tenantId: string, key: "schemaPolicy" | "eventAuthoring", value: Record<string, unknown>, ctx: ServiceContext): Promise<ConfigDraft> {
  const body = (await readConfigBody({ tenantId }, "Governance", ctx)) ?? {};
  return { draft: await saveConfigDraft({ tenantId, kind: "Governance", body: { ...body, [key]: JSON.parse(JSON.stringify(value)) } }, ctx) };
}

/** The tenant's name and description, edited in the indexed tenant level document and staged as that file's draft. */
export async function draftTenantDetails(tenantId: string, details: { name: string; description: string }, ctx: ServiceContext): Promise<ChangeSet> {
  const binding = await tenantBinding(tenantId);
  const row = await prisma.gitCanonicalDocument.findFirst({ where: { bindingId: binding.id, kind: "Tenant", objectId: tenantId } });
  if (!row) throw new GitOpsError("The tenant level file is not indexed yet; synchronize the repository before editing tenant details", "BOOTSTRAP_REQUIRED");
  const document = validateDocument(row.document);
  document.spec.record = { ...document.spec.record, name: details.name, description: details.description };
  return saveLevelDraft(document, ctx);
}

/** The governance settings as the author sees them: their open draft of governance.yaml, else the indexed file; undefined when the tenant has neither (or no binding yet). */
export async function draftFirstGovernance(tenantId: string, ctx: ServiceContext): Promise<{ schemaPolicy?: unknown; eventAuthoring?: unknown } | undefined> {
  try {
    return await readConfigBody({ tenantId }, "Governance", ctx);
  } catch (e) {
    if (e instanceof GitOpsError) return undefined;
    throw e;
  }
}
