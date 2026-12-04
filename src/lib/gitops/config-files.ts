/**
 * Configuration in Git: `<level>/.config/*.yaml` files carry a Git-mode tenant's configuration (environments, connections, workflows,
 * governance, attributes, dictionary, webhooks; per product, its workflow). Each file is `apiVersion` + `kind` + body. Secrets never
 * appear: bodies hold `credentialRef` / `secretRef` names only. Pure: no I/O.
 */
import { parse, stringify } from "yaml";
import { z } from "zod";
import { stable } from "./canonical";
import { GitOpsError, StageSchema, TargetSchema, basePath, branch } from "./contracts";
import { domainDir, productDir, tenantDir } from "@/lib/repository-layout/paths";

export const CONFIG_KINDS = ["Environments", "Connections", "Workflows", "Governance", "Attributes", "Dictionary", "Webhooks", "ProductWorkflow"] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

export const CONFIG_FILE_NAMES: Record<ConfigKind, string> = {
  Environments: "environments.yaml",
  Connections: "connections.yaml",
  Workflows: "workflows.yaml",
  Governance: "governance.yaml",
  Attributes: "attributes.yaml",
  Dictionary: "dictionary.yaml",
  Webhooks: "webhooks.yaml",
  ProductWorkflow: "workflow.yaml",
};

export const LEVEL_CONFIG_KINDS: { tenant: readonly ConfigKind[]; product: readonly ConfigKind[] } = {
  tenant: ["Environments", "Connections", "Workflows", "Governance", "Attributes", "Dictionary", "Webhooks"],
  product: ["ProductWorkflow"],
};

export const CONFIG_DIR = ".config";
const API_VERSION = "superschema.io/v1";

const name = z.string().min(1).max(200);
const json = z.json();
const jsonRecord = z.record(z.string(), z.json());
/** A URL may not carry credentials (`https://user:pass@host`): they would be committed to Git, and deliveries refuse such a URL anyway. */
export const hasUserinfo = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.username !== "" || url.password !== "";
  } catch {
    return false;
  }
};
const urlWithoutUserinfo = z.string().url().refine((v) => !hasUserinfo(v), "URL must not contain credentials (user:password@); reference a tenant secret instead");
const named = <T extends z.ZodType>(value: T) => z.record(name, value);

const WorkflowSchema = z
  .object({ connection: name, environment: name, targets: z.array(z.string().min(1)), settings: jsonRecord })
  .strict();
const display = {
  displayColor: z.string(),
  bgColor: z.string(),
  textColor: z.string(),
  description: z.string().optional(),
  sortOrder: z.number().int().optional(),
};
const workflows = { workflows: named(WorkflowSchema), default: name.optional() };

const BODIES = {
  Environments: z
    .object({ environments: z.array(z.object({ name, details: jsonRecord.optional() }).strict()) })
    .strict(),
  Connections: z
    .object({ connections: named(z.object({ method: z.string().min(1), config: jsonRecord, credentialRef: name.optional() }).strict()) })
    .strict(),
  Workflows: z.object({ ...workflows, targetMethods: jsonRecord.optional(), gitDefaults: jsonRecord.optional() }).strict(),
  Governance: z
    .object({
      tiers: named(z.object(display).strict()).optional(),
      classifications: named(z.object({ ...display, classNumber: z.number().int().min(1).max(5) }).strict()).optional(),
      schemaPolicy: jsonRecord.optional(),
      eventAuthoring: jsonRecord.optional(),
    })
    .strict(),
  Attributes: z
    .object({
      attributes: z.record(
        z.string().regex(/^x-/),
        z
          .object({
            label: z.string(),
            description: z.string().optional(),
            valueSchema: json,
            targets: z.array(z.string()),
            scope: z.string().optional(),
            placement: z.string().optional(),
            derive: json.optional(),
            requiredWhen: z.string().optional(),
            pack: z.string().optional(),
            protobufOptionNumber: z.number().int().optional(),
          })
          .strict(),
      ),
      reserved: z.array(z.number().int()),
    })
    .strict(),
  Dictionary: z
    .object({
      entries: named(
        z
          .object({
            aliases: z.array(z.string()).optional(),
            type: z.string().min(1),
            description: z.string().optional(),
            classification: z.string().optional(),
            attributes: jsonRecord.optional(),
            concept: z.string().optional(),
            precision: z.number().int().optional(),
            scale: z.number().int().optional(),
            maxLength: z.number().int().optional(),
          })
          .strict(),
      ),
    })
    .strict(),
  Webhooks: z
    .object({ webhooks: named(z.object({ url: urlWithoutUserinfo, events: z.array(z.string()), active: z.boolean(), secretRef: name.optional() }).strict()) })
    .strict(),
  ProductWorkflow: z
    .object({
      stages: z.array(StageSchema),
      targets: z.array(TargetSchema),
      workflow: name.optional(),
      workflows: named(WorkflowSchema).optional(),
      repository: z
        .object({ url: urlWithoutUserinfo, installationId: z.string().regex(/^\d+$/), branch, basePath })
        .strict()
        .optional(),
    })
    .strict(),
} satisfies Record<ConfigKind, z.ZodType>;

