"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import ArrowUpRight from "lucide-react/icons/arrow-up-right";
import Folder from "lucide-react/icons/folder";
import Loader2 from "lucide-react/icons/loader-circle";
import RefreshCw from "lucide-react/icons/refresh-cw";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { deploymentMethodsFor } from "@/lib/deployments/target-methods";
import { generatedGitPrTitle } from "@/lib/deployments/pr-title";
import { gitBranchForEnvironment } from "@/lib/deployments/git-branch";
import { WorkflowSettingsSchema, workflowTargets, type DeploymentMethod, type DeploymentWorkspace, type PreparedPlan, type RunView, type WorkflowSettings } from "@/lib/deployments/contracts";
import { DeploymentField as Field, DeploymentChoice as Choice, DEPLOYMENT_METHODS, targetLabel, targetOptions, deploymentVariables, WorkflowVariablesFields } from "@/components/custom/deployments/DeploymentFields";
import { TargetVersionMatrix } from "@/components/custom/deployments/TargetVersionMatrix";
import { BaseBranch, DeliveryRunRow, DeploymentPreviewDialog } from "@/components/custom/deployments/DeliveryParts";
import { getDeploymentWorkspaceAction, previewDeploymentAction, discardDeploymentPreviewAction, executeDeploymentAction, refreshDeploymentReceiptAction } from "../deployment-actions";
import { EntityDeploymentsTab } from "./EntityDeploymentsTab";

// An entity's Deployments tab: per-format targets, a free choice of version, workflow and environment. Events have their own
// environment-first page (src/features/events/event-page/EventDeployments.tsx).

