"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import ArrowUpRight from "lucide-react/icons/arrow-up-right";
import Folder from "lucide-react/icons/folder";
import GitBranch from "lucide-react/icons/git-branch";
import Pencil from "lucide-react/icons/pencil";
import Loader2 from "lucide-react/icons/loader-circle";
import RefreshCw from "lucide-react/icons/refresh-cw";
import GitMerge from "lucide-react/icons/git-merge";
import GitPullRequest from "lucide-react/icons/git-pull-request";
import GitPullRequestClosed from "lucide-react/icons/git-pull-request-closed";
import GitPullRequestDraft from "lucide-react/icons/git-pull-request-draft";
import Send from "lucide-react/icons/send";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { deploymentMethodsFor } from "@/lib/deployments/target-methods";
import { generatedGitPrTitle } from "@/lib/deployments/pr-title";
import { gitBranchForEnvironment } from "@/lib/deployments/git-branch";
import { Input } from "@/components/ui/input";
import { GitPrPreview } from "@/components/custom/deployments/GitPrPreview";
import { WorkflowSettingsSchema, workflowTargets, type DeploymentMethod, type DeploymentWorkspace, type PreparedPlan, type PullRequestState, type RunView, type WorkflowSettings } from "@/lib/deployments/contracts";
import { DeploymentField as Field, DeploymentChoice as Choice, DEPLOYMENT_METHODS, NO_RELEASED_EVENT_VERSIONS, targetLabel, targetOptions, deploymentVariables, WorkflowVariablesFields } from "@/components/custom/deployments/DeploymentFields";
import { TargetVersionMatrix } from "@/components/custom/deployments/TargetVersionMatrix";
import { CodegenPicker } from "@/components/custom/deployments/CodegenPicker";
import { defaultCodegenSelection } from "@/lib/codegen/defaults";
import { GIT_PAYLOAD_KINDS, type PayloadKind } from "@/lib/event-specs/schema-format";
import { CodegenPackagesPanel } from "@/components/custom/deployments/CodegenPackagesPanel";
import type { EventCodegenPackages } from "@/services/codegen-packages.service";
import type { PackageLanguage } from "@/lib/codegen/packages";
import { getDeploymentWorkspaceAction, previewDeploymentAction, executeDeploymentAction, refreshDeploymentReceiptAction } from "../deployment-actions";
import { EntityDeploymentsTab } from "./EntityDeploymentsTab";
import { EventRecordedDeployments } from "@/features/events/event-page/EventRecordedDeployments";
import { getEventDeploymentWorkspaceAction, previewEventDeploymentAction, executeEventDeploymentAction, refreshEventDeploymentReceiptAction, getEventCodegenPackagesAction } from "../../event-deployment-actions";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { promoteEventAction } from "../../event-actions";
import { isProductionEnvironment } from "@/lib/deployments/environments";

