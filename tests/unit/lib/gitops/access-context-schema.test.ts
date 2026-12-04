import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const ROOT = resolve(__dirname, "../../../..");
const schema = JSON.parse(
  readFileSync(join(ROOT, ".github/actions/gitops-access-context/access-context.schema.json"), "utf8"),
);

// Minimal JSON Schema subset check: type, const, enum, required, properties, items, additionalProperties.
function check(s: any, v: any, path: string, errors: string[]) {
  const types: string[] = s.type ? [].concat(s.type) : [];
  const actual = v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;
  if (types.length && !types.includes(actual) && !(actual === "integer" && types.includes("number")))
    return void errors.push(`${path}: expected ${types.join("|")}, got ${actual}`);
  if ("const" in s && v !== s.const) errors.push(`${path}: expected ${s.const}`);
  if (s.enum && !s.enum.includes(v)) errors.push(`${path}: not in enum`);
  if (actual === "object") {
    for (const k of s.required ?? []) if (!(k in v)) errors.push(`${path}.${k}: missing`);
    for (const [k, sub] of Object.entries(s.properties ?? {})) if (k in v) check(sub, v[k], `${path}.${k}`, errors);
    if (s.additionalProperties === false)
      for (const k of Object.keys(v)) if (!(k in (s.properties ?? {}))) errors.push(`${path}.${k}: unexpected`);
  }
  if (actual === "array" && s.items) v.forEach((x: any, i: number) => check(s.items, x, `${path}[${i}]`, errors));
}
const validate = (v: unknown) => {
  const errors: string[] = [];
  check(schema, v, "$", errors);
  return errors;
};

const sample = {
  version: 1,
  repository: "acme/schemas",
  root: "schemas",
  pullRequest: { number: 1, baseSha: "a", headSha: "b", author: null },
  restricted: false,
  requiredRoles: [],
  products: [],
  people: [],
  commits: [],
  complete: false,
  warnings: [],
};

describe("access-context.schema.json", () => {
  it("accepts the shape", () => expect(validate(sample)).toEqual([]));
  it("rejects wrong version and missing keys", () => {
    expect(validate({ ...sample, version: 2 }).length).toBeGreaterThan(0);
    const { people, ...rest } = sample;
    expect(validate(rest)).toContain("$.people: missing");
  });
  it("validates real CLI output", () => {
    const dir = mkdtempSync(join(tmpdir(), "ctx-schema-"));
    const g = (...a: string[]) =>
      execFileSync("git", a, {
        cwd: dir,
        env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@a", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@a" },
      });
    g("init", "-q", "-b", "main");
    writeFileSync(join(dir, "f"), "1");
    g("add", "-A");
    g("commit", "-q", "-m", "m");
    g("checkout", "-q", "-b", "pr");
    execFileSync("mkdir", ["-p", join(dir, "schemas/t/d/p")]);
    writeFileSync(join(dir, "schemas/t/d/p/x.yaml"), "x");
    g("add", "-A");
    g("commit", "-q", "-m", "m2");
    const out = join(dir, "o.json");
    execFileSync(
      "npx",
      ["tsx", join(ROOT, "scripts/gitops-access-context.ts"), "--repo", dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out, "--pr-author", "me"],
      { cwd: ROOT },
    );
    const ctx = JSON.parse(readFileSync(out, "utf8"));
    expect(ctx.products).toHaveLength(1);
    expect(validate(ctx)).toEqual([]);
  });
});
