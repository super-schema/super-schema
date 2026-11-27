"use client";

// src/features/events/workspace/NewEventDialog.tsx
// The product's "New Event" dialog (spec §3): a name, an optional description and the spec format. AsyncAPI 3.0 is the only format
// today, so its radio card is selected and cannot be unselected. The form is its own component inside the dialog content, so every
// opening starts empty (the dialog content is unmounted while closed). Under the form, "Import existing…" swaps this dialog for the
// AsyncAPI importer (`ImportAsyncApiDialog`); an imported event is reported through the same `onCreated` as a created one.
import { useId, useState } from "react";
import { eventSpecLabel } from "@/features/events/spec-label";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { createEventAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions";
import { useInvalidateDomainsTree } from "@/hooks/useDomainsTree";
import { Field } from "@/features/events/builder/controls";
import { CATALOG_NAME_MAX, catalogNameProblem, eventNameGitAdvice } from "@/lib/events/name-rules";
import { useCreateForm } from "./create-form";
import { ImportAsyncApiDialog } from "./ImportAsyncApiDialog";
import { IMPORT_EXISTING_LABEL, IMPORT_EXISTING_PROMPT } from "./import-labels";

/** Longest name the catalog accepts (`CATALOG_NAME_PATTERN`). */
const NAME_MAX_LENGTH = CATALOG_NAME_MAX;

export function NewEventDialog({ productId, open, onOpenChange, onCreated }: {
  productId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The new event's id (created or imported). The dialog stays busy afterwards: the caller navigates to the event. */
  onCreated: (slug: string) => void;
}) {
  const [importOpen, setImportOpen] = useState(false);
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md" data-testid="new-event-dialog">
          <NewEventForm
            productId={productId} onCancel={() => onOpenChange(false)} onCreated={onCreated}
            onImport={() => {
              onOpenChange(false);
              setImportOpen(true);
            }}
          />
        </DialogContent>
      </Dialog>
      <ImportAsyncApiDialog productId={productId} open={importOpen} onOpenChange={setImportOpen} onImported={onCreated} />
    </>
  );
}

function NewEventForm({ productId, onCancel, onCreated, onImport }: {
  productId: string; onCancel: () => void; onCreated: (slug: string) => void; onImport: () => void;
}) {
  const invalidateDomainsTree = useInvalidateDomainsTree();
  const formatId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  // `useCreateForm` is single-flight and stays busy after a success; a failure or a thrown action makes the form editable again.
  const form = useCreateForm<{ slug: string }>((event) => {
    void invalidateDomainsTree();
    onCreated(event.slug);
  });

  function submit() {
    if (form.busy) return;
    const trimmed = name.trim();
    if (trimmed === "") {
      setNameError("Name is required.");
      return;
    }
    if (catalogNameProblem(trimmed)) return; // shown under the field while typing; the service would refuse it too
    const trimmedDescription = description.trim();
    void form.run(() => createEventAction(productId, { name: trimmed, description: trimmedDescription === "" ? undefined : trimmedDescription }));
  }

  return (
    <form
      data-testid="new-event-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="grid gap-space-4"
    >
      <DialogHeader>
        <DialogTitle>New Event</DialogTitle>
        <DialogDescription>An event holds the whole AsyncAPI document of what this product sends and receives.</DialogDescription>
      </DialogHeader>

      <Field
        label="Name" htmlFor="new-event-name" error={nameError ?? catalogNameProblem(name) ?? undefined} warning={eventNameGitAdvice(name) ?? undefined}
        hint={`Letters, digits, ".", "_" and "-" (up to ${NAME_MAX_LENGTH}). The name cannot be reused within this product.`}
      >
        <Input
          id="new-event-name" data-testid="new-event-name" aria-required="true" autoFocus autoComplete="off" spellCheck={false}
          maxLength={NAME_MAX_LENGTH} placeholder="checkout-events" value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
        />
      </Field>

      <Field label="Description" htmlFor="new-event-description" hint="Optional. Shown at the top of the AsyncAPI document.">
        <Textarea
          id="new-event-description" data-testid="new-event-description" rows={3} value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>

      <div role="radiogroup" aria-labelledby={`${formatId}-label`} className="space-y-space-1">
        <span id={`${formatId}-label`} className="block text-caption text-muted-foreground">Spec format</span>
        <label className="flex cursor-pointer items-start gap-space-3 rounded-lg border border-primary/40 bg-primary/5 p-space-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
          <input
            type="radio" name="new-event-format" value="asyncapi@3.0" defaultChecked data-testid="new-event-format-asyncapi"
            className="mt-0.5 accent-primary"
          />
          <span>
            <span className="block text-body-small font-medium text-foreground">{eventSpecLabel("asyncapi@3.0")}</span>
            <span className="block text-caption text-muted-foreground">Servers, channels, messages and operations, built visually.</span>
          </span>
        </label>
      </div>

      {form.error && <p role="alert" data-testid="new-event-error" className="text-body-small text-destructive">{form.error}</p>}

      <p className="text-caption text-muted-foreground">
        {IMPORT_EXISTING_PROMPT}{" "}
        <Button type="button" variant="link" size="xs" className="h-auto p-0" data-testid="new-event-import-existing" onClick={onImport} disabled={form.busy}>
          {IMPORT_EXISTING_LABEL}
        </Button>
      </p>

      <DialogFooter>
        <Button type="button" variant="outline" size="sm" data-testid="new-event-cancel" onClick={onCancel} disabled={form.busy}>Cancel</Button>
        <Button type="submit" size="sm" data-testid="new-event-submit" disabled={form.busy}>{form.busy ? "Creating…" : "Create"}</Button>
      </DialogFooter>
    </form>
  );
}
