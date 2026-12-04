// A Git-mode tenant keeps its webhook endpoints in `.config/webhooks.yaml`, keyed by name. The signing secret never goes to Git: its value is a
// tenant secret, and the file names it with `secretRef`.
import crypto from "node:crypto";
import type { ConfigBodies } from "@/lib/gitops/config-files";
import { GitOpsError } from "@/lib/gitops/contracts";
import type { ServiceContext } from "@/types/service-context";
import { readConfigBody, requireIndexedRepository, saveConfigDraft } from "@/services/gitops/config-drafts";
import { secretNameFor, takenSecretNames, type ConfigDraft } from "@/services/deployments/config-in-git";
import { setTenantSecret } from "@/services/tenant-secret.service";

type WebhooksBody = ConfigBodies["Webhooks"];
export type WebhookFileEntry = WebhooksBody["webhooks"][string];

const read = async (tenantId: string, ctx: ServiceContext): Promise<WebhooksBody> => ({ webhooks: { ...((await readConfigBody({ tenantId }, "Webhooks", ctx))?.webhooks ?? {}) } });
const save = async (tenantId: string, body: WebhooksBody, ctx: ServiceContext): Promise<ConfigDraft> => ({ draft: await saveConfigDraft({ tenantId, kind: "Webhooks", body }, ctx) });

/** The file's entry for a webhook row (by its name), or undefined when the file (or the author's draft) no longer has it. */
export async function webhookEntry(tenantId: string, name: string | null, ctx: ServiceContext): Promise<{ entry: WebhookFileEntry; file: WebhooksBody } | undefined> {
  if (!name) return undefined;
  const file = await read(tenantId, ctx);
  const entry = file.webhooks[name];
  return entry ? { entry, file } : undefined;
}

/** Add a webhook: a new signing secret is stored as the tenant secret `webhook-<name>` (made unique), and returned once. */
export async function draftWebhookCreate(
  args: { tenantId: string; name: string | undefined; url: string; events: string[]; active: boolean },
  ctx: ServiceContext,
): Promise<ConfigDraft & { secret: string }> {
  const { tenantId, name } = args;
  await requireIndexedRepository(tenantId);
  if (!name) throw new GitOpsError("A webhook needs a name in a Git-stored tenant");
  const file = await read(tenantId, ctx);
  if (name in file.webhooks) throw new GitOpsError(`A webhook named "${name}" already exists`);
  const secretRef = secretNameFor(`webhook-${name}`, await takenSecretNames(tenantId, ctx));
  const secret = crypto.randomBytes(32).toString("hex");
  // The value is stored now; the file only names it.
  await setTenantSecret(tenantId, secretRef, secret, ctx);
  const draft = await save(tenantId, { webhooks: { ...file.webhooks, [name]: { url: args.url, events: args.events, active: args.active, secretRef } } }, ctx);
  return { ...draft, secret };
}

export async function draftWebhookChange(
  args: { tenantId: string; name: string; file: WebhooksBody; entry: WebhookFileEntry; patch: { url?: string; events?: string[]; active?: boolean } },
  ctx: ServiceContext,
): Promise<ConfigDraft> {
  const { patch, entry } = args;
  const next: WebhookFileEntry = {
    url: patch.url ?? entry.url,
    events: patch.events ?? entry.events,
    active: patch.active ?? entry.active,
    secretRef: entry.secretRef,
  };
  return save(args.tenantId, { webhooks: { ...args.file.webhooks, [args.name]: next } }, ctx);
}

/** Remove a webhook from the file. Its secret stays in the tenant's secrets (delete it there). */
export async function draftWebhookDelete(args: { tenantId: string; name: string; file: WebhooksBody }, ctx: ServiceContext): Promise<ConfigDraft> {
  const { [args.name]: _removed, ...rest } = args.file.webhooks;
  return save(args.tenantId, { webhooks: rest }, ctx);
}
