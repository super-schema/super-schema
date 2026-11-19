"use client";

import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataPagination, usePagedList } from "@/components/ui/data-pagination";
import { checkValueSchema } from "@/lib/metadata-attributes/value-schema";
import { METADATA_ATTRIBUTE_TARGETS } from "@/types/schemas/metadata-attribute";
import { GENERIC_ACTION_ERROR } from "@/types/action-result";
import { DEFAULT_FIELD_LIST_QUERY, type FieldListQuery } from "@/lib/field-dictionary/list-query";
import {
  createAttributeAction,
  dictionariesOverviewAction,
  deleteAttributeAction,
  installPackAction,
  uninstallPackAction,
  updateAttributeAction,
  type DictionariesOverview,
  type FieldDictionaryPageData,
} from "@/app/(dashboard)/admin/settings/dictionaries/actions";
import { NativeSelect } from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { EnterpriseImportDialog } from "@/components/custom/admin/EnterpriseImportDialog";
import { deleteTenantLibraryAction } from "@/app/(dashboard)/admin/settings/dictionaries/actions";
import { FieldsTab } from "@/components/custom/admin/FieldDictionaryList";
import { parseJson, STANDARD_LEVELS, type Answer, type PendingConfirm, type Run } from "@/components/custom/admin/dictionary-shared";

export { levelOptionLabel } from "@/components/custom/admin/dictionary-shared";

const EMPTY_ATTR = {
  key: "x-",
  label: "",
  description: "",
  targets: ["field"] as string[],
  scope: "schema",
  placement: "field",
  requiredWhen: "never",
  derive: "",
  valueSchema: '{\n  "type": "string"\n}',
};

/** The inline problems of a value-schema editor: JSON syntax first, then the supported-subset check. */
export function valueSchemaProblems(text: string): string[] {
  const parsed = parseJson(text);
  if (parsed.error) return [`Not valid JSON: ${parsed.error}`];
  return checkValueSchema(parsed.value);
}

