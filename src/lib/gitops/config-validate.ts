/**
 * Cross-file rules for a tenant's `.config/*.yaml` files: references between files must resolve, and Protobuf option numbers must
 * stay unique and never be released. Pure: no I/O. Each tenant is validated on its own.
 */
import { canonicalPath } from "./canonical";
import { configPath, type ConfigFile, type ConfigKind } from "./config-files";
import type { CanonicalDocument } from "./contracts";

type Problem = { path: string; message: string };
export type KnownNames = { tiers: string[]; classifications: string[] };

/** The environments of a tenant without an environments.yaml (the Tenant column default in prisma/schema.prisma). */
export const DEFAULT_ENVIRONMENTS: readonly string[] = ["development", "staging", "production"];

/** The range protobuf reserves for an organization's own options; metadata-attribute.service.ts takes its PROTOBUF_OPTION_NUMBER_MIN/MAX from here. */
export const PROTOBUF_OPTION_RANGE = { min: 50000, max: 99999 } as const;

const group = <T>(items: T[], tenant: (item: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(tenant(item), [...(out.get(tenant(item)) ?? []), item]);
  return out;
};

function protobufNumbers(file: ConfigFile<"Attributes"> | undefined): number[] {
  if (!file) return [];
  const assigned = Object.values(file.body.attributes).flatMap((a) => (a.protobufOptionNumber === undefined ? [] : [a.protobufOptionNumber]));
  return [...assigned, ...file.body.reserved];
}

function validateTenant(tenant: string, configs: ConfigFile[], base: ConfigFile[], documents: CanonicalDocument[], known: KnownNames | undefined, root: string): Problem[] {
  const problems: Problem[] = [];
  const report = (path: string, message: string) => problems.push({ path, message });
  const one = <K extends ConfigKind>(kind: K, from = configs) => from.find((c) => c.kind === kind && !c.owner.product) as ConfigFile<K> | undefined;

  const connections = one("Connections");
  const workflows = one("Workflows");
  const governance = one("Governance");
  const environments = new Set(one("Environments")?.body.environments.map((e) => e.name) ?? DEFAULT_ENVIRONMENTS);
  const productFiles = configs.filter((c): c is ConfigFile<"ProductWorkflow"> => c.kind === "ProductWorkflow");

  const checkWorkflows = (path: string, defined: Record<string, { connection: string; environment: string }>) => {
    for (const [name, w] of Object.entries(defined)) {
      if (!connections?.body.connections[w.connection]) report(path, `Workflow ${name} uses unknown connection ${w.connection}`);
      if (!environments.has(w.environment)) report(path, `Unknown environment ${w.environment}`);
    }
  };
  if (workflows) {
    checkWorkflows(workflows.path, workflows.body.workflows);
    const fallback = workflows.body.default;
    if (fallback !== undefined && !workflows.body.workflows[fallback]) report(workflows.path, `Unknown workflow ${fallback}`);
  }
  for (const file of productFiles) {
    for (const stage of file.body.stages) if (!environments.has(stage.name)) report(file.path, `Unknown environment ${stage.name}`);
    const own = file.body.workflows ?? {};
    checkWorkflows(file.path, own);
    const chosen = file.body.workflow;
    if (chosen !== undefined && !own[chosen] && !workflows?.body.workflows[chosen]) report(file.path, `Unknown workflow ${chosen}`);
  }

  // Names are checked against `known` plus governance.yaml; offline (no `known`), only against governance.yaml, and only when it defines any.
  const nameCheck = (defined: string[], builtin: string[] | undefined) =>
    builtin === undefined && defined.length === 0 ? undefined : new Set([...(builtin ?? []), ...defined]);
  const classifications = nameCheck(Object.keys(governance?.body.classifications ?? {}), known?.classifications);
  const tiers = nameCheck(Object.keys(governance?.body.tiers ?? {}), known?.tiers);
  const dictionary = one("Dictionary");
  if (dictionary && classifications)
    for (const entry of Object.values(dictionary.body.entries))
      if (entry.classification !== undefined && !classifications.has(entry.classification)) report(dictionary.path, `Unknown classification ${entry.classification}`);
  if (tiers)
    for (const doc of documents) {
      const tier = doc.kind === "Product" ? doc.spec.record.tierName : undefined;
      if (typeof tier === "string" && !tiers.has(tier)) report(canonicalPath(root, doc), `Unknown tier ${tier}`);
    }

  const attributes = one("Attributes");
  const baseAttributes = one("Attributes", base);
  const numbers = protobufNumbers(attributes);
  const seen = new Set<number>();
  const duplicated = new Set<number>();
  for (const n of numbers) (seen.has(n) ? duplicated : seen).add(n);
  const where = attributes?.path ?? baseAttributes?.path ?? configPath(root, { tenant }, "Attributes");
  for (const n of numbers) if (n < PROTOBUF_OPTION_RANGE.min || n > PROTOBUF_OPTION_RANGE.max) report(where, `Protobuf option number ${n} must be within ${PROTOBUF_OPTION_RANGE.min}-${PROTOBUF_OPTION_RANGE.max}`);
  for (const n of duplicated) report(where, `Protobuf option number ${n} is used twice`);
  for (const n of new Set(protobufNumbers(baseAttributes))) if (!seen.has(n)) report(where, `Protobuf option number ${n} was released; move it to reserved`);
  return problems;
}

/** `base` is the same tenants' config files on the base branch. `root` is the repository base path, for level-file error paths. */
export function validateConfiguration(configs: ConfigFile[], documents: CanonicalDocument[], base: ConfigFile[] = [], known?: KnownNames, root = ""): Problem[] {
  const current = group(configs, (c) => c.owner.tenant);
  const previous = group(base, (c) => c.owner.tenant);
  const docs = group(documents, (d) => d.scope.tenantSlug);
  const tenants = new Set([...current.keys(), ...previous.keys(), ...docs.keys()]);
  return [...tenants].flatMap((t) => validateTenant(t, current.get(t) ?? [], previous.get(t) ?? [], docs.get(t) ?? [], known, root));
}
