import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
import { run } from "../../../scripts/gitops-access-context";
import { serializeProductAccess } from "@/lib/gitops/product-access";

const ROOT = resolve(__dirname, "../../..");
const BIN = process.env.ACCESS_CONTEXT_BIN;
const ACCESS = "schemas/acme/payments/cards/.config/access.yaml";
const CARD = "schemas/acme/payments/cards/card/card.yaml";

function makeRepo(baseAccess: string) {
  const dir = mkdtempSync(join(tmpdir(), "access-ctx-"));
  const git = (email: string, ...a: string[]) =>
    execFileSync("git", a, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: email.split("@")[0],
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: "Committer",
        GIT_COMMITTER_EMAIL: "committer@acme.com",
      },
    }).trim();
  const write = (p: string, c: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  };
  git("base@acme.com", "init", "-q", "-b", "main");
  write(ACCESS, baseAccess);
  write(CARD, "a: 1\n");
  git("base@acme.com", "add", "-A");
  git("base@acme.com", "commit", "-q", "-m", "base");
  git("base@acme.com", "checkout", "-q", "-b", "pr");
  write(CARD, "a: 2\n");
  git("one@acme.com", "commit", "-qam", "edit card");
  git("two@acme.com", "rm", "-q", ACCESS);
  git("two@acme.com", "commit", "-q", "-m", "drop access");
  const base = git("x@x", "rev-parse", "main");
  const head = git("x@x", "rev-parse", "pr");
  const shas = git("x@x", "log", "--format=%H", "main..pr").split("\n");
  const event = join(dir, "event.json");
  return { dir, base, head, shas, event };
}

function writeEvent(path: string, base: string, head: string, commits: number) {
  writeFileSync(
    path,
    JSON.stringify({
      pull_request: {
        number: 7,
        user: { login: "author", id: 5, type: "User" },
        base: { sha: base },
        head: { sha: head },
        commits,
      },
    }),
  );
}

