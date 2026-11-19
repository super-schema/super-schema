/**
 * JSON Schema compatibility: where can data valid under the WRITER schema be rejected by the READER schema? Follows the rules of
 * Confluent's JSON Schema checker, including its content-model rules: a property added to an OPEN content model (no
 * `additionalProperties: false`) is incompatible for a reader, because data written earlier may already carry that property with
 * any value; a property removed from a CLOSED content model is incompatible for the same reason in the other direction.
 *
 * Covered: boolean schemas, `type` (integer ⊂ number), `enum`/`const`, string/number/array/object bounds, `pattern`, `format`,
 * `properties`, `required`, `additionalProperties`, `items`, `$ref` (local and across bundle files), `oneOf`/`anyOf` branch matching.
 * `allOf`/`not`/`if` that cannot be proven compatible are reported as warnings.
 */
import path from "node:path";
import type { CompatibilityDirection, RuleFinding, SchemaBundle } from "./types";

type Json = unknown;
type Obj = Record<string, unknown>;
interface Loc { schema: Json; file: string }
interface Ctx {
  files: Map<string, Json>;
  readerName: string;
  writerName: string;
  findings: RuleFinding[];
  seen: Set<string>;
  ids: WeakMap<object, number>;
  /** Shared with trial sub-contexts, so ids stay unique. */
  counter: { next: number };
}

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isAny = (s: Json) => s === true || (isObj(s) && Object.keys(s).filter((k) => !ANNOTATIONS.has(k)).length === 0);
const ANNOTATIONS = new Set(["title", "description", "$comment", "examples", "default", "deprecated", "readOnly", "writeOnly", "$id", "$schema", "$anchor", "$defs", "definitions"]);
const COMBINATORS = ["oneOf", "anyOf"] as const;
const show = (v: unknown) => JSON.stringify(v);

function parseFiles(bundle: SchemaBundle): Map<string, Json> {
  const files = new Map<string, Json>();
  for (const file of bundle.files) {
    try {
      files.set(file.path, JSON.parse(file.content));
    } catch {
      throw new Error(`${file.path} is not valid JSON Schema`);
    }
  }
  return files;
}

function pointer(doc: Json, fragment: string): Json {
  if (!fragment || fragment === "/") return doc;
  let cur: Json = doc;
  for (const raw of fragment.replace(/^\//, "").split("/")) {
    const key = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObj(cur) && !Array.isArray(cur)) return undefined;
    cur = (cur as Obj)[key];
  }
  return cur;
}

/** Follows `$ref`s (up to a bound): local pointers, bundle files by relative path or `$id`. Siblings of `$ref` are kept. */
function deref(loc: Loc, files: Map<string, Json>): Loc {
  let cur = loc;
  for (let i = 0; i < 64 && isObj(cur.schema) && typeof cur.schema.$ref === "string"; i++) {
    const ref = cur.schema.$ref as string;
    const [target, fragment = ""] = ref.split("#");
    let file = cur.file;
    if (target) {
      const relative = path.posix.normalize(path.posix.join(path.posix.dirname(cur.file), target));
      // Paths carry the bundle's prefix (`r/`, `w/`): an `$id` resolves inside the same bundle only.
      const prefix = cur.file.slice(0, cur.file.indexOf("/") + 1);
      const byId = [...files].find(([key, doc]) => key.startsWith(prefix) && isObj(doc) && doc.$id === target)?.[0];
      file = files.has(relative) ? relative : byId ?? "";
      if (!file) throw new Error(`Referenced schema ${target} is missing from the bundle`);
    }
    const resolved = pointer(files.get(file), fragment);
    if (resolved === undefined) throw new Error(`Reference ${ref} does not resolve`);
    const siblings: Obj = { ...cur.schema };
    delete siblings.$ref;
    const meaningful = Object.keys(siblings).some((k) => !ANNOTATIONS.has(k));
    cur = { schema: meaningful && isObj(resolved) ? { ...resolved, ...siblings } : resolved, file };
  }
  return cur;
}

function typesOf(s: Obj): Set<string> | undefined {
  if (typeof s.type === "string") return new Set([s.type]);
  if (Array.isArray(s.type)) return new Set(s.type.filter((t): t is string => typeof t === "string"));
  if (isObj(s.properties) || s.required !== undefined || s.additionalProperties !== undefined) return new Set(["object"]);
  if (s.items !== undefined) return new Set(["array"]);
  return undefined;
}

function id(ctx: Ctx, value: Json): string {
  if (!isObj(value)) return String(value);
  let n = ctx.ids.get(value);
  if (n === undefined) { n = ++ctx.counter.next; ctx.ids.set(value, n); }
  return `#${n}`;
}

function breaking(ctx: Ctx, at: string, message: string) { ctx.findings.push({ path: at, severity: "breaking", message }); }
function warning(ctx: Ctx, at: string, message: string) { ctx.findings.push({ path: at, severity: "warning", message }); }

