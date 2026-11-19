/**
 * The enterprise model import dialog (spec §8): the choice is checked before the upload, a preview writes nothing, the apply is
 * single-flight, and a refusal or a dropped connection says what happened.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { EnterpriseImportDialog, choiceProblem, readImportAnswer, MAX_UPLOAD_BYTES } from "@/components/custom/admin/EnterpriseImportDialog";
import type { IssueRecord } from "@/lib/enterprise-import/plan";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { domainsTreeQueryKey } from "@/hooks/useDomainsTree";

const LIBRARIES = [{ id: "lib-1", name: "Operations", entityCount: 3 }];
const REPORT = {
  sourceName: "model.csv",
  library: { name: "Enterprise Schema", slug: "enterprise-schema", action: "create", version: "1" },
  counts: {
    domains: { create: 1, update: 0, keep: 0, skip: 0 },
    attributes: { create: 2, update: 0, keep: 1, skip: 0 },
    entities: { create: 1, update: 0, keep: 0, skip: 0, removed: 0 },
  },
  rows: { entities: 1, attributes: 3 },
  skipped: [],
  skippedTotal: 0,
  warnings: [
    {
      code: "unknown-type",
      message: "1 data type is not recognized and is stored as text",
      count: 1,
      recordCount: 1,
      records: [issue({ line: 4, entity: "Customer", attribute: "Shape", dataType: "Widget", note: "Not recognized" })],
    },
  ],
  typeMapping: [{ source: "Widget", mapped: "string", known: false, count: 1 }],
  skippedTypeMapping: [],
  ignoredColumns: [],
};

/** One issue record as the server sends it (every field present). */
function issue(over: Partial<IssueRecord>): IssueRecord {
  return {
    source: "model.csv",
    line: 2,
    entity: "",
    attribute: "",
    dataType: "",
    primary: false,
    foreign: false,
    mandatory: false,
    domain: "",
    role: "",
    comment: "",
    note: "",
    ...over,
  };
}

const csv = (name = "model.csv") => new File(["Entity,Attribute,Data Type\r\nCustomer,Customer ID,Number\r\n"], name, { type: "text/csv" });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = () => json(200, { success: true, data: { report: REPORT } });

const fetchMock = vi.fn();
const modeOf = (call: unknown[]) => ((call[1] as { body: FormData }).body as FormData).get("mode");

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDialog(onImported = vi.fn()) {
  const onOpenChange = vi.fn();
  render(<EnterpriseImportDialog open onOpenChange={onOpenChange} libraries={LIBRARIES} onImported={onImported} />);
  return { onOpenChange, onImported };
}

/** The dialog's footer: its own Close (the X) carries the same name, so the footer's buttons are asked for here. */
const footer = () => within(document.querySelector('[data-slot="dialog-footer"]') as HTMLElement);

function chooseFile(file: File) {
  fireEvent.change(screen.getByLabelText("Spreadsheet"), { target: { files: [file] } });
}

describe("choiceProblem: the plain mistakes, named before the upload", () => {
  it("asks for a file, refuses other file types, and refuses an xlsx beside another file", () => {
    expect(choiceProblem([], "Enterprise Schema")).toMatch(/Choose an Excel workbook/);
    expect(choiceProblem([new File(["x"], "notes.txt")], "Enterprise Schema")).toMatch(/Only .xlsx and .csv/);
    const xlsx = new File(["x"], "model.xlsx");
    expect(choiceProblem([xlsx, csv("a.csv")], "Enterprise Schema")).toMatch(/imported on its own/);
  });

  it("allows at most two CSV files, and at most 10 MB in total", () => {
    expect(choiceProblem([csv("a.csv"), csv("b.csv"), csv("c.csv")], "Enterprise Schema")).toMatch(/at most two CSV/);
    const big = new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "model.csv");
    expect(choiceProblem([big], "Enterprise Schema")).toMatch(/larger than 10 MB/);
  });

  it("needs a library name of 1 to 64 characters", () => {
    expect(choiceProblem([csv()], "   ")).toMatch(/Library name is required/);
    expect(choiceProblem([csv()], "x".repeat(65))).toMatch(/64 characters or less/);
    expect(choiceProblem([csv()], "Enterprise Schema")).toBeNull();
  });
});

describe("readImportAnswer", () => {
  it("reads a report, passes a refusal's message, and answers anything else with the generic text", () => {
    expect(readImportAnswer(200, { success: true, data: { report: REPORT } })).toEqual({ ok: true, report: REPORT });
    expect(readImportAnswer(400, { success: false, error: "Library name is required" })).toEqual({ ok: false, message: "Library name is required", unknown: false });
    const generic = readImportAnswer(500, "<html>502</html>");
    expect(generic).toMatchObject({ ok: false, unknown: false });
    expect((generic as { message: string }).message).toMatch(/could not be completed/);
  });
});

