"use client";

import type { ReactNode } from "react";
import { targetSpec } from "@/lib/schema-targets/spec-versions";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getSchemaTargetCatalog, getSchemaTargetDefinition } from "@/lib/schema-targets/catalog";
import { deploymentMethodsFor, registryCapable, type TargetMethodMappings } from "@/lib/deployments/target-methods";
import { SUBJECT_STRATEGIES, type DeploymentMethod, type SubjectStrategy, type WorkflowSettings } from "@/lib/deployments/contracts";
import { COMPATIBILITY_MODES, type CompatibilityMode } from "@/lib/compatibility/types";

export const DEPLOYMENT_METHODS = [{ value: "git", label: "Git PR" }, { value: "http", label: "API endpoint" }, { value: "registry", label: "Schema registry" }] as const;
export const NO_RELEASED_EVENT_VERSIONS = "No event versions are available. Publish a snapshot or release from the event header before deploying.";
export const targetLabel = (key: string) => key === "asyncapi" ? "AsyncAPI (Events)" : getSchemaTargetDefinition(key)?.displayName ?? key;
/** The target with the specification version it is generated in: "Avro Schema · Avro 1.12.2", "AsyncAPI (Events) · AsyncAPI 3.1.0". */
export const targetLabelWithSpec = (key: string) => { const spec = targetSpec(key); return spec ? `${targetLabel(key)} · ${spec.label}` : targetLabel(key); };
export function targetOptions(method?: DeploymentMethod, mappings?: TargetMethodMappings) {
  return [...getSchemaTargetCatalog().filter((t) => t.enabledInSchemaTab), { key: "asyncapi", displayName: "AsyncAPI (Events)" }].filter((t) => (!method || (method !== "registry" || registryCapable(t.key)) && deploymentMethodsFor(t.key, mappings).includes(method))).map((t) => ({ value: t.key, label: targetLabelWithSpec(t.key) }));
}
export function DeploymentField({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <Field><FieldLabel htmlFor={id}>{label}</FieldLabel>{children}</Field>;
}
export function DeploymentChoice({ id, value, options, onChange, placeholder = "Select…", emptyText = "No options available.", showEmptyHint = false }: { id: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; placeholder?: string; emptyText?: string; showEmptyHint?: boolean }) {
  const empty = options.length === 0;
  const hintId = empty && showEmptyHint ? `${id}-empty-hint` : undefined;
  return <>
    <Select value={empty ? null : value || null} onValueChange={(v) => { if (v !== null) onChange(v); }} items={options}>
      <SelectTrigger id={id} className="min-w-0 w-full" title={empty ? emptyText : undefined} aria-describedby={hintId}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent className={empty ? "max-w-[calc(100vw-2rem)]" : undefined}><SelectGroup>{empty
        ? <p role="status" className="max-w-80 whitespace-normal break-words px-3 py-2 text-sm text-muted-foreground">{emptyText}</p>
        : options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>
    {hintId && <p id={hintId} className="text-xs text-muted-foreground">{emptyText}</p>}
  </>;
}
export function deploymentVariables(s: WorkflowSettings) {
  const { contractVersion, title, metadata, example, topicConfig, subject, referenceSubjects, expectedPayloadHash } = s;
  return { contractVersion, title, metadata, example, topicConfig, subject, referenceSubjects, expectedPayloadHash };
}
/** Registry subject naming, as producers and consumers must configure it (`value.subject.name.strategy`). */
export const SUBJECT_STRATEGY_OPTIONS: { value: SubjectStrategy; label: string; example: string }[] = [
  { value: "topic", label: "Topic name", example: "orders-value, orders-key" },
  { value: "record", label: "Record name", example: "com.acme.OrderCreated" },
  { value: "topic-record", label: "Topic and record name", example: "orders-com.acme.OrderCreated" },
];
const DOMAIN_POLICY = "domain";
const REGISTRY_COMPATIBILITY_OPTIONS = [{ value: DOMAIN_POLICY, label: "Domain policy" }, ...COMPATIBILITY_MODES.map((m) => ({ value: m, label: m }))];
const strategyLabel = (s: SubjectStrategy) => SUBJECT_STRATEGY_OPTIONS.find((o) => o.value === s)?.label ?? s;
export function WorkflowVariablesFields({ method, settings, onChange, referenceJson, onReferenceChange, generatedTitle, onResetTitle, subjectKind, editStrategy = false }: {
  generatedTitle?: string; onResetTitle?: () => void;
  method: DeploymentMethod; settings: WorkflowSettings; onChange: (s: WorkflowSettings) => void; referenceJson: string; onReferenceChange: (s: string) => void;
  /** The deployment subject: an event's registry subjects are all derived from its channels. Absent on the workflow editor. */
  subjectKind?: "entity" | "event";
  /** The workflow editor sets the naming strategy; a deployment only shows it (it must match the client configuration). */
  editStrategy?: boolean;
}) {
  const set = <K extends keyof WorkflowSettings>(key: K, value: WorkflowSettings[K]) => onChange({ ...settings, [key]: value });
  return <FieldGroup>
    {method === "http" && <p className="text-sm text-muted-foreground">The API receives the selected target, version, environment and artifact files. No additional variables are required.</p>}
    {method === "git" && <>
      <FieldGroup className="grid sm:grid-cols-2">
        <DeploymentField id="workflow-contract-version" label="Destination contract version"><Input id="workflow-contract-version" value={settings.contractVersion} onChange={(e) => set("contractVersion", e.target.value)} /></DeploymentField>
        <DeploymentField id="workflow-title" label={generatedTitle ? "PR title" : "PR title (optional)"}><Input id="workflow-title" maxLength={250} value={settings.title} onChange={(e) => set("title", e.target.value)} />{generatedTitle && onResetTitle && <Button variant="ghost" size="sm" className="self-start" onClick={onResetTitle}>Reset to generated</Button>}</DeploymentField>
      </FieldGroup>
    </>}
    {method === "registry" && <>
      {editStrategy
        ? <DeploymentField id="workflow-subject-strategy" label="Subject naming">
            <DeploymentChoice id="workflow-subject-strategy" value={settings.subjectStrategy} options={SUBJECT_STRATEGY_OPTIONS.map((o) => ({ value: o.value, label: `${o.label} (${o.example})` }))} onChange={(v) => set("subjectStrategy", (SUBJECT_STRATEGIES as readonly string[]).includes(v) ? v as SubjectStrategy : "topic")} />
            <p className="text-xs text-muted-foreground">Match the producers&apos; and consumers&apos; subject name strategy. Events derive every subject from their channels; schemas use it when the subject is left blank (record name only).</p>
          </DeploymentField>
        : <p className="text-sm text-muted-foreground" data-testid="subject-strategy-summary">Subject naming: {strategyLabel(settings.subjectStrategy)} (set on the workflow).</p>}
      {editStrategy
        ? <DeploymentField id="workflow-registry-compatibility" label="Subject compatibility">
            <DeploymentChoice id="workflow-registry-compatibility" value={settings.registryCompatibility || DOMAIN_POLICY} options={REGISTRY_COMPATIBILITY_OPTIONS} onChange={(v) => set("registryCompatibility", v === DOMAIN_POLICY ? "" : (COMPATIBILITY_MODES as readonly string[]).includes(v) ? v as CompatibilityMode : "")} />
            <p className="text-xs text-muted-foreground">Set on every subject this workflow registers to, so the registry refuses an incompatible schema. Domain policy uses the domain&apos;s compatibility setting; without one the registry keeps its own.</p>
          </DeploymentField>
        : <p className="text-sm text-muted-foreground" data-testid="registry-compatibility-summary">Subject compatibility: {settings.registryCompatibility || "domain policy"} (set on the workflow).</p>}
      {subjectKind === "event"
        ? <p className="text-sm text-muted-foreground" data-testid="event-subjects-derived">Each message&apos;s value and key schema is registered under a subject derived from the event&apos;s channel and record names. The preview lists every subject.</p>
        : <>
          <DeploymentField id="workflow-subject" label={settings.subjectStrategy === "record" ? "Registry subject (optional)" : "Registry subject"}><Input id="workflow-subject" value={settings.subject} onChange={(e) => set("subject", e.target.value)} placeholder={settings.subjectStrategy === "record" ? "Derived from the record name when blank" : "account-activation-value"} /></DeploymentField>
          <DeploymentField id="workflow-references" label="Dependency subjects (JSON, optional)"><Textarea id="workflow-references" value={referenceJson} onChange={(e) => onReferenceChange(e.target.value)} rows={3} /><p className="text-xs text-muted-foreground">Map dependent artifact paths to their registry subjects. Unmapped dependencies use the name they are referenced by. Registry versions are assigned independently.</p></DeploymentField>
        </>}
    </>}
  </FieldGroup>;
}
