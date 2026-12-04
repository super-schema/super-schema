"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import ArrowUpRight from "lucide-react/icons/arrow-up-right";
import ChevronDown from "lucide-react/icons/chevron-down";
import Folder from "lucide-react/icons/folder";
import GitBranch from "lucide-react/icons/git-branch";
import GitPullRequest from "lucide-react/icons/git-pull-request";
import Loader2 from "lucide-react/icons/loader-circle";
import Pencil from "lucide-react/icons/pencil";
import RefreshCw from "lucide-react/icons/refresh-cw";
import Upload from "lucide-react/icons/upload";
import X from "lucide-react/icons/x";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { generatedGitPrTitle } from "@/lib/deployments/pr-title";
import { gitBranchForEnvironment } from "@/lib/deployments/git-branch";
import { workflowPipeline } from "@/lib/deployments/environments";
import { WorkflowSettingsSchema, workflowTargets, type DeploymentWorkspace, type GitDestinationView, type PreparedPlan, type RunView, type WorkflowSettings, type WorkflowView } from "@/lib/deployments/contracts";
import { defaultCodegenSelection } from "@/lib/codegen/defaults";
import { GIT_PAYLOAD_KINDS } from "@/lib/event-specs/schema-format";
import type { PackageLanguage } from "@/lib/codegen/packages";
import type { EventCodegenPackages } from "@/services/codegen-packages.service";
import { DEPLOYMENT_METHODS, WorkflowVariablesFields, deploymentVariables } from "@/components/custom/deployments/DeploymentFields";
import { DeliveryRunRow, DeploymentPreviewDialog } from "@/components/custom/deployments/DeliveryParts";
import { DeliveryStatusChip } from "@/components/custom/deployments/DeliveryStatusChip";
import { deliveryStatus } from "@/lib/deployments/delivery-status";
import { CodegenPicker } from "@/components/custom/deployments/CodegenPicker";
import { CodegenPackagesPanel } from "@/components/custom/deployments/CodegenPackagesPanel";
import { getEventDeploymentWorkspaceAction, previewEventDeploymentAction, discardEventDeploymentPreviewAction, executeEventDeploymentAction, refreshEventDeploymentReceiptAction, getEventCodegenPackagesAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";

/**
 * An event's Publish tab (spec docs/superpowers/specs/2026-12-03-event-deployments-board-design.md): it delivers a version to the first
 * environment of the workflow's path only (PR, generated code, Publish). Every later environment is reached by promotion, on the
 * Deployments tab's board.
 */
export function EventDeployments(props: EventDeploymentsProps) {
  return <EventDeploymentsPage key={`${props.eventId}:${props.productId}:${props.initialVersion ?? ""}`} {...props} />;
}

export type EventDeploymentsProps = {
  eventId: string; productId: string; eventName: string;
  /** A version label to start on ("Deploy this version…" from Versions). */
  initialVersion?: string;
  /** The version the next Publish would create, when the draft has changes (without the snapshot suffix). */
  candidate?: string | null;
  /** Opens the Publish dialog: the candidate is delivered to the first environment by publishing it. */
  onPublish?: () => void;
  /** Opens the Deployments tab, where the version moves on to the later environments. */
  onOpenDeployments?: () => void;
};

const CANDIDATE = "candidate";

function EventDeploymentsPage({ eventId, productId, eventName, initialVersion, candidate, onPublish, onOpenDeployments }: EventDeploymentsProps) {
  const [data, setData] = useState<DeploymentWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [chosenWorkflow, setWorkflow] = useState<string | null>(null);
  const [chosenVersion, setVersion] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await getEventDeploymentWorkspaceAction(eventId, productId);
    if ("error" in r) throw new Error(r.error);
    setData(r.data); setError(null);
  }, [eventId, productId]);
  useEffect(() => {
    // Loading updates state only after the server action resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load().catch((e: Error) => setError(e.message));
  }, [load]);
  const pending = data?.runs.some((r) => r.status === "QUEUED" || r.status === "RUNNING");
  useEffect(() => { if (!pending) return; const timer = setInterval(() => { void load().catch(() => undefined); }, 3000); return () => clearInterval(timer); }, [pending, load]);
  const refresh = () => { setRefreshing(true); void load().catch((e: Error) => setError(e.message)).finally(() => setRefreshing(false)); };

  if (!data) return <div className="flex min-w-0 flex-col gap-3" data-testid="event-deployments">
    {error ? <><p role="alert" className="text-sm text-destructive">{error}</p><Button size="sm" variant="outline" className="self-start" onClick={refresh}><RefreshCw data-icon="inline-start" />Retry</Button></>
      : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading deployments…</p>}
  </div>;

  const asyncapi = data.formats.find((f) => f.key === "asyncapi");
  const sequences = asyncapi?.versions ?? [];
  const labelOf = (seq: string) => asyncapi?.versionLabels?.[seq] ?? seq;
  // Workflows that deliver a whole AsyncAPI contract, through an active connection.
  const workflows = deliverableWorkflows(data);
  const workflow = defaultWorkflow(workflows, chosenWorkflow);
  // The version: what was asked for, else the unpublished candidate, else the latest published version.
  const requested = initialVersion ? sequences.find((s) => labelOf(String(s)) === initialVersion)?.toString() : undefined;
  const version = chosenVersion ?? requested ?? (candidate ? CANDIDATE : sequences[0]?.toString() ?? "");
  const pipeline = workflow ? data.pipelines?.[workflow.id] ?? workflowPipeline(data.environments, workflow.environment) : [];
  // Publish always delivers to the first environment; the later ones are promoted to on the Deployments tab.
  const environment: string | undefined = pipeline[0];
  const connection = workflow && data.connections.find((c) => c.id === workflow.connectionId);
  const method = connection?.method;
  const destination = (env: string): GitDestinationView | undefined => {
    if (!workflow || method !== "git") return undefined;
    const known = data.gitDestinations?.[workflow.id]?.[env];
    if (known || !connection) return known;
    const r = gitBranchForEnvironment(data.environmentDetails, env);
    return { url: connection.config.url, branch: r.branch, gitRoot: connection.config.gitRoot, source: r.overridden ? "environment-override" : "environment-name" };
  };

  return <div className="flex min-w-0 flex-col gap-4" data-testid="event-deployments">
    <header className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-sm font-semibold">Publish {data.subjectName ?? eventName}{environment ? ` to ${environment}` : ""}</h2>
      </div>
      {/* Everything the deployment is configured by, together: keys in one column, values in the next. */}
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 sm:max-w-[60%]" data-testid="deployment-settings">
        <dt className="text-xs font-medium text-muted-foreground">Version</dt>
        <dd className="flex min-w-0 items-center gap-1"><VersionMenu data={data} value={version} candidate={candidate ?? null} onChange={setVersion} />
          <Button size="icon-sm" variant="ghost" aria-label="Refresh deployments" title="Refresh" disabled={refreshing} onClick={refresh}><RefreshCw className={refreshing ? "animate-spin" : undefined} /></Button></dd>
        <dt className="text-xs font-medium text-muted-foreground">Workflow</dt>
        <dd className="min-w-0"><WorkflowMenu workflows={workflows} workflow={workflow} data={data} onChange={setWorkflow} /></dd>
        {workflow && connection && <><dt className="text-xs font-medium text-muted-foreground">{method === "git" ? "Repository" : method === "registry" ? "Registry" : "Endpoint"}</dt>
          <dd className="min-w-0"><RepositoryLine name={connection.name} url={destination(environment!)?.url ?? connection.config.url} root={method === "git" ? destination(environment!)?.gitRoot : undefined} /></dd></>}
      </dl>
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!workflow ? <NoWorkflow data={data} /> : <>
      {environment && <EnvironmentPanel
        key={`${workflow.id}:${version}:${environment}`}
        eventId={eventId} productId={productId} eventName={eventName} data={data} workflow={workflow} pipeline={pipeline} environment={environment}
        version={version === CANDIDATE ? null : version} label={version === CANDIDATE ? candidate ?? "" : labelOf(version)} candidate={version === CANDIDATE}
        destination={destination(environment)} onPublish={onPublish} onOpenDeployments={onOpenDeployments} load={load} />}
    </>}
  </div>;
}

