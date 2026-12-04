// src/services/deployments/connection-credentials.ts
// The credentials a delivery (or a PR status check) uses for a connection: the stored secret, or for the local GitOps development
// process its token, limited to the development repository. Shared by the deployment service and the PR confirmation.
import type { DeploymentConnection } from "@/generated/prisma/client";
import { openSecret } from "@/lib/crypto/secret-box";
import { ConnectionConfigSchema, CredentialsSchema, DeliveryError, type Credentials } from "@/lib/deployments/contracts";
import { parseRepository } from "@/lib/deployments/github";
import { getGitOpsDevelopmentAuth } from "@/lib/gitops/config.mjs";
import { userProvider } from "@/services/gitops/settings";

export const CONNECTION_SECRET_FIELD = "DeploymentConnection.credentials" as const;

/** The stored credentials; a connection with none (it names a tenant secret instead) cannot deliver yet. */
function storedCredentials(row: DeploymentConnection): string {
  if (row.credentials === null) throw new DeliveryError(`Connection ${row.name} has no stored credentials`);
  return row.credentials;
}

/** The stored credential's kind, without resolving it (a development connection is managed elsewhere). */
export const storedAuthType = (row: DeploymentConnection): string => JSON.parse(openSecret(storedCredentials(row), CONNECTION_SECRET_FIELD)).authType;

export async function credentialsOf(row: DeploymentConnection, userId: string, destinationUrl?: string): Promise<Credentials> {
  const stored = JSON.parse(openSecret(storedCredentials(row), CONNECTION_SECRET_FIELD));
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