export type ConfigBodies = { [K in ConfigKind]: z.infer<(typeof BODIES)[K]> };
export type ConfigOwner = { tenant: string; domain?: string; product?: string };
export type ConfigFile<K extends ConfigKind = ConfigKind> = { kind: K; owner: ConfigOwner; path: string; body: ConfigBodies[K] };

export function configPath(base: string, owner: ConfigOwner, kind: ConfigKind): string {
  const root = base || undefined;
  const dir = owner.product
    ? productDir(root, { tenant: owner.tenant, domain: owner.domain ?? "", product: owner.product })
    : owner.domain
      ? domainDir(root, { tenant: owner.tenant, domain: owner.domain })
      : tenantDir(root, owner);
  return `${dir}/${CONFIG_DIR}/${CONFIG_FILE_NAMES[kind]}`;
}

/** The level and owner slugs of a `*.yaml` directly under a level's `.config/`, or undefined for any other path. */
function locate(base: string, path: string): { level: "tenant" | "domain" | "product"; owner: ConfigOwner; file: string } | undefined {
  const prefix = base ? `${base}/` : "";
  if (prefix && !path.startsWith(prefix)) return undefined;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length < 3 || parts.length > 5 || parts.some((p) => !p)) return undefined;
  const file = parts[parts.length - 1];
  if (parts[parts.length - 2] !== CONFIG_DIR || !file.endsWith(".yaml")) return undefined;
  const dirs = parts.slice(0, -2);
  return { level: (["tenant", "domain", "product"] as const)[dirs.length - 1], owner: { tenant: dirs[0], domain: dirs[1], product: dirs[2] }, file };
}

/** Any `*.yaml` directly under a level's `.config/`, so unknown names reach the parser and fail loudly. */
export const isConfigPath = (base: string, path: string): boolean => locate(base, path) !== undefined;

/** Key names that hold secrets, after dropping case and `-`, `_`, space separators. `...Ref` keys (credentialRef, secretRef) are references. */
const SECRET_KEY = /password|passwd|passphrase|token|secret|privatekey|apikey|credential/;
const normalizeKey = (key: string) => key.toLowerCase().replace(/[-_ ]/g, "");
const isRef = (key: string) => normalizeKey(key).endsWith("ref");
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const holdsString = (v: unknown): boolean =>
  typeof v === "string" || (!!v && typeof v === "object" && Object.values(v).some(holdsString));

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** The dotted path of the first PEM private key anywhere in `value` (never the key itself), or undefined. */
function findPem(value: unknown, trail: string[] = []): string | undefined {
  if (typeof value === "string") return PEM.test(value) ? trail.join(".") : undefined;
  if (!value || typeof value !== "object") return undefined;
  for (const [k, v] of Object.entries(value)) {
    const found = findPem(v, [...trail, k]);
    if (found) return found;
  }
  return undefined;
}
/** The dotted path of the first secret-named key holding a string, or undefined. Booleans, numbers and null under a secret-named key are flags, not secrets. */
function findSecretKey(value: unknown, trail: string[]): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  for (const [k, v] of Object.entries(value)) {
    const here = [...trail, k];
    if (SECRET_KEY.test(normalizeKey(k)) && !isRef(k) && holdsString(v)) return here.join(".");
    const found = findSecretKey(v, here);
    if (found) return found;
  }
  return undefined;
}

