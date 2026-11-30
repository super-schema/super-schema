/**
 * Which deployment environments are production. A tenant marks them (`deploymentEnvironmentDetails[env].production`); an environment
 * it has not marked either way is production when it is named so ("production", "prod"). Pure and client-safe.
 */
import type { EnvironmentDetails } from "./contracts";

const PRODUCTION_NAME = /^prod(uction)?$/i;

export function isProductionEnvironment(name: string, details: EnvironmentDetails | undefined): boolean {
  const marked = details?.[name]?.production;
  return typeof marked === "boolean" ? marked : PRODUCTION_NAME.test(name.trim());
}

/** The production environments among `environments`. */
export function productionEnvironments(environments: readonly string[], details: EnvironmentDetails | undefined): string[] {
  return environments.filter((name) => isProductionEnvironment(name, details));
}

/** The refusal for a snapshot sent to a production environment. */
export function snapshotInProductionMessage(label: string, environment: string): string {
  return `v${label} is a snapshot, and ${environment} is a production environment: only released versions go to production. Release it first, or deploy it to a non-production environment (development, QA, staging).`;
}

/**
 * A workflow's promotion path: the environments in order (GitOps stages, else the tenant's), starting at the workflow's own environment,
 * the first one, where Publish delivers. Environments before it are not on this workflow's path. An unknown first environment yields
 * just itself.
 */
export function workflowPipeline(environments: readonly string[], first: string): string[] {
  const at = environments.indexOf(first);
  return at < 0 ? [first] : environments.slice(at);
}

/** The refusal for a snapshot sent past the first environment: snapshots are tested there and released on their first promotion. */
export function snapshotBeyondFirstMessage(label: string, environment: string, first: string): string {
  return `v${label} is a snapshot: only ${first} takes snapshots. Promoting it from ${first} releases it; release it first, then promote it to ${environment}.`;
}
