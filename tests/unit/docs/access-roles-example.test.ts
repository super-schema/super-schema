import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Extracts the Node and Bash examples from docs/access-roles.md and runs it under plain node (ESM, .mjs).
const doc = readFileSync(join(__dirname, "../../../docs/access-roles.md"), "utf8");
const match = /```js access-check\n([\s\S]*?)\n```/.exec(doc);
const bashMatch = /```bash access-check\n([\s\S]*?)\n```/.exec(doc);
const haveTools = ["jq", "curl", "bash"].every((c) => spawnSync("which", [c]).status === 0);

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

type Result = { status: number | null; stdout: string; stderr: string };
type Runner = { name: string; file: string; command: () => string; args: (file: string) => string[]; skip: boolean };

// Async exec: the stub server lives in this process, so the event loop must stay free.
function exec(r: Runner, ctxFile: string, apiUrl: string) {
  return new Promise<Result>((resolve) => {
    execFile(
      r.command(),
      r.args(ctxFile),
      { env: { PATH: process.env.PATH ?? "", INTERNAL_API_URL: apiUrl, INTERNAL_API_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ status: code, stdout, stderr });
      },
    );
  });
}

const runners: Runner[] = [
  {
    name: "Node",
    file: "check.mjs",
    command: () => process.execPath,
    args: (f) => [join(dir, "check.mjs"), f],
    skip: false,
  },
  { name: "Bash", file: "check.sh", command: () => "bash", args: (f) => [join(dir, "check.sh"), f], skip: !haveTools },
];

beforeAll(async () => {
  expect(match, "docs/access-roles.md needs a ```js access-check block").not.toBeNull();
  expect(bashMatch, "docs/access-roles.md needs a ```bash access-check block").not.toBeNull();
  dir = mkdtempSync(join(tmpdir(), "access-doc-"));
  writeFileSync(join(dir, "check.mjs"), match![1]);
  writeFileSync(join(dir, "check.sh"), bashMatch![1]);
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

for (const r of runners) {
  describe.skipIf(r.skip)(`docs/access-roles.md ${r.name} example`, () => {
    const runRaw = (text: string, apiUrl = url) => {
      const file = join(dir, "ctx.json");
      writeFileSync(file, text);
      return exec(r, file, apiUrl);
    };
    const run = (context: unknown) => runRaw(JSON.stringify(context));
    const restricted = (people: unknown[], extra: object = {}) => ({
      ...base,
      restricted: true,
      requiredRoles: ["roles/a"],
      people,
      ...extra,
    });
    const clean = (res: Result) => expect(res.stdout + res.stderr).not.toContain(TOKEN);

    it("passes without calling the API when unrestricted", async () => {
      calls.length = 0;
      const res = await run({ ...base, restricted: false, requiredRoles: [], people: [person("alice")] });
      expect(res.status).toBe(0);
      expect(calls).toHaveLength(0);
    });

    it("passes when everyone holds every role, sending the token only as a header", async () => {
      calls.length = 0;
      const res = await run(restricted([person("alice"), person("bob")]));
      expect(res.status).toBe(0);
      expect(calls.map((c) => c.login)).toEqual(["alice", "bob"]);
      expect(calls[0].auth).toBe(`Bearer ${TOKEN}`);
      clean(res);
    });

    it("fails and names the person and the missing role", async () => {
      const res = await run(restricted([person("alice"), person("bob")], { requiredRoles: ["roles/a", "roles/b"] }));
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("bob");
      expect(res.stdout).toContain("roles/b");
      clean(res);
    });

    it("fails when the API returns an error", async () => {
      status = 500;
      try {
        const res = await run(restricted([person("alice")]));
        expect(res.status).toBe(1);
        clean(res);
      } finally {
        status = 200;
      }
    });

    it("fails when the context is incomplete", async () => {
      calls.length = 0;
      const res = await run(
        restricted([person("alice")], { complete: false, warnings: ["No github-token: commit logins and signatures unavailable"] }),
      );
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("No github-token");
      expect(calls).toHaveLength(0);
    });

    it("fails for a person without a login", async () => {
      calls.length = 0;
      const res = await run(restricted([person(null)]));
      expect(res.status).toBe(1);
      expect(calls).toHaveLength(0);
    });

    it("fails when restricted and there is nobody to verify", async () => {
      calls.length = 0;
      const res = await run(restricted([]));
      expect(res.status).toBe(1);
      expect(calls).toHaveLength(0);
    });

    it("fails closed on a malformed, missing or incomplete-shaped context", async () => {
      calls.length = 0;
      expect((await runRaw("{bad")).status).toBe(1);
      expect((await exec(r, join(dir, "does-not-exist.json"), url)).status).toBe(1);
      expect((await run({ version: 1 })).status).toBe(1);
      expect((await run({ ...base, requiredRoles: [], people: [] })).status).toBe(1);
      expect((await run({ ...base, restricted: "false", requiredRoles: [], people: [] })).status).toBe(1);
      expect(calls).toHaveLength(0);
    });

    it("fails when the API is unreachable", async () => {
      const res = await runRaw(JSON.stringify(restricted([person("alice")])), "http://127.0.0.1:1");
      expect(res.status).toBe(1);
      clean(res);
    });
  });
}
