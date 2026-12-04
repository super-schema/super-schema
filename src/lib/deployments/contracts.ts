import { COMPATIBILITY_MODES, type CompatibilityMode } from "@/lib/compatibility/types";
import { z } from "zod";
import type { TargetMethodMappings } from "./target-methods";
import { branch as gitBranch } from "@/lib/gitops/contracts";
import { CodegenSelectionSchema } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";
import type { PayloadKind } from "@/lib/event-specs/schema-format";
import { layoutNameProblem } from "@/lib/repository-layout/layout-name";

export const METHODS = ["git", "http", "registry"] as const;
export type DeploymentMethod = typeof METHODS[number];
const identifier = z.string().min(1).max(128);
export const segment = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use a lowercase kebab-case identifier");
/** A schema directory: an entity slug or an event name, exactly as written (`layoutName`). */
export const schemaSegment = z.string().superRefine((s, ctx) => { const problem = layoutNameProblem(s); if (problem) ctx.addIssue({ code: "custom", message: problem }); });
export const contractVersion = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:_snapshot)?$/, "Use a semantic version, such as 1.0.0_snapshot");

export const CredentialsSchema = z.object({
  authType: z.enum(["none", "bearer", "basic", "github-app"]).default("none"),
  token: z.string().max(16000).optional(),
  username: z.string().max(500).optional(),
  password: z.string().max(16000).optional(),
  appId: z.string().max(128).optional(),
  installationId: z.string().max(128).optional(),
  privateKey: z.string().max(32000).optional(),
  signingSecret: z.string().max(16000).optional(),
}).strict().superRefine((c, ctx) => {
  if (c.authType === "bearer" && !c.token) ctx.addIssue({ code: "custom", message: "A bearer token is required" });
  if (c.authType === "basic" && (!c.username || !c.password)) ctx.addIssue({ code: "custom", message: "A username and password are required" });
  if (c.authType === "github-app" && (!c.appId || !c.installationId || !c.privateKey)) ctx.addIssue({ code: "custom", message: "App ID, installation ID and private key are required" });
});
export type Credentials = z.infer<typeof CredentialsSchema>;

export const ConnectionConfigSchema = z.object({
  url: z.string().url().max(2000),
  baseBranch: z.string().min(1).max(200).default("main"),
  gitRoot: z.string().max(400).refine((s) => !s.startsWith("/") && !s.endsWith("/") && !s.includes("\\") && s.split("/").every((p) => p !== "." && p !== ".." && (p !== "" || s === "")), "Use a safe repository root").optional(),
  supportsIdempotency: z.boolean().default(false),
}).strict();
export type ConnectionConfig = z.infer<typeof ConnectionConfigSchema>;
export const SaveConnectionSchema = z.object({
  id: identifier.optional(),
  name: z.string().trim().min(1).max(100),
  method: z.enum(METHODS),
  config: ConnectionConfigSchema,
  credentials: CredentialsSchema.optional(),
  active: z.boolean().default(true),
}).strict();
export type SaveConnection = z.input<typeof SaveConnectionSchema>;

/** Registry subject naming (`subject-naming.ts`): Confluent's TopicNameStrategy, RecordNameStrategy and TopicRecordNameStrategy. */
export const SUBJECT_STRATEGIES = ["topic", "record", "topic-record"] as const;
export type SubjectStrategy = typeof SUBJECT_STRATEGIES[number];
export type RegistrySchemaType = "AVRO" | "JSON" | "PROTOBUF";
/** One schema to register: dependencies (by reference name → bundle path) are registered first. */
export interface RegistryNode { path: string; subject: string; schema: string; schemaType: RegistrySchemaType | string; dependencies: { name: string; path: string }[]; }

