// A Git-mode tenant keeps a schema's package overrides in its schema level file, `<schema>/<schema>.yaml` under `codegen.packages`. Those files
// are not indexed as rows, so the draft reads the file the way submit does (through the binding's provider), merges the change into it with
// `mergeLevelFile` (keeping every other key, comment and the order) and stages the result as a change-set item with `contentOverride`.
import { parse } from "yaml";
import { GitOpsError } from "@/lib/gitops/contracts";
import { mergeLevelFile, renderLevelFile } from "@/lib/repository-layout/level-files";
import { schemaConfigPath } from "@/lib/repository-layout/paths";
import { prisma } from "@/lib/db";
import type { ServiceContext } from "@/types/service-context";
import { bindingFor, providerFor } from "@/services/gitops/settings";
import { openSet, tenantBinding } from "@/services/gitops/content-store";
import { stageItem } from "@/services/gitops/config-drafts";
import type { ConfigDraft } from "@/services/deployments/config-in-git";

export type SchemaPlace = { tenant: string; domain: string; product: string; schema: string };

const packagesIn = (content: string | undefined): Record<string, string> => {
  const raw = content === undefined ? undefined : (parse(content) as { codegen?: { packages?: Record<string, string> } } | null);
  return { ...(raw?.codegen?.packages ?? {}) };
};

/** Set (or clear, with null) one language's package in the schema's level file, as a draft in the author's change set. */
export async function draftSchemaPackage(
  args: { tenantId: string; productId: string | null; kind: "Entity" | "Event"; objectId: string; place: SchemaPlace; language: string; packageName: string | null },
  ctx: ServiceContext,
): Promise<ConfigDraft> {
  const { tenantId, productId } = args;
  const binding = productId ? (await bindingFor(productId)).binding : await tenantBinding(tenantId);
  const path = schemaConfigPath(binding.basePath || undefined, args.place);
  const cs = await openSet({ tenantId, productId: productId ?? undefined }, ctx);
  if (["MERGED", "CLOSED"].includes(cs.state)) throw new GitOpsError("This change set is closed");

  const remote = await providerFor(binding, ctx.userId);
  const sha = await remote.base(binding.branch);
  const base = (await remote.readFiles(sha, (p) => p === path))[0];
  const objectKey = `Config:SchemaPackages:${args.objectId}`;
  // Several overrides of one schema accumulate in one draft: build on the author's pending content, not on Git's.
  const pending = await prisma.changeSetItem.findUnique({ where: { changeSetId_objectKey: { changeSetId: cs.id, objectKey } } });
  const current = pending?.contentOverride ?? base?.content;

  const packages = packagesIn(current);
  if (args.packageName === null) delete packages[args.language];
  else packages[args.language] = args.packageName;
  const rendered = renderLevelFile(args.kind, Object.keys(packages).length ? { codegen: { packages } } : {});
  const content = mergeLevelFile(current, rendered, args.kind, path);
  // Nothing to change (clearing an override that is not set, with no draft): keep the author's change set as it is.
  if (!pending && content === base?.content) return { draft: cs };
  return {
    draft: await stageItem(cs, {
      objectKey,
      objectKind: "Config:SchemaPackages",
      objectId: args.objectId,
      path,
      operation: base ? "UPDATE" : "CREATE",
      document: { packages },
      content,
      base: base ? { blobSha: base.sha, document: { packages: packagesIn(base.content) } } : null,
    }),
  };
}