/**
 * The parts of a body where credentials could be pasted, as free-form JSON. Entry names of name-keyed maps (a classification
 * `SECRET`, a dictionary entry `accessToken`) are the user's, never field names, so they are not checked.
 */
function freeForm(kind: ConfigKind, body: Record<string, unknown>): [string[], unknown][] {
  const entries = (key: string) => (isObject(body[key]) ? Object.entries(body[key] as object) : []);
  const out: [string[], unknown][] = [];
  const settingsOf = (key: string) => entries(key).flatMap(([n, w]) => (isObject(w) ? [[[key, n, "settings"], w.settings] as [string[], unknown]] : []));
  if (kind === "Connections") for (const [n, c] of entries("connections")) if (isObject(c)) out.push([["connections", n, "config"], c.config]);
  if (kind === "Webhooks") for (const [n, w] of entries("webhooks")) out.push([["webhooks", n], w]);
  if (kind === "Workflows") out.push(...settingsOf("workflows"), [["targetMethods"], body.targetMethods], [["gitDefaults"], body.gitDefaults]);
  if (kind === "ProductWorkflow") out.push(...settingsOf("workflows"));
  if (kind === "Environments" && Array.isArray(body.environments))
    body.environments.forEach((e, i) => { if (isObject(e)) out.push([["environments", String(i), "details"], e.details]); });
  return out;
}
function findSecret(kind: ConfigKind, body: Record<string, unknown>): string | undefined {
  for (const [trail, value] of freeForm(kind, body)) {
    const found = findSecretKey(value, trail);
    if (found) return found;
  }
  return findPem(body);
}

/** A YAML syntax error as position only: the library's message carries a code frame of the source line, which may hold a secret. */
export function yamlSyntaxMessage(e: unknown): string {
  const pos = (e as { linePos?: { line: number; col: number }[] }).linePos?.[0];
  return pos ? `Invalid YAML at line ${pos.line}, column ${pos.col}` : "Invalid YAML";
}

export function parseConfigFile(base: string, path: string, text: string): ConfigFile {
  const where = locate(base, path);
  if (!where) throw new GitOpsError(`${path} is not a configuration file path`);
  if (where.level === "domain") throw new GitOpsError("Domains have no .config files");
  const kind = CONFIG_KINDS.find((k) => CONFIG_FILE_NAMES[k] === where.file);
  if (!kind) throw new GitOpsError(`Unknown configuration file ${where.file}`);
  if (!LEVEL_CONFIG_KINDS[where.level].includes(kind)) throw new GitOpsError(`${where.file} is not allowed at ${where.level} level`);
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new GitOpsError(`${where.file} is invalid: ${yamlSyntaxMessage(e)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new GitOpsError(`${where.file} must be a mapping`);
  const { apiVersion, kind: declared, ...rest } = raw as Record<string, unknown>;
  if (apiVersion !== API_VERSION) throw new GitOpsError(`${where.file} must have apiVersion ${API_VERSION}`);
  if (declared !== kind) throw new GitOpsError(`File ${where.file} must have kind ${kind}`);
  const secret = findSecret(kind, rest);
  if (secret) throw new GitOpsError(`Config files must not contain secret values (${secret}); use ${kind === "Webhooks" ? "secretRef" : "credentialRef"}`);
  const parsed = BODIES[kind].safeParse(rest);
  if (!parsed.success) {
    const issue = parsed.error.issues.map((i) => `${[...i.path, ...("keys" in i && Array.isArray(i.keys) ? i.keys : [])].join(".") || "(root)"}: ${i.message}`);
    throw new GitOpsError(`${where.file} is invalid: ${issue.join("; ")}`);
  }
  const owner: ConfigOwner = { tenant: where.owner.tenant };
  if (where.owner.domain) owner.domain = where.owner.domain;
  if (where.owner.product) owner.product = where.owner.product;
  return { kind, owner, path, body: parsed.data } as ConfigFile;
}

export function serializeConfigFile(file: Pick<ConfigFile, "kind" | "body">): string {
  return stringify(stable({ apiVersion: API_VERSION, kind: file.kind, ...file.body }));
}
