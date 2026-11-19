"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon, PlusIcon, SearchIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataPagination } from "@/components/ui/data-pagination";
import { NativeSelect } from "@/components/ui/native-select";
import { TypePicker } from "@/components/custom/TypePicker";
import { cn } from "@/lib/utils";
import { assetHref } from "@/lib/navigation/asset-href";
import { describeDictionaryType } from "@/lib/enterprise-import/types";
import { fieldListHref, type FieldListQuery } from "@/lib/field-dictionary/list-query";
import { GENERIC_ACTION_ERROR } from "@/types/action-result";
import type { DictionaryEntry } from "@/types/schemas/field-dictionary";
import type { DictionaryUsageRow } from "@/services/field-dictionary.service";
import {
  createFieldEntryAction,
  deleteFieldEntryAction,
  fieldDictionaryPageAction,
  fieldEntryUsageAction,
  updateFieldEntryAction,
  type FieldDictionaryPageData,
} from "@/app/(dashboard)/admin/settings/dictionaries/actions";
import { levelOptionLabel, parseJson, type PendingConfirm } from "@/components/custom/admin/dictionary-shared";

/** How long the search waits for the typing to stop before it asks the server. */
const SEARCH_DEBOUNCE_MS = 250;

const EMPTY_FIELD = {
  name: "",
  aliases: "",
  type: "",
  description: "",
  classification: "",
  attributes: "{}",
  precision: "",
  scale: "",
  maxLength: "",
};
type FieldForm = typeof EMPTY_FIELD;

/** The list as last loaded, with the request it answers. `key` identifies the search, page, page size and revision. */
interface Listing {
  key: string;
  data?: FieldDictionaryPageData;
  error?: string;
}

/** Identifies one read: the search, page, page size, the page's revision, and the retry count (a Retry reads the same page again). */
function requestKey(search: string, page: number, pageSize: number, revision: number, attempt: number): string {
  return JSON.stringify([search, page, pageSize, revision, attempt]);
}

function numberText(n: number | null | undefined): string {
  return n == null ? "" : String(n);
}

function toForm(e: DictionaryEntry): FieldForm {
  return {
    name: e.name,
    aliases: e.aliases.join(", "),
    type: e.type,
    description: e.description,
    classification: e.classification ?? "",
    attributes: JSON.stringify(e.attributes, null, 2),
    precision: numberText(e.precision),
    scale: numberText(e.scale),
    maxLength: numberText(e.maxLength),
  };
}

/** A whole number typed in a form field: blank is no value (null); anything else must be a whole number. */
function wholeNumber(text: string, label: string): { value: number | null } | { error: string } {
  const t = text.trim();
  if (t === "") return { value: null };
  return /^\d+$/.test(t) ? { value: Number(t) } : { error: `${label} must be a whole number.` };
}

/** The type's limits as read text: "precision 19, scale 4" or "max length 200". */
function limitsText(e: DictionaryEntry): string {
  const parts: string[] = [];
  if (e.precision != null) parts.push(`precision ${e.precision}`);
  if (e.scale != null) parts.push(`scale ${e.scale}`);
  if (e.maxLength != null) parts.push(`max length ${e.maxLength}`);
  return parts.length > 0 ? parts.join(", ") : "None";
}