/** The workflow being used, as a compact menu: its name and method; the other workflows on click. */
export function WorkflowMenu({ workflows, workflow, data, onChange }: { workflows: WorkflowView[]; workflow: WorkflowView | undefined; data: DeploymentWorkspace; onChange: (id: string) => void }) {
  const methodOf = (w: WorkflowView) => DEPLOYMENT_METHODS.find((m) => m.value === data.connections.find((c) => c.id === w.connectionId)?.method)?.label;
  return <div className="flex min-w-0 items-center">
    <DropdownMenu>
      <DropdownMenuTrigger data-testid="deployment-workflow" aria-label="Workflow" disabled={!workflows.length}
        className="-ml-1.5 inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-sm font-medium hover:bg-accent disabled:opacity-60">
        <span className="truncate">{workflow?.name ?? "No workflow"}</span>
        {workflow && <span className="shrink-0 text-xs font-normal text-muted-foreground">· {methodOf(workflow)}{workflow.isDefault ? " · default" : ""}</span>}
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-caption text-muted-foreground">Workflows delivering AsyncAPI</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={workflow?.id ?? ""} onValueChange={(v) => onChange(String(v))}>
            {workflows.map((w) => <DropdownMenuRadioItem key={w.id} value={w.id}><span className="flex min-w-0 flex-col"><span>{w.name}{w.isDefault ? " (default)" : ""}</span><span className="text-xs text-muted-foreground">{methodOf(w)} · starts at {w.environment}</span></span></DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {(data.productWorkflowsHref || data.canConfigure) && <><DropdownMenuSeparator />
          {data.productWorkflowsHref && <DropdownMenuItem render={<Link href={data.productWorkflowsHref} />}>Manage workflows</DropdownMenuItem>}
          {data.canConfigure && <DropdownMenuItem render={<Link href="/admin/tenant/workflows/connections" />}>Deployment settings</DropdownMenuItem>}
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

/** The workflow's destination on one line: the connection name linking to its repository (or endpoint, shown on hover), then the root folder. */
function RepositoryLine({ name, url, root }: { name: string; url: string; root?: string }) {
  const tree = root ? `${url.replace(/\/$/, "")}/tree/HEAD/${root.split("/").map(encodeURIComponent).join("/")}` : null;
  return <p className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground" data-testid="workflow-destination">
    <a href={url} target="_blank" rel="noopener noreferrer" title={url.replace(/^https?:\/\//, "")} className="inline-flex min-w-0 items-center gap-0.5 font-medium text-primary hover:underline"><span className="truncate">{name}</span><ArrowUpRight className="size-3 shrink-0" aria-hidden="true" /></a>
    {tree && <><span aria-hidden="true">·</span><a href={tree} target="_blank" rel="noopener noreferrer" title="Repository root for deliveries" className="inline-flex shrink-0 items-center gap-1 font-mono text-foreground hover:underline"><Folder className="size-3.5 shrink-0" aria-hidden="true" />{root}/</a></>}
  </p>;
}

/** The version everything below acts on: the unpublished candidate, or a published version (with its payload format and where it is). */
function VersionMenu({ data, value, candidate, onChange }: { data: DeploymentWorkspace; value: string; candidate: string | null; onChange: (v: string) => void }) {
  const asyncapi = data.formats.find((f) => f.key === "asyncapi");
  const sequences = asyncapi?.versions ?? [];
  const label = value === CANDIDATE ? candidate : asyncapi?.versionLabels?.[value] ?? (value || null);
  const where = (seq: number) => data.recorded.filter((r) => r.version === seq).map((r) => r.environment);
  return <div className="flex items-center">
    <DropdownMenu>
      <DropdownMenuTrigger data-testid="deployment-version" aria-label="Version" disabled={!candidate && !sequences.length}
        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-sm font-medium hover:bg-accent disabled:opacity-60">
        {label ? <span className="font-mono">{label}</span> : <span className="text-muted-foreground">No versions</span>}
        {value === CANDIDATE && <Badge variant="warning">unpublished</Badge>}
        <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-72">
        <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(String(v))}>
          {candidate && <DropdownMenuGroup>
            <DropdownMenuLabel className="text-caption text-muted-foreground">Unpublished changes</DropdownMenuLabel>
            <DropdownMenuRadioItem value={CANDIDATE}><span className="flex flex-col"><span className="font-mono">{candidate}</span><span className="text-xs text-muted-foreground">Publishing creates it and delivers it</span></span></DropdownMenuRadioItem>
          </DropdownMenuGroup>}
          {sequences.length > 0 && <DropdownMenuGroup>
            {candidate && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-caption text-muted-foreground">Published</DropdownMenuLabel>
            {sequences.map((seq) => {
              const kinds = asyncapi?.payloadKinds?.[String(seq)] ?? [];
              const gitReady = kinds.every((k) => GIT_PAYLOAD_KINDS.has(k));
              const envs = where(seq);
              return <DropdownMenuRadioItem key={seq} value={String(seq)}><span className="flex min-w-0 flex-col">
                <span className="font-mono">{asyncapi?.versionLabels?.[String(seq)] ?? seq}</span>
                <span className="text-xs text-muted-foreground">{[asyncapi?.payloadLabels?.[String(seq)], envs.length ? `on ${envs.join(", ")}` : null, gitReady ? null : "Git needs Avro or JSON Schema 2020-12"].filter(Boolean).join(" · ")}</span>
              </span></DropdownMenuRadioItem>;
            })}
          </DropdownMenuGroup>}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

/** Workflows that deliver a whole AsyncAPI contract, through an active connection. The Publish and Deployments tabs offer the same ones. */
export function deliverableWorkflows(data: DeploymentWorkspace): WorkflowView[] {
  return data.workflows.filter((w) => w.active && workflowTargets(w).includes("asyncapi") && data.connections.some((c) => c.id === w.connectionId && c.active));
}

/** The chosen workflow if it is still deliverable, else the default one, else the first. */
export function defaultWorkflow(workflows: WorkflowView[], chosenId: string | null): WorkflowView | undefined {
  return workflows.find((w) => w.id === chosenId) ?? workflows.find((w) => w.isDefault) ?? workflows[0];
}

export function NoWorkflow({ data }: { data: DeploymentWorkspace }) {
  const payload = data.workflows.filter((w) => w.active && !workflowTargets(w).includes("asyncapi"));
  return <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground" data-testid="no-event-workflow">
    <p>No active workflow delivers AsyncAPI contracts. Create a Git PR, API endpoint or schema registry workflow supporting <span className="font-medium text-foreground">AsyncAPI (Events)</span>.</p>
    {payload.length > 0 && <p>{payload.slice(0, 3).map((w) => `“${w.name}” delivers payload schemas only.`).join(" ")} Payload workflows stay available on the payload entity&apos;s Deployments tab.</p>}
    {data.productWorkflowsHref && <Link href={data.productWorkflowsHref} className="self-start text-primary underline">Product workflows</Link>}
  </div>;
}

type PanelProps = {
  eventId: string; productId: string; eventName: string; data: DeploymentWorkspace; workflow: WorkflowView; pipeline: string[]; environment: string;
  /** The selected published version's sequence; null for the unpublished candidate. */
  version: string | null; label: string; candidate: boolean;
  destination: GitDestinationView | undefined;
  onPublish?: () => void; onOpenDeployments?: () => void; load: () => Promise<void>;
};

/** The first environment: deliver the version, then this event's PRs and the environment's delivery history. */
function EnvironmentPanel(props: PanelProps) {
  const { data, workflow, environment, version, label, candidate, onPublish, onOpenDeployments } = props;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function action(name: string, work: () => Promise<void>) { setBusy(name); setError(null); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "Deployment request failed"); } finally { setBusy(null); } }
  const runs = data.runs.filter((r) => r.environment === environment);

  let body: ReactNode;
  // Notices carry no form: an error (a history refresh) shows under them instead.
  let formShowsError = false;
  if (candidate) {
    body = <Notice testId="publish-candidate" text={`v${label} is not published yet. Publishing creates it and delivers it to ${environment}.`}
      action={onPublish && <Button onClick={onPublish} data-testid="deployment-publish"><Upload data-icon="inline-start" />Publish {label}</Button>} />;
  } else if (!version) {
    body = <Notice text="No published versions yet. Publish the event from its header first." />;
  } else {
    body = <DeliveryForm {...props} busy={busy} action={action} error={error} />;
    formShowsError = true;
  }

  return <section className="flex min-w-0 flex-col gap-4" aria-label={environment} data-testid={`environment-panel-${environment}`}>
    {body}
    {error && !formShowsError && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <PublishPrs runs={runs.filter((r) => r.workflowId === workflow.id)} environment={environment} onOpenDeployments={onOpenDeployments} />
    <div className="flex min-w-0 flex-col gap-2" aria-label={`History on ${environment}`}>
      <h3 className="text-sm font-semibold">History on {environment}</h3>
      {!runs.length && <p className="text-sm text-muted-foreground">Nothing delivered to {environment} yet.</p>}
      {runs.map((run) => <DeliveryRunRow key={run.id} run={run} busy={busy} canRun={data.canRun} showEnvironment={false}
        onRefresh={(r) => void action(`status:${r.id}`, async () => { const res = await refreshEventDeploymentReceiptAction(props.eventId, props.productId, r.id); if ("error" in res) throw new Error(res.error); await props.load(); })}
        onReconcile={(r) => void action("reconcile", async () => { const res = await executeEventDeploymentAction(props.eventId, props.productId, { runId: r.id, planHash: r.planHash }); if ("error" in res) throw new Error(res.error); await props.load(); })} />)}
    </div>
  </section>;
}

const PR_LIST_LIMIT = 10;

/**
 * This event's deliveries to the first environment, open ones first (a PR still to merge, or a delivery on its way), then newest first. A
 * preview never reached the repository, so it is not a delivery. The Deployments tab carries the full picture across environments.
 */
function PublishPrs({ runs, environment, onOpenDeployments }: { runs: RunView[]; environment: string; onOpenDeployments?: () => void }) {
  const isOpen = (r: RunView) => r.status === "QUEUED" || r.status === "RUNNING" || r.receipt?.state === "open" || r.receipt?.state === "draft";
  const rows = runs.filter((r) => r.status !== "PREVIEWED")
    .sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, PR_LIST_LIMIT);
  return <div className="flex min-w-0 flex-col gap-2" data-testid="publish-prs">
    <h3 className="text-sm font-semibold">Pull requests into {environment}</h3>
    {rows.length ? <ul className="flex min-w-0 flex-col gap-1.5">
      {rows.map((r) => <li key={r.id} className="flex min-w-0 items-center gap-2 text-sm">
        <span className="min-w-0 truncate font-mono">{r.artifactVersionLabel ?? r.artifactVersion}</span>
        <DeliveryStatusChip status={deliveryStatus(r)} />
        {r.receipt?.prNumber && (r.receipt.url?.startsWith("https://")
          ? <a href={r.receipt.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">#{r.receipt.prNumber}</a>
          : <span className="text-muted-foreground">#{r.receipt.prNumber}</span>)}
      </li>)}
    </ul> : <p className="text-sm text-muted-foreground">No deliveries to {environment} yet.</p>}
    {onOpenDeployments && <Button type="button" variant="link" size="sm" className="self-start px-0" onClick={onOpenDeployments}>See all environments on Deployments</Button>}
  </div>;
}

function Notice({ text, action, testId }: { text: string; action?: ReactNode; testId?: string }) {
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-4 py-3" data-testid={testId}>
    <p className="min-w-0 text-sm text-muted-foreground">{text}</p>{action}
  </div>;
}

/** The PR's base branch on the form: the workflow's (with where it comes from), or the deployer's own, edited in place. GitOps stage branches are fixed. */
function BaseBranch({ env, target, override, editable, onOverride }: { env: string; target: GitDestinationView; override: string; editable: boolean; onOverride: (branch: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const custom = !!override && override !== target.branch;
  const source = target.source === "gitops-stage" ? `GitOps stage branch for ${env}` : target.source === "environment-override" ? `Configured branch for ${env}` : `Named after ${env}; set another in deployment settings`;
  const commit = () => { if (draft !== null) onOverride(draft.trim()); setDraft(null); };
  return <div className="flex min-w-0 items-center gap-2 text-xs">
    <span className="font-medium text-muted-foreground">Base branch</span>
    {draft !== null
      ? <><GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input aria-label={`Base branch for ${env}`} className="h-7 min-w-0 max-w-72 flex-1 px-1.5 font-mono text-xs" spellCheck={false} maxLength={200} autoFocus value={draft}
          onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setDraft(null); }} /></>
      : <span className="flex min-w-0 items-center gap-1 font-mono" data-testid="deployment-base-branch">
        <GitBranch className={cn("size-3.5 shrink-0", custom ? "text-warning" : "text-muted-foreground")} aria-hidden="true" />
        <span className={cn("truncate", custom ? "text-warning" : "text-foreground")} title={custom ? `Your own branch: a PR into it is a dead end (${target.branch} is ${env}'s branch)` : source}>{custom ? override : target.branch}</span>
        {custom && <span className="shrink-0 font-sans text-[10px] text-warning">custom</span>}
      </span>}
    {draft === null && editable && <Button type="button" variant="ghost" size="icon-xs" aria-label={`Change the base branch for ${env}`} title="Use another base branch for this PR" onClick={() => setDraft(custom ? override : target.branch)}><Pencil /></Button>}
    {draft === null && editable && custom && <Button type="button" variant="ghost" size="icon-xs" aria-label={`Use ${target.branch} again`} title={`Back to ${target.branch}`} onClick={() => onOverride("")}><X /></Button>}
  </div>;
}

type FormProps = PanelProps & { busy: string | null; action: (name: string, work: () => Promise<void>) => Promise<void>; error: string | null };

/**
 * The delivery to the first environment: PR title and version (read-only unless edited), base branch (the deployer's own is a dead end),
 * and generated code.
 */
function DeliveryForm({ eventId, productId, eventName, data, workflow, pipeline, environment, version, label, destination, load, busy, action, error }: FormProps) {
  const seq = Number(version);
  const connection = data.connections.find((c) => c.id === workflow.connectionId)!;
  const method = connection.method;
  const alternatives = data.connections.filter((c) => c.method === method && c.active);
  const payloadKinds = data.formats.find((f) => f.key === "asyncapi")?.payloadKinds?.[String(seq)];
  const [settings, setSettings] = useState<WorkflowSettings>(() => {
    const base = WorkflowSettingsSchema.parse(workflow.settings ?? {});
    const codegen = base.codegen.length || !data.codeGenerators ? base.codegen : defaultCodegenSelection(data.codeGenerators, payloadKinds);
    return { ...base, contractVersion: label, codegen };
  });
  const [titleEdited, setTitleEdited] = useState(!!workflow.settings.title.trim());
  const [editingVersion, setEditingVersion] = useState(false);
  const [connectionId, setConnectionId] = useState(connection.id);
  // The deployer's own base branch ("" = the environment's branch): a dead-end PR. A preview is for the base branch it was made with, so
  // changing the branch shows no stale preview.
  const [branchOverride, setBranchOverride] = useState("");
  const [preview, setPreview] = useState<{ run: RunView; plan: PreparedPlan; reused?: boolean; branch: string } | null>(null);
  const shownPreview = preview && preview.branch === branchOverride ? preview : null;
  const custom = method === "git" && !!branchOverride && branchOverride !== destination?.branch;
  const later = pipeline.slice(pipeline.indexOf(environment) + 1);
  const revision = useRef(0);
  useEffect(() => () => { revision.current += 1; }, []);
  const invalidate = () => { revision.current += 1; setPreview(null); };
  const generatedTitle = generatedGitPrTitle({ name: data.subjectName ?? eventName, version: settings.contractVersion, environment });
  const effective = method === "git" && !titleEdited ? { ...settings, title: generatedTitle } : settings;
  const codegenActive = method === "git";
  const offeredCodegen = settings.codegen.filter((s) => data.codeGenerators?.some((g) => g.id === s.generatorId && g.available));
  const packageLanguages = [...new Set(offeredCodegen.flatMap((c) => data.codeGenerators?.find((g) => g.id === c.generatorId)?.fields.flatMap((f) => (f.package ? [f.package.language] : [])) ?? []))];
  const [packages, setPackages] = useState<EventCodegenPackages | null>(null);
  const loadPackages = useCallback(async () => {
    if (!codegenActive || !(seq > 0)) return;
    try { const r = await getEventCodegenPackagesAction(eventId, productId, seq); if ("success" in r) setPackages(r.data); } catch { /* The panel stays hidden; preview still derives packages on the server. */ }
  }, [codegenActive, eventId, productId, seq]);
  useEffect(() => {
    // Loading updates state only after the server action resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPackages();
  }, [loadPackages]);
  const packagesOf = (o?: EventCodegenPackages["owners"][number]) => o ? Object.fromEntries(Object.entries(o.packages).map(([l, p]) => [l, p.value])) as Partial<Record<PackageLanguage, string>> : {};
  const eventOwner = packages?.owners.find((o) => o.kind === "event");
  const derivedPackages = packages ? { event: packagesOf(eventOwner), payload: packagesOf(packages.owners.find((o) => o.kind === "entity" && o.id === packages.payloadOwnerId) ?? eventOwner) } : undefined;

  async function prepare() {
    const ticket = ++revision.current;
    const variables = { ...deploymentVariables(effective), ...(codegenActive ? { codegen: offeredCodegen } : {}) };
    const branch = branchOverride;
    const override = custom ? { baseBranch: branch } : {};
    const input = { workflowId: workflow.id, format: "asyncapi", version: seq, environment, ...(method === "git" ? override : { connectionId }), variables, idempotencyKey: crypto.randomUUID() };
    const r = await previewEventDeploymentAction(eventId, productId, input);
    if (ticket !== revision.current) return;
    if ("error" in r) throw new Error(r.error);
    setPreview({ ...r.data, branch }); await load();
  }
  async function discard(run: RunView) {
    const r = await discardEventDeploymentPreviewAction(eventId, productId, run.id);
    if ("error" in r) throw new Error(r.error);
    setPreview(null); await load();
  }
  async function execute(run: RunView) {
    const r = await executeEventDeploymentAction(eventId, productId, { runId: run.id, planHash: run.planHash });
    if ("error" in r) throw new Error(r.error);
    setPreview(null); await load(); toast.success(r.data.status === "QUEUED" ? "Delivery queued" : `Delivery ${r.data.status.toLowerCase()}`);
  }

  const heading = `Deliver to ${environment}`;
  // Git: the PR title is the form's heading line (edited in place), with the destination version on the right.
  return <fieldset disabled={!!busy || !data.canRun} aria-label={heading} className="flex min-w-0 flex-col gap-4 rounded-lg border border-border p-4" data-testid="deployment-deliver">
    {method !== "git" && <legend className="px-1 text-sm font-medium">{heading}</legend>}
    {method === "git" ? <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2" data-testid="deployment-title-line">
      <div className="flex min-w-0 flex-1 basis-72 items-center gap-1.5">
        <GitPullRequest className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input id="deployment-title" aria-label="PR title" title="PR title" placeholder="PR title" maxLength={250} value={effective.title}
          className="h-9 min-w-0 flex-1 border-transparent bg-transparent px-2 text-base font-semibold shadow-none hover:border-border focus-visible:border-ring dark:bg-transparent"
          onChange={(e) => { invalidate(); setTitleEdited(!!e.target.value.trim()); setSettings({ ...settings, title: e.target.value }); }} />
        {titleEdited && <Button type="button" variant="ghost" size="sm" onClick={() => { invalidate(); setTitleEdited(false); }}>Reset</Button>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <label htmlFor="deployment-contract-version" className="text-xs font-medium text-muted-foreground">Version</label>
        {editingVersion
          ? <div className="flex items-center gap-1"><Input id="deployment-contract-version" className="h-8 w-36 font-mono" value={settings.contractVersion} onChange={(e) => { invalidate(); setSettings({ ...settings, contractVersion: e.target.value }); }} /><Button type="button" variant="ghost" size="sm" onClick={() => { invalidate(); setSettings({ ...settings, contractVersion: label }); setEditingVersion(false); }}>Reset</Button></div>
          : <div className="flex h-8 items-center gap-0.5 rounded-md border border-border bg-muted/30 pr-0.5 pl-2"><span id="deployment-contract-version" className="font-mono text-sm" data-testid="deployment-contract-version">{settings.contractVersion}</span><Button type="button" variant="ghost" size="icon-xs" aria-label="Edit version" title="Use another destination version for this PR only" onClick={() => setEditingVersion(true)}><Pencil /></Button></div>}
      </div>
    </div> : <div className="flex min-w-0 flex-col gap-3">
      {alternatives.length > 1 && <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">{method === "registry" ? "Schema registry" : "API endpoint"}<NativeSelect value={connectionId} onChange={(e) => { invalidate(); setConnectionId(e.target.value); }}>{alternatives.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect></label>}
      <WorkflowVariablesFields method={method} subjectKind="event" settings={effective} onChange={(s) => { invalidate(); setSettings(s); }} referenceJson="{}" onReferenceChange={() => undefined} />
    </div>}
    {method === "git" && destination && <BaseBranch env={environment} target={destination} override={branchOverride} editable={data.canRun && destination.source !== "gitops-stage"} onOverride={(branch) => { invalidate(); setBranchOverride(branch && branch !== destination.branch ? branch : ""); }} />}
    {custom && <p role="note" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" data-testid="custom-branch-note">
      This PR goes into <span className="font-mono">{branchOverride}</span>, your own branch (created from <span className="font-mono">{destination?.branch}</span> if the repository lacks it), not {environment}&apos;s.
      It is a dead end: merging it does not put v{label} on {environment}{later.length ? <>, and it cannot be promoted to {later.join(" or ")}</> : null}.
    </p>}
    {codegenActive && <CodegenPicker generators={data.codeGenerators ?? []} value={settings.codegen} configureHref={data.canConfigureCodegen ? "/admin/emitters/codegen" : null} derivedPackages={derivedPackages} onChange={(codegen) => { invalidate(); setSettings((current) => ({ ...current, codegen })); }}>
      {packages && offeredCodegen.length > 0 && <section aria-label="Packages" className="flex min-w-0 flex-col gap-2 border-t border-border pt-3"><h3 className="text-sm font-medium">Packages</h3><CodegenPackagesPanel eventId={eventId} productId={productId} data={packages} languages={packageLanguages} onChanged={async () => { invalidate(); await loadPackages(); }} /></section>}
    </CodegenPicker>}
    {busy === "preview" && codegenActive && offeredCodegen.length > 0 && <ul role="status" aria-label="Code generation progress" className="flex flex-col gap-1 text-sm text-muted-foreground">{offeredCodegen.map((s) => <li key={s.generatorId} className="flex items-center gap-2"><Loader2 className="size-3.5 animate-spin" aria-hidden="true" />Generating {data.codeGenerators?.find((g) => g.id === s.generatorId)?.label ?? s.generatorId}…</li>)}</ul>}
    {error && !shownPreview && <p role="alert" className="break-words rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
    <Button className="self-end" onClick={() => void action("preview", prepare)}>{busy === "preview" && <Loader2 className="animate-spin" data-icon="inline-start" />}Validate and preview</Button>
    <DeploymentPreviewDialog preview={shownPreview} busy={busy} error={error} canRun={data.canRun} onCancel={() => setPreview(null)} onExecute={(run) => void action("execute", () => execute(run))} onDiscard={(run) => void action("discard", async () => { await discard(run); toast.success("Preview discarded"); })} onRegenerate={(run) => void action("regenerate", async () => { await discard(run); await prepare(); })} />
  </fieldset>;
}