/** Findings of `reader` against `writer`, without recording them: used to pick a matching `oneOf`/`anyOf` branch. */
function trial(ctx: Ctx, reader: Loc, writer: Loc, at: string): RuleFinding[] {
  const sub: Ctx = { ...ctx, findings: [], seen: new Set(ctx.seen) };
  compare(sub, reader, writer, at);
  return sub.findings.filter((f) => f.severity === "breaking");
}

function branches(s: Json): Json[] | undefined {
  if (!isObj(s)) return undefined;
  for (const key of COMBINATORS) if (Array.isArray(s[key])) return s[key] as Json[];
  return undefined;
}

function withoutCombinator(s: Obj): Obj {
  const rest: Obj = { ...s };
  delete rest.oneOf;
  delete rest.anyOf;
  return rest;
}

function compare(ctx: Ctx, readerLoc: Loc, writerLoc: Loc, at: string): void {
  const reader = deref(readerLoc, ctx.files);
  const writer = deref(writerLoc, ctx.files);
  const r = reader.schema;
  const w = writer.schema;
  const key = `${id(ctx, r)}|${id(ctx, w)}`;
  if (ctx.seen.has(key)) return;
  ctx.seen.add(key);

  if (isAny(r)) return;
  if (r === false) { if (w !== false) breaking(ctx, at, `${ctx.readerName} rejects every value here.`); return; }
  if (w === false) return;
  if (!isObj(r)) return;
  if (isAny(w)) { breaking(ctx, at, `${ctx.writerName} accepted any value here; ${ctx.readerName} constrains it.`); return; }
  if (!isObj(w)) return;

  // Unions: every writer branch must be readable; with a reader union, by at least one reader branch.
  const wb = branches(w);
  if (wb) {
    const rest = withoutCombinator(w);
    wb.forEach((branch, i) => compare(ctx, reader, { schema: isObj(branch) && Object.keys(rest).length ? { ...rest, ...branch } : branch, file: writer.file }, `${at}<branch ${i + 1}>`));
    return;
  }
  const rb = branches(r);
  if (rb) {
    const rest = withoutCombinator(r);
    const tries = rb.map((branch, i) => trial(ctx, { schema: isObj(branch) && Object.keys(rest).length ? { ...rest, ...branch } : branch, file: reader.file }, writer, `${at}<branch ${i + 1}>`));
    if (!tries.some((t) => t.length === 0)) {
      const best = tries.reduce((a, b) => (b.length < a.length ? b : a));
      breaking(ctx, at, `No branch of ${ctx.readerName}'s ${Array.isArray(r.oneOf) ? "oneOf" : "anyOf"} accepts what ${ctx.writerName} wrote here (${best[0]?.message ?? "no branch matches"}).`);
    }
    return;
  }
  for (const k of ["allOf", "not", "if"] as const) {
    if ((r[k] !== undefined || w[k] !== undefined) && show(r[k]) !== show(w[k])) {
      warning(ctx, at, `${k} changed; its compatibility cannot be verified automatically. Review this change.`);
    }
  }

  // type
  const rt = typesOf(r);
  const wt = typesOf(w);
  if (rt) {
    if (!wt) breaking(ctx, at, `${ctx.readerName} requires type ${[...rt].join(" | ")}; ${ctx.writerName} allowed any type.`);
    else for (const t of wt) if (!rt.has(t) && !(t === "integer" && rt.has("number"))) breaking(ctx, at, `Type ${t} is no longer accepted (${ctx.readerName} accepts ${[...rt].join(" | ")}).`);
  }

  // enum / const
  if (Array.isArray(r.enum)) {
    const values = Array.isArray(w.enum) ? w.enum : w.const !== undefined ? [w.const] : undefined;
    if (!values) breaking(ctx, at, `${ctx.readerName} restricts values to an enum; ${ctx.writerName} did not.`);
    else {
      const allowed = new Set(r.enum.map(show));
      const missing = values.filter((v) => !allowed.has(show(v)));
      if (missing.length) breaking(ctx, at, `Enum values ${missing.map(show).join(", ")} are no longer accepted.`);
    }
  }
  if (r.const !== undefined && show(r.const) !== show(w.const)) breaking(ctx, at, `${ctx.readerName} requires the constant ${show(r.const)}.`);

  // bounds
  const lower = (k: string) => { if (typeof r[k] === "number" && !(typeof w[k] === "number" && (w[k] as number) >= (r[k] as number))) breaking(ctx, at, `${k} tightened to ${r[k]}.`); };
  const upper = (k: string) => { if (typeof r[k] === "number" && !(typeof w[k] === "number" && (w[k] as number) <= (r[k] as number))) breaking(ctx, at, `${k} tightened to ${r[k]}.`); };
  ["minLength", "minimum", "exclusiveMinimum", "minItems", "minProperties"].forEach(lower);
  ["maxLength", "maximum", "exclusiveMaximum", "maxItems", "maxProperties"].forEach(upper);
  if (typeof r.multipleOf === "number" && !(typeof w.multipleOf === "number" && Number.isInteger(w.multipleOf / r.multipleOf))) breaking(ctx, at, `multipleOf ${r.multipleOf} added or changed.`);
  if (typeof r.pattern === "string" && r.pattern !== w.pattern) breaking(ctx, at, `pattern ${show(r.pattern)} added or changed.`);
  if (typeof r.format === "string" && r.format !== w.format) breaking(ctx, at, `format ${show(r.format)} added or changed.`);
  if (r.uniqueItems === true && w.uniqueItems !== true) breaking(ctx, at, "uniqueItems added.");

  // arrays
  if (r.items !== undefined && !Array.isArray(r.items)) {
    compare(ctx, { schema: r.items, file: reader.file }, { schema: w.items === undefined || Array.isArray(w.items) ? true : w.items, file: writer.file }, `${at}[]`);
  }

  // objects
  const rProps = isObj(r.properties) ? r.properties : {};
  const wProps = isObj(w.properties) ? w.properties : {};
  const rAdd = r.additionalProperties ?? true;
  const wAdd = w.additionalProperties ?? true;
  const wReq = new Set(Array.isArray(w.required) ? w.required : []);
  for (const p of Array.isArray(r.required) ? r.required : []) {
    if (!wReq.has(p)) breaking(ctx, `${at}.${p}`, `Property ${p} is now required; ${ctx.writerName} did not require it.`);
  }
  for (const [p, rs] of Object.entries(rProps)) {
    const where = `${at}.${p}`;
    if (p in wProps) compare(ctx, { schema: rs, file: reader.file }, { schema: wProps[p], file: writer.file }, where);
    else if (wAdd === false) continue;
    else if (isObj(wAdd)) compare(ctx, { schema: rs, file: reader.file }, { schema: wAdd, file: writer.file }, where);
    else if (!isAny(rs) && !isObj(w.patternProperties)) {
      breaking(ctx, where, `Property ${p} is declared by ${ctx.readerName} but not by ${ctx.writerName}, whose content model is open: data written with it may carry ${p} with any value. Close the content model (additionalProperties: false) to add properties compatibly.`);
    }
  }
  for (const [p, ws] of Object.entries(wProps)) {
    if (p in rProps) continue;
    const where = `${at}.${p}`;
    if (rAdd === false) breaking(ctx, where, `Property ${p} is not declared by ${ctx.readerName}, whose content model is closed: data written with ${ctx.writerName} that carries ${p} is rejected.`);
    else if (isObj(rAdd)) compare(ctx, { schema: rAdd, file: reader.file }, { schema: ws, file: writer.file }, where);
  }
  if (rAdd === false && wAdd !== false && !(isObj(r.patternProperties))) {
    breaking(ctx, at, `${ctx.readerName} closes the content model (additionalProperties: false); ${ctx.writerName} allowed extra properties.`);
  } else if (isObj(rAdd)) {
    compare(ctx, { schema: rAdd, file: reader.file }, { schema: wAdd === false ? false : wAdd, file: writer.file }, `${at}.*`);
  }
}