function cli(args: string[], env: Record<string, string>) {
  const cmd = BIN ? ["node", BIN] : ["npx", "tsx", join(ROOT, "scripts/gitops-access-context.ts")];
  const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, GITHUB_REPOSITORY: "acme/schemas", ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("access context CLI", () => {
  let repo: ReturnType<typeof makeRepo>;
  beforeAll(() => {
    repo = makeRepo(serializeProductAccess(["roles/x", "roles/y"])!);
    dirs.push(repo.dir);
    writeEvent(repo.event, repo.base, repo.head, 2);
  });

  it("writes context for a restricted product", () => {
    const out = join(repo.dir, "ctx.json");
    const ghOut = join(repo.dir, "gh-output");
    writeFileSync(ghOut, "");
    const r = cli(
      ["--repo", repo.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out],
      { GITHUB_EVENT_PATH: repo.event, GITHUB_OUTPUT: ghOut },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(`Access context: 1 product(s), restricted=true, complete=false → ${out}`);
    const ctx = JSON.parse(readFileSync(out, "utf8"));
    expect(ctx.restricted).toBe(true);
    expect(ctx.repository).toBe("acme/schemas");
    expect(ctx.pullRequest).toEqual({
      number: 7,
      baseSha: repo.base,
      headSha: repo.head,
      author: { login: "author", id: 5, type: "User" },
    });
    expect(ctx.products[0].rolesFrom).toBe("base");
    expect(ctx.products[0].requiredRoles).toEqual(["roles/x", "roles/y"]);
    expect(ctx.commits).toHaveLength(2);
    expect(ctx.commits.map((c: any) => c.author.login)).toEqual([null, null]);
    expect(ctx.commits.map((c: any) => c.author.email).sort()).toEqual(["one@acme.com", "two@acme.com"]);
    expect(ctx.commits.every((c: any) => c.verified === null)).toBe(true);
    expect(ctx.complete).toBe(false);
    expect(ctx.warnings).toContain("No github-token: commit logins and signatures unavailable");
    expect(readFileSync(out, "utf8").endsWith("}\n")).toBe(true);
    const gh = readFileSync(ghOut, "utf8");
    expect(gh).toContain("restricted=true");
    expect(gh).toContain("complete=false");
    expect(gh).toContain(`context-path=${out}`);
  });

  it("runs without an event using --pr-author / --pr-number", () => {
    const out = join(repo.dir, "noevent.json");
    const r = cli(
      ["--repo", repo.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out, "--pr-author", "me", "--pr-number", "9"],
      {},
    );
    expect(r.status).toBe(0);
    const ctx = JSON.parse(readFileSync(out, "utf8"));
    expect(ctx.pullRequest.author).toEqual({ login: "me", id: 0, type: "User" });
    expect(ctx.pullRequest.number).toBe(9);
    const out2 = join(repo.dir, "noauthor.json");
    cli(["--repo", repo.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out2], {});
    const c2 = JSON.parse(readFileSync(out2, "utf8"));
    expect(c2.pullRequest).toMatchObject({ number: 0, author: null });
    expect(c2.warnings).toContain("No pull request event: PR author unknown");
    expect(c2.complete).toBe(false);
  });

  it("requires refs without an event", () => {
    const out = join(repo.dir, "norefs.json");
    const r = cli(["--repo", repo.dir, "--root", "schemas", "--output", out], {});
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("base-ref and head-ref are required (no pull request event)");
    expect(existsSync(out)).toBe(false);
  });

  it("malformed base fails closed", () => {
    const bad = makeRepo("apiVersion: superschema.io/v1\nkind: Nope\nrequiredRoles: [a]\n");
    dirs.push(bad.dir);
    writeEvent(bad.event, bad.base, bad.head, 2);
    const out = join(bad.dir, "ctx.json");
    const r = cli(["--repo", bad.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out], {
      GITHUB_EVENT_PATH: bad.event,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      "schemas/acme/payments/cards/.config/access.yaml: access.yaml must have kind ProductAccess",
    );
    expect(existsSync(out)).toBe(false);
  });
});

describe("fail-closed inputs", () => {
  it("token without PR number and event fails before any request", () => {
    const repo = makeRepo(serializeProductAccess(["roles/x"])!);
    dirs.push(repo.dir);
    const out = join(repo.dir, "o.json");
    const r = cli(["--repo", repo.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out, "--github-token", "t"], {});
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--pr-number is required with github-token when there is no pull request event");
    expect(existsSync(out)).toBe(false);
  });

  it("non-absent git failure reading the base access file exits 1", () => {
    const repo = makeRepo(serializeProductAccess(["roles/x"])!);
    dirs.push(repo.dir);
    const blob = execFileSync("git", ["rev-parse", `main:${ACCESS}`], { cwd: repo.dir, encoding: "utf8" }).trim();
    rmSync(join(repo.dir, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    const out = join(repo.dir, "o.json");
    const r = cli(["--repo", repo.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out, "--pr-author", "me"], {});
    expect(r.status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it("commit message containing 0x1e is parsed correctly", () => {
    const repo = makeRepo(serializeProductAccess(["roles/x"])!);
    dirs.push(repo.dir);
    writeFileSync(join(repo.dir, "extra.txt"), "x");
    const env = { ...process.env, GIT_AUTHOR_NAME: "evil", GIT_AUTHOR_EMAIL: "evil@acme.com", GIT_COMMITTER_NAME: "c", GIT_COMMITTER_EMAIL: "c@acme.com" };
    execFileSync("git", ["add", "-A"], { cwd: repo.dir, env });
    execFileSync("git", ["commit", "-q", "-m", `hi\x1e${"a".repeat(40)}b\x1efake`], { cwd: repo.dir, env }).toString();
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo.dir, encoding: "utf8" }).trim();
    const out = join(repo.dir, "o.json");
    const r = cli(["--repo", repo.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas", "--output", out, "--pr-author", "me"], {});
    expect(r.status).toBe(0);
    const ctx = JSON.parse(readFileSync(out, "utf8"));
    expect(ctx.commits).toHaveLength(3);
    const c = ctx.commits.find((x: any) => x.sha === head);
    expect(c.author).toEqual({ name: "evil", email: "evil@acme.com", login: null });
  });
});

describe("access context GitHub listing", () => {
  const setup = (total: number) => {
    const repo = makeRepo(serializeProductAccess(["roles/x"])!);
    dirs.push(repo.dir);
    writeEvent(repo.event, repo.base, repo.head, total);
    return repo;
  };
  const argv = (repo: ReturnType<typeof makeRepo>, out: string) => [
    "--repo", repo.dir, "--base-ref", "main", "--head-ref", "pr", "--root", "schemas",
    "--output", out, "--github-token", "tok", "--app-bot-login", "bot[bot]",
  ];
  const withEvent = async <T,>(path: string, fn: () => Promise<T>) => {
    const prev = process.env.GITHUB_EVENT_PATH;
    const prevRepo = process.env.GITHUB_REPOSITORY;
    process.env.GITHUB_EVENT_PATH = path;
    process.env.GITHUB_REPOSITORY = "acme/schemas";
    try {
      return await fn();
    } finally {
      if (prev === undefined) delete process.env.GITHUB_EVENT_PATH;
      else process.env.GITHUB_EVENT_PATH = prev;
      if (prevRepo === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = prevRepo;
    }
  };

  it("pagination and truncation", async () => {
    const repo = setup(300);
    const all = [
      ...repo.shas.map((sha, i) => ({
        sha,
        author: { login: `login${i}` },
        committer: { login: "web-flow" },
        commit: { verification: { verified: i === 0 } },
      })),
      ...Array.from({ length: 248 }, (_, i) => ({
        sha: `f${i.toString().padStart(39, "0")}`,
        author: { login: "other" },
        committer: { login: "web-flow" },
        commit: { verification: { verified: true } },
      })),
    ];
    expect(all).toHaveLength(250);
    const urls: string[] = [];
    const fakeFetch = (async (url: string, init: any) => {
      urls.push(url);
      expect(init.headers.Authorization).toBe("Bearer tok");
      const page = Number(new URL(url).searchParams.get("page"));
      return new Response(JSON.stringify(all.slice((page - 1) * 100, page * 100)), { status: 200 });
    }) as unknown as typeof fetch;
    const out = join(repo.dir, "ctx.json");
    const code = await withEvent(repo.event, () => run(argv(repo, out), { fetch: fakeFetch }));
    expect(code).toBe(0);
    expect(urls[0]).toContain("/repos/acme/schemas/pulls/7/commits?per_page=100&page=1");
    const ctx = JSON.parse(readFileSync(out, "utf8"));
    expect(ctx.complete).toBe(false);
    expect(ctx.warnings).toEqual(["GitHub listed 250 of 300 commits"]);
    expect(ctx.commits).toHaveLength(2);
    const byLogin = Object.fromEntries(ctx.commits.map((c: any) => [c.author.login, c]));
    const first = repo.shas.map((s) => ctx.commits.find((c: any) => c.sha === s));
    expect(first.map((c: any) => c.author.login)).toEqual(["login0", "login1"]);
    expect(first.map((c: any) => c.committer.login)).toEqual(["web-flow", "web-flow"]);
    expect(first.map((c: any) => c.verified)).toEqual([true, false]);
    expect(byLogin.login0.committer.email).toBe("committer@acme.com");
  });

  it("complete when fully listed", async () => {
    const repo = setup(2);
    const list = repo.shas.map((sha) => ({
      sha,
      author: { login: "a" },
      committer: null,
      commit: { verification: { verified: false } },
    }));
    const fakeFetch = (async (url: string) =>
      new Response(JSON.stringify(new URL(url).searchParams.get("page") === "1" ? list : []), {
        status: 200,
      })) as unknown as typeof fetch;
    const out = join(repo.dir, "ctx.json");
    expect(await withEvent(repo.event, () => run(argv(repo, out), { fetch: fakeFetch }))).toBe(0);
    const ctx = JSON.parse(readFileSync(out, "utf8"));
    expect(ctx.complete).toBe(true);
    expect(ctx.warnings).toEqual([]);
    expect(ctx.commits[0].committer.login).toBeNull();
  });

  it("unlisted commit makes the context incomplete without an event count", async () => {
    const repo = setup(2);
    writeFileSync(repo.event, JSON.stringify({ pull_request: { number: 7, user: { login: "a", id: 1, type: "User" }, base: { sha: repo.base }, head: { sha: repo.head } } }));
    const list = [{ sha: repo.shas[0], author: { login: "a" }, committer: null, commit: { verification: { verified: true } } }];
    const fakeFetch = (async (url: string) =>
      new Response(JSON.stringify(new URL(url).searchParams.get("page") === "1" ? list : []), { status: 200 })) as unknown as typeof fetch;
    const out = join(repo.dir, "ctx.json");
    expect(await withEvent(repo.event, () => run(argv(repo, out), { fetch: fakeFetch }))).toBe(0);
    const ctx = JSON.parse(readFileSync(out, "utf8"));
    expect(ctx.complete).toBe(false);
    expect(ctx.warnings).toEqual(["GitHub did not list 1 commit(s) in the pull request"]);
  });

  it("fails closed on GitHub API errors", async () => {
    const repo = setup(2);
    const fakeFetch = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    const out = join(repo.dir, "ctx.json");
    expect(await withEvent(repo.event, () => run(argv(repo, out), { fetch: fakeFetch }))).toBe(1);
    expect(existsSync(out)).toBe(false);
  });
});