/** The confirmation of a tenant-wide removal, built on the shared dialog (as the account disable confirmation is). */
function ConfirmRemoval({ pending, busy, onCancel, onConfirm }: { pending: PendingConfirm | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog open={!!pending} onOpenChange={(next) => !next && !busy && onCancel()} modal>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{pending?.title}</DialogTitle>
          <DialogDescription>{pending?.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={onConfirm}>
            {pending?.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DictionariesAdmin({
  initial,
  section,
  initialQuery,
  initialFields,
}: {
  initial: DictionariesOverview;
  section?: "fields" | "attributes";
  /** The field list's query from the URL, and its first page read on the server for that query. */
  initialQuery?: FieldListQuery;
  initialFields?: FieldDictionaryPageData;
}) {
  const [data, setData] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  /** Counts the reloads, so the field list re-reads its page after any change. */
  const [revision, setRevision] = useState(0);

  /** Re-reads the page's data after a change (the attributes, the libraries, the fields list). */
  async function reload(): Promise<void> {
    try {
      const fresh = await dictionariesOverviewAction();
      if ("error" in fresh) setError(fresh.error);
      else setData(fresh.data);
    } catch {
      // A rejected read (network drop) is shown; the cause is not printed.
      setError(GENERIC_ACTION_ERROR);
    } finally {
      // The field list re-reads its page even when the overview did not load.
      setRevision((r) => r + 1);
    }
  }

  async function run(call: () => Promise<Answer>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const answer = await call();
      if ("error" in answer) {
        setError(answer.error);
        return false;
      }
      await reload();
      return true;
    } catch {
      // A rejected server action (network drop, an unexpected server failure): shown, never swallowed; the cause is not printed.
      setError(GENERIC_ACTION_ERROR);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const fieldsTab = (
    <FieldsTab
      initialQuery={initialQuery ?? DEFAULT_FIELD_LIST_QUERY}
      initialList={initialFields}
      revision={revision}
      levels={data.formOptions?.levels ?? STANDARD_LEVELS}
      customTypes={data.formOptions?.customTypes ?? []}
      busy={busy}
      confirm={setPending}
      onChanged={() => void reload()}
    />
  );

  return (
    <div className="space-y-space-4">
      <div className="flex flex-wrap items-start justify-between gap-space-3">
        <div>
          <h2 className="text-heading-3 text-foreground">{section === "attributes" ? "Custom attributes" : "Dictionaries"}</h2>
          <p className="text-body-small text-muted-foreground">
            {section === "attributes" ? "Define classification, tag, and other metadata attributes for this tenant. Install attribute packs or create your own definitions." : "Define reusable enterprise fields for this tenant. Pick them from the dictionary when adding fields."}
          </p>
        </div>
        {section !== "attributes" && (
          <Button type="button" size="sm" disabled={busy} onClick={() => setImportOpen(true)}>
            Import
          </Button>
        )}
      </div>
      {section !== "attributes" && (
        <EnterpriseImportDialog open={importOpen} onOpenChange={setImportOpen} libraries={data.libraries ?? []} onImported={() => void reload()} />
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-body-small text-destructive">
          {error}
        </p>
      )}
      <ConfirmRemoval
        pending={pending}
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          const action = pending?.action;
          setPending(null);
          if (action) void run(action);
        }}
      />
      {section === "fields" ? (
        <>
          {fieldsTab}
          <TenantLibraries libraries={data.libraries ?? []} busy={busy} confirm={setPending} />
        </>
      ) : section === "attributes" ? (
        <AttributesTab data={data} busy={busy} run={run} confirm={setPending} />
      ) : (
        <Tabs defaultValue="fields">
          <TabsList>
            <TabsTrigger value="fields">Fields</TabsTrigger>
            <TabsTrigger value="attributes">Metadata attributes</TabsTrigger>
          </TabsList>
          <TabsContent value="fields">
            {fieldsTab}
            <TenantLibraries libraries={data.libraries ?? []} busy={busy} confirm={setPending} />
          </TabsContent>
          <TabsContent value="attributes">
            <AttributesTab data={data} busy={busy} run={run} confirm={setPending} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

/**
 * The tenant's standard libraries (imported spreadsheets). Each is a set of entity templates the entity wizard offers; deleting one removes
 * its templates only: the enterprise attributes and domains that the import created stay. Paged, ten to a page.
 */
function TenantLibraries({ libraries, busy, confirm }: {
  libraries: NonNullable<DictionariesOverview["libraries"]>;
  busy: boolean;
  confirm: (p: PendingConfirm) => void;
}) {
  const id = useId();
  const paged = usePagedList(libraries, { pageSize: 10 });
  return (
    <section aria-labelledby={`${id}-libraries`} className="space-y-space-3">
      <h3 id={`${id}-libraries`} className="text-heading-3">Standard libraries</h3>
      <p className="text-body-small text-muted-foreground">Entity templates imported from a spreadsheet. Pick one in the entity wizard to create an entity from it.</p>
      {libraries.length === 0 ? (
        <p className="text-body-small text-muted-foreground">No libraries yet. Use Import to load a spreadsheet.</p>
      ) : (
        <>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {paged.pageItems.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="space-y-1">
                  <div>
                    <span className="font-medium">{l.name}</span>{" "}
                    <span className="text-body-small text-muted-foreground">
                      {l.entityCount} {l.entityCount === 1 ? "entity" : "entities"} · version {l.version}
                    </span>
                  </div>
                  {l.categories.length > 0 && <p className="text-body-small text-muted-foreground">{l.categories.join(", ")}</p>}
                  {l.sourceName && <p className="text-body-small text-muted-foreground">From {l.sourceName}</p>}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={`Delete library ${l.name}`}
                  onClick={() =>
                    confirm({
                      title: `Delete the "${l.name}" library?`,
                      description: "Its entity templates are removed from the entity wizard. The enterprise attributes and domains imported with it are kept.",
                      confirmLabel: "Delete",
                      action: () => deleteTenantLibraryAction(l.id),
                    })
                  }
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
          <DataPagination
            page={paged.page}
            pageSize={paged.pageSize}
            total={paged.total}
            onPageChange={paged.setPage}
            onPageSizeChange={paged.setPageSize}
            itemLabel="libraries"
            disabled={busy}
          />
        </>
      )}
    </section>
  );
}

function AttributesTab({ data, busy, run, confirm }: { data: DictionariesOverview; busy: boolean; run: Run; confirm: (p: PendingConfirm) => void }) {
  const paged = usePagedList(data.attributes, { pageSize: 10 });
  const [form, setForm] = useState(EMPTY_ATTR);
  const [editing, setEditing] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const id = useId();
  const set = (k: keyof typeof EMPTY_ATTR, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const problems = valueSchemaProblems(form.valueSchema);

  async function save() {
    if (problems.length > 0) return;
    let derive: unknown = null;
    if (form.derive.trim()) {
      const d = parseJson(form.derive);
      if (d.error) return setFormError(`Derived members are not valid JSON: ${d.error}`);
      derive = d.value;
    }
    setFormError(null);
    const body = {
      key: form.key,
      label: form.label,
      description: form.description,
      targets: form.targets,
      scope: form.scope,
      placement: form.placement,
      requiredWhen: form.requiredWhen,
      derive,
      valueSchema: parseJson(form.valueSchema).value,
    };
    const done = await run(() => (editing ? updateAttributeAction(editing, body) : createAttributeAction(body)));
    if (done) {
      setForm(EMPTY_ATTR);
      setEditing(null);
    }
  }

  return (
    <div className="space-y-space-6">
      <section aria-label="Metadata attribute dictionary" className="space-y-space-4">
        {data.attributes.length === 0 ? (
          <p className="text-body-small text-muted-foreground">No metadata attributes yet.</p>
        ) : (
          <>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {paged.pageItems.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div>
                    <span className="font-mono">{a.key}</span> <span className="text-muted-foreground">{a.label}</span>
                    {a.pack && (
                      <Badge variant="secondary" className="ml-2">
                        Read-only (pack: {data.packs.find((p) => p.id === a.pack)?.name ?? a.pack})
                      </Badge>
                    )}
                  </div>
                  {!a.pack && (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setEditing(a.id);
                          setForm({
                            key: a.key,
                            label: a.label,
                            description: a.description,
                            targets: [...a.targets],
                            scope: a.scope,
                            placement: a.placement,
                            requiredWhen: a.requiredWhen,
                            derive: a.derive ? JSON.stringify(a.derive, null, 2) : "",
                            valueSchema: JSON.stringify(a.valueSchema, null, 2),
                          });
                        }}
                      >
                        Edit {a.key}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          confirm({
                            title: `Delete "${a.key}"?`,
                            description: "The definition is removed from the tenant's dictionary. Values already stored on fields, entities and events stay where they are; they are no longer edited with a typed editor.",
                            confirmLabel: "Delete",
                            action: () => deleteAttributeAction(a.id),
                          })
                        }
                      >
                        Delete {a.key}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <DataPagination
              page={paged.page}
              pageSize={paged.pageSize}
              total={paged.total}
              onPageChange={paged.setPage}
              onPageSizeChange={paged.setPageSize}
              itemLabel="attributes"
              disabled={busy}
            />
          </>
        )}
        <div className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-2">
          <h3 className="text-heading-3 sm:col-span-2">{editing ? "Edit attribute" : "New attribute"}</h3>
          <label className="space-y-1 text-body-small" htmlFor={`${id}-key`}>
            Key
            <Input id={`${id}-key`} value={form.key} disabled={!!editing} onChange={(e) => set("key", e.target.value)} />
          </label>
          <label className="space-y-1 text-body-small" htmlFor={`${id}-label`}>
            Label
            <Input id={`${id}-label`} value={form.label} onChange={(e) => set("label", e.target.value)} />
          </label>
          <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${id}-desc`}>
            Description
            <Input id={`${id}-desc`} value={form.description} onChange={(e) => set("description", e.target.value)} />
          </label>
          <fieldset className="space-y-1 text-body-small sm:col-span-2">
            <legend>Targets</legend>
            <div className="flex flex-wrap gap-3">
              {METADATA_ATTRIBUTE_TARGETS.map((t) => (
                <label key={t} className="flex items-center gap-1">
                  <Checkbox
                    checked={form.targets.includes(t)}
                    onChange={(e) => setForm((f) => ({ ...f, targets: e.target.checked ? [...f.targets, t] : f.targets.filter((x) => x !== t) }))}
                  />
                  {t}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="space-y-1 text-body-small" htmlFor={`${id}-scope`}>
            Scope
            <NativeSelect id={`${id}-scope`} value={form.scope} onChange={(e) => set("scope", e.target.value)}>
              <option value="schema">schema</option>
              <option value="internal">internal</option>
            </NativeSelect>
          </label>
          <label className="space-y-1 text-body-small" htmlFor={`${id}-placement`}>
            Placement
            <NativeSelect id={`${id}-placement`} value={form.placement} onChange={(e) => set("placement", e.target.value)}>
              <option value="field">field</option>
              <option value="abc-primitive">abc-primitive</option>
            </NativeSelect>
          </label>
          <label className="space-y-1 text-body-small" htmlFor={`${id}-required`}>
            Required when
            <NativeSelect id={`${id}-required`} value={form.requiredWhen} onChange={(e) => set("requiredWhen", e.target.value)}>
              <option value="never">never</option>
              <option value="always">always</option>
              <option value="primitive">primitive</option>
            </NativeSelect>
          </label>
          <label className="space-y-1 text-body-small" htmlFor={`${id}-derive`}>
            Derived members (JSON, optional)
            <Textarea id={`${id}-derive`} className="font-mono" value={form.derive} onChange={(e) => set("derive", e.target.value)} />
          </label>
          <label className="space-y-1 text-body-small sm:col-span-2" htmlFor={`${id}-schema`}>
            Value schema (JSON)
            <Textarea
              id={`${id}-schema`}
              className="font-mono"
              rows={8}
              aria-invalid={problems.length > 0}
              value={form.valueSchema}
              onChange={(e) => set("valueSchema", e.target.value)}
            />
          </label>
          {problems.length > 0 && (
            <ul role="alert" aria-label="Value schema problems" className="list-disc pl-5 text-body-small text-destructive sm:col-span-2">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {formError && (
            <p role="alert" className="text-body-small text-destructive sm:col-span-2">
              {formError}
            </p>
          )}
          <div className="flex gap-2 sm:col-span-2">
            <Button disabled={busy || problems.length > 0} onClick={save}>
              {editing ? "Save attribute" : "Add attribute"}
            </Button>
            {editing && (
              <Button
                variant="outline"
                onClick={() => {
                  setEditing(null);
                  setForm(EMPTY_ATTR);
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </div>
      </section>

      <section aria-labelledby={`${id}-packs`} className="space-y-space-3">
        <h3 id={`${id}-packs`} className="text-heading-3">
          Packs
        </h3>
        <p className="text-body-small text-muted-foreground">A pack is a ready-made set of attributes. Installing one adds its entries to this dictionary.</p>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {data.packs.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div>
                <div className="font-medium">{p.name}</div>
                <div className="text-body-small text-muted-foreground">{p.description}</div>
              </div>
              {p.installed ? (
                <div className="flex items-center gap-2">
                  <Badge>Installed</Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      confirm({
                        title: `Uninstall "${p.name}"?`,
                        description: `Its definitions (${p.keys.join(", ")}) are removed from the tenant's dictionary. Stored values remain on fields, entities and events; they are no longer edited with a typed editor or derived.`,
                        confirmLabel: "Uninstall",
                        action: () => uninstallPackAction(p.id),
                      })
                    }
                  >
                    Uninstall {p.name}
                  </Button>
                </div>
              ) : (
                <Button size="sm" disabled={busy} onClick={() => run(() => installPackAction(p.id))}>
                  Install {p.name}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