type DeploymentWorkflowsTabProps = { entityId: string; entityName: string; initialFormat?: string; initialVersion?: string; eventProductId?: string };
export function DeploymentWorkflowsTab(props: DeploymentWorkflowsTabProps) {
  return <DeploymentWorkflowEditor key={JSON.stringify([props.entityId, props.initialFormat, props.initialVersion])} {...props} />;
}
export function EventDeploymentWorkflowsTab({ eventId, productId, eventName, initialVersion }: { eventId: string; productId: string; eventName: string; initialVersion?: string }) {
  return <DeploymentWorkflowEditor key={`${eventId}:${productId}:${initialVersion}`} entityId={eventId} entityName={eventName} initialFormat="asyncapi" initialVersion={initialVersion} eventProductId={productId} />;
}
function DeploymentWorkflowEditor({ entityId, entityName, initialFormat = "", initialVersion = "", eventProductId }: DeploymentWorkflowsTabProps) {
  const [data, setData] = useState<DeploymentWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preferredMethod, setPreferredMethod] = useState<DeploymentMethod>("git");
  const [format, setFormat] = useState(initialFormat);
  const [version, setVersion] = useState(eventProductId ? "" : initialVersion);
  const [refresh, setRefresh] = useState(0);
  const load = useCallback(async () => {
    const r = await (eventProductId ? getEventDeploymentWorkspaceAction(entityId, eventProductId) : getDeploymentWorkspaceAction(entityId));
    if ("error" in r) throw new Error(r.error);
    setData(r.data); setError(null);
    setFormat((current) => current || r.data.formats[0]?.key || "");
    const target = r.data.formats.find((f) => f.key === (initialFormat || r.data.formats[0]?.key));
    const requestedVersion = eventProductId && initialVersion ? target?.versions.find((v) => target.versionLabels?.[String(v)] === initialVersion)?.toString() ?? initialVersion : initialVersion;
    setVersion((current) => current || requestedVersion || target?.versions[0]?.toString() || "");
  }, [entityId, eventProductId, initialFormat, initialVersion]);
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
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><p className="min-w-0 flex-1 text-sm text-muted-foreground">{eventProductId ? "Choose a published AsyncAPI version (release or snapshot) and a product workflow to deliver this event contract." : "Choose a published target and a product workflow to deliver this schema."}</p><div className="flex shrink-0 flex-wrap justify-end gap-2 self-end sm:self-start">{data?.canConfigure && <Link href="/admin/workflows/connections" className="self-center text-sm text-primary underline">Deployment settings</Link>}<Button size="sm" variant="outline" disabled={busy} onClick={() => { setBusy(true); setRefresh((n) => n + 1); void load().catch((e: Error) => setError(e.message)).finally(() => setBusy(false)); }}><RefreshCw data-icon="inline-start" />Refresh</Button></div></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data ? (error ? null : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading workflows…</p>) : <>
      <TargetVersionMatrix data={data} />
      <FieldGroup className="grid sm:grid-cols-2"><Field id="deployment-format" label="Target datastore or format"><Choice id="deployment-format" value={format} options={targetOptions().filter((o) => eventProductId ? o.value === "asyncapi" : o.value !== "asyncapi")} onChange={(v) => { setFormat(v); setVersion(data.formats.find((f) => f.key === v)?.versions[0]?.toString() ?? ""); }} /></Field><Field id="deployment-version" label={eventProductId ? "Event version" : "Published artifact version"}><Choice id="deployment-version" value={version} options={versions.map((v) => ({ value: String(v), label: `v${data.formats.find((f) => f.key === format)?.versionLabels?.[String(v)] ?? v}` }))} onChange={setVersion} placeholder={versions.length ? "Select…" : eventProductId ? "No published versions" : "No published versions"} emptyText={eventProductId ? NO_RELEASED_EVENT_VERSIONS : "No published artifacts are available. Generate and publish this target in Schemas before deploying."} showEmptyHint /></Field></FieldGroup>
      {eventProductId && <EventVersionNotice data={data} version={version} />}
      <Tabs value={method} onValueChange={(v) => setPreferredMethod(v as DeploymentMethod)} className="min-w-0">
        <div className="min-w-0 overflow-x-auto p-1"><TabsList variant="line" aria-label="Deployment methods">{DEPLOYMENT_METHODS.filter((m) => allowedMethods.includes(m.value)).map((m) => <TabsTrigger key={m.value} value={m.value} className="shrink-0 px-4">{m.label}</TabsTrigger>)}</TabsList></div>
        {DEPLOYMENT_METHODS.filter((m) => allowedMethods.includes(m.value)).map((m) => <TabsContent key={m.value} value={m.value} className="min-w-0">{method === m.value && <MethodDeployment key={`${m.value}:${format}:${version}:${refresh}`} entityId={entityId} eventProductId={eventProductId} method={m.value} format={format} version={version} data={data} load={load} />}</TabsContent>)}
      </Tabs>
      <details className="rounded-lg border border-border p-4"><summary className="cursor-pointer text-sm font-medium">{eventProductId ? "Record an environment deployment" : "Record an environment deployment or compare stored output"}</summary>
        {!!data.legacyMarkers?.length && <p className="mt-3 text-sm text-muted-foreground">Legacy markers (environment unknown): {data.legacyMarkers.map((m) => `${m.format} v${m.version}`).join(", ")}</p>}
        <div className="mt-4">{eventProductId ? <EventRecordedDeployments eventId={entityId} productId={eventProductId} data={data} onRecorded={load} /> : <EntityDeploymentsTab entityId={entityId} entityName={entityName} environments={data.environments} publishedVersions={data.formats} onRecorded={load} />}</div>
      </details>
    </>}
  </div>;
}