function formatDate(value: Date): string {
  return new Date(value).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function formatValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The page of a field in the usage drawer: built by the shared link helper (an Enterprise entity has no domain / product). */
function usageHref(u: DictionaryUsageRow): string {
  return assetHref({ kind: "field", entitySlug: u.entitySlug, fieldId: u.fieldId, domainSlug: u.domainSlug, productSlug: u.productSlug });
}

/** Read-only: the fields linked to an entry and which of their properties differ from it. Nothing is synced from here. */
function UsageDrawer({ entry, onClose }: { entry: DictionaryEntry | null; onClose: () => void }) {
  const [state, setState] = useState<{ id: string; rows?: DictionaryUsageRow[]; error?: string } | null>(null);
  const entryId = entry?.id;
  useEffect(() => {
    if (!entryId) return;
    let live = true;
    fieldEntryUsageAction(entryId)
      .then((a) => {
        if (live) setState("error" in a ? { id: entryId, error: a.error } : { id: entryId, rows: a.data });
      })
      .catch(() => {
        // A rejected action would leave "Loading..." forever: say it failed instead.
        if (live) setState({ id: entryId, error: "The usage could not be loaded. Close and try again." });
      });
    return () => {
      live = false;
    };
  }, [entryId]);
  const shown = state && state.id === entryId ? state : null;
  return (
    <Sheet open={!!entry} onOpenChange={(open) => !open && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Usage of {entry?.name}</SheetTitle>
          <SheetDescription>Fields linked to this dictionary entry, and what differs from it. Fields are never changed from here.</SheetDescription>
        </SheetHeader>
        <div className="space-y-2 overflow-y-auto p-4">
          {!shown && <p className="text-body-small text-muted-foreground">Loading...</p>}
          {shown?.error && (
            <p role="alert" className="text-body-small text-destructive">
              {shown.error}
            </p>
          )}
          {shown?.rows?.length === 0 && <p className="text-body-small text-muted-foreground">No fields use this entry.</p>}
          {shown?.rows && shown.rows.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {shown.rows.map((u) => (
                <li key={u.fieldId} className="space-y-1 p-3">
                  <a href={usageHref(u)} className="font-medium underline">
                    {u.entityName}.{u.fieldName}
                  </a>
                  <p className="text-body-small text-muted-foreground">{u.domainSlug && u.productSlug ? `${u.domainSlug} / ${u.productSlug}` : "Enterprise"}</p>
                  {u.drift.length === 0 ? (
                    <Badge variant="secondary">In sync</Badge>
                  ) : (
                    <p className="text-body-small">Differs: {u.drift.join(", ")}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words text-foreground">{children}</dd>
    </div>
  );
}

/**
 * One field of the list. The first line is the name and its type, then small badges; the second line is the description, clamped. Edit
 * opens the editor; the chevron shows the rest inline (aliases, limits, default attributes, usage, dates) with Usage and Delete.
 */
function FieldRow({
  entry: e,
  usage,
  open,
  busy,
  onToggle,
  onEdit,
  onUsage,
  onDelete,
}: {
  entry: DictionaryEntry;
  usage: number;
  open: boolean;
  busy: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onUsage: () => void;
  onDelete: () => void;
}) {
  const panelId = useId();
  const attributes = Object.entries(e.attributes);
  return (
    <li className="p-space-3">
      <div className="flex items-start gap-space-3">
        <div className="min-w-0 flex-1 space-y-space-1">
          <div className="flex flex-wrap items-center gap-space-2">
            <span className="text-body font-medium break-all text-foreground">{e.name}</span>
            <Badge variant="outline" className="font-mono">
              {describeDictionaryType(e)}
            </Badge>
            {e.classification && <Badge variant="secondary">{e.classification}</Badge>}
            {e.aliases.length > 0 && (
              <Badge variant="secondary">
                {e.aliases.length} {e.aliases.length === 1 ? "alias" : "aliases"}
              </Badge>
            )}
            <Badge variant="secondary">
              {usage} {usage === 1 ? "field" : "fields"}
            </Badge>
          </div>
          <p className="line-clamp-2 text-body-small text-muted-foreground">{e.description || "No description"}</p>
        </div>
        <div className="flex shrink-0 items-center gap-space-1">
          <Button variant="outline" size="sm" aria-label={`Edit ${e.name}`} onClick={onEdit}>
            Edit
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            aria-label={`Details for ${e.name}`}
            onClick={onToggle}
          >
            <ChevronDownIcon className={cn("transition-transform motion-reduce:transition-none", open && "rotate-180")} />
          </Button>
        </div>
      </div>
      {open && (
        <div id={panelId} className="mt-space-3 space-y-space-3 border-t border-border pt-space-3">
          <dl className="grid gap-x-space-6 gap-y-space-3 text-body-small sm:grid-cols-2">
            <Detail label="Description">
              <span className="whitespace-pre-wrap">{e.description || "None"}</span>
            </Detail>
            <Detail label="Aliases">{e.aliases.length > 0 ? e.aliases.join(", ") : "None"}</Detail>
            <Detail label="Classification">{e.classification ?? "None"}</Detail>
            <Detail label="Type limits">{limitsText(e)}</Detail>
            <Detail label="Default attributes">
              {attributes.length === 0 ? (
                "None"
              ) : (
                <ul className="space-y-0.5">
                  {attributes.map(([key, value]) => (
                    <li key={key}>
                      <code className="font-mono text-xs">{key}</code>: {formatValue(value)}
                    </li>
                  ))}
                </ul>
              )}
            </Detail>
            <Detail label="Linked concept">{e.conceptId ?? "None"}</Detail>
            <Detail label="Used by">
              {usage} {usage === 1 ? "field" : "fields"}
            </Detail>
            <Detail label="Created">{formatDate(e.createdAt)}</Detail>
            <Detail label="Updated">{formatDate(e.updatedAt)}</Detail>
          </dl>
          <div className="flex flex-wrap gap-space-2">
            <Button variant="outline" size="sm" aria-label={`Usage of ${e.name}`} onClick={onUsage}>
              Usage
            </Button>
            <Button variant="outline" size="sm" disabled={busy} aria-label={`Delete ${e.name}`} onClick={onDelete}>
              Delete
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** The editor of one entry (or a new one), in a dialog. It saves through the page's actions and reports the failure inside the dialog. */
function EntryForm({
  editing,
  levels,
  customTypes,
  onCancel,
  onSaved,
  onSavingChange,
}: {
  editing: DictionaryEntry | null;
  levels: { name: string; classNumber: number }[];
  customTypes: string[];
  onCancel: () => void;
  onSaved: () => void;
  /** Reports the save in flight to the list, which keeps the editor open until it ends. */
  onSavingChange: (saving: boolean) => void;
}) {
  const [form, setForm] = useState<FieldForm>(() => (editing ? toForm(editing) : EMPTY_FIELD));
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSavingState] = useState(false);
  const setSaving = (value: boolean) => {
    setSavingState(value);
    onSavingChange(value);
  };
  const id = useId();
  const set = (k: keyof FieldForm, v: string) => setForm((f) => ({ ...f, [k]: v }));
  // A stored level the list does not know (renamed, legacy) stays selectable, so editing the entry does not drop it silently.
  const current = form.classification.trim();
  const known = levels.find((l) => l.name.toUpperCase() === current.toUpperCase());
  const levelOptions = current && !known ? [...levels, { name: current, classNumber: 0 }] : levels;

  async function save() {
    const attrs = parseJson(form.attributes || "{}");
    if (attrs.error) return setFormError(`Default attributes are not valid JSON: ${attrs.error}`);
    const precision = wholeNumber(form.precision, "Precision");
    if ("error" in precision) return setFormError(precision.error);
    const scale = wholeNumber(form.scale, "Scale");
    if ("error" in scale) return setFormError(scale.error);
    const maxLength = wholeNumber(form.maxLength, "Max length");
    if ("error" in maxLength) return setFormError(maxLength.error);
    const body = {
      name: form.name,
      aliases: form.aliases
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean),
      type: form.type,
      description: form.description,
      classification: form.classification.trim() || null,
      attributes: attrs.value,
      // The limits belong to the type: a type without them clears them.
      precision: form.type === "decimal" ? precision.value : null,
      scale: form.type === "decimal" ? scale.value : null,
      maxLength: form.type === "string" ? maxLength.value : null,
    };
    setFormError(null);
    setSaving(true);
    try {
      const answer = editing ? await updateFieldEntryAction(editing.id, body) : await createFieldEntryAction(body);
      if ("error" in answer) setFormError(answer.error);
      else onSaved();
    } catch {
      setFormError(GENERIC_ACTION_ERROR);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{editing ? "Edit field" : "New field"}</DialogTitle>
        <DialogDescription>
          {editing ? "Changes apply to this dictionary entry. Fields linked to it are not changed (see Usage)." : "A reusable field the entity editor can pick from."}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-body-small" htmlFor={`${id}-name`}>
          Name
          <Input id={`${id}-name`} value={form.name} onChange={(e) => set("name", e.target.value)} />
        </label>
        <Field>
          <FieldLabel htmlFor={`${id}-type`}>Type</FieldLabel>
          <TypePicker id={`${id}-type`} value={form.type} onChange={(value) => set("type", value)} customTypes={customTypes} disabled={saving} />
        </Field>
        {form.type === "decimal" && (
          <>
            <label className="space-y-1 text-body-small" htmlFor={`${id}-precision`}>
              Precision
              <Input id={`${id}-precision`} inputMode="numeric" value={form.precision} onChange={(e) => set("precision", e.target.value)} />
            </label>
            <label className="space-y-1 text-body-small" htmlFor={`${id}-scale`}>
              Scale
              <Input id={`${id}-scale`} inputMode="numeric" value={form.scale} onChange={(e) => set("scale", e.target.value)} />
            </label>
          </>
        )}
        {form.type === "string" && (
          <label className="space-y-1 text-body-small" htmlFor={`${id}-maxlength`}>
            Max length
            <Input id={`${id}-maxlength`} inputMode="numeric" value={form.maxLength} onChange={(e) => set("maxLength", e.target.value)} />
          </label>
        )}
        <label className="space-y-1 text-body-small" htmlFor={`${id}-aliases`}>
          Aliases (comma separated)
          <Input id={`${id}-aliases`} value={form.aliases} onChange={(e) => set("aliases", e.target.value)} />
        </label>
        <label className="space-y-1 text-body-small" htmlFor={`${id}-class`}>
          Default classification
          <NativeSelect id={`${id}-class`} value={known?.name ?? current} onChange={(e) => set("classification", e.target.value)}>
            <option value="">None</option>
            {levelOptions.map((l) => (
              <option key={l.name} value={l.name}>
                {l.classNumber === 0 ? l.name : levelOptionLabel(l)}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${id}-desc`}>
          Description
          <Input id={`${id}-desc`} value={form.description} onChange={(e) => set("description", e.target.value)} />
        </label>
        <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${id}-attrs`}>
          Default attributes (JSON)
          <Textarea id={`${id}-attrs`} className="font-mono" value={form.attributes} onChange={(e) => set("attributes", e.target.value)} />
        </label>
      </div>
      {formError && (
        <p role="alert" className="text-body-small text-destructive">
          {formError}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" disabled={saving} onClick={save}>
          {editing ? "Save field" : "Add field"}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The field list: search, one page at a time from the server, the expandable rows, and the editor. The URL carries the query. */
export function FieldsTab({
  initialQuery,
  initialList,
  revision,
  levels,
  customTypes,
  busy,
  confirm,
  onChanged,
}: {
  /** The query the page was rendered for (from the URL). */
  initialQuery: FieldListQuery;
  /** The first page, read on the server for that query. Absent: the list reads it on mount. */
  initialList?: FieldDictionaryPageData;
  /** Bumped by the page after every change, so the list re-reads the current page. */
  revision: number;
  levels: { name: string; classNumber: number }[];
  customTypes: string[];
  busy: boolean;
  confirm: (p: PendingConfirm) => void;
  /** Re-reads the page's other data after a change made in the editor. */
  onChanged: () => void;
}) {
  const [query, setQuery] = useState(initialQuery.q);
  const [search, setSearch] = useState(initialQuery.q);
  const [page, setPage] = useState(initialQuery.page);
  const [pageSize, setPageSize] = useState(initialQuery.pageSize);
  const initialRef = useRef(initialList);
  const [listing, setListing] = useState<Listing | null>(() =>
    initialList ? { key: requestKey(initialQuery.q, initialQuery.page, initialQuery.pageSize, revision, 0), data: initialList } : null,
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [editor, setEditor] = useState<{ entry: DictionaryEntry | null } | null>(null);
  const [usageOf, setUsageOf] = useState<DictionaryEntry | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** True while the editor's save is in flight: the editor cannot be closed then, so the answer has somewhere to go. */
  const [saving, setSaving] = useState(false);

  const key = requestKey(search, page, pageSize, revision, attempt);

  // The list reads its page whenever the search, the page, the page size or the revision changes. The first render's page is already there.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      if (initialRef.current) return;
    }
    let live = true;
    fieldDictionaryPageAction({ q: search, page, pageSize })
      .then((a) => {
        if (!live) return;
        if ("error" in a) {
          setListing({ key, error: a.error });
          return;
        }
        // A page past the end (its entries were deleted, or the search narrowed): go to the last page instead.
        const last = Math.max(1, Math.ceil(a.data.total / a.data.pageSize));
        if (page > last) setPage(last);
        else setListing({ key, data: a.data });
      })
      .catch(() => {
        if (live) setListing({ key, error: "The fields could not be loaded. Try again." });
      });
    return () => {
      live = false;
    };
  }, [key, search, page, pageSize]);

  // The search waits for the typing to pause; a new search starts again on page 1.
  useEffect(() => {
    const next = query.trim();
    if (next === search) return;
    const timer = window.setTimeout(() => {
      setSearch(next);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, search]);

  // The URL carries the search and the page, so a reload or a shared link opens the same view. Replaced, not pushed: no history entry per keystroke.
  useEffect(() => {
    const href = fieldListHref(window.location.pathname, { q: search, page, pageSize });
    if (href !== window.location.pathname + window.location.search) window.history.replaceState({ ...window.history.state }, "", href);
  }, [search, page, pageSize]);

  const current = listing && listing.key === key ? listing : null;
  const shown = listing?.data;
  const loading = current === null;
  const total = shown?.total ?? 0;
  const usage = shown?.usage ?? {};
  const rows = shown?.items ?? [];
  const errorText = current?.error;

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const summary =
    shown && !errorText && total > 0
      ? `${total.toLocaleString()} ${total === 1 ? "field" : "fields"}${search ? ` match "${search}"` : ""}`
      : "";

  return (
    <section aria-label="Field dictionary" className="space-y-space-4">
      <UsageDrawer entry={usageOf} onClose={() => setUsageOf(null)} />
      <Dialog open={editor !== null} onOpenChange={(open) => !open && !busy && !saving && setEditor(null)}>
        <DialogContent className="sm:max-w-2xl">
          {editor && (
            <EntryForm
              key={editor.entry?.id ?? "new"}
              editing={editor.entry}
              levels={levels}
              customTypes={customTypes}
              onCancel={() => setEditor(null)}
              onSavingChange={setSaving}
              onSaved={() => {
                setEditor(null);
                onChanged();
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <div className="flex flex-wrap items-center justify-between gap-space-3">
        <div className="relative w-full sm:max-w-sm">
          <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search fields"
            placeholder="Search by name, description or exact alias"
            className="pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Button type="button" size="sm" disabled={busy} onClick={() => setEditor({ entry: null })}>
          <PlusIcon />
          New field
        </Button>
      </div>

      <p aria-live="polite" className="text-body-small text-muted-foreground">
        {summary}
      </p>
      {errorText && (
        <div role="alert" className="flex flex-wrap items-center gap-space-2 rounded-lg border border-destructive/40 p-3 text-body-small text-destructive">
          <span>{errorText}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}
      {!shown && !errorText && <p className="text-body-small text-muted-foreground">Loading...</p>}
      {shown && !errorText && total === 0 &&
        (search ? (
          <p className="text-body-small text-muted-foreground">No fields match &ldquo;{search}&rdquo;. Try another name or word from the description, or an alias exactly as written.</p>
        ) : (
          <p className="text-body-small text-muted-foreground">No dictionary fields yet.</p>
        ))}

      {rows.length > 0 && (
        <ul
          aria-busy={loading}
          className={cn("divide-y divide-border rounded-lg border border-border transition-opacity motion-reduce:transition-none", loading && "opacity-60")}
        >
          {rows.map((e) => (
            <FieldRow
              key={e.id}
              entry={e}
              usage={usage[e.id] ?? 0}
              open={expanded.has(e.id)}
              busy={busy}
              onToggle={() => toggle(e.id)}
              onEdit={() => setEditor({ entry: e })}
              onUsage={() => setUsageOf(e)}
              onDelete={() =>
                confirm({
                  title: `Delete "${e.name}"?`,
                  description: "The entry is removed from the tenant's field dictionary. Fields linked to it keep their name, type and values; they are no longer linked.",
                  confirmLabel: "Delete",
                  action: () => deleteFieldEntryAction(e.id),
                })
              }
            />
          ))}
        </ul>
      )}

      {total > 0 && (
        <DataPagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
          itemLabel="fields"
          disabled={busy}
        />
      )}
    </section>
  );
}
