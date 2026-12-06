"use client";

// The enterprise model import, opened from the Dictionaries page's Import button (spec §8). Four stages in one dialog:
//   1. choose     one .xlsx workbook, or one or two .csv files; the library (new, or one of the tenant's) and the options (domains, attributes, field name style).
//                 Preview asks the server what an import would do and writes nothing.
//   2. preview    Summary, Warnings and Type mapping tabs: counts per kind (create, update, keep, skip), every warning, the type mapping.
//                 Import applies the same import in one transaction.
//   3. importing  single-flight; the dialog cannot be dismissed while the request runs.
//   4. done       the result. A refusal (the server rolled everything back) offers Back to the choice and Close; a connection that dropped
//                 during an import has an unknown outcome, so only Close is offered and the page is reloaded.
// The server does the real checks (`tenant.admin`, limits, the plan); this component checks the same limits first so that a plain mistake
// is named before the upload.
import { DEFAULT_FIELD_NAME_STYLE, FIELD_NAME_STYLE_LABELS, FIELD_NAME_STYLES, type FieldNameStyle } from "@/lib/field-name-style";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { domainsTreeQueryKey } from "@/hooks/useDomainsTree";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataPagination, usePagedList } from "@/components/ui/data-pagination";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { issuesToCsv } from "@/lib/enterprise-import/issues-csv";
import { DEFAULT_LIBRARY_NAME, type ImportReport, type ImportWarning, type IssueRecord, type TypeMappingRow } from "@/lib/enterprise-import/plan";

/** The rows of an issue table per page. */
const ISSUE_PAGE_SIZE = 10;

/** The endpoint of the import (src/app/api/admin/enterprise-import/route.ts). */
export const IMPORT_ENDPOINT = "/api/admin/enterprise-import";
/** The same limits the server applies (kept here, not imported: the parsers are server code). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_LIBRARY_NAME = 64;
const GENERIC_FAILURE = "The import could not be completed. Try again.";
const CONNECTION_FAILED = "The connection was lost. The import may or may not have been saved: check the dictionaries before importing again.";

/** A tenant library as the dialog offers it to replace (the server's list of tenant libraries carries more; these are what is shown). */
export interface ImportLibraryChoice {
  id: string;
  name: string;
  entityCount: number;
}

type Stage = "choose" | "previewing" | "preview" | "importing" | "done";
type Outcome = { kind: "imported"; report: ImportReport } | { kind: "failed"; message: string; unknown: boolean };
type Answer = { ok: true; report: ImportReport } | { ok: false; message: string; unknown: boolean };

const isWorkbookName = (name: string) => /\.xlsx$/i.test(name);
const isCsvName = (name: string) => /\.csv$/i.test(name);

/** The first thing wrong with the choice, in words the user can act on; null when the choice may be sent. Exported for the tests. */
export function choiceProblem(files: readonly File[], libraryName: string): string | null {
  if (files.length === 0) return "Choose an Excel workbook (.xlsx), or one or two CSV files.";
  if (!files.every((f) => isWorkbookName(f.name) || isCsvName(f.name))) return "Only .xlsx and .csv files can be imported.";
  if (files.some((f) => isWorkbookName(f.name)) && files.length > 1) {
    return "An Excel workbook is imported on its own. Choose one .xlsx file, or one or two CSV files.";
  }
  if (files.length > 2) return "Choose at most two CSV files: the attributes, and optionally the entities.";
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_UPLOAD_BYTES) return "The files are larger than 10 MB in total. Split the data into smaller files.";
  const name = libraryName.trim();
  if (name === "") return "Library name is required.";
  if (name.length > MAX_LIBRARY_NAME) return "Library name must be 64 characters or less.";
  return null;
}

