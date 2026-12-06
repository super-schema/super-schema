/**
 * Reads the multipart form of `POST /api/admin/enterprise-import` (spec §8): the files, the library options and the mode. Every limit is
 * checked here before a byte is parsed by the import: the request size, the file count (one workbook, or one or two CSV files), the
 * total size, and each option's value. A refusal is a status and a message the user can act on; nothing from the parser is echoed.
 */
import { DEFAULT_LIBRARY_NAME } from "@/lib/enterprise-import/plan";
import { DEFAULT_FIELD_NAME_STYLE, FIELD_NAME_STYLES, type FieldNameStyle } from "@/lib/field-name-style";
import { MAX_IMPORT_BYTES, type ImportFileInput } from "@/lib/enterprise-import/read";

/** The form's overhead (field names, boundaries) on top of the files. The route refuses a larger request before reading it. */
export const MAX_FORM_BYTES = MAX_IMPORT_BYTES + 256 * 1024;
const MAX_FILE_NAME = 255;
const MAX_FILES = 2;

export type ImportMode = "preview" | "apply";

export interface ImportRequest {
  files: ImportFileInput[];
  options: { libraryName: string; libraryId: string | null; createDomains: boolean; updateExisting: boolean; fieldNameStyle: FieldNameStyle };
  mode: ImportMode;
}

export type ParsedImportForm = { ok: true; request: ImportRequest } | { ok: false; status: 400 | 413; error: string };

const refuse = (status: 400 | 413, error: string): ParsedImportForm => ({ ok: false, status, error });

/** A form value that is a file (the Node and the browser shape both have a name and bytes). */
function isUpload(value: FormDataEntryValue): value is File {
  return typeof value === "object" && value !== null && typeof (value as File).arrayBuffer === "function" && typeof (value as File).name === "string";
}

/** A boolean option: absent keeps the default; `true`/`false` (also `1`/`0`, `on`/`off`) are read; anything else is refused. */
function flag(value: FormDataEntryValue | null, fallback: boolean): boolean | null {
  if (value === null) return fallback;
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v === "true" || v === "1" || v === "on") return true;
  if (v === "false" || v === "0" || v === "off") return false;
  return null;
}

/**
 * The body as bytes, read at most `limit` bytes: past the limit the stream is cancelled and null comes back. The declared length is not
 * trusted (a chunked body has none), so the bytes are counted as they arrive.
 */
async function readCapped(body: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readImportForm(request: Request): Promise<ParsedImportForm> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_FORM_BYTES) return refuse(413, "The files are larger than 10 MB in total");

  // Read under the cap before any form parsing: formData() would buffer the whole body first.
  const bytes = request.body ? await readCapped(request.body, MAX_FORM_BYTES) : new Uint8Array(new ArrayBuffer(0));
  if (bytes === null) return refuse(413, "The files are larger than 10 MB in total");

  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
  } catch {
    return refuse(400, "The upload could not be read. Choose the files again.");
  }

  const entries = form.getAll("files");
  if (entries.length === 0 || entries.some((entry) => !isUpload(entry))) {
    return refuse(400, "Choose an Excel workbook (.xlsx), or one or two CSV files");
  }
  const uploads = entries as File[];
  if (uploads.length > MAX_FILES) return refuse(400, "Upload at most two CSV files (attributes, and optionally entities)");
  if (uploads.reduce((sum, f) => sum + f.size, 0) > MAX_IMPORT_BYTES) return refuse(413, "The files are larger than 10 MB in total");

  const files: ImportFileInput[] = [];
  for (const upload of uploads) {
    files.push({ name: upload.name.slice(0, MAX_FILE_NAME) || "upload", data: new Uint8Array(await upload.arrayBuffer()) });
  }

  const libraryName = form.get("libraryName");
  const libraryId = form.get("libraryId");
  const createDomains = flag(form.get("createDomains"), true);
  const updateExisting = flag(form.get("updateExisting"), false);
  if (createDomains === null || updateExisting === null) return refuse(400, "The import options are not valid");
  const styleValue = form.get("fieldNameStyle") ?? DEFAULT_FIELD_NAME_STYLE;
  const fieldNameStyle = FIELD_NAME_STYLES.find((s) => s === styleValue);
  if (fieldNameStyle === undefined) return refuse(400, "The field name style is not valid");

  const mode = form.get("mode") ?? "preview";
  if (mode !== "preview" && mode !== "apply") return refuse(400, "The import mode is not valid");

  return {
    ok: true,
    request: {
      files,
      options: {
        libraryName: typeof libraryName === "string" && libraryName.trim() !== "" ? libraryName.trim() : DEFAULT_LIBRARY_NAME,
        libraryId: typeof libraryId === "string" && libraryId.trim() !== "" ? libraryId.trim() : null,
        createDomains,
        updateExisting,
        fieldNameStyle,
      },
      mode,
    },
  };
}
