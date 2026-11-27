import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DeploymentWorkspace } from "@/lib/deployments/contracts";
import { targetLabel } from "./DeploymentFields";

export function TargetVersionMatrix({ data }: { data: DeploymentWorkspace }) {
  const environments = [...new Set([...data.environments, ...data.recorded.map((r) => r.environment)])];
  const targets = [...new Set([...data.formats.map((f) => f.key), ...data.recorded.map((r) => r.target)])];
  return <section aria-labelledby="target-versions-heading" className="min-w-0 rounded-lg border border-border" data-testid="target-version-matrix">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3"><h3 id="target-versions-heading" className="text-sm font-semibold">Target versions</h3><span className="text-xs text-muted-foreground">Recorded deployment state</span></div>
    <Table aria-describedby="target-versions-note">
      <TableHeader><TableRow><TableHead>Target datastore or format</TableHead><TableHead>Latest published</TableHead>{environments.map((e) => <TableHead key={e}>{e}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{targets.length ? targets.map((key) => {
        const target = data.formats.find((f) => f.key === key);
        const latest = target?.versions[0];
        const source = latest ? target?.sourceVersions?.[String(latest)] : undefined;
        // The entity version an artifact was generated from, by its label ("v1.0.0") when the workspace has it, else its sequence.
        const sourceLabel = (sequence: number) => data.entityVersionLabels?.[String(sequence)] ?? String(sequence);
        return <TableRow key={key}><TableCell className="font-medium">{targetLabel(key)}</TableCell><TableCell>{latest ? <div className="flex flex-col items-start gap-1"><Badge variant="secondary">v{target?.versionLabels?.[String(latest)] ?? latest}</Badge>{source !== undefined && <span className="text-xs text-muted-foreground">Source v{sourceLabel(source)}</span>}</div> : <span className="text-muted-foreground">Unpublished</span>}</TableCell>{environments.map((environment) => {
          const record = data.recorded.find((r) => r.target === key && r.environment === environment);
          return <TableCell key={environment}>{record ? <div className="flex flex-col items-start gap-1"><Badge variant={record.version === latest ? "success" : "warning"}>v{target?.versionLabels?.[String(record.version)] ?? record.version}</Badge><span className="text-xs text-muted-foreground">{data.subjectKind === "event" ? record.version === latest ? "Latest published" : "Earlier version" : `${record.sourceVersion !== null ? `Source v${sourceLabel(record.sourceVersion)}` : "Source unknown"}${record.version !== latest ? " · differs" : ""}`}</span></div> : <span className="text-muted-foreground" aria-label="No recorded deployment">—</span>}</TableCell>;
        })}</TableRow>;
      }) : <TableRow><TableCell colSpan={environments.length + 2} className="text-muted-foreground">{data.subjectKind === "event" ? "Publish an event version to begin deployment." : "Generate a target schema to begin comparing versions."}</TableCell></TableRow>}</TableBody>
    </Table>
    <p id="target-versions-note" className="px-4 py-3 text-xs text-muted-foreground">{data.subjectKind === "event" ? "Published AsyncAPI versions (releases and snapshots) and manually recorded environments. Delivery receipts appear in each workflow tab." : "Versions are numbered per target. Source is the entity version the artifact was generated from. Delivery receipts appear in each workflow tab."}</p>
  </section>;
}