export const WorkflowSettingsSchema = z.object({
  contractVersion: contractVersion.default("1.0.0_snapshot"),
  // Packaging is optional; generic Git layout is always <root>/domain/product/schema/version.
  eventContract: z.boolean().default(false),
  contractKind: z.enum(["Topic", "Entity"]).default("Topic"),
  change: z.enum(["create", "new-version", "update-snapshot"]).default("create"),
  expectedPayloadHash: z.string().max(100).optional(),
  metadata: z.string().max(100000).default("{}"),
  example: z.string().max(100000).default(""),
  topicConfig: z.string().max(100000).default(""),
  subject: z.string().max(250).default(""),
  referenceSubjects: z.record(z.string(), z.string().min(1).max(250)).default({}),
  /** How registry subjects are derived: every subject of an event, an entity's root subject when `subject` is blank (record only). */
  subjectStrategy: z.enum(SUBJECT_STRATEGIES).default("topic"),
  /**
   * The compatibility mode delivery sets on every registry subject it registers to (Confluent semantics). Blank: the domain's compatibility
   * policy, and the registry's own default when the domain has none.
   */
  registryCompatibility: z.enum(["", ...COMPATIBILITY_MODES]).default(""),
  title: z.string().max(250).default(""),
  /** Code generators whose output joins an AsyncAPI Git PR (events only). */
  codegen: CodegenSelectionSchema.default([]),
}).strict();
export type WorkflowSettings = z.infer<typeof WorkflowSettingsSchema>;
export const SaveWorkflowSchema = z.object({
  id: identifier.optional(), name: z.string().trim().min(1).max(100), connectionId: identifier,
  format: z.string().min(1).max(100).optional(),
  supportedTargets: z.array(z.string().min(1).max(100)).min(1).max(100).refine((targets) => new Set(targets).size === targets.length, "Supported targets must be unique").optional(),
  environment: z.string().trim().min(1).max(100),
  settings: WorkflowSettingsSchema, active: z.boolean().default(true),
  /** The product's default workflow, preselected when delivering its schemas and events. */
  isDefault: z.boolean().default(false),
}).strict().superRefine((input, ctx) => {
  if (!input.supportedTargets?.length && !input.format) ctx.addIssue({ code: "custom", message: "Select at least one supported target" });
  if (input.format && input.supportedTargets && !input.supportedTargets.includes(input.format)) ctx.addIssue({ code: "custom", message: "The primary target must be included in supported targets" });
}).transform((input) => {
  const supportedTargets = input.supportedTargets ?? [input.format!];
  return { ...input, format: input.format ?? supportedTargets[0], supportedTargets };
});
export type SaveWorkflow = z.input<typeof SaveWorkflowSchema>;
export const EnvironmentListSchema = z.array(z.string().trim().min(1).max(100)).min(1).max(50)
  .refine((names) => new Set(names).size === names.length, "Environment names must be unique");
/** One stage of the tenant's promotion order. `branch` overrides the default Git base branch (the environment name). */
export const EnvironmentDefinitionSchema = z.object({
  name: z.string().trim().min(1, "Name every environment").max(100),
  description: z.string().trim().max(500).default(""),
  branch: z.union([z.literal(""), gitBranch]).optional(),
  /** A production environment takes released versions only (snapshots are refused). Absent: decided by its name (src/lib/deployments/environments.ts). */
  production: z.boolean().optional(),
}).strict();
export type EnvironmentDefinition = z.infer<typeof EnvironmentDefinitionSchema>;
export const EnvironmentDefinitionsSchema = z.array(EnvironmentDefinitionSchema).min(1, "Define at least one environment").max(50)
  .refine((list) => new Set(list.map((e) => e.name.toLowerCase())).size === list.length, "Environment names must be unique");
export type EnvironmentDetails = Record<string, { description?: string; branch?: string; production?: boolean }>;
/** Active workflows that deliver to an environment, so renames and removals can carry them along. */
export interface EnvironmentWorkflowUsage { id: string; name: string; scope: string; href: string | null }
/**
 * Saving environments: the ordered definitions, plus what happens to active workflows of environments that disappear.
 * `renames` maps an old name to its new name; `reassign` maps a removed name to another environment, or null to disable its workflows.
 */
export const SaveEnvironmentsSchema = z.object({
  environments: EnvironmentDefinitionsSchema,
  renames: z.record(z.string(), z.string()).default({}),
  reassign: z.record(z.string(), z.string().nullable()).default({}),
}).strict();
export type SaveEnvironments = z.input<typeof SaveEnvironmentsSchema>;
export const EnvironmentDetailsSchema = z.record(z.string(), z.object({ description: z.string().optional(), branch: z.string().optional(), production: z.boolean().optional() }).passthrough()).catch({});
// Only deployment variables may override a centrally defined workflow.
export const WorkflowVariablesSchema = WorkflowSettingsSchema.pick({ contractVersion: true, title: true, metadata: true, example: true, topicConfig: true, subject: true, referenceSubjects: true, expectedPayloadHash: true, codegen: true }).partial();
export const PreviewSchema = z.object({ workflowId: identifier, format: z.string().min(1).max(100).optional(), version: z.number().int().positive(), idempotencyKey: z.string().uuid(), environment: z.string().min(1).max(100).optional(), connectionId: identifier.optional(), baseBranch: gitBranch.optional(), variables: WorkflowVariablesSchema.optional(),
  /** Publishing while an earlier delivery's PR is open: add a commit to that PR, or open a new one (the earlier run is no longer waited on). */
  pullRequest: z.object({ mode: z.enum(["append", "new"]), runId: identifier }).strict().optional() }).strict();
export const ExecuteSchema = z.object({ runId: identifier, planHash: z.string().regex(/^sha256:[a-f0-9]{64}$/), acknowledgeOverwrites: z.boolean().optional() }).strict();