type DeploymentWorkflowsTabProps = { entityId: string; entityName: string; initialFormat?: string; initialVersion?: string };
export function DeploymentWorkflowsTab(props: DeploymentWorkflowsTabProps) {
  return <DeploymentWorkflowEditor key={JSON.stringify([props.entityId, props.initialFormat, props.initialVersion])} {...props} />;
}
function DeploymentWorkflowEditor({ entityId, entityName, initialFormat = "", initialVersion = "" }: DeploymentWorkflowsTabProps) {
  const [data, setData] = useState<DeploymentWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preferredMethod, setPreferredMethod] = useState<DeploymentMethod>("git");
  const [format, setFormat] = useState(initialFormat);
  const [version, setVersion] = useState(initialVersion);
  const [refresh, setRefresh] = useState(0);
  const load = useCallback(async () => {
    const r = await getDeploymentWorkspaceAction(entityId);
    if ("error" in r) throw new Error(r.error);
    setData(r.data); setError(null);
    setFormat((current) => current || r.data.formats[0]?.key || "");
    const target = r.data.formats.find((f) => f.key === (initialFormat || r.data.formats[0]?.key));
    setVersion((current) => current || initialVersion || target?.versions[0]?.toString() || "");
  }, [entityId, initialFormat, initialVersion]);
  useEffect(() => {
    // Loading updates state only after the server action resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load().catch((e: Error) => setError(e.message));
  }, [load]);
  const pending = data?.runs.some((r) => r.status === "QUEUED" || r.status === "RUNNING");
  useEffect(() => { if (!pending) return; const timer = setInterval(() => { void load().catch(() => undefined); }, 3000); return () => clearInterval(timer); }, [pending, load]);
  const allowedMethods = deploymentMethodsFor(format, data?.targetMethods);
  const method = allowedMethods.includes(preferredMethod) ? preferredMethod : allowedMethods[0];
  const versions = data?.formats.find((f) => f.key === format)?.versions ?? [];
  return <div className="flex min-w-0 flex-col gap-5" data-testid="deployment-workflows-tab">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><p className="min-w-0 flex-1 text-sm text-muted-foreground">Choose a published target and a product workflow to deliver this schema.</p><div className="flex shrink-0 flex-wrap justify-end gap-2 self-end sm:self-start">{data?.canConfigure && <Link href="/admin/tenant/workflows/connections" className="self-center text-sm text-primary underline">Deployment settings</Link>}<Button size="sm" variant="outline" disabled={busy} onClick={() => { setBusy(true); setRefresh((n) => n + 1); void load().catch((e: Error) => setError(e.message)).finally(() => setBusy(false)); }}><RefreshCw data-icon="inline-start" />Refresh</Button></div></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data ? (error ? null : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading workflows…</p>) : <>
      <TargetVersionMatrix data={data} />
      <FieldGroup className="grid sm:grid-cols-2"><Field id="deployment-format" label="Target datastore or format"><Choice id="deployment-format" value={format} options={targetOptions().filter((o) => o.value !== "asyncapi")} onChange={(v) => { setFormat(v); setVersion(data.formats.find((f) => f.key === v)?.versions[0]?.toString() ?? ""); }} /></Field><Field id="deployment-version" label="Published artifact version"><Choice id="deployment-version" value={version} options={versions.map((v) => ({ value: String(v), label: `v${data.formats.find((f) => f.key === format)?.versionLabels?.[String(v)] ?? v}` }))} onChange={setVersion} placeholder={versions.length ? "Select…" : "No published versions"} emptyText="No published artifacts are available. Generate and publish this target in Schemas before deploying." showEmptyHint /></Field></FieldGroup>
      <Tabs value={method} onValueChange={(v) => setPreferredMethod(v as DeploymentMethod)} className="min-w-0">
        <div className="min-w-0 overflow-x-auto p-1"><TabsList aria-label="Deployment methods">{DEPLOYMENT_METHODS.filter((m) => allowedMethods.includes(m.value)).map((m) => <TabsTrigger key={m.value} value={m.value} className="shrink-0 px-4">{m.label}</TabsTrigger>)}</TabsList></div>
        {DEPLOYMENT_METHODS.filter((m) => allowedMethods.includes(m.value)).map((m) => <TabsContent key={m.value} value={m.value} className="min-w-0">{method === m.value && <MethodDeployment key={`${m.value}:${format}:${version}:${refresh}`} entityId={entityId} entityName={entityName} method={m.value} format={format} version={version} data={data} load={load} />}</TabsContent>)}
      </Tabs>
      <details className="rounded-lg border border-border p-4"><summary className="cursor-pointer text-sm font-medium">Record an environment deployment or compare stored output</summary>
        {!!data.legacyMarkers?.length && <p className="mt-3 text-sm text-muted-foreground">Legacy markers (environment unknown): {data.legacyMarkers.map((m) => `${m.format} v${m.version}`).join(", ")}</p>}
        <div className="mt-4"><EntityDeploymentsTab entityId={entityId} entityName={entityName} environments={data.environments} publishedVersions={data.formats} onRecorded={load} /></div>
      </details>
    </>}
  </div>;
}