function MethodDeployment({ entityId, eventProductId, method, format, version, data, load }: { entityId: string; eventProductId?: string; method: DeploymentMethod; format: string; version: string; data: DeploymentWorkspace; load: () => Promise<void> }) {
  const [workflowId, setWorkflowId] = useState("");
  const [connectionId, setConnectionId] = useState("");
  const [environment, setEnvironment] = useState(data.environments[0] ?? "");
  const [settings, setSettings] = useState<WorkflowSettings>(() => WorkflowSettingsSchema.parse({}));
  const [titleEdited, setTitleEdited] = useState(false);
  const [baseBranchOverride, setBaseBranchOverride] = useState("");
  const [referenceJson, setReferenceJson] = useState("{}");
  const [preview, setPreview] = useState<{ run: RunView; plan: PreparedPlan } | null>(null);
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
    eventProductId ? "Whole AsyncAPI contracts require a generic Git or API workflow. Payload workflows remain available in the entity’s Deployments tab." : "Create or update a product workflow for this target and delivery method.",
  ].join(" ");
  const workflow = workflows.find((w) => w.id === workflowId);
  const availableVersions = data.formats.find((f) => f.key === format)?.versions ?? [];
  const selectedAvailable = availableVersions.includes(Number(version));
  const runs = data.runs.filter((r) => r.method === method);
  /**
   * The destination contract version a workflow starts with: the version being delivered (an event's published version, or the entity version
   * the selected artifact was generated from), so a PR's directory follows what it carries. A workflow's stored value is only the fallback:
   * the deployer overrides it per PR in the field.
   */
  function destinationVersion(stored: string | undefined): string {
    const target = data.formats.find((f) => f.key === format);
    if (eventProductId) return target?.versionLabels?.[version] ?? "1.0.0";
    const source = target?.sourceVersions?.[version];
    return (source !== undefined ? data.entityVersionLabels?.[String(source)] : undefined) ?? stored ?? "1.0.0_snapshot";
  }
  function chooseWorkflow(id: string) {
    invalidate(); setWorkflowId(id); setBaseBranchOverride("");
    const w = workflows.find((w) => w.id === id);
    setTitleEdited(!!w?.settings.title.trim());
    setConnectionId(w?.connectionId ?? ""); setEnvironment(w?.environment ?? data.environments[0] ?? ""); setSettings(withDefaultCodegen({ ...(w?.settings ?? WorkflowSettingsSchema.parse({})), contractVersion: destinationVersion(w?.settings.contractVersion) }, eventProductId ? data.codeGenerators : undefined, data.formats.find((f) => f.key === format)?.payloadKinds?.[version])); setReferenceJson(JSON.stringify(w?.settings.referenceSubjects ?? {}, null, 2));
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
  const generatedTitle = generatedGitPrTitle({ schema: eventProductId ? data.subjectName ?? data.entitySlug ?? entityId : data.entitySlug ?? entityId, format, version: data.formats.find((f) => f.key === format)?.versionLabels?.[version] ?? version, environment, contractVersion: settings.contractVersion });
  const effectiveSettings = method === "git" && !titleEdited ? { ...settings, title: generatedTitle } : settings;
  const selectedConnection = data.connections.find((c) => c.id === (method === "git" ? workflow?.connectionId : connectionId));
  const gitTarget = method === "git" && workflow ? data.gitDestinations?.[workflow.id]?.[environment] ?? (selectedConnection ? (() => { const r = gitBranchForEnvironment(data.environmentDetails, environment); return { url: selectedConnection.config.url, branch: r.branch, gitRoot: selectedConnection.config.gitRoot, source: r.overridden ? "environment-override" as const : "environment-name" as const }; })() : undefined) : undefined;
  // Packages of the event version's schemas (event, payload owner, shared entities), for derived package options and overrides.
  const [packages, setPackages] = useState<EventCodegenPackages | null>(null);
  const codegenActive = !!eventProductId && method === "git" && Number(version) > 0;
  const loadPackages = useCallback(async () => {
    if (!codegenActive) return;
    try { const r = await getEventCodegenPackagesAction(entityId, eventProductId!, Number(version)); if ("success" in r) setPackages(r.data); } catch { /* The panel stays hidden; preview still derives packages on the server. */ }
  }, [codegenActive, entityId, eventProductId, version]);
  useEffect(() => {
    // Loading updates state only after the server action resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPackages();
  }, [loadPackages]);
  const packagesOf = (o?: EventCodegenPackages["owners"][number]) => o ? Object.fromEntries(Object.entries(o.packages).map(([l, p]) => [l, p.value])) as Partial<Record<PackageLanguage, string>> : {};
  const eventOwner = packages?.owners.find((o) => o.kind === "event");
  const derivedPackages = packages ? { event: packagesOf(eventOwner), payload: packagesOf(packages.owners.find((o) => o.kind === "entity" && o.id === packages.payloadOwnerId) ?? eventOwner) } : undefined;
  // A saved default naming a generator the tenant no longer offers is shown as removed by the picker and never sent; one not
  // installed on this server is shown as skipped, so the preview still runs (schema files only when nothing is left).
  const offeredCodegen = settings.codegen.filter((s) => data.codeGenerators?.some((g) => g.id === s.generatorId && g.available));
  const packageLanguages = [...new Set(offeredCodegen.flatMap((c) => data.codeGenerators?.find((g) => g.id === c.generatorId)?.fields.flatMap((f) => (f.package ? [f.package.language] : [])) ?? []))];
  // Promoting an event snapshot to a production environment needs a release first (production takes releases only). Releasing is its
  // own confirmed step, never a side effect of Preview: a cancelled or failed preview must not leave a release behind.
  const selectedLabel = data.formats.find((f) => f.key === format)?.versionLabels?.[version];
  const releaseNeeded = !!eventProductId && !!selectedLabel?.endsWith("_snapshot") && isProductionEnvironment(environment, data.environmentDetails);
  const { confirm, confirmDialog } = useConfirm();
  async function release() {
    const released = selectedLabel?.replace(/_snapshot$/, "");
    if (!await confirm({ title: `Release v${released}?`, description: `${environment} takes released versions only. Releasing v${selectedLabel} as v${released} cannot be undone.`, confirmLabel: `Release v${released}` })) return;
    const r = await promoteEventAction(entityId, eventProductId!);
    if (!r.success) throw new Error(r.error);
    invalidate(); await load(); toast.success(`Released v${r.data.label}`);
  }
  async function prepare() {
    const ticket = ++revision.current;
    // Events always send their generator selection (an empty list overrides the workflow default); entities never generate code.
    const variables = { ...deploymentVariables({ ...effectiveSettings, referenceSubjects: JSON.parse(referenceJson) }), ...(eventProductId && method === "git" ? { codegen: offeredCodegen } : {}) };
    const input = { workflowId, format, version: Number(version), environment, ...(method === "git" ? (baseBranchOverride.trim() && baseBranchOverride.trim() !== gitTarget?.branch ? { baseBranch: baseBranchOverride.trim() } : {}) : { connectionId }), variables, idempotencyKey: crypto.randomUUID() };
    const r = await (eventProductId ? previewEventDeploymentAction(entityId, eventProductId, input) : previewDeploymentAction(entityId, input));
    if (ticket !== revision.current) return;
    if ("error" in r) throw new Error(r.error);
    setPreview(r.data); await load();
  }
  async function execute(run: RunView) {
    const input = { runId: run.id, planHash: run.planHash };
    const r = await (eventProductId ? executeEventDeploymentAction(entityId, eventProductId, input) : executeDeploymentAction(entityId, input));
    if ("error" in r) throw new Error(r.error);
    setPreview(null); await load(); toast.success(r.data.status === "QUEUED" ? "Delivery queued" : `Delivery ${r.data.status.toLowerCase()}`);
  }
  return <div className="flex min-w-0 flex-col gap-4 pt-3" data-testid={`deployment-method-${method}`}>
    <p className="text-sm text-muted-foreground">{method === "git" ? "Create a reviewable GitHub PR containing the selected schema artifacts. The repository owns merge and release." : method === "http" ? "Send the selected artifact files in a JSON envelope. The receiving API owns all subsequent processing." : (eventProductId ? "Register every message's value and key schema with a configured Confluent-compatible registry, under subjects derived from the event's channels." : "Register Avro, JSON Schema or Protobuf with a configured Confluent-compatible registry.")}</p>
    <fieldset disabled={!!busy || !data.canRun} className="flex min-w-0 flex-col gap-4">

      {!selectedAvailable && availableVersions.length > 0 && <p className="text-sm text-muted-foreground">{eventProductId ? "Publish an event version before delivery. An unavailable selected version is never replaced silently." : "Publish this target version in Schemas before delivery. An unavailable selected version is never replaced silently."}</p>}
      <FieldGroup className="grid sm:grid-cols-[1fr_auto]"><Field id="deployment-workflow" label="Saved workflow"><Choice id="deployment-workflow" value={workflowId} options={workflows.map((w) => ({ value: w.id, label: w.name + (w.scope === "schema" ? " (schema workflow)" : w.isDefault ? " (default)" : "") }))} onChange={chooseWorkflow} placeholder="Select a product workflow" emptyText={workflowEmptyText} /></Field>{data.productWorkflowsHref && <Link href={data.productWorkflowsHref} className="self-end rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-accent">New workflow</Link>}</FieldGroup>
      {!workflows.length && <p className="break-words text-sm text-muted-foreground">{workflowEmptyText}</p>}
      <FieldGroup className="grid sm:grid-cols-2"><EnvironmentPicker environments={data.environments} value={environment} onChange={(v) => { invalidate(); setEnvironment(v); setBaseBranchOverride(""); }}>{method === "git" && gitTarget && <BaseBranch key={environment} environment={environment} target={gitTarget} override={baseBranchOverride} onOverride={(v) => { invalidate(); setBaseBranchOverride(v); }} />}</EnvironmentPicker>{method === "git" ? <div className="flex min-w-0 flex-col gap-1.5" data-testid="inherited-git-repository"><span className="text-sm font-medium">Git repository</span><div className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-muted/15 px-3 py-2"><p className="text-sm">{selectedConnection?.name ?? "Inherited from the selected workflow"}</p>{gitTarget && <><a href={gitTarget.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 break-all text-xs text-primary hover:underline">{gitTarget.url.replace(/^https?:\/\//, "")}<ArrowUpRight className="size-3 shrink-0" aria-hidden="true" /></a>{gitTarget.gitRoot && <a href={`${gitTarget.url.replace(/\/$/, "")}/tree/HEAD/${gitTarget.gitRoot.split("/").map(encodeURIComponent).join("/")}`} target="_blank" rel="noopener noreferrer" title="Repository root for deliveries" className="inline-flex w-fit min-w-0 items-center gap-1.5 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-foreground hover:bg-accent"><Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="break-all">{gitTarget.gitRoot}/</span></a>}</>}</div></div> : <Field id="workflow-connection" label={method === "registry" ? "Schema registry" : "API endpoint"}><Choice id="workflow-connection" value={connectionId} options={connections.map((c) => ({ value: c.id, label: c.name }))} onChange={(v) => { invalidate(); setConnectionId(v); }} /></Field>}</FieldGroup>
      {workflow && <fieldset className="flex min-w-0 flex-col gap-4 rounded-lg border border-border p-4"><legend className="px-1 text-sm font-medium">Workflow variables</legend><WorkflowVariablesFields method={method} subjectKind={eventProductId ? "event" : "entity"} settings={effectiveSettings} generatedTitle={method === "git" ? generatedTitle : undefined} onResetTitle={() => { invalidate(); setTitleEdited(false); }} onChange={(s) => { invalidate(); if (s.title !== effectiveSettings.title) setTitleEdited(!!s.title.trim()); setSettings(s); }} referenceJson={referenceJson} onReferenceChange={(s) => { invalidate(); setReferenceJson(s); }} /></fieldset>}
      {workflow && eventProductId && method === "git" && <CodegenPicker generators={data.codeGenerators ?? []} hasHeaderSources={data.hasHeaderSources} value={settings.codegen} destination={effectiveSettings.contractVersion} configureHref={data.canConfigure ? "/admin/workflows/codegen" : null} derivedPackages={derivedPackages} onChange={(codegen) => { invalidate(); setSettings((current) => ({ ...current, codegen })); }} />}
      {workflow && codegenActive && packages && offeredCodegen.length > 0 && <section aria-label="Packages" className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-4"><h3 className="text-sm font-medium">Packages</h3><CodegenPackagesPanel eventId={entityId} productId={eventProductId!} data={packages} languages={packageLanguages} onChanged={async () => { invalidate(); await loadPackages(); }} /></section>}
      {busy === "preview" && eventProductId && method === "git" && offeredCodegen.length > 0 && <ul role="status" aria-label="Code generation progress" className="flex flex-col gap-1 text-sm text-muted-foreground">{offeredCodegen.map((s) => <li key={s.generatorId} className="flex items-center gap-2"><Loader2 className="size-3.5 animate-spin" aria-hidden="true" />Generating {data.codeGenerators?.find((g) => g.id === s.generatorId)?.label ?? s.generatorId}…</li>)}</ul>}
      {error && !preview && <p role="alert" className="break-words rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
      {releaseNeeded && <div className="flex flex-wrap items-center justify-end gap-3 self-end text-sm" data-testid="release-before-production"><span className="text-muted-foreground">{`${environment} takes released versions only: release v${selectedLabel} first.`}</span><Button variant="outline" onClick={() => void action("release", release)}>{busy === "release" && <Loader2 className="animate-spin" data-icon="inline-start" />}{`Release v${selectedLabel?.replace(/_snapshot$/, "")}`}</Button></div>}
      <Button className="self-end" disabled={releaseNeeded || !workflow || !selectedAvailable || !connections.some((c) => c.id === connectionId) || !data.environments.includes(environment) || !deploymentMethodsFor(format, data.targetMethods).includes(method)} onClick={() => void action("preview", prepare)}>{busy === "preview" && <Loader2 className="animate-spin" data-icon="inline-start" />}Validate and preview</Button>
    </fieldset>
      <Dialog open={!!preview} onOpenChange={(open) => { if (!open && !busy) setPreview(null); }}>
        {preview && <DialogContent className="sm:max-w-5xl max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden" data-testid="deployment-preview">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">Review {preview.run.method === "git" ? "Git PR" : preview.run.method === "registry" ? "schema registration" : "API delivery"}<Badge variant="info">{preview.run.environment}</Badge></DialogTitle>
            <DialogDescription>Validated against the pinned destination. Nothing is written until you confirm.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 min-w-0 overflow-y-auto">
            {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
            {preview.run.method === "git" ? <GitPrPreview key={preview.run.id} plan={preview.plan} /> : <div className="flex min-w-0 flex-col gap-3">
              <h3 className="text-sm font-semibold">{preview.plan.bundle.format} v{preview.plan.bundle.versionLabel ?? preview.plan.bundle.version}</h3>
              <p className="break-all text-xs text-muted-foreground">{preview.plan.bundle.contentHash}</p>
              <p className="break-all text-sm">Destination: {preview.plan.connectionConfig.url}</p>
              <ul className="list-inside list-disc text-sm text-muted-foreground">{preview.plan.validation.map((v) => <li key={v}>{v}</li>)}</ul>
              <div className="max-h-96 overflow-auto rounded-md bg-muted/30 p-3"><pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(preview.plan.files ?? { destination: preview.plan.connectionConfig.url, artifact: preview.plan.bundle }, null, 2)}</pre></div>
            </div>}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={!!busy} onClick={() => setPreview(null)}>Cancel</Button>
            <Button disabled={!!busy || !data.canRun || (preview.run.method === "git" && preview.plan.fileChanges?.every((file) => file.status === "unchanged"))} data-testid="deployment-execute" onClick={() => void action("execute", () => execute(preview.run))}>{busy === "execute" ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Send data-icon="inline-start" />}{preview.run.method === "git" ? "Create Git PR" : preview.run.method === "registry" ? "Register schema" : "Send to API"}</Button>
          </DialogFooter>
        </DialogContent>}
      </Dialog>
      {confirmDialog}
      <section className="flex min-w-0 flex-col gap-3" aria-label="Delivery history"><h3 className="text-sm font-semibold">Delivery history</h3>
        {!runs.length && <p className="text-sm text-muted-foreground">No delivery runs yet. Select a product workflow, validate it, then execute the preview.</p>}
        <div className="flex flex-col gap-2">{runs.map((run) => <div key={run.id} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-3" data-testid="deployment-run">
          <span className="text-sm font-medium">{DEPLOYMENT_METHODS.find((m) => m.value === run.method)?.label} · {run.format} v{run.artifactVersionLabel ?? run.artifactVersion}</span><span className="text-sm text-muted-foreground">{run.environment}</span>
          {/* One status per run: a PR's own state once there is a PR, the run's state before (and for every other method). */}
          {run.receipt?.state ? <PrStatusBadge state={run.receipt.state} /> : <Badge variant={run.status === "SUCCEEDED" ? "success" : run.status === "FAILED" ? "destructive" : "secondary"}>{run.receipt?.outcome ?? run.status.toLowerCase()}</Badge>}
          <span className="ml-auto text-xs text-muted-foreground">{new Date(run.createdAt).toLocaleString()} · {run.attemptCount} attempt(s)</span>
          {run.receipt?.url?.startsWith("https://") && <a href={run.receipt.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm text-primary underline">Open PR<ArrowUpRight className="size-3" /></a>}
          {run.receipt?.prNumber && <Tooltip><TooltipTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Refresh PR status" data-testid="deployment-pr-refresh" disabled={!!busy} onClick={() => void action(`status:${run.id}`, async () => { const r = await (eventProductId ? refreshEventDeploymentReceiptAction(entityId, eventProductId, run.id) : refreshDeploymentReceiptAction(entityId, run.id)); if ("error" in r) throw new Error(r.error); await load(); })} />}><RefreshCw className={busy === `status:${run.id}` ? "animate-spin" : undefined} /></TooltipTrigger><TooltipContent>Refresh PR status</TooltipContent></Tooltip>}
          {run.status === "UNKNOWN" && run.method !== "http" && data.canRun && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void action("reconcile", () => execute(run))}>Reconcile delivery</Button>}
          {run.error && <p className="w-full text-sm text-destructive">{run.error}</p>}
          {run.receipt?.registrations && <ul className="w-full text-xs text-muted-foreground">{run.receipt.registrations.map((r) => <li key={r.path}>{r.subject}: registry v{r.version}, schema ID {r.id}</li>)}</ul>}
        </div>)}</div>
      </section>
  </div>;
}

/**
 * Code generation is on by default for an event's Git PR: a workflow that names no generators starts with every tenant-enabled,
 * installed generator selected (tenant defaults apply); the deployer can untick any of them for this PR.
 */
/**
 * What an event deployment sends: the selected PUBLISHED version, with the payload format it was published with, and a warning when the
 * draft has changes no version carries (a representation changed since is not delivered until a new version is published).
 */
function EventVersionNotice({ data, version }: { data: DeploymentWorkspace; version: string }) {
  const asyncapi = data.formats.find((f) => f.key === "asyncapi");
  const label = asyncapi?.versionLabels?.[version];
  const payload = asyncapi?.payloadLabels?.[version];
  if (!label && !data.unpublishedChanges) return null;
  // Payload formats a Git delivery of an event accepts (the published version's, not the draft's).
  const gitReady = (asyncapi?.payloadKinds?.[version] ?? []).every((kind) => GIT_PAYLOAD_KINDS.has(kind));
  return <div className="flex min-w-0 flex-col gap-1 text-sm" data-testid="event-version-notice">
    {label && payload && <p className="text-muted-foreground">v{label} was published with <span className="font-medium text-foreground">{payload}</span> payloads.{!gitReady && " Git delivery needs Avro or JSON Schema 2020-12."}</p>}
    {data.unpublishedChanges && <p role="status" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-foreground">This event has unpublished changes. Deployment delivers published versions only: publish a new version to deliver them.</p>}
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

type GitTargetView = { branch: string; source: "gitops-stage" | "environment-override" | "environment-name" | string };
/**
 * The PR's base branch: each environment has one (GitOps stage branch, configured branch, or a branch named after it), shown as a branch
 * chip. "Override" swaps in an input for this PR only; GitOps stage branches cannot be overridden.
 */
function BaseBranch({ environment, target, override, onOverride }: { environment: string; target: GitTargetView; override: string; onOverride: (branch: string) => void }) {
  const [editing, setEditing] = useState(false);
  const overridden = !!override.trim() && override.trim() !== target.branch;
  const locked = target.source === "gitops-stage";
  const source = locked ? `GitOps stage branch for ${environment}` : overridden ? `Overrides ${target.branch} for this PR only` : target.source === "environment-override" ? `Configured branch for ${environment}` : `Named after ${environment}; set another in deployment settings`;
  const reset = () => { onOverride(""); setEditing(false); };
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="git-base-branch-row">
    <span className="font-medium text-foreground">Base branch</span>
    {editing || overridden
      ? <span className="inline-flex min-w-0 items-center gap-1"><GitBranch className="size-3.5 shrink-0" aria-hidden="true" /><Input aria-label="Base branch" className="h-7 w-48 max-w-full px-2 font-mono text-xs" spellCheck={false} maxLength={200} autoFocus={editing && !overridden} value={override} onChange={(e) => onOverride(e.target.value)} onBlur={() => { if (!overridden) reset(); }} /><Button type="button" variant="ghost" size="xs" onClick={reset}>Reset</Button></span>
      : <span className="inline-flex min-w-0 items-center gap-1"><span data-testid="git-base-branch" className="inline-flex min-w-0 items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-foreground"><GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="break-all">{target.branch}</span></span>{!locked && <Button type="button" variant="ghost" size="xs" aria-label="Override base branch" onClick={() => { onOverride(target.branch); setEditing(true); }}><Pencil data-icon="inline-start" />Override</Button>}</span>}
    <span data-testid="git-branch-source">{source}.</span>
  </div>;
}

function withDefaultCodegen(settings: WorkflowSettings, generators: readonly { id: string; enabled: boolean; available: boolean; engine?: string }[] | undefined, payloadKinds?: readonly PayloadKind[]): WorkflowSettings {
  if (!generators || settings.codegen.length) return settings;
  return { ...settings, codegen: defaultCodegenSelection(generators, payloadKinds) };
}

const PR_STATUS: Record<PullRequestState, { label: string; variant: "success" | "secondary" | "info" | "destructive"; Icon: typeof GitPullRequest }> = {
  open: { label: "Open", variant: "success", Icon: GitPullRequest },
  draft: { label: "Draft", variant: "secondary", Icon: GitPullRequestDraft },
  merged: { label: "Merged", variant: "info", Icon: GitMerge },
  closed: { label: "Closed", variant: "destructive", Icon: GitPullRequestClosed },
};

function PrStatusBadge({ state }: { state: PullRequestState }) {
  const status = PR_STATUS[state] ?? PR_STATUS.open;
  return <Badge variant={status.variant} data-testid="deployment-pr-status"><status.Icon data-icon="inline-start" />PR {status.label}</Badge>;
}
