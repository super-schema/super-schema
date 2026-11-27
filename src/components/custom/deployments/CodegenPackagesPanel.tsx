"use client";

import { useState } from "react";
import Pencil from "lucide-react/icons/pencil";
import RotateCcw from "lucide-react/icons/rotate-ccw";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { saveCodegenPackageOverrideAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";
import { PACKAGE_LANGUAGE_LABELS, packageNameProblem, type PackageLanguage } from "@/lib/codegen/packages";
import type { EventCodegenPackages } from "@/services/codegen-packages.service";

/**
 * Every schema of the event version with the package its generated code gets per language. Shared entities keep their owning
 * product's package; a package can be overridden per schema (by someone who may deploy that schema's product).
 */
export function CodegenPackagesPanel({ eventId, productId, data, languages, onChanged }: { eventId: string; productId: string; data: EventCodegenPackages; languages: PackageLanguage[]; onChanged: () => void | Promise<void> }) {
  const [editing, setEditing] = useState<{ id: string; language: PackageLanguage; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(owner: EventCodegenPackages["owners"][number], language: PackageLanguage, packageName: string | null) {
    setBusy(true); setError(null);
    try {
      const r = await saveCodegenPackageOverrideAction(eventId, productId, { subject: { kind: owner.kind, id: owner.id }, language, packageName });
      if ("error" in r) { setError(r.error); return; }
      setEditing(null); await onChanged();
    } catch { setError("Could not save the package. Try again."); } finally { setBusy(false); }
  }
  if (!languages.length) return <p className="text-xs text-muted-foreground">None of the selected generators uses packages.</p>;
  return <div className="flex min-w-0 flex-col gap-2" data-testid="codegen-packages">
    <p className="text-xs text-muted-foreground">Packages come from the tenant&apos;s naming pattern and each schema&apos;s place in the hierarchy. Shared entities keep their owning product&apos;s package in every PR. Edit one when a schema must keep an existing package.</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="min-w-0 overflow-x-auto rounded-md border border-border"><Table aria-label="Packages of generated code">
      <TableHeader><TableRow><TableHead>Schema</TableHead><TableHead>Owner</TableHead>{languages.map((l) => <TableHead key={l}>{PACKAGE_LANGUAGE_LABELS[l]}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{data.owners.map((o) => <TableRow key={`${o.kind}:${o.id}`}>
        <TableCell className="align-top"><span className="flex flex-col"><span className="font-medium">{o.name}</span><span className="text-xs text-muted-foreground">{o.kind === "event" ? "Event" : o.id === data.payloadOwnerId ? "Payload entity" : "Entity"}</span></span></TableCell>
        <TableCell className="align-top text-sm text-muted-foreground">{o.location}</TableCell>
        {languages.map((l) => {
          const p = o.packages[l], label = `${PACKAGE_LANGUAGE_LABELS[l]} package of ${o.name}`;
          const isEditing = editing?.id === `${o.kind}:${o.id}` && editing.language === l;
          const problem = isEditing && editing.value.trim() ? packageNameProblem(l, editing.value) : null;
          const problemId = `codegen-package-${o.kind}-${o.id}-${l}-error`;
          return <TableCell key={l} className="align-top">{isEditing
            ? <form className="flex min-w-48 flex-col gap-1" onSubmit={(e) => { e.preventDefault(); void save(o, l, editing.value); }}>
                <Input aria-label={label} className="h-7 font-mono text-xs" spellCheck={false} maxLength={250} value={editing.value} onChange={(e) => setEditing({ ...editing, value: e.target.value })} autoFocus aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined} />
                {problem && <span id={problemId} data-testid="codegen-package-error" className="text-xs text-destructive">{problem}</span>}
                <span className="flex gap-1"><Button type="submit" size="xs" disabled={busy || !editing.value.trim() || !!problem}>Save</Button><Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button></span>
              </form>
            : <span className="flex flex-col items-start gap-1">
                <span className="flex min-w-0 items-center gap-0.5">
                  <span className="break-all font-mono text-xs">{p.value}</span>
                  {o.canEdit && <Button type="button" size="icon-xs" variant="ghost" title="Edit package" aria-label={`Edit ${label}`} onClick={() => setEditing({ id: `${o.kind}:${o.id}`, language: l, value: p.value })}><Pencil aria-hidden="true" /></Button>}
                  {o.canEdit && p.overridden && <Button type="button" size="icon-xs" variant="ghost" title="Reset to the derived package" disabled={busy} aria-label={`Reset ${label}`} onClick={() => void save(o, l, null)}><RotateCcw aria-hidden="true" /></Button>}
                </span>
                {p.overridden && <Badge variant="info">Overridden</Badge>}
              </span>}</TableCell>;
        })}
      </TableRow>)}</TableBody>
    </Table></div>
  </div>;
}