export interface ArtifactFile { path: string; content: string; entityId?: string; }
export interface ArtifactBundle {
  subjectKind?: "entity" | "event";
  versionLabel?: string;
  entity: { id: string; name: string; tenant: string; domain: string; product: string; schema: string };
  format: string; version: number; sourceEntityVersion: number; generatedAt: string;
  files: ArtifactFile[]; primaryFile: string; contentHash: string;
  referenceEntityIds: string[];
  /** Git layout inputs (level config, logical sources, reference identities), frozen at preview. Absent on plans made before it. */
  layout?: import("@/lib/repository-layout/render").LayoutContext;
  /** Schema registry nodes derived at preview (events: one per message value and key), registered instead of the bundle's files. */
  registryNodes?: RegistryNode[];
  /** The compatibility mode delivery sets on each registry subject, resolved at preview (workflow, else domain policy). Absent: left as the registry has it. */
  registryCompatibility?: CompatibilityMode;
}
/** Standard pull request lifecycle, as Git hosts show it. A draft is an open PR not yet ready for review. */
export type PullRequestState = "open" | "draft" | "merged" | "closed";
/** GitHub checks on a PR's head commit (check runs plus commit statuses). `unknown`: they could not be read; `none`: the head has none. */
export interface ChecksSummary { passed: number; failed: number; pending: number; overall: "passed" | "failed" | "pending" | "none" | "unknown" }
export interface PullRequestHealth {
  state: PullRequestState; url: string; headSha: string; mergeCommitSha: string | null;
  mergeable: boolean | null; mergeableState: string | null; checks: ChecksSummary;
  /** When GitHub merged the PR (its `merged_at`); null while it is not merged. */
  mergedAt?: string | null;
}
export interface DeliveryReceipt {
  /** `pr-updated`: a commit added to an open PR of an earlier delivery (the publisher chose it over a new PR). */
  outcome: "pr-opened" | "pr-updated" | "delivered" | "accepted" | "registered";
  url?: string; commitSha?: string; prNumber?: number; branch?: string; state?: PullRequestState;
  /** Git: the PR targets the deployer's own base branch, not the environment's: a dead end (its merge never counts, nothing is promoted from it). */
  customBaseBranch?: string;
  /** Git: what GitHub last said about the PR's checks and mergeability (stored by the PR confirmation, never by delivery). */
  checks?: ChecksSummary; mergeable?: boolean | null; mergeableState?: string | null; headSha?: string; mergeCommitSha?: string | null; mergedAt?: string | null;
  httpStatus?: number; correlationId?: string;
  registrations?: { path: string; subject: string; id: number; version: number }[];
}
export interface PreparedPlan {
  gitOpsRevision?: number;
  bundle: ArtifactBundle; settings: WorkflowSettings; workflowRevision: number;
  connectionConfig: ConnectionConfig; environment: string;
  baseSha?: string; branch?: string; files?: ArtifactFile[];
  /** Git: add a commit to this open PR (branch = its head branch, baseSha = its merge base) instead of opening one. */
  pullRequest?: { number: number; headSha: string };
  /** The open-PR run this delivery replaces (a commit on its PR, or a new PR the publisher chose instead): no longer waited on once this succeeds. */
  supersedesRunId?: string;
  /** Set when code generators failed: each is named with why. Some failed: the plan carries the others' code; all failed: the contract only. */
  codegenSkipped?: string;
  /**
   * Git: the deployer's own base branch instead of the environment's (environment lifecycle). Only a merge into the environment's branch
   * puts a version on it, so this PR is a dead end: its merge is never recorded and nothing is promoted from it.
   */
  customBaseBranch?: string;
  /** Git: the custom base branch does not exist yet; delivery creates it at `baseSha`, the head of the environment's branch `from`. */
  createBaseBranch?: { from: string };
  /**
   * Git: this PR promotes a version's commits from the environment below instead of republishing the artifact. `hotPatches` are files
   * someone edited directly on this environment's branch; the promotion replaces them, so the publisher must acknowledge that first.
   */
  promotion?: {
    sourceEnvironment: string; sourceRunIds: string[]; selectedCommits: string[]; skippedPaths: string[];
    releasedFrom?: string; hotPatches: { path: string; before: string; promoted: string }[];
  };
  /** Every planned file against the base commit, plus `deleted` entries: files a replaced event snapshot folder no longer has. */
  fileChanges?: { path: string; status: "added" | "modified" | "unchanged" | "deleted"; before?: string }[];
  validation: string[];
  requestHash?: string;
  /** Git: digest of everything that shaped this preview (artifact, settings, codegen, revisions, destination); an identical later preview reuses it. */
  previewFingerprint?: string;
}

/**
 * What `deploy.read` viewers may see of a run's promotion: the plan's `promotion` with hot patches reduced to paths, because their
 * contents are what someone edited on the environment and need `deploy.run` to read (the preview).
 */
