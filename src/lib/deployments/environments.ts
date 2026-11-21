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
