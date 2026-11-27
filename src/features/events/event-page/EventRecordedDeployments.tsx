"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { DeploymentField as Field, DeploymentChoice as Choice, NO_RELEASED_EVENT_VERSIONS } from "@/components/custom/deployments/DeploymentFields";
import { recordEventDeploymentAction, removeEventDeploymentRecordAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";
import type { DeploymentWorkspace } from "@/lib/deployments/contracts";

export function EventRecordedDeployments({ eventId, productId, data, onRecorded }: {
  eventId: string; productId: string; data: DeploymentWorkspace; onRecorded: () => Promise<void>;
}) {
  const target = data.formats.find((f) => f.key === "asyncapi");
  const [version, setVersion] = useState("");
  const [environment, setEnvironment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function record(work: () => Promise<{ error: string } | { success: true; data: unknown }>) {
    setBusy(true); setError(null);
    try {
      const result = await work();
      if ("error" in result) { setError(result.error); return; }
      await onRecorded();
    } catch { setError("Could not update the deployment record. Refresh and try again."); }
    finally { setBusy(false); }
  }
  return <div className="space-y-4" data-testid="event-recorded-deployments">
    <p className="text-sm text-muted-foreground">Record the released version you have deployed to each environment. These records are manual; a Git PR or API receipt does not confirm a running deployment.</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <form onSubmit={(e) => { e.preventDefault(); void record(() => recordEventDeploymentAction(eventId, productId, { version: Number(version), environment })); }}>
      <fieldset disabled={busy || !data.canRun} className="space-y-3">
        <FieldGroup className="grid sm:grid-cols-2">
          <Field id="event-record-version" label="Version to record"><Choice id="event-record-version" value={version} onChange={setVersion} options={(target?.versions ?? []).map((v) => ({ value: String(v), label: `v${target?.versionLabels?.[String(v)] ?? v}` }))} placeholder={target?.versions.length ? "Select…" : "No published versions"} emptyText={NO_RELEASED_EVENT_VERSIONS} showEmptyHint /></Field>
          <Field id="event-record-environment" label="Environment"><Choice id="event-record-environment" value={environment} onChange={setEnvironment} options={data.environments.map((name) => ({ value: name, label: name }))} /></Field>
        </FieldGroup>
        <div className="flex justify-end"><Button type="submit" size="sm" variant="outline" disabled={!target?.versions.includes(Number(version)) || !data.environments.includes(environment)}>Record deployment</Button></div>
      </fieldset>
    </form>
    {data.recorded.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border">
      {data.recorded.map((r) => <li key={r.environment} className="flex flex-wrap items-center gap-2 p-3 text-sm">
        <span className="font-medium">{r.environment}</span><span className="text-muted-foreground">v{target?.versionLabels?.[String(r.version)] ?? r.version}</span>
        {r.source === "RUN" ? <span className="ml-auto text-xs text-muted-foreground">delivered</span> : <Button type="button" size="xs" variant="ghost" className="ml-auto" disabled={busy || !data.canRun} aria-label={`Remove ${r.environment} deployment record`} onClick={() => void record(() => removeEventDeploymentRecordAction(eventId, productId, r.environment))}>Remove record</Button>}
      </li>)}
    </ul>}
  </div>;
}