function MethodDeployment({ entityId, entityName, method, format, version, data, load }: { entityId: string; entityName: string; method: DeploymentMethod; format: string; version: string; data: DeploymentWorkspace; load: () => Promise<void> }) {
  const [workflowId, setWorkflowId] = useState("");
  const [connectionId, setConnectionId] = useState("");
  const [environment, setEnvironment] = useState(data.environments[0] ?? "");
  const [settings, setSettings] = useState<WorkflowSettings>(() => WorkflowSettingsSchema.parse({}));
  const [titleEdited, setTitleEdited] = useState(false);
  const [baseBranchOverride, setBaseBranchOverride] = useState("");
  const [referenceJson, setReferenceJson] = useState("{}");
  const [preview, setPreview] = useState<{ run: RunView; plan: PreparedPlan; reused?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const revision = useRef(0);
  useEffect(() => () => { revision.current += 1; }, []);
  const invalidate = () => { revision.current += 1; setPreview(null); };
  const connections = data.connections.filter((c) => c.method === method && c.active);
  const methodWorkflows = data.workflows.filter((w) => w.active && data.connections.some((c) => c.id === w.connectionId && c.active && c.method === method));
  const workflows = methodWorkflows.filter((w) => workflowTargets(w).includes(format));
  const excludedWorkflows = methodWorkflows.filter((w) => !workflowTargets(w).includes(format));
  const workflowEmptyText = [
    `No active ${DEPLOYMENT_METHODS.find((m) => m.value === method)?.label ?? method} workflows support ${targetLabel(format)}.`,
    ...excludedWorkflows.slice(0, 3).map((w) => `“${w.name}” supports ${workflowTargets(w).map(targetLabel).join(", ")}.`),
    "Create or update a product workflow for this target and delivery method.",
  ].join(" ");
  const workflow = workflows.find((w) => w.id === workflowId);
  const availableVersions = data.formats.find((f) => f.key === format)?.versions ?? [];
  const selectedAvailable = availableVersions.includes(Number(version));
  const runs = data.runs.filter((r) => r.method === method);
  /**
   * The destination contract version a workflow starts with: the entity version the selected artifact was generated from, so a PR's
   * directory follows what it carries. A workflow's stored value is only the fallback: the deployer overrides it per PR in the field.
   */
  function destinationVersion(stored: string | undefined): string {
    const source = data.formats.find((f) => f.key === format)?.sourceVersions?.[version];
    return (source !== undefined ? data.entityVersionLabels?.[String(source)] : undefined) ?? stored ?? "1.0.0_snapshot";
  }
  function chooseWorkflow(id: string) {
    invalidate(); setWorkflowId(id); setBaseBranchOverride("");
    const w = workflows.find((w) => w.id === id);
    setTitleEdited(!!w?.settings.title.trim());
    setConnectionId(w?.connectionId ?? ""); setEnvironment(w?.environment ?? data.environments[0] ?? ""); setSettings({ ...(w?.settings ?? WorkflowSettingsSchema.parse({})), contractVersion: destinationVersion(w?.settings.contractVersion) }); setReferenceJson(JSON.stringify(w?.settings.referenceSubjects ?? {}, null, 2));
  }
  // The product's default workflow is preselected when it supports this target and method.
  const defaultWorkflowId = workflows.find((w) => w.isDefault)?.id;
  useEffect(() => {
    // Preselecting runs once per mount (the component remounts for another target, version or method).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (defaultWorkflowId && !workflowId) chooseWorkflow(defaultWorkflowId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultWorkflowId]);
  async function action(label: string, work: () => Promise<void>) { setBusy(label); setError(null); try { await work(); } catch(e) { setError(e instanceof Error ? e.message : "Deployment request failed"); } finally { setBusy(null); } }
  const generatedTitle = generatedGitPrTitle({ name: data.subjectName ?? entityName, version: settings.contractVersion, environment });
  const effectiveSettings = method === "git" && !titleEdited ? { ...settings, title: generatedTitle } : settings;
  const selectedConnection = data.connections.find((c) => c.id === (method === "git" ? workflow?.connectionId : connectionId));
  const gitTarget = method === "git" && workflow ? data.gitDestinations?.[workflow.id]?.[environment] ?? (selectedConnection ? (() => { const r = gitBranchForEnvironment(data.environmentDetails, environment); return { url: selectedConnection.config.url, branch: r.branch, gitRoot: selectedConnection.config.gitRoot, source: r.overridden ? "environment-override" as const : "environment-name" as const }; })() : undefined) : undefined;
  async function prepare() {
    const ticket = ++revision.current;
    const variables = deploymentVariables({ ...effectiveSettings, referenceSubjects: JSON.parse(referenceJson) });
    const input = { workflowId, format, version: Number(version), environment, ...(method === "git" ? (baseBranchOverride.trim() && baseBranchOverride.trim() !== gitTarget?.branch ? { baseBranch: baseBranchOverride.trim() } : {}) : { connectionId }), variables, idempotencyKey: crypto.randomUUID() };
    const r = await previewDeploymentAction(entityId, input);
    if (ticket !== revision.current) return;
    if ("error" in r) throw new Error(r.error);
    setPreview(r.data); await load();
  }
  async function discard(run: RunView) {
    const r = await discardDeploymentPreviewAction(entityId, run.id);
    if ("error" in r) throw new Error(r.error);
    setPreview(null); await load();
  }
  async function execute(run: RunView) {
    const r = await executeDeploymentAction(entityId, { runId: run.id, planHash: run.planHash });
    if ("error" in r) throw new Error(r.error);
    setPreview(null); await load(); toast.success(r.data.status === "QUEUED" ? "Delivery queued" : `Delivery ${r.data.status.toLowerCase()}`);
  }
  return <div className="flex min-w-0 flex-col gap-4 pt-3" data-testid={`deployment-method-${method}`}>
    <p className="text-sm text-muted-foreground">{method === "git" ? "Create a reviewable GitHub PR containing the selected schema artifacts. The repository owns merge and release." : method === "http" ? "Send the selected artifact files in a JSON envelope. The receiving API owns all subsequent processing." : "Register Avro, JSON Schema or Protobuf with a configured Confluent-compatible registry."}</p>
    <fieldset disabled={!!busy || !data.canRun} className="flex min-w-0 flex-col gap-4">
      {!selectedAvailable && availableVersions.length > 0 && <p className="text-sm text-muted-foreground">Publish this target version in Schemas before delivery. An unavailable selected version is never replaced silently.</p>}
      <FieldGroup className="grid sm:grid-cols-[1fr_auto]"><Field id="deployment-workflow" label="Saved workflow"><Choice id="deployment-workflow" value={workflowId} options={workflows.map((w) => ({ value: w.id, label: w.name + (w.scope === "schema" ? " (schema workflow)" : w.isDefault ? " (default)" : "") }))} onChange={chooseWorkflow} placeholder="Select a product workflow" emptyText={workflowEmptyText} /></Field>{data.productWorkflowsHref && <Link href={data.productWorkflowsHref} className="self-end rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-accent">New workflow</Link>}</FieldGroup>
      {!workflows.length && <p className="break-words text-sm text-muted-foreground">{workflowEmptyText}</p>}
      <FieldGroup className="grid sm:grid-cols-2"><EnvironmentPicker environments={data.environments} value={environment} onChange={(v) => { invalidate(); setEnvironment(v); setBaseBranchOverride(""); }}>{method === "git" && gitTarget && <BaseBranch key={environment} environment={environment} target={gitTarget} override={baseBranchOverride} onOverride={(v) => { invalidate(); setBaseBranchOverride(v); }} />}</EnvironmentPicker>{method === "git" ? <div className="flex min-w-0 flex-col gap-1.5" data-testid="inherited-git-repository"><span className="text-sm font-medium">Git repository</span><div className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-muted/15 px-3 py-2"><p className="text-sm">{selectedConnection?.name ?? "Inherited from the selected workflow"}</p>{gitTarget && <><a href={gitTarget.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 break-all text-xs text-primary hover:underline">{gitTarget.url.replace(/^https?:\/\//, "")}<ArrowUpRight className="size-3 shrink-0" aria-hidden="true" /></a>{gitTarget.gitRoot && <a href={`${gitTarget.url.replace(/\/$/, "")}/tree/HEAD/${gitTarget.gitRoot.split("/").map(encodeURIComponent).join("/")}`} target="_blank" rel="noopener noreferrer" title="Repository root for deliveries" className="inline-flex w-fit min-w-0 items-center gap-1.5 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-foreground hover:bg-accent"><Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="break-all">{gitTarget.gitRoot}/</span></a>}</>}</div></div> : <Field id="workflow-connection" label={method === "registry" ? "Schema registry" : "API endpoint"}><Choice id="workflow-connection" value={connectionId} options={connections.map((c) => ({ value: c.id, label: c.name }))} onChange={(v) => { invalidate(); setConnectionId(v); }} /></Field>}</FieldGroup>
      {workflow && <fieldset className="flex min-w-0 flex-col gap-4 rounded-lg border border-border p-4"><legend className="px-1 text-sm font-medium">Workflow variables</legend><WorkflowVariablesFields method={method} subjectKind="entity" settings={effectiveSettings} generatedTitle={method === "git" ? generatedTitle : undefined} onResetTitle={() => { invalidate(); setTitleEdited(false); }} onChange={(s) => { invalidate(); if (s.title !== effectiveSettings.title) setTitleEdited(!!s.title.trim()); setSettings(s); }} referenceJson={referenceJson} onReferenceChange={(s) => { invalidate(); setReferenceJson(s); }} /></fieldset>}
      {error && !preview && <p role="alert" className="break-words rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
      <Button className="self-end" disabled={!workflow || !selectedAvailable || !connections.some((c) => c.id === connectionId) || !data.environments.includes(environment) || !deploymentMethodsFor(format, data.targetMethods).includes(method)} onClick={() => void action("preview", prepare)}>{busy === "preview" && <Loader2 className="animate-spin" data-icon="inline-start" />}Validate and preview</Button>
    </fieldset>
    <DeploymentPreviewDialog preview={preview} busy={busy} error={error} canRun={data.canRun} onCancel={() => setPreview(null)} onExecute={(run) => void action("execute", () => execute(run))} onDiscard={(run) => void action("discard", async () => { await discard(run); toast.success("Preview discarded"); })} onRegenerate={(run) => void action("regenerate", async () => { await discard(run); await prepare(); })} />
    <section className="flex min-w-0 flex-col gap-3" aria-label="Delivery history"><h3 className="text-sm font-semibold">Delivery history</h3>
      {!runs.length && <p className="text-sm text-muted-foreground">No delivery runs yet. Select a product workflow, validate it, then execute the preview.</p>}
      <div className="flex flex-col gap-2">{runs.map((run) => <DeliveryRunRow key={run.id} run={run} busy={busy} canRun={data.canRun}
        onRefresh={(r) => void action(`status:${r.id}`, async () => { const res = await refreshDeploymentReceiptAction(entityId, r.id); if ("error" in res) throw new Error(res.error); await load(); })}
        onReconcile={(r) => void action("reconcile", () => execute(r))} />)}</div>
    </section>
  </div>;
}

/** Environments shown as one row of buttons up to this many; more fall back to a dropdown. */
const ENVIRONMENT_BUTTONS = 6;

/**
 * The deployment environment, as a compact segmented control (environment names are short), with what the environment implies under it
 * (`children`: the Git base branch).
 */
function EnvironmentPicker({ environments, value, onChange, children }: { environments: string[]; value: string; onChange: (environment: string) => void; children?: ReactNode }) {
  if (environments.length > ENVIRONMENT_BUTTONS) return <div className="flex min-w-0 flex-col gap-2"><Field id="workflow-environment" label="Environment"><Choice id="workflow-environment" value={value} options={environments.map((e) => ({ value: e, label: e }))} onChange={onChange} /></Field>{children}</div>;
  return <div className="flex min-w-0 flex-col gap-2">
    <span id="workflow-environment-label" className="text-sm font-medium">Environment</span>
    <div role="radiogroup" aria-labelledby="workflow-environment-label" data-testid="workflow-environment" className="inline-flex w-fit max-w-full flex-wrap gap-0.5 rounded-md border border-border bg-muted/30 p-0.5">
      {environments.map((e) => <button key={e} type="button" role="radio" aria-checked={e === value} onClick={() => { if (e !== value) onChange(e); }} className={`rounded px-3 py-1 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 ${e === value ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>{e}</button>)}
    </div>
    {children}
  </div>;
}
