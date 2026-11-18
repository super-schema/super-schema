"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import type { EventAuthoringConfiguration } from "@/lib/events/authoring";
import { saveEventAuthoringAction } from "@/app/(dashboard)/admin/tenant/events/actions";
import { useInvalidateDomainsTree } from "@/hooks/useDomainsTree";

const EDITORS = [
  { key: "apis", label: "APIs", description: "Show API workspaces and API creation controls for this tenant." },
  { key: "servers", label: "Servers", description: "Allow authors to define server hosts, protocols and connection details." },
  { key: "channels", label: "Channels", description: "Allow authors to define channel addresses and message routing." },
] as const;

export function TenantEventSettings({ initial }: { initial: EventAuthoringConfiguration }) {
  const router = useRouter();
  const invalidateDomainsTree = useInvalidateDomainsTree();
  const [saved, setSaved] = useState(initial);
  const [configuration, setConfiguration] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(saved) !== JSON.stringify(configuration);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const result = await saveEventAuthoringAction(configuration);
      if ("error" in result) { setError(result.error ?? "Could not save event settings. Try again."); return; }
      setSaved(result.data);
      setConfiguration(result.data);
      toast.success("Event settings saved");
      invalidateDomainsTree();
      router.refresh();
    } catch {
      setError("Could not save event settings. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex max-w-2xl flex-col gap-6" aria-labelledby="event-settings-heading" data-testid="tenant-event-settings">
      <header className="flex flex-col gap-1">
        <h2 id="event-settings-heading" className="text-heading-3 text-foreground">Authoring settings</h2>
        <p className="text-body-small text-muted-foreground">Keep these editors off when server and channel values are assigned during deployment. Turning editing off preserves existing definitions.</p>
      </header>
      <FieldGroup>
        {EDITORS.map(({ key, label, description }) => (
          <Field key={key} className="flex flex-row items-start gap-3" data-disabled={busy || undefined}>
            <Checkbox id={`event-authoring-${key}`} checked={configuration[key] ?? false} disabled={busy}
              aria-describedby={`event-authoring-${key}-description`}
              onChange={(event) => { const checked = event.currentTarget.checked; setConfiguration((current) => ({ ...current, [key]: checked })); }} />
            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor={`event-authoring-${key}`}>{label}</FieldLabel>
              <FieldDescription id={`event-authoring-${key}-description`}>{description}</FieldDescription>
            </div>
          </Field>
        ))}
        {(["servers", "channels"] as const).map((key) => (
          <Field key={`${key}-tooltip`}>
            <FieldLabel htmlFor={`event-${key}-tooltip`}>{key === "servers" ? "Servers tooltip" : "Channels tooltip"}</FieldLabel>
            <Input id={`event-${key}-tooltip`} value={configuration[`${key}Tooltip`] ?? ""} disabled={busy} maxLength={500}
              placeholder="Use the default tooltip"
              onChange={(event) => { const value = event.currentTarget.value; setConfiguration((current) => ({ ...current, [`${key}Tooltip`]: value })); }} />
          </Field>
        ))}
        <Field>
          <FieldLabel htmlFor="event-schema-base-path">Schema base path</FieldLabel>
          <Input id="event-schema-base-path" value={configuration.schemaBasePath ?? ""} disabled={busy} placeholder="https://schemas.example.com"
            aria-describedby="event-schema-base-path-description"
            onChange={(event) => { const value = event.currentTarget.value; setConfiguration((current) => ({ ...current, schemaBasePath: value })); }} />
          <FieldDescription id="event-schema-base-path-description">Prefixes CloudEvents schema links. Leave empty to start with /schema/.</FieldDescription>
        </Field>
      </FieldGroup>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" disabled={busy || !dirty} onClick={() => void save()} className="self-end">{busy ? "Saving…" : "Save event settings"}</Button>
    </section>
  );
}
