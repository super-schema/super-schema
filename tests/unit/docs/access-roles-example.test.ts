import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Extracts the Node example from docs/access-roles.md and runs it under plain node (ESM, .mjs).
const doc = readFileSync(join(__dirname, "../../../docs/access-roles.md"), "utf8");
const match = /```js access-check\n([\s\S]*?)\n```/.exec(doc);

const TOKEN = "secret-token-value";
let dir: string;
let server: Server;
let url: string;
let status = 200;
const calls: { login: string; roles: string[]; auth: string | undefined }[] = [];
const holds: Record<string, string[]> = { alice: ["roles/a", "roles/b"], bob: ["roles/a"] };

const base = {
  version: 1,
  repository: "acme/contracts",
  root: "schemas",
  pullRequest: { number: 1, baseSha: "b", headSha: "h", author: { login: "alice", id: 1, type: "User" } },
  products: [],
  commits: [],
  complete: true,
  warnings: [],
};
const person = (login: string | null) => ({ login, email: login ? `${login}@acme.com` : "x@acme.com", sources: ["pr-author"] });

// Async spawn: the stub server lives in this process, so the event loop must stay free.
function exec(file: string, apiUrl: string) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [join(dir, "check.mjs"), file], {
      env: { PATH: process.env.PATH ?? "", INTERNAL_API_URL: apiUrl, INTERNAL_API_TOKEN: TOKEN },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function run(context: unknown) {
  const file = join(dir, "ctx.json");
  writeFileSync(file, JSON.stringify(context));
  return exec(file, url);
}

beforeAll(async () => {
  expect(match, "docs/access-roles.md needs a ```js access-check block").not.toBeNull();
  dir = mkdtempSync(join(tmpdir(), "access-doc-"));
  writeFileSync(join(dir, "check.mjs"), match![1]);
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { login, roles } = JSON.parse(body) as { login: string; roles: string[] };
      calls.push({ login, roles, auth: req.headers.authorization });
      res.statusCode = status;
      if (status !== 200) return res.end("boom");
      const missing = roles.filter((r) => !(holds[login] ?? []).includes(r));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ allowed: missing.length === 0, missing }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("docs/access-roles.md Node example", () => {
  it("passes without calling the API when unrestricted", async () => {
    calls.length = 0;
    const r = await run({ ...base, restricted: false, requiredRoles: [], people: [person("alice")] });
    expect(r.status).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("passes when everyone holds every role, sending the token only as a header", async () => {
    calls.length = 0;
    const r = await run({ ...base, restricted: true, requiredRoles: ["roles/a"], people: [person("alice"), person("bob")] });
    expect(r.status).toBe(0);
    expect(calls.map((c) => c.login)).toEqual(["alice", "bob"]);
    expect(calls[0].auth).toBe(`Bearer ${TOKEN}`);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it("fails and names the person and the missing role", async () => {
    const r = await run({ ...base, restricted: true, requiredRoles: ["roles/a", "roles/b"], people: [person("alice"), person("bob")] });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("bob");
    expect(r.stdout).toContain("roles/b");
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it("fails when the API returns an error", async () => {
    status = 500;
    try {
      const r = await run({ ...base, restricted: true, requiredRoles: ["roles/a"], people: [person("alice")] });
      expect(r.status).toBe(1);
      expect(r.stdout + r.stderr).not.toContain(TOKEN);
    } finally {
      status = 200;
    }
  });

  it("fails when the context is incomplete", async () => {
    calls.length = 0;
    const r = await run({ ...base, restricted: true, requiredRoles: ["roles/a"], people: [person("alice")], complete: false, warnings: ["No github-token: commit logins and signatures unavailable"] });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("No github-token");
    expect(calls).toHaveLength(0);
  });

  it("fails for a person without a login", async () => {
    calls.length = 0;
    const r = await run({ ...base, restricted: true, requiredRoles: ["roles/a"], people: [person(null)] });
    expect(r.status).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("fails when the API is unreachable", async () => {
    const file = join(dir, "ctx.json");
    writeFileSync(file, JSON.stringify({ ...base, restricted: true, requiredRoles: ["roles/a"], people: [person("alice")] }));
    const r = await exec(file, "http://127.0.0.1:1");
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });
});
