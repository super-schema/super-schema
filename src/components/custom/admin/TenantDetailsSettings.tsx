"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import type { TenantDetails } from "@/services/tenant-details.service";
import { saveTenantDetailsAction } from "@/app/(dashboard)/admin/tenant/details/actions";
import { announceTenantsChanged } from "@/lib/tenant-events";

// Mirrors the layout `segment` rule (src/lib/deployments/contracts.ts); the server validates again.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
type Values = { name: string; description: string; slug: string };

export function TenantDetailsSettings({ initial }: { initial: TenantDetails }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [saved, setSaved] = useState<Values>({ name: initial.name, description: initial.description, slug: initial.slug });
  const [values, setValues] = useState<Values>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const slugEditable = initial.canChangeSlug && !initial.slugLock;
  const slugChanged = values.slug.trim() !== saved.slug;
  const slugInvalid = slugChanged && (!SLUG.test(values.slug.trim()) || values.slug.trim().length > 100);
  const dirty = values.name.trim() !== saved.name || values.description.trim() !== saved.description || slugChanged;
  const set = (key: keyof Values) => (event: { currentTarget: { value: string } }) => {
    const value = event.currentTarget.value;
    setValues((current) => ({ ...current, [key]: value }));
  };

  async function save() {
    const input = { name: values.name.trim(), description: values.description.trim(), expectedSlug: saved.slug, slug: values.slug.trim() };
    if (slugChanged) {
      const ok = await confirm({
        title: `Change the tenant slug to "${input.slug}"?`,
        description: `New Git deployments write under "${input.slug}/", and newly generated code packages and event namespaces use "${input.slug}". Files, pull requests and schemas already delivered with "${saved.slug}" are not changed.`,
        confirmLabel: "Change slug",
      });
      if (!ok) return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await saveTenantDetailsAction(input);
      if ("error" in result) { setError(result.error ?? "Could not save the tenant details. Try again."); return; }
      const next = { name: result.data.name, description: result.data.description, slug: result.data.slug };
      setSaved(next);
      setValues(next);
      if (result.data.notice) setNotice(result.data.notice);
      toast.success("Tenant details saved");
      announceTenantsChanged();
      router.refresh();
    } catch {
      setError("Could not save the tenant details. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex max-w-2xl flex-col gap-6" aria-labelledby="tenant-details-heading" data-testid="tenant-details-settings">
      <header className="flex flex-col gap-1">
        <h2 id="tenant-details-heading" className="text-heading-3 text-foreground">Details</h2>
        <p className="text-body-small text-muted-foreground">The name is shown across Super Schema. The slug identifies the tenant in Git paths and generated code.</p>
      </header>
      <FieldGroup>
        {/* Name and slug side by side: the slug is the name's machine form. */}
        <div className="grid items-start gap-space-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="tenant-name">Name</FieldLabel>
            <Input id="tenant-name" value={values.name} maxLength={100} disabled={busy} onChange={set("name")} />
          </Field>
          <Field>
            <FieldLabel htmlFor="tenant-slug">Slug</FieldLabel>
            <Input id="tenant-slug" value={values.slug} maxLength={100} disabled={busy} readOnly={!slugEditable}
              aria-invalid={slugInvalid || undefined} aria-describedby="tenant-slug-description" className="font-mono"
              onChange={set("slug")} />
            <FieldDescription id="tenant-slug-description">
              {!initial.canChangeSlug
                ? "Only a platform administrator can change the slug."
                : initial.slugLock ?? <>Git deployments write under <code>{`<root>/${values.slug.trim() || "…"}/<domain>/<product>/…`}</code>.</>}
            </FieldDescription>
            {slugInvalid && <FieldError>Use lowercase letters, digits and hyphens, such as acme or acme-payments.</FieldError>}
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor="tenant-description">Description</FieldLabel>
          <Textarea id="tenant-description" value={values.description} maxLength={2000} disabled={busy} onChange={set("description")} />
        </Field>
      </FieldGroup>
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" disabled={busy || !dirty || slugInvalid || !values.name.trim()} onClick={() => void save()} className="self-end">
        {busy ? "Saving…" : "Save details"}
      </Button>
      {confirmDialog}
    </section>
  );
}
