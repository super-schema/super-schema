"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { COMPATIBILITY_MODES, type CompatibilityMode } from "@/lib/compatibility/types";
import { GENERIC_ACTION_ERROR } from "@/types/action-result";
import type { TenantSchemaPolicy } from "@/types/schemas/schema-policy";
import { saveTenantSchemaPolicyAction } from "@/app/(dashboard)/admin/tenant/details/actions";
import { COMPATIBILITY_LABELS } from "@/components/custom/CompatibilitySetting";

/** The form's values: "" is no compatibility mode (advisory). */
type Values = { compatibility: CompatibilityMode | ""; requireMajorApproval: boolean };

const toValues = (policy: TenantSchemaPolicy): Values => ({
  compatibility: policy.compatibility ?? "",
  requireMajorApproval: policy.requireMajorApproval === true,
});

/** The tenant default schema policy (`tenants.schemaPolicy`): what every entity, product and event inherits when no lower level sets it. */
export function TenantSchemaPolicySettings({ initial }: { initial: TenantSchemaPolicy }) {
  const router = useRouter();
  const [saved, setSaved] = useState<Values>(() => toValues(initial));
  const [values, setValues] = useState<Values>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = values.compatibility !== saved.compatibility || values.requireMajorApproval !== saved.requireMajorApproval;

  async function save() {
    // The whole policy is sent: a mode left at "None" is omitted, so the stored policy holds only what is set.
    const input: TenantSchemaPolicy = {
      requireMajorApproval: values.requireMajorApproval,
      ...(values.compatibility ? { compatibility: values.compatibility } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      const result = await saveTenantSchemaPolicyAction(input);
      if ("error" in result) {
        setError(result.error ?? GENERIC_ACTION_ERROR);
        return;
      }
      // A Git-stored tenant saves a draft: the form keeps what was entered until the change set merges.
      const next = "draft" in result.data ? values : toValues(result.data);
      setSaved(next);
      setValues(next);
      toast.success("draft" in result.data ? "Schema policy saved as a draft" : "Schema policy saved");
      router.refresh();
    } catch {
      setError(GENERIC_ACTION_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex max-w-2xl flex-col gap-6" aria-labelledby="tenant-schema-policy-heading" data-testid="tenant-schema-policy-settings">
      <header className="flex flex-col gap-1">
        <h2 id="tenant-schema-policy-heading" className="text-heading-3 text-foreground">Schema policy</h2>
        <p className="text-body-small text-muted-foreground">
          The tenant default. A domain, product, entity or event that sets its own overrides it.
        </p>
      </header>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="tenant-compatibility">Compatibility mode</FieldLabel>
          <NativeSelect
            id="tenant-compatibility"
            value={values.compatibility}
            disabled={busy}
            onChange={(e) => setValues((current) => ({ ...current, compatibility: e.target.value as Values["compatibility"] }))}
            className="w-full"
          >
            <option value="">None (advisory: checked and recorded, never blocked)</option>
            {COMPATIBILITY_MODES.map((mode) => (
              <option key={mode} value={mode}>{COMPATIBILITY_LABELS[mode]}</option>
            ))}
          </NativeSelect>
          <FieldDescription>Checked when an Avro, Protobuf or JSON Schema version is published.</FieldDescription>
        </Field>
        <Field>
          <div className="flex items-center gap-space-3">
            <Checkbox
              id="tenant-require-major-approval"
              checked={values.requireMajorApproval}
              disabled={busy}
              onChange={(e) => setValues((current) => ({ ...current, requireMajorApproval: e.target.checked }))}
            />
            <FieldLabel htmlFor="tenant-require-major-approval">Require approval for MAJOR versions</FieldLabel>
          </div>
          <FieldDescription>A MAJOR release needs an approved governance request first. A domain can set its own.</FieldDescription>
        </Field>
      </FieldGroup>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" disabled={busy || !dirty} onClick={() => void save()} className="self-end">
        {busy ? "Saving…" : "Save schema policy"}
      </Button>
    </section>
  );
}
