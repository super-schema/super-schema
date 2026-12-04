"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { channelNamingOf, type EventAuthoringConfiguration } from "@/lib/events/authoring";
import {
  CHANNEL_NAME_CASE_LABELS, CHANNEL_NAME_CASES, CHANNEL_NAMING_TOKENS, DEFAULT_CHANNEL_NAMING, renderChannelAddress, templateProblem,
  type ChannelNameCase, type ChannelNamingConvention,
} from "@/lib/events/channel-naming";
import { saveEventAuthoringAction } from "@/app/(dashboard)/admin/tenant/events/actions";
import { useInvalidateDomainsTree } from "@/hooks/useDomainsTree";

const EDITORS = [
  { key: "apis", label: "APIs", description: "Show API workspaces and API creation controls for this tenant." },
  { key: "servers", label: "Servers", description: "Allow authors to define server hosts, protocols and connection details." },
  { key: "channels", label: "Channels", description: "Allow authors to define channel addresses and message routing." },
] as const;

/** What the preview renders the template with. */
const PREVIEW_SCOPE = { tenant: "acme", domain: "compliance", product: "onescm", eventName: "ScmCaseClosed" };
const PREVIEW_PROTOCOLS = [["pulsar", "Pulsar"], ["kafka", "Kafka"], ["mqtt", "MQTT"], ["amqp", "AMQP"]] as const;

export function TenantEventSettings({ initial }: { initial: EventAuthoringConfiguration }) {
  const router = useRouter();
  const invalidateDomainsTree = useInvalidateDomainsTree();
  const [saved, setSaved] = useState(initial);
  const [configuration, setConfiguration] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(saved) !== JSON.stringify(configuration);
  const naming = channelNamingOf(configuration);
  const namingProblem = templateProblem(naming.template);
  function setNaming(patch: Partial<ChannelNamingConvention>) {
    setConfiguration((current) => ({ ...current, channelNaming: { ...channelNamingOf(current), ...patch } }));
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const result = await saveEventAuthoringAction(configuration);
      if ("error" in result) { setError(result.error ?? "Could not save event settings. Try again."); return; }
      // A Git-stored tenant saves a draft: the form keeps what was entered until the change set merges (the draft notice is shown by the page).
      const next = "draft" in result.data ? configuration : result.data;
      setSaved(next);
      setConfiguration(next);
      toast.success("draft" in result.data ? "Event settings saved as a draft" : "Event settings saved");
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
      <fieldset className="flex flex-col gap-4 rounded-lg border border-border p-4" data-testid="channel-naming-settings">
        <legend className="px-1 text-body font-medium text-foreground">Channel naming</legend>
        <p className="text-body-small text-muted-foreground">
          New channels start with an address built from this template, written the way each domain&apos;s platform expects it. Authors can
          override it; a channel that differs is flagged in the builder.
        </p>
        <Field data-invalid={namingProblem ? true : undefined}>
          <FieldLabel htmlFor="channel-naming-template">Template</FieldLabel>
          <Input id="channel-naming-template" value={naming.template} disabled={busy} maxLength={200} aria-invalid={namingProblem ? true : undefined}
            aria-describedby="channel-naming-template-description"
            onChange={(event) => { const template = event.currentTarget.value; setNaming({ template }); }} />
          <FieldDescription id="channel-naming-template-description">
            Segments separated by /. Placeholders: {CHANNEL_NAMING_TOKENS.map((t) => `{${t}}`).join(", ")}. Default {DEFAULT_CHANNEL_NAMING.template}.
          </FieldDescription>
          {namingProblem && <p role="alert" data-testid="channel-naming-problem" className="text-sm text-destructive">{namingProblem}</p>}
        </Field>
        <Field>
          <FieldLabel htmlFor="channel-naming-case">Event name</FieldLabel>
          <NativeSelect id="channel-naming-case" value={naming.eventNameCase} disabled={busy}
            onChange={(event) => setNaming({ eventNameCase: event.currentTarget.value as ChannelNameCase })}>
            {CHANNEL_NAME_CASES.map((c) => <option key={c} value={c}>{CHANNEL_NAME_CASE_LABELS[c]}</option>)}
          </NativeSelect>
          <FieldDescription>How {"{event_name}"} is written. Domain and product slugs are already lowercase.</FieldDescription>
        </Field>
        {!namingProblem && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-muted/40 p-3 text-body-small" data-testid="channel-naming-preview">
            {PREVIEW_PROTOCOLS.map(([protocol, label]) => {
              const rendered = renderChannelAddress(naming, PREVIEW_SCOPE, protocol);
              return (
                <div key={protocol} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-mono break-all text-foreground" data-testid={`channel-naming-preview-${protocol}`}>{rendered.ok ? rendered.address : rendered.message}</dd>
                </div>
              );
            })}
          </dl>
        )}
        <p className="text-caption text-muted-foreground">Preview for event ScmCaseClosed in domain compliance, product onescm. Each domain sets its platform under Domains → policy template.</p>
        <Field className="flex flex-row items-start gap-3" data-disabled={busy || undefined}>
          <Checkbox id="event-authoring-topic-override" data-testid="event-authoring-topic-override" checked={configuration.channelTopicOverride ?? false} disabled={busy}
            aria-describedby="event-authoring-topic-override-description"
            onChange={(event) => { const checked = event.currentTarget.checked; setConfiguration((current) => { const next = { ...current }; if (checked) next.channelTopicOverride = true; else delete next.channelTopicOverride; return next; }); }} />
          <div className="flex flex-col gap-1">
            <FieldLabel htmlFor="event-authoring-topic-override">Allow topic name override</FieldLabel>
            <FieldDescription id="event-authoring-topic-override-description">
              Lets authors set a binding topic name (Kafka topic) that differs from the channel address. Off: the address is the topic.
            </FieldDescription>
          </div>
        </Field>
      </fieldset>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" disabled={busy || !dirty || Boolean(namingProblem)} onClick={() => void save()} className="self-end">{busy ? "Saving…" : "Save event settings"}</Button>
    </section>
  );
}