export type RunPromotionView = Omit<NonNullable<PreparedPlan["promotion"]>, "hotPatches"> & { hotPatches: string[] };
export interface ConnectionView {
  id: string; name: string; method: DeploymentMethod; config: ConnectionConfig; revision: number; active: boolean;
}
export interface WorkflowView {
  id: string; name: string; format: string; supportedTargets?: string[]; environment: string; connectionId: string;
  settings: WorkflowSettings; revision: number; active: boolean;
  /** The product's default workflow: preselected on the Deployments tab. */
  isDefault?: boolean;
  scope?: "product" | "schema" | "tenant";
}
/** Empty arrays on legacy callers are normalized to the original single target. */
export function workflowTargets(workflow: { format: string; supportedTargets?: readonly string[] }): readonly string[] {
  return workflow.supportedTargets?.length ? workflow.supportedTargets : [workflow.format];
}
export interface RunView {
  artifactVersionLabel?: string | null;
  id: string; workflowId: string; method: DeploymentMethod; format: string; artifactVersion: number;
  environment: string; status: string; createdAt: string; attemptCount: number; error: string | null;
  receipt: DeliveryReceipt | null; planHash: string; expiresAt: string;
  /** The run's PR bookkeeping column: "open", "superseded", "abandoned" (publisher stopped waiting), etc. */
  prState?: string | null;
  /** Who started the delivery (their display name); the workspace resolves it, other run views leave it out. */
  actorName?: string | null;
}
export interface DeploymentConfiguration {
  targetMethods: TargetMethodMappings;
  environmentDetails?: EnvironmentDetails;
  environmentUsage?: Record<string, EnvironmentWorkflowUsage[]>;
  legacyGit?: { id: string; name: string }[];
  environments: string[];
  connections: ConnectionView[];
}
export interface ProductDeploymentConfiguration extends DeploymentConfiguration {
  /** Enabled code generators (platform settings), for AsyncAPI Git workflow defaults. */
  codeGenerators?: CodegenGeneratorView[];
  /** The viewer may edit the platform code generation settings (`emitter.manage`). */
  canConfigureCodegen?: boolean;
  workflows: WorkflowView[];
  canManage: boolean;
}
export interface DeploymentWorkspace {
  subjectKind?: "entity" | "event";
  subjectName?: string;
  entitySlug?: string;
  legacyGit?: { id: string; name: string }[];
  legacyMarkers?: { format: string; version: number; deployedAt?: string }[];
  connections: ConnectionView[]; workflows: WorkflowView[]; runs: RunView[];
  /**
   * `payloadLabels` (events): the payload format each version was published with, by version ("Avro 1.12.2", "JSON Schema draft-07"),
   * to show; `payloadKinds`: the same as format kinds, to decide with.
   */
  formats: { key: string; versions: number[]; sourceVersions?: Record<string, number>; versionLabels?: Record<string, string>; payloadLabels?: Record<string, string>; payloadKinds?: Record<string, PayloadKind[]> }[]; canConfigure: boolean; canRun: boolean;
  /** Entities only: the label of each entity version ("1.0.0", "1.1.0_snapshot") by its sequence, the number `sourceVersions` holds. */
  entityVersionLabels?: Record<string, string>;
  environments: string[];
  environmentDetails?: EnvironmentDetails;
  targetMethods: TargetMethodMappings;
  productWorkflowsHref: string | null;
  /** Events only: enabled code generators (platform settings) the deployer may add to a Git PR. */
  codeGenerators?: CodegenGeneratorView[];
  /** Events only: the viewer may edit the platform code generation settings (`emitter.manage`). */
  canConfigureCodegen?: boolean;
  /** Events only: the draft has changes no published version carries (deployment delivers published versions only). */
  unpublishedChanges?: boolean;
  /** Server-resolved Git destination per workflow and environment (GitOps stages or connection mapping). */
  gitDestinations?: Record<string, Record<string, GitDestinationView>>;
  /**
   * What each environment has. Events: `label` is the label it was delivered as (the first environment keeps showing the snapshot it
   * tested after the release), with the PR that put it there; `current` is false when the version changed after that delivery.
   */
  recorded: { target: string; environment: string; version: number; sourceVersion: number | null; label?: string; prNumber?: number | null; prUrl?: string | null; at?: string; current?: boolean }[];
  /** Each workflow's environments in promotion order, starting at its own (first) environment: GitOps stages, else the tenant's. */
  pipelines?: Record<string, string[]>;
}
export interface GitDestinationView {
  url: string; branch: string; gitRoot?: string;
  source: "gitops-stage" | "environment-override" | "environment-name";
}
export interface DeploymentSummary {
  id: string; entityName: string; href: string; method: string; format: string; artifactVersion: number;
  environment: string; status: string; createdAt: string; outcome?: string; url?: string;
}

export { DeliveryError } from "./errors";
