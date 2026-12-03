/**
 * Which editor shows a text: CodeMirror (JSON / YAML, which `JsonEditor` supports, or a named file whose grammar it loads by the
 * name) or, for the formats it has no language for (TypeSpec; Protobuf and SQL DDL in the Schema Workbench), a textarea with a
 * coloured layer behind it.
 */

export type EditorKind =
  | { kind: "codemirror"; language: "json" | "yaml" }
  | { kind: "codemirror"; language: "text"; filename: string }
  | { kind: "overlay"; highlight: "sql" | "code" };

export function sameKind(a: EditorKind, b: EditorKind): boolean {
  if (a.kind === "overlay" || b.kind === "overlay") return a.kind === "overlay" && b.kind === "overlay" && a.highlight === b.highlight;
  if (a.language !== b.language) return false;
  return a.language !== "text" || a.filename === (b as typeof a).filename;
}

/**
 * The editor for a file, by its path: JSON (Avro `.avsc` too) and YAML get their own support, TypeSpec (no CodeMirror grammar) the
 * coloured layer, and every other file CodeMirror with the grammar its name picks (Java, Python, XML, TOML, Dockerfile...; plain
 * text when none fits). The text is never sniffed: a file's name says what it is.
 */
export function editorKindForPath(path: string): EditorKind {
  if (/\.(?:json|jsonc|avsc)$/i.test(path)) return { kind: "codemirror", language: "json" };
  if (/\.ya?ml$/i.test(path)) return { kind: "codemirror", language: "yaml" };
  if (/\.tsp$/i.test(path)) return { kind: "overlay", highlight: "code" };
  return { kind: "codemirror", language: "text", filename: path };
}

const SNIFF_CHARS = 2000;

/** First line of `text` that is not blank and not a `#` / `//` / `--` comment (YAML, Protobuf/TypeSpec and SQL comments). */
function firstCodeLine(head: string): string {
  for (const line of head.split("\n")) {
    const t = line.trim();
    if (t !== "" && !t.startsWith("#") && !t.startsWith("//") && !t.startsWith("--") && !t.startsWith("/*")) return t;
  }
  return "";
}

const CODE_START =
  /^(syntax\s*=|package\s|message\s|service\s|option\s|model\s|namespace\s|using\s|alias\s|union\s|interface\s|scalar\s|op\s|@\w+|import\s+["'])/;
const SQL_START = /^(create|alter|drop)\s/i;

/** The editor for `text`; `format` is the detected or chosen format when known (null while it is not, as when pasting). */
export function editorKindFor(format: string | null | undefined, text: string): EditorKind {
  if (format === "protobuf" || format === "typespec") return { kind: "overlay", highlight: "code" };
  if (format === "bigquery-ddl") return { kind: "overlay", highlight: "sql" };

  const head = text.slice(0, SNIFF_CHARS);
  const first = firstCodeLine(head);
  if (first === "" || first.startsWith("{") || first.startsWith("[")) return { kind: "codemirror", language: "json" };
  if (format === null || format === undefined) {
    if (CODE_START.test(first)) return { kind: "overlay", highlight: "code" };
    if (SQL_START.test(first)) return { kind: "overlay", highlight: "sql" };
  }
  return { kind: "codemirror", language: "yaml" };
}
