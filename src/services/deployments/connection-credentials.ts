// src/services/deployments/connection-credentials.ts
// The credentials a delivery (or a PR status check) uses for a connection: the stored secret, or for the local GitOps development
// process its token, limited to the development repository. Shared by the deployment service and the PR confirmation.
import type { DeploymentConnection } from "@/generated/prisma/client";
import { openSecret } from "@/lib/crypto/secret-box";
import { ConnectionConfigSchema, CredentialsSchema, DeliveryError, type Credentials } from "@/lib/deployments/contracts";
import { parseRepository } from "@/lib/deployments/github";
import { getGitOpsDevelopmentAuth } from "@/lib/gitops/config.mjs";
import { userProvider } from "@/services/gitops/settings";
import { resolveTenantSecret } from "@/services/tenant-secret.service";

export const CONNECTION_SECRET_FIELD = "DeploymentConnection.credentials" as const;

/** The credentials JSON: the tenant secret the connection names (Git-mode tenants), else the sealed column; a connection with neither cannot deliver. */
async function storedCredentials(row: DeploymentConnection): Promise<string> {
  if (row.credentialRef !== null) return resolveTenantSecret(row.tenantId, row.credentialRef);
  if (row.credentials === null) throw new DeliveryError(`Connection ${row.name} has no stored credentials`);
  return openSecret(row.credentials, CONNECTION_SECRET_FIELD);
}

/** The stored credential's kind, without building the credentials (a development connection is managed elsewhere). */
export const storedAuthType = async (row: DeploymentConnection): Promise<string> => JSON.parse(await storedCredentials(row)).authType;

export async function credentialsOf(row: DeploymentConnection, userId: string, destinationUrl?: string): Promise<Credentials> {
  const stored = JSON.parse(await storedCredentials(row));
  if (stored.authType !== "gitops-development") return CredentialsSchema.parse(stored);
  const development = getGitOpsDevelopmentAuth();
  if (!development || row.method !== "git") throw new DeliveryError("Start the configured local GitOps development process to use this connection");
  const repositoryUrl = ConnectionConfigSchema.parse(row.config).url;
  // The development credential only ever talks to the development repository: the connection's own and any delivery destination.
  for (const url of [repositoryUrl, destinationUrl])
    if (url && parseRepository(url).web.toLowerCase() !== development.repositoryUrl.toLowerCase())
      throw new DeliveryError("The development credential cannot deliver to a different repository");
  await userProvider({ tenantId: row.tenantId, repositoryUrl, installationId: "0" }, userId);
  return { authType: "bearer", token: development.token };
}
