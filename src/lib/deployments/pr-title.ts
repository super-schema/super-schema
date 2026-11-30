/**
 * The default PR title: `<entity or event name>: <version> → <environment>`, the version being the one the PR carries (its destination
 * version). Shared by the deployment pages and the server so the visible default is the submitted title.
 */
export function generatedGitPrTitle(input: { name: string; version: string; environment: string }): string {
  return `${input.name}: ${input.version} → ${input.environment}`.slice(0, 250);
}