/** What the server's answer says: the report, or the message to show. Exported for the tests. */
export function readImportAnswer(status: number, body: unknown): Answer {
  const b = body as { success?: unknown; data?: { report?: ImportReport }; error?: unknown } | null;
  if (status >= 200 && status < 300 && b && b.success === true && b.data?.report) return { ok: true, report: b.data.report };
  if (b && b.success === false && typeof b.error === "string" && b.error !== "") return { ok: false, message: b.error, unknown: false };
  return { ok: false, message: GENERIC_FAILURE, unknown: false };
}

export function EnterpriseImportDialog({ open, onOpenChange, libraries, onImported }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  libraries: readonly ImportLibraryChoice[];
  /** Called after a successful import, so the page can reload what it lists. */
  onImported: () => void;
}) {
  // While the import is written nothing can dismiss the dialog (Escape, a click outside, the X): the result must land on an open dialog.
  // A preview writes nothing, so it does not lock the dialog: the user can close it while the file is checked.
  const [locked, setLocked] = useState(false);
  return (
    <Dialog
      open={open}
      disablePointerDismissal={locked}
      onOpenChange={(next) => {
        if (!next && locked) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-2xl" showCloseButton={!locked} data-testid="enterprise-import-dialog">
        <ImportWizard libraries={libraries} onImported={onImported} onLockChange={setLocked} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ImportWizard({ libraries, onImported, onLockChange, onClose }: {
  libraries: readonly ImportLibraryChoice[];
  onImported: () => void;
  onLockChange: (locked: boolean) => void;
  onClose: () => void;
}) {
  const [stage, setStage] = useState<Stage>("choose");
  const [files, setFiles] = useState<File[]>([]);
  const [libraryId, setLibraryId] = useState("");
  const [libraryName, setLibraryName] = useState(DEFAULT_LIBRARY_NAME);
  const [createDomains, setCreateDomains] = useState(true);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [fieldNameStyle, setFieldNameStyle] = useState<FieldNameStyle>(DEFAULT_FIELD_NAME_STYLE);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Single-flight: a second click while a request runs is ignored, even before React re-renders the disabled buttons.
  const inFlight = useRef(false);
  // Optional: the dialog also renders outside the app's QueryClientProvider (isolated tests).
  const queryClient = useContext(QueryClientContext);
  const ids = useId();

  const locked = stage === "importing";
  useEffect(() => {
    onLockChange(locked);
  }, [locked, onLockChange]);
  useEffect(() => () => onLockChange(false), [onLockChange]);

  function chooseLibrary(value: string) {
    setLibraryId(value);
    const existing = libraries.find((l) => l.id === value);
    setLibraryName(existing ? existing.name : DEFAULT_LIBRARY_NAME);
  }

  async function send(mode: "preview" | "apply"): Promise<Answer> {
    const body = new FormData();
    for (const file of files) body.append("files", file);
    body.append("libraryName", libraryName.trim());
    if (libraryId) body.append("libraryId", libraryId);
    body.append("createDomains", String(createDomains));
    body.append("updateExisting", String(updateExisting));
    body.append("fieldNameStyle", fieldNameStyle);
    body.append("mode", mode);
    try {
      const response = await fetch(IMPORT_ENDPOINT, { method: "POST", body, credentials: "same-origin" });
      const json: unknown = await response.json().catch(() => null);
      // A refusal (or any answer that is not a report) means nothing was written: the outcome is known.
      return readImportAnswer(response.status, json);
    } catch {
      return { ok: false, message: CONNECTION_FAILED, unknown: mode === "apply" };
    }
  }

  async function preview() {
    if (inFlight.current) return;
    const problem = choiceProblem(files, libraryName);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    inFlight.current = true;
    setStage("previewing");
    const answer = await send("preview");
    inFlight.current = false;
    if (answer.ok) {
      setReport(answer.report);
      setStage("preview");
    } else {
      setError(answer.message);
      setStage("choose");
    }
  }

  async function apply() {
    if (inFlight.current) return;
    inFlight.current = true;
    setStage("importing");
    const answer = await send("apply");
    inFlight.current = false;
    if (answer.ok) {
      setOutcome({ kind: "imported", report: answer.report });
      setStage("done");
      // New domains must appear in the explorer sidebar now, not when its cached tree goes stale.
      void queryClient?.invalidateQueries({ queryKey: domainsTreeQueryKey });
      onImported();
    } else {
      setOutcome({ kind: "failed", message: answer.message, unknown: answer.unknown });
      setStage("done");
    }
  }

  function backToChoice() {
    setReport(null);
    setOutcome(null);
    setError(null);
    setStage("choose");
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (stage === "choose") void preview();
        else if (stage === "preview") void apply();
      }}
      className="grid gap-space-4"
    >
      <DialogHeader>
        <DialogTitle>Import enterprise model</DialogTitle>
        <DialogDescription>
          Load a spreadsheet of entities and their attributes. Attributes become enterprise attributes, entities become templates in a standard
          library, and subject areas become domains.
        </DialogDescription>
      </DialogHeader>

      <div className="-mx-1 max-h-[60vh] overflow-y-auto px-1">
        {stage === "choose" && (
          <ChooseStep
            ids={ids}
            files={files}
            onFiles={(picked) => {
              setFiles(picked);
              setError(null);
            }}
            libraries={libraries}
            libraryId={libraryId}
            onLibrary={chooseLibrary}
            libraryName={libraryName}
            onLibraryName={setLibraryName}
            createDomains={createDomains}
            onCreateDomains={setCreateDomains}
            updateExisting={updateExisting}
            onUpdateExisting={setUpdateExisting}
            fieldNameStyle={fieldNameStyle}
            onFieldNameStyle={setFieldNameStyle}
            error={error}
          />
        )}
        {stage === "previewing" && <Progress text="Checking the file. Nothing is written yet." />}
        {stage === "preview" && report && <PreviewStep report={report} />}
        {stage === "importing" && <Progress text="Importing. Keep this window open until the import finishes." />}
        {stage === "done" && outcome && <DoneStep outcome={outcome} />}
      </div>

      <DialogFooter>
        {stage === "choose" && (
          <>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm">Preview</Button>
          </>
        )}
        {stage === "preview" && (
          <>
            <Button type="button" variant="outline" size="sm" onClick={backToChoice}>Back</Button>
            <Button type="submit" size="sm">Import</Button>
          </>
        )}
        {stage === "done" && outcome?.kind === "failed" && !outcome.unknown && (
          <Button type="button" variant="outline" size="sm" onClick={backToChoice}>Back</Button>
        )}
        {stage === "done" && <Button type="button" size="sm" onClick={onClose}>Close</Button>}
      </DialogFooter>
    </form>
  );
}

function ChooseStep(props: {
  ids: string;
  files: File[];
  onFiles: (files: File[]) => void;
  libraries: readonly ImportLibraryChoice[];
  libraryId: string;
  onLibrary: (id: string) => void;
  libraryName: string;
  onLibraryName: (name: string) => void;
  createDomains: boolean;
  onCreateDomains: (on: boolean) => void;
  updateExisting: boolean;
  onUpdateExisting: (on: boolean) => void;
  fieldNameStyle: FieldNameStyle;
  onFieldNameStyle: (style: FieldNameStyle) => void;
  error: string | null;
}) {
  const { ids } = props;
  return (
    <div className="space-y-space-4">
      <div className="space-y-space-2">
        <label htmlFor={`${ids}-files`} className="text-body-small font-medium">Spreadsheet</label>
        <Input
          id={`${ids}-files`}
          type="file"
          multiple
          accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => props.onFiles(Array.from(e.target.files ?? []))}
        />
        <p className="text-body-small text-muted-foreground">
          An Excel workbook (.xlsx) with an Entities sheet and an Attributes sheet. Or CSV: an attributes file, and optionally an entities file.
        </p>
        <p className="space-x-space-3 text-body-small">
          <a className="underline" href={`${IMPORT_ENDPOINT}?format=xlsx`} download>Download template (.xlsx)</a>
          <a className="underline" href={`${IMPORT_ENDPOINT}?format=csv`} download>Download template (.csv)</a>
        </p>
        {props.files.length > 0 && (
          <ul className="text-body-small text-muted-foreground">
            {props.files.map((f) => (
              <li key={`${f.name}-${f.size}`}>{f.name}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid gap-space-3 sm:grid-cols-2">
        <label className="space-y-1 text-body-small" htmlFor={`${ids}-library`}>
          Library
          <NativeSelect id={`${ids}-library`} value={props.libraryId} onChange={(e) => props.onLibrary(e.target.value)}>
            <option value="">New library</option>
            {props.libraries.map((l) => (
              <option key={l.id} value={l.id}>
                Replace {l.name} ({l.entityCount} entities)
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="space-y-1 text-body-small" htmlFor={`${ids}-name`}>
          Library name
          <Input id={`${ids}-name`} value={props.libraryName} maxLength={MAX_LIBRARY_NAME} onChange={(e) => props.onLibraryName(e.target.value)} />
        </label>
      </div>

      <label className="block space-y-1 text-body-small" htmlFor={`${ids}-field-style`}>
        Field names
        <NativeSelect
          id={`${ids}-field-style`}
          value={props.fieldNameStyle}
          onChange={(e) => props.onFieldNameStyle(e.target.value as FieldNameStyle)}
          data-testid="enterprise-import-field-style"
        >
          {FIELD_NAME_STYLES.map((style) => (
            <option key={style} value={style}>
              {FIELD_NAME_STYLE_LABELS[style]}
            </option>
          ))}
        </NativeSelect>
        <span className="block text-muted-foreground">
          How attribute names become field names. The name as written in the sheet is kept as the field&apos;s display name.
        </span>
      </label>

      <div className="space-y-space-2">
        <label className="flex items-center gap-2 text-body-small">
          <Checkbox checked={props.createDomains} onChange={(e) => props.onCreateDomains(e.target.checked)} />
          Create the domains that do not exist yet
        </label>
        <label className="flex items-center gap-2 text-body-small">
          <Checkbox checked={props.updateExisting} onChange={(e) => props.onUpdateExisting(e.target.checked)} />
          Update existing enterprise attributes (type, description and limits)
        </label>
        <p className="text-body-small text-muted-foreground">
          Existing enterprise attributes are kept unless this is ticked. Re-importing the same file changes nothing else.
        </p>
      </div>

      {props.error && (
        <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-body-small text-destructive">
          {props.error}
        </p>
      )}
    </div>
  );
}

function Progress({ text }: { text: string }) {
  return (
    <div role="status" data-testid="enterprise-import-progress" className="flex items-center gap-space-3 rounded-lg border border-border/60 p-space-4">
      <Loader2 className="size-5 shrink-0 animate-spin text-primary" aria-hidden="true" />
      <p className="text-body-small text-muted-foreground">{text}</p>
    </div>
  );
}

function PreviewStep({ report }: { report: ImportReport }) {
  return (
    <Tabs defaultValue="summary">
      <TabsList>
        <TabsTrigger value="summary">Summary</TabsTrigger>
        <TabsTrigger value="warnings">Warnings ({report.warnings.length})</TabsTrigger>
        <TabsTrigger value="types">Type mapping</TabsTrigger>
      </TabsList>
      <TabsContent value="summary">
        <Summary report={report} />
      </TabsContent>
      <TabsContent value="warnings">
        <Warnings report={report} />
      </TabsContent>
      <TabsContent value="types">
        <TypeMapping report={report} />
      </TabsContent>
    </Tabs>
  );
}

/** Counts per kind, the library line, the rows read and the skipped rows. Shared by the preview and the result. */
function Summary({ report }: { report: ImportReport }) {
  const kinds = [
    { label: "Domains", counts: report.counts.domains },
    { label: "Enterprise attributes", counts: report.counts.attributes },
    { label: "Library entities", counts: report.counts.entities },
  ];
  return (
    <div className="space-y-space-3 text-body-small">
      <p>
        <span className="font-medium">{report.library.name}</span>:{" "}
        {report.library.action === "create" ? "a new library" : "replaces the existing library"}, version {report.library.version}.
      </p>
      <table className="w-full text-left">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1 font-medium">Kind</th>
            <th className="py-1 font-medium">Create</th>
            <th className="py-1 font-medium">Update</th>
            <th className="py-1 font-medium">Keep</th>
            <th className="py-1 font-medium">Skip</th>
          </tr>
        </thead>
        <tbody>
          {kinds.map((k) => (
            <tr key={k.label} className="border-t border-border">
              <th scope="row" className="py-1 text-left font-normal">{k.label}</th>
              <td>{k.counts.create}</td>
              <td>{k.counts.update}</td>
              <td>{k.counts.keep}</td>
              <td>{k.counts.skip}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.counts.entities.removed > 0 && <p>{report.counts.entities.removed} entities are no longer in the sheet and will be removed from the library.</p>}
      <p className="text-muted-foreground">
        Read {report.rows.entities} entity {report.rows.entities === 1 ? "row" : "rows"} and {report.rows.attributes} attribute{" "}
        {report.rows.attributes === 1 ? "row" : "rows"} from {report.sourceName}.
      </p>
      {report.skippedTotal > 0 && (
        <div className="space-y-space-2">
          <p className="font-medium">{report.skippedTotal} {report.skippedTotal === 1 ? "row is" : "rows are"} skipped:</p>
          <IssueTable
            records={report.skipped.map((s) => s.record)}
            moreCount={report.skippedTotal - report.skipped.length}
            fileName="enterprise-import-skipped.csv"
          />
        </div>
      )}
      {report.ignoredColumns.length > 0 && (
        <p className="text-muted-foreground">
          Columns not used: {report.ignoredColumns.map((c) => `${c.table} (${c.columns.join(", ")})`).join("; ")}.
        </p>
      )}
    </div>
  );
}

function Warnings({ report }: { report: ImportReport }) {
  if (report.warnings.length === 0) return <p className="text-body-small text-muted-foreground">No warnings.</p>;
  return (
    <ul className="space-y-space-3 text-body-small">
      {report.warnings.map((w) => (
        <WarningItem key={w.code} warning={w} />
      ))}
    </ul>
  );
}

/** One warning: its message and count, and a control that shows the rows it covers (collapsed by default). */
function WarningItem({ warning }: { warning: ImportWarning }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <li className="space-y-space-2 rounded-lg border border-border p-3">
      <p>{warning.message}</p>
      <p className="text-muted-foreground">
        {warning.count} {warning.count === 1 ? "item" : "items"}
      </p>
      <div>
        <Button type="button" variant="outline" size="sm" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
          {open ? "Hide rows" : `Show rows (${warning.recordCount})`}
        </Button>
      </div>
      {open && (
        <div id={panelId}>
          <IssueTable records={warning.records} moreCount={warning.recordCount - warning.records.length} fileName={`enterprise-import-${warning.code}.csv`} />
        </div>
      )}
    </li>
  );
}

/**
 * The rows of an issue as a compact table, ten to a page, with a CSV download of the rows shown. Columns: Source (the file or sheet), Line,
 * Entity, Attribute, Type, Domain, Comment; the Reason column appears when the reasons differ from row to row, otherwise the one reason is
 * shown above the table.
 */
function IssueTable({ records, moreCount, fileName }: { records: readonly IssueRecord[]; moreCount: number; fileName: string }) {
  const paged = usePagedList(records, { pageSize: ISSUE_PAGE_SIZE });
  const reasons = new Set(records.map((r) => r.note));
  const sharedReason = reasons.size === 1 ? [...reasons][0] : null;
  const firstShown = (paged.page - 1) * paged.pageSize;
  return (
    <div className="space-y-space-2 text-body-small">
      {sharedReason !== null && sharedReason !== "" && <p className="text-muted-foreground">Reason: {sharedReason}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left align-top">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 pr-3 font-medium">Source</th>
              <th className="py-1 pr-3 font-medium">Line</th>
              <th className="py-1 pr-3 font-medium">Entity</th>
              <th className="py-1 pr-3 font-medium">Attribute</th>
              <th className="py-1 pr-3 font-medium">Type</th>
              <th className="py-1 pr-3 font-medium">Domain</th>
              <th className="py-1 pr-3 font-medium">Comment</th>
              {sharedReason === null && <th className="py-1 font-medium">Reason</th>}
            </tr>
          </thead>
          <tbody>
            {paged.pageItems.map((r, i) => (
              <tr key={firstShown + i} className="border-t border-border">
                <td className="break-words py-1 pr-3">{r.source}</td>
                <td className="whitespace-nowrap py-1 pr-3">{r.line ?? "—"}</td>
                <td className="break-words py-1 pr-3">{r.entity}</td>
                <td className="break-words py-1 pr-3">{r.attribute}</td>
                <td className="break-words py-1 pr-3 font-mono">{r.dataType}</td>
                <td className="break-words py-1 pr-3">{r.domain}</td>
                <td className="max-w-xs break-words py-1 pr-3 text-muted-foreground">{r.comment}</td>
                {sharedReason === null && <td className="max-w-xs break-words py-1">{r.note}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-space-2">
        <Button type="button" variant="outline" size="sm" onClick={() => downloadCsv(fileName, records)} disabled={records.length === 0}>
          <Download aria-hidden="true" />
          Download CSV
        </Button>
        {moreCount > 0 && (
          <p className="text-muted-foreground">
            {moreCount} more not listed here: the first {records.length} are shown and in the download.
          </p>
        )}
      </div>
      <DataPagination page={paged.page} pageSize={paged.pageSize} total={paged.total} onPageChange={paged.setPage} itemLabel="rows" />
    </div>
  );
}

/** Saves the records as a CSV file (UTF-8 with a byte order mark, so spreadsheets read the accents). Nothing is sent to the server. */
function downloadCsv(fileName: string, records: readonly IssueRecord[]): void {
  const blob = new Blob([`﻿${issuesToCsv(records)}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function TypeMapping({ report }: { report: ImportReport }) {
  return (
    <div className="space-y-space-4">
      <div className="space-y-space-2">
        <p className="text-body-small text-muted-foreground">Attribute rows that will be imported, by source type.</p>
        {report.typeMapping.length === 0 ? (
          <p className="text-body-small text-muted-foreground">No imported attribute row has a data type.</p>
        ) : (
          <TypeMappingTable rows={report.typeMapping} />
        )}
      </div>
      {report.skippedTypeMapping.length > 0 && (
        <div className="space-y-space-2">
          <p className="text-body-small font-medium">Skipped rows (not counted above)</p>
          <TypeMappingTable rows={report.skippedTypeMapping} />
        </div>
      )}
    </div>
  );
}

function TypeMappingTable({ rows }: { rows: readonly TypeMappingRow[] }) {
  return (
    <table className="w-full text-left text-body-small">
      <thead className="text-muted-foreground">
        <tr>
          <th className="py-1 font-medium">Source type</th>
          <th className="py-1 font-medium">Field type</th>
          <th className="py-1 font-medium">Attributes</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.source} className="border-t border-border">
            <td className="py-1 font-mono">{row.source}</td>
            <td>
              {row.mapped}
              {!row.known && <span className="ml-2 text-destructive">not recognized, stored as text</span>}
            </td>
            <td>{row.count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DoneStep({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === "imported") {
    return (
      <div data-testid="enterprise-import-result" className="space-y-space-3">
        <p role="status" className="font-medium text-foreground">Import complete.</p>
        <Summary report={outcome.report} />
      </div>
    );
  }
  return (
    <div data-testid="enterprise-import-result" className="space-y-space-3">
      <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-body-small text-destructive">{outcome.message}</p>
      {!outcome.unknown && <p className="text-body-small text-muted-foreground">Nothing was saved. Go back to choose the file again.</p>}
    </div>
  );
}