describe("EnterpriseImportDialog: choose, preview, import", () => {
  it("says what is missing and sends nothing when Preview is pressed with no file", async () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose an Excel workbook");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("previews with mode=preview, shows the counts per kind and the library line, and writes nothing until Import", async () => {
    fetchMock.mockResolvedValueOnce(ok());
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    expect(await screen.findByText(/a new library, version 1/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/admin/enterprise-import");
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect(body.get("mode")).toBe("preview");
    expect(body.get("libraryName")).toBe("Enterprise Schema");
    expect(body.get("createDomains")).toBe("true");
    expect(body.get("updateExisting")).toBe("false");
    expect(body.get("libraryId")).toBeNull();
    expect(body.getAll("files")).toHaveLength(1);

    const summary = screen.getByRole("table");
    expect(within(summary).getByRole("rowheader", { name: "Enterprise attributes" }).parentElement).toHaveTextContent("2");
    expect(screen.getByText("Read 1 entity row and 3 attribute rows from model.csv.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
  });

  it("shows the warnings and the type mapping in their tabs", async () => {
    fetchMock.mockResolvedValueOnce(ok());
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/a new library/);

    fireEvent.click(screen.getByRole("tab", { name: /Warnings/ }));
    expect(await screen.findByText(/1 data type is not recognized/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Type mapping" }));
    expect(await screen.findByText("not recognized, stored as text")).toBeInTheDocument();
  });

  it("expands a warning to a table of its rows, with their values, ten to a page", async () => {
    const records = Array.from({ length: 12 }, (_, i) =>
      issue({ line: i + 2, entity: "Customer", attribute: `Field ${i + 1}`, dataType: "Widget", note: "Not recognized" }),
    );
    fetchMock.mockResolvedValueOnce(json(200, { success: true, data: { report: { ...REPORT, warnings: [{ code: "unknown-type", message: "12 types", count: 12, recordCount: 12, records }] } } }));
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/a new library/);
    fireEvent.click(screen.getByRole("tab", { name: /Warnings/ }));

    fireEvent.click(await screen.findByRole("button", { name: "Show rows (12)" }));
    const table = screen.getByRole("table");
    expect(within(table).getByRole("cell", { name: "Field 1" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "2" })).toBeInTheDocument();
    expect(within(table).queryByRole("cell", { name: "Field 11" })).toBeNull();
    // The reason is the same on every row, so it is shown once above the table, not as a column.
    expect(within(table).queryByRole("columnheader", { name: "Reason" })).toBeNull();
    expect(screen.getByText("Reason: Not recognized")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(within(screen.getByRole("table")).getByRole("cell", { name: "Field 11" })).toBeInTheDocument();
  });

  it("shows a Reason column when the reasons differ from row to row", async () => {
    const records = [
      issue({ line: 3, entity: "Customer", attribute: "A", note: "Mapped to integer (2 rows); used" }),
      issue({ line: 5, entity: "Order", attribute: "A", note: "Mapped to string(9) (1 row); not used" }),
    ];
    fetchMock.mockResolvedValueOnce(json(200, { success: true, data: { report: { ...REPORT, warnings: [{ code: "type-conflict", message: "1 attribute", count: 1, recordCount: 2, records }] } } }));
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/a new library/);
    fireEvent.click(screen.getByRole("tab", { name: /Warnings/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Show rows (2)" }));

    const table = screen.getByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Reason" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "Mapped to string(9) (1 row); not used" })).toBeInTheDocument();
  });

  it("says how many rows of a warning are not kept, and downloads the rows that are, as CSV", async () => {
    const records = [issue({ line: 4, entity: "Customer", attribute: "=Shape", note: "Not recognized" })];
    fetchMock.mockResolvedValueOnce(json(200, { success: true, data: { report: { ...REPORT, warnings: [{ code: "unknown-type", message: "600 types", count: 600, recordCount: 600, records }] } } }));
    // jsdom has no object URLs: the download is checked through the blob handed to createObjectURL.
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:issues");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/a new library/);
    fireEvent.click(screen.getByRole("tab", { name: /Warnings/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Show rows (600)" }));

    expect(screen.getByText(/599 more not listed here/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("text/csv;charset=utf-8");
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:issues");
    click.mockRestore();
    Reflect.deleteProperty(URL, "createObjectURL");
    Reflect.deleteProperty(URL, "revokeObjectURL");
  });

  it("lists the skipped rows with their line and values in the summary", async () => {
    const skipped = [{ table: "attributes", code: "orphan-attribute", record: issue({ line: 7, entity: "Shipment", attribute: "Tracking", note: 'Entity "Shipment" is not in the Entities table' }) }];
    fetchMock.mockResolvedValueOnce(json(200, { success: true, data: { report: { ...REPORT, skipped, skippedTotal: 1 } } }));
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/a new library/);

    expect(screen.getByText("1 row is skipped:")).toBeInTheDocument();
    // The summary's count table comes first; the skipped rows' table second.
    const [, skippedTable] = screen.getAllByRole("table");
    expect(within(skippedTable).getByRole("cell", { name: "7" })).toBeInTheDocument();
    expect(within(skippedTable).getByRole("cell", { name: "Shipment" })).toBeInTheDocument();
    // One reason for every skipped row here, so it is shown above the table.
    expect(screen.getByText('Reason: Entity "Shipment" is not in the Entities table')).toBeInTheDocument();
  });

  it("counts only the imported rows in the type mapping and lists the skipped ones apart", async () => {
    const withSkipped = { ...REPORT, skippedTypeMapping: [{ source: "Geometry", mapped: "string", known: false, count: 2 }] };
    fetchMock.mockResolvedValueOnce(json(200, { success: true, data: { report: withSkipped } }));
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/a new library/);
    fireEvent.click(screen.getByRole("tab", { name: "Type mapping" }));

    expect(await screen.findByText("Skipped rows (not counted above)")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Geometry" })).toBeInTheDocument();
  });

  it("applies with mode=apply, reports the result and tells the page to reload", async () => {
    fetchMock.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const { onImported } = renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));

    expect(await screen.findByText("Import complete.")).toBeInTheDocument();
    expect(modeOf(fetchMock.mock.calls[1])).toBe("apply");
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(footer().getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("refreshes the explorer's domain tree after an import (new domains show at once)", async () => {
    fetchMock.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    render(
      <QueryClientProvider client={client}>
        <EnterpriseImportDialog open onOpenChange={vi.fn()} libraries={LIBRARIES} onImported={vi.fn()} />
      </QueryClientProvider>,
    );
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(invalidate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));
    await screen.findByText("Import complete.");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: domainsTreeQueryKey });
  });

  it("sends the chosen library to replace, and its name", async () => {
    fetchMock.mockResolvedValueOnce(ok());
    renderDialog();
    chooseFile(csv());
    fireEvent.change(screen.getByLabelText("Library"), { target: { value: "lib-1" } });
    expect(screen.getByLabelText("Library name")).toHaveValue("Operations");
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/a new library|replaces the existing library/);
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect(body.get("libraryId")).toBe("lib-1");
    expect(body.get("libraryName")).toBe("Operations");
  });

  it("is single-flight: a second press while the import runs sends nothing more", async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockResolvedValueOnce(ok()).mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const importButton = await screen.findByRole("button", { name: "Import" });
    const form = importButton.closest("form") as HTMLFormElement;
    fireEvent.click(importButton);
    // The importing stage has no buttons, so a repeat comes in as the form's submit: it is refused while the first request runs.
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(await screen.findByRole("status")).toHaveTextContent(/Importing/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    finish(ok());
    expect(await screen.findByText("Import complete.")).toBeInTheDocument();
  });

  it("shows a refused import and offers Back to the choice, with the server's message and nothing saved", async () => {
    fetchMock
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(json(403, { success: false, error: "You do not have permission to do this" }));
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have permission to do this");
    expect(screen.getByText(/Nothing was saved/)).toBeInTheDocument();
    fireEvent.click(footer().getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Spreadsheet")).toBeInTheDocument();
  });

  it("says the outcome is unknown when the connection drops during an import, and offers only Close", async () => {
    fetchMock.mockResolvedValueOnce(ok()).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { onImported } = renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/connection was lost/);
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(onImported).not.toHaveBeenCalled();
    expect(footer().getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("returns to the choice with the message when the preview cannot reach the server", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/connection was lost/);
    expect(screen.getByLabelText("Spreadsheet")).toBeInTheDocument();
  });

  it("offers the blank templates as downloads", () => {
    renderDialog();
    expect(screen.getByRole("link", { name: "Download template (.xlsx)" })).toHaveAttribute("href", "/api/admin/enterprise-import?format=xlsx");
    expect(screen.getByRole("link", { name: "Download template (.csv)" })).toHaveAttribute("href", "/api/admin/enterprise-import?format=csv");
  });
});

describe("EnterpriseImportDialog: the lock", () => {
  it("can be closed while the preview runs, since a preview writes nothing", async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));
    const { onOpenChange } = renderDialog();
    chooseFile(csv());
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByRole("status");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    finish(ok());
  });
});
