import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleless, tenantMember } from "../../helpers/access-mocks";

// The enterprise model import route (spec §8): auth and tenant resolution through withApiAuth, the multipart form's limits, preview and apply
// through the service, the error answers (no raw text), and the blank template downloads.
const h = vi.hoisted(() => ({ authenticate: vi.fn(), preview: vi.fn(), apply: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/app/api/v1/middleware", () => ({ authenticateRequest: (...args: unknown[]) => h.authenticate(...args) }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/active-tenant", () => ({ getActiveTenantId: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => h.revalidatePath(...args) }));
vi.mock("@/services/standard-library.service", () => ({
  previewEnterpriseImport: (...args: unknown[]) => h.preview(...args),
  applyEnterpriseImport: (...args: unknown[]) => h.apply(...args),
}));

import { GET, POST } from "@/app/api/admin/enterprise-import/route";
import { MAX_IMPORT_BYTES } from "@/lib/enterprise-import/read";

const ROUTE = { params: Promise.resolve({}) };
const URL_ = "http://localhost/api/admin/enterprise-import";
const CSV = "Entity,Attribute,Data Type\r\nCustomer,Customer ID,Number\r\n";
const REPORT = { sourceName: "model.csv", library: { name: "Enterprise Schema", slug: "enterprise-schema", action: "create", version: "1" } };

function threeFiles(): FormData {
  const body = new FormData();
  for (const name of ["a.csv", "b.csv", "c.csv"]) body.append("files", csvFile(name));
  body.append("mode", "preview");
  return body;
}

function form(parts: Record<string, string | File | undefined> = {}): FormData {
  const body = new FormData();
  for (const [key, value] of Object.entries(parts)) {
    if (value !== undefined) body.append(key, value);
  }
  return body;
}
const csvFile = (name = "model.csv", text = CSV) => new File([text], name, { type: "text/csv" });
const post = (body: FormData) => POST(new Request(URL_, { method: "POST", body }), ROUTE);
const get = (query: string) => GET(new Request(`${URL_}${query}`), ROUTE);

const signedInAs = (principal: ReturnType<typeof tenantMember>) =>
  h.authenticate.mockResolvedValue({ authenticated: true, source: "session", principal, tenantId: "tenant-1" });

beforeEach(() => {
  vi.clearAllMocks();
  h.preview.mockResolvedValue({ success: true, data: { report: REPORT } });
  h.apply.mockResolvedValue({ success: true, data: { report: REPORT } });
  signedInAs(tenantMember("ADMIN", "tenant-1"));
});

describe("POST /api/admin/enterprise-import: who may import", () => {
  it("answers 401 with no session and never reads the form", async () => {
    h.authenticate.mockResolvedValue({ authenticated: false });
    const response = await post(form({ files: csvFile(), mode: "preview" }));
    expect(response.status).toBe(401);
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("refuses a tenant member who is not an administrator (403) and a user with no role in the tenant (404)", async () => {
    signedInAs(tenantMember("AUTHOR", "tenant-1"));
    expect((await post(form({ files: csvFile(), mode: "apply" }))).status).toBe(403);
    h.authenticate.mockResolvedValue({ authenticated: true, source: "session", principal: roleless(), tenantId: null });
    expect((await post(form({ files: csvFile(), mode: "apply" }))).status).toBe(404);
    expect(h.preview).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("passes the acting tenant to the service as the context's tenant", async () => {
    await post(form({ files: csvFile(), mode: "preview" }));
    expect(h.preview).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "tenant-1" }), expect.any(Array), expect.any(Object));
  });
});

describe("POST /api/admin/enterprise-import: preview and apply", () => {
  it("previews with mode=preview, forwarding the files and the options with their defaults", async () => {
    const response = await post(form({ files: csvFile(), mode: "preview" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { report: REPORT } });
    const [, files, options] = h.preview.mock.calls[0];
    expect(files).toEqual([{ name: "model.csv", data: expect.any(Uint8Array) }]);
    expect(new TextDecoder().decode(files[0].data)).toBe(CSV);
    expect(options).toEqual({ libraryName: "Enterprise Schema", libraryId: null, createDomains: true, updateExisting: false, fieldNameStyle: "camel" });
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it("applies with mode=apply and reads the library, the flags and the existing library", async () => {
    const response = await post(
      form({ files: csvFile(), mode: "apply", libraryName: " Operations model ", libraryId: "lib-1", createDomains: "false", updateExisting: "on", fieldNameStyle: "snake" }),
    );
    expect(response.status).toBe(200);
    expect(h.apply).toHaveBeenCalledWith(expect.anything(), expect.any(Array), {
      libraryName: "Operations model",
      libraryId: "lib-1",
      createDomains: false,
      updateExisting: true,
      fieldNameStyle: "snake",
    });
    expect(h.preview).not.toHaveBeenCalled();
    // Created domains must show on the schemas pages at once.
    expect(h.revalidatePath).toHaveBeenCalledWith("/schemas", "layout");
  });

  it("treats an empty library name as the default", async () => {
    await post(form({ files: csvFile(), libraryName: "   " }));
    expect(h.preview).toHaveBeenCalledWith(expect.anything(), expect.any(Array), expect.objectContaining({ libraryName: "Enterprise Schema" }));
  });

  it("accepts a workbook as the one file", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Attributes").addRow(["Entity", "Attribute", "Data Type"]);
    const bytes = await workbook.xlsx.writeBuffer();
    const file = new File([bytes as ArrayBuffer], "model.xlsx");
    expect((await post(form({ files: file, mode: "preview" }))).status).toBe(200);
    expect(h.preview.mock.calls[0][1][0].name).toBe("model.xlsx");
  });
});

describe("POST /api/admin/enterprise-import: the form's limits and options", () => {
  it.each([
    ["no file", form({ mode: "preview" })],
    ["three files", threeFiles()],
    ["a text field in place of a file", form({ files: "not a file", mode: "preview" })],
    ["an unknown mode", form({ files: csvFile(), mode: "publish" })],
    ["a flag that is not a flag", form({ files: csvFile(), mode: "preview", createDomains: "maybe" })],
  ])("refuses %s with 400 before the service runs", async (_label, body) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect((await response.json()).success).toBe(false);
    expect(h.preview).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("refuses files that are larger than 10 MB in total with 413, before parsing", async () => {
    const big = new File([new Uint8Array(MAX_IMPORT_BYTES + 1)], "model.csv", { type: "text/csv" });
    const response = await post(form({ files: big, mode: "preview" }));
    expect(response.status).toBe(413);
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("answers a body that is not a form with 400", async () => {
    const response = await POST(new Request(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), ROUTE);
    expect(response.status).toBe(400);
    expect(h.preview).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/enterprise-import: a body that declares no length", () => {
  it("refuses a chunked body over the limit with 413 while it is read, before the form is parsed or the service runs", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 40) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const request = new Request(URL_, {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=----test" },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(request.headers.get("content-length")).toBeNull();
    const response = await POST(request, ROUTE);
    expect(response.status).toBe(413);
    // The read stops once the cap is passed (about 11 MB of a 40 MB body): the rest is never pulled from the request.
    expect(sent).toBeLessThan(20);
    expect(h.preview).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/enterprise-import: the answers", () => {
  it("passes a refusal's message and suggested fix through with its code and status", async () => {
    h.preview.mockResolvedValue({ success: false, error: { code: "LIBRARY_NAME_RESERVED", message: '"schema.org" is the name of a built-in library', suggestedFix: "Choose another library name." } });
    const response = await post(form({ files: csvFile(), mode: "preview" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false,
      error: '"schema.org" is the name of a built-in library. Choose another library name.',
      code: "LIBRARY_NAME_RESERVED",
    });
  });

  it("maps a missing library to 404 and a permission refusal to 403", async () => {
    h.apply.mockResolvedValue({ success: false, error: { code: "LIBRARY_NOT_FOUND", message: "The library to replace does not exist" } });
    expect((await post(form({ files: csvFile(), mode: "apply", libraryId: "gone" }))).status).toBe(404);
    h.apply.mockResolvedValue({ success: false, error: { code: "FORBIDDEN", message: "You do not have permission to do this" } });
    expect((await post(form({ files: csvFile(), mode: "apply" }))).status).toBe(403);
  });

  it("answers a database failure with the generic text, never the driver's message", async () => {
    h.apply.mockResolvedValue({ success: false, error: { code: "DB_ERROR", message: "unique constraint failed on standard_libraries_tenantId_slug_key" } });
    const response = await post(form({ files: csvFile(), mode: "apply" }));
    expect(response.status).toBe(500);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain("constraint");
    expect(text).toContain("Something went wrong");
  });

  it("answers an exception from the service with the generic text and logs the cause on the server", async () => {
    h.apply.mockRejectedValue(new Error("connection terminated: secret host db-7"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await post(form({ files: csvFile(), mode: "apply" }));
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret host");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("GET /api/admin/enterprise-import: the blank templates", () => {
  it("returns a workbook with an Entities and an Attributes sheet, each with its header row", async () => {
    const response = await get("?format=xlsx");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("spreadsheetml");
    expect(response.headers.get("content-disposition")).toContain("enterprise-import-template.xlsx");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()) as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    expect(workbook.worksheets.map((s) => s.name)).toEqual(["Entities", "Attributes"]);
    expect(workbook.getWorksheet("Entities")?.getRow(1).values).toEqual([undefined, "Name", "Domain", "Comment"]);
    expect(workbook.getWorksheet("Attributes")?.getRow(1).values).toEqual([
      undefined, "Entity", "Attribute", "Data Type", "Primary Identifier", "Foreign Identifier", "Mandatory", "Domain", "Function", "Comment",
    ]);
    expect(workbook.getWorksheet("Attributes")?.rowCount).toBe(1);
  });

  it("returns the attributes CSV header line, with a byte order mark", async () => {
    const response = await get("?format=csv");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    expect(text.slice(1).trimEnd()).toBe("Entity,Attribute,Data Type,Primary Identifier,Foreign Identifier,Mandatory,Domain,Function,Comment");
  });

  it("refuses an unknown format with 400, and a non-admin with 403", async () => {
    expect((await get("?format=pdf")).status).toBe(400);
    signedInAs(tenantMember("VIEWER", "tenant-1"));
    expect((await get("?format=csv")).status).toBe(403);
  });
});