/** Findings for one direction: `backward` reads previous data with the candidate, `forward` reads candidate data with the previous. */
export function compareJsonSchema(candidate: SchemaBundle, previous: SchemaBundle, direction: CompatibilityDirection): RuleFinding[] {
  const next = { files: parseFiles(candidate), root: candidate.primaryFile };
  const prior = { files: parseFiles(previous), root: previous.primaryFile };
  if (!next.files.has(next.root) || !prior.files.has(prior.root)) throw new Error("The root schema file is missing from the bundle");
  const [reader, writer, readerName, writerName] =
    direction === "backward" ? [next, prior, "the new schema", "the previous version"] : [prior, next, "the previous version", "the new schema"];
  const files = new Map<string, Json>();
  const ctx: Ctx = { files, readerName, writerName, findings: [], seen: new Set(), ids: new WeakMap(), counter: { next: 0 } };
  // Reader and writer resolve `$ref`s in their own bundles: prefix the paths so the two never mix.
  for (const [p, doc] of reader.files) files.set(`r/${p}`, doc);
  for (const [p, doc] of writer.files) files.set(`w/${p}`, doc);
  compare(ctx, { schema: reader.files.get(reader.root), file: `r/${reader.root}` }, { schema: writer.files.get(writer.root), file: `w/${writer.root}` }, "$");
  return ctx.findings.map((f) => ({ ...f, message: f.message[0].toUpperCase() + f.message.slice(1) }));
}
