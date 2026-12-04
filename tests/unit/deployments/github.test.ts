import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, verify } from "node:crypto";
const h = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/lib/deployments/http", () => ({ externalJson: h.call }));
import { actorTrailers } from "@/lib/gitops/actor-trailers";
import { appJwt, GitHubClient, parseRepository, pullRequestState } from "@/lib/deployments/github";

beforeEach(() => { h.call.mockReset(); });
describe("real GitHub API protocol", () => {
  function remote() {
    let base = "base", branch: string | undefined, commitMessage = "", pr: { number: number; html_url: string; state: string } | undefined;
    let files = new Map<string, string>();
    const calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = [];
    h.call.mockImplementation(async (url: string, method: string, _headers: unknown, body?: Record<string, unknown>) => {
      const u = new URL(url), p = decodeURIComponent(u.pathname.replace("/repos/acme/contracts", ""));
      calls.push({ method, path: p + u.search, body });
      if (p === "" && method === "GET") return { permissions: { push: true } };
      if (p === "/git/ref/heads/main") return { object: { sha: base } };
      if (p.startsWith("/git/ref/heads/")) return branch ? { object: { sha: branch } } : null;
      if (p === "/git/commits/base") return { tree: { sha: "base-tree" } };
      if (p === "/git/trees" && method === "POST") { files = new Map((body!.tree as { path: string; content: string }[]).map((f) => [f.path, f.content])); return { sha: "new-tree" }; }
      if (p === "/git/commits" && method === "POST") { commitMessage = String(body!.message); return { sha: "new-commit" }; }
      if (p === "/git/refs" && method === "POST") { branch = String(body!.sha); return {}; }
      if (p === "/git/commits/new-commit") return { message: commitMessage, tree: { sha: "new-tree" }, parents: [{ sha: "base" }] };
      if (p === "/git/trees/base") return { tree: [], truncated: false };
      if (p === "/git/trees/new-commit") return { tree: [...files].map(([path]) => ({ path, sha: path, type: "blob", mode: "100644" })), truncated: false };
      if (p.startsWith("/git/blobs/")) return { content: Buffer.from(files.get(p.slice(11)) ?? "").toString("base64"), encoding: "base64", size: 1 };
      if (p === "/pulls" && method === "GET") return pr ? [pr] : [];
      if (p === "/pulls" && method === "POST") { pr = { number: 17, html_url: "https://github.com/acme/contracts/pull/17", state: "open" }; return pr; }
      throw new Error(`Unexpected API request ${method} ${p}`);
    });
    return { calls, moveBase: () => { base = "changed"; }, editBranch: () => { files.set("schemas/acme/account.json", "someone else's changes"); }, addUnrelated: () => { files.set("unreviewed.txt", "extra"); } };
  }
  const input = () => ({ baseBranch: "main", baseSha: "base", branch: "superschema/account-123", files: [{ path: "schemas/acme/account.json", content: '{"title":"Account"}' }], title: "Publish Account", body: "Validated files", marker: "SuperSchema-Delivery: run-1 hash" });
  it("writes a tree based on the pinned base, commits it, creates a feature branch, then opens a PR", async () => {
    const state = remote();
    const receipt = await new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" }).deliver(input());
    expect(receipt).toMatchObject({ outcome: "pr-opened", commitSha: "new-commit", prNumber: 17 });
    const writes = state.calls.filter((c) => c.method === "POST");
    expect(writes.map((c) => c.path)).toEqual(["/git/trees", "/git/commits", "/git/refs", "/pulls"]);
    expect(writes[0].body).toMatchObject({ base_tree: "base-tree", tree: [{ path: "schemas/acme/account.json", content: '{"title":"Account"}' }] });
    expect(writes[1].body?.parents).toEqual(["base"]);
    expect(writes[2].body?.ref).toBe("refs/heads/superschema/account-123");
  });
  it("ends the commit message with the actor trailers, after the marker", async () => {
    const state = remote();
    const trailers = actorTrailers({ login: "jdoe", email: "jdoe@acme.com" });
    await new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" }).deliver({ ...input(), trailers });
    const commit = state.calls.find((c) => c.method === "POST" && c.path === "/git/commits");
    expect(commit?.body?.message).toBe(`Publish Account\n\nSuperSchema-Delivery: run-1 hash${trailers}`);
    expect(String(commit?.body?.message).endsWith(trailers)).toBe(true);
  });
  it("writes a multi-line title as a single-line subject", async () => {
    const state = remote();
    await new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" }).deliver({ ...input(), title: "Publish\nSuperSchema-Actor: evil\n\nmore" });
    const commit = state.calls.find((c) => c.method === "POST" && c.path === "/git/commits");
    expect(commit?.body?.message).toBe("Publish SuperSchema-Actor: evil more\n\nSuperSchema-Delivery: run-1 hash");
  });
  it("recognizes a PR head by marker when the retrying actor differs", async () => {
    const marker = "SuperSchema-Delivery: run-1 hash";
    const calls: { method: string; path: string }[] = [];
    h.call.mockImplementation(async (url: string, method: string) => {
      const p = decodeURIComponent(new URL(url).pathname.replace("/repos/acme/contracts", ""));
      calls.push({ method, path: p });
      if (p === "" && method === "GET") return { permissions: { push: true } };
      if (p.startsWith("/git/ref/heads/")) return { object: { sha: "head" } };
      if (p === "/git/commits/head") return { message: `Publish\n\n${marker}${actorTrailers({ login: "alice" })}`, tree: { sha: "t" } };
      if (p === "/pulls/5" && method === "PATCH") return { number: 5, html_url: "https://github.com/acme/contracts/pull/5", state: "open" };
      throw new Error(`Unexpected API request ${method} ${p}`);
    });
    const receipt = await new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" }).appendToPullRequest({
      prNumber: 5, branch: "b", baseBranch: "main", mergeBase: "mb", expectedHead: "other", files: [{ path: "a.json", content: "{}" }], title: "Publish", body: "x", marker, trailers: actorTrailers({ login: "bob" }),
    });
    expect(receipt).toMatchObject({ outcome: "pr-updated", commitSha: "head", prNumber: 5 });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
  it("deletes the files a replaced snapshot folder no longer has, in the same commit", async () => {
    const state = remote();
    await new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" }).deliver({ ...input(), deletions: ["schemas/acme/old.example.yaml"] });
    const [tree] = state.calls.filter((c) => c.method === "POST");
    expect(tree.body?.tree).toContainEqual({ path: "schemas/acme/old.example.yaml", mode: "100644", type: "blob", sha: null });
  });
  it("reconciles a previously created branch and PR without another write", async () => {
    const state = remote(); const client = new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" });
    const first = await client.deliver(input()); const writeCount = state.calls.filter((c) => c.method === "POST").length;
    state.moveBase(); // An existing verified receipt can be recovered even after main moves.
    expect(await client.deliver(input())).toEqual(first);
    expect(state.calls.filter((c) => c.method === "POST")).toHaveLength(writeCount);
  });
  it("does not overwrite an edited delivery branch or deliver against a different base", async () => {
    const state = remote(); const client = new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" });
    await client.deliver(input()); state.editBranch();
    await expect(client.deliver(input())).rejects.toThrow(/branch changed/);
    const changed = remote(); changed.moveBase();
    await expect(client.deliver(input())).rejects.toThrow(/base branch changed/);
    expect(changed.calls.some((c) => c.method === "POST")).toBe(false);
  });
  it("supports other repositories on the same host without hard-coded organization names", () => {
    expect(parseRepository("git@github.com:another-org/another-repo.git")).toMatchObject({ owner: "another-org", repo: "another-repo" });
    expect(() => parseRepository("https://token@github.com/acme/repo")).toThrow();
    expect(() => parseRepository("https://unknown.example/acme/repo")).toThrow(/allowed GitHub/);
  });
  it("refuses reconciliation when the branch contains unreviewed additions", async () => {
    const state = remote(); const client = new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" });
    await client.deliver(input()); state.addUnrelated();
    await expect(client.deliver(input())).rejects.toThrow(/unrelated changes/);
  });
  it("signs short-lived GitHub App JWTs with the installation's RSA key", () => {
    const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwt = appJwt({ authType: "github-app", appId: "123", installationId: "456", privateKey: key.privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
    const [header, payload, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toMatchObject({ iss: "123" });
    expect(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), key.publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });
});

describe("pull request state", () => {
  it("maps GitHub's open/closed plus draft and merged_at to standard PR statuses", () => {
    expect(pullRequestState({ state: "open" })).toBe("open");
    expect(pullRequestState({ state: "open", draft: true })).toBe("draft");
    expect(pullRequestState({ state: "closed", merged_at: "2026-11-27T00:00:00Z" })).toBe("merged");
    expect(pullRequestState({ state: "closed", merged_at: null, draft: true })).toBe("closed");
  });
});

describe("pull request health", () => {
  const pull = { state: "open", draft: false, merged_at: null, html_url: "https://github.com/acme/contracts/pull/17", head: { sha: "h1" }, merge_commit_sha: null, mergeable: true, mergeable_state: "clean" };
  /** A repository whose PR 17 has these check runs and statuses; a `null` list makes that request fail like a 403. */
  function checks(runs: { status: string; conclusion: string | null }[] | null, statuses: { state: string }[] | null = [], page2: { status: string; conclusion: string | null }[] = []) {
    h.call.mockImplementation(async (url: string) => {
      const p = decodeURIComponent(new URL(url).pathname.replace("/repos/acme/contracts", ""));
      if (new URL(url).searchParams.get("page") === "2") return p.endsWith("/status") ? { statuses: [] } : { check_runs: page2 };
      if (p === "/pulls/17") return pull;
      if (p === "/commits/h1/check-runs") { if (!runs) throw new Error("403"); return { check_runs: runs }; }
      if (p === "/commits/h1/status") { if (!statuses) throw new Error("403"); return { statuses }; }
      throw new Error(`Unexpected API request ${p}`);
    });
    return new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" });
  }
  it("summarises check runs and commit statuses on the PR head", async () => {
    const health = await checks([{ status: "completed", conclusion: "success" }, { status: "completed", conclusion: "skipped" }, { status: "in_progress", conclusion: null }], [{ state: "success" }]).prHealth(17);
    expect(health.checks).toEqual({ passed: 3, failed: 0, pending: 1, overall: "pending" });
    expect(health).toMatchObject({ state: "open", headSha: "h1", mergeCommitSha: null, mergeable: true, mergeableState: "clean" });
  });
  it("reports when the PR was merged, null while it is not", async () => {
    expect((await checks([]).prHealth(17)).mergedAt).toBeNull();
    const merged = { ...pull, state: "closed", merged_at: "2026-12-02T09:00:00Z" };
    h.call.mockImplementation(async (url: string) => (new URL(url).pathname.endsWith("/pulls/17") ? merged : { check_runs: [], statuses: [] }));
    const client = new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" });
    expect(await client.prHealth(17)).toMatchObject({ state: "merged", mergedAt: "2026-12-02T09:00:00Z" });
  });
  it("counts neutral and skipped as passed, failure/cancelled/timed_out/action_required as failed", async () => {
    const runs = ["neutral", "skipped", "failure", "cancelled", "timed_out", "action_required"].map((conclusion) => ({ status: "completed", conclusion }));
    expect((await checks(runs).prHealth(17)).checks).toEqual({ passed: 2, failed: 4, pending: 0, overall: "failed" });
    expect((await checks([{ status: "completed", conclusion: "success" }], [{ state: "failure" }]).prHealth(17)).checks.overall).toBe("failed");
  });
  it("reads every page of check runs, so a failure on page 2 is not missed", async () => {
    const full = Array.from({ length: 100 }, () => ({ status: "completed", conclusion: "success" }));
    const health = await checks(full, [], [{ status: "completed", conclusion: "failure" }]).prHealth(17);
    expect(health.checks).toEqual({ passed: 100, failed: 1, pending: 0, overall: "failed" });
  });
  it("reports a pending commit status as pending", async () => {
    expect((await checks([], [{ state: "pending" }]).prHealth(17)).checks).toEqual({ passed: 0, failed: 0, pending: 1, overall: "pending" });
  });
  it("reports overall none when the head has no checks and no statuses", async () => {
    expect((await checks([]).prHealth(17)).checks).toEqual({ passed: 0, failed: 0, pending: 0, overall: "none" });
  });
  it("keeps the PR state when checks cannot be read", async () => {
    const health = await checks(null).prHealth(17);
    expect(health.state).toBe("open");
    expect(health.checks.overall).toBe("unknown");
    expect((await checks([], null).prHealth(17)).checks.overall).toBe("unknown");
  });
});

describe("adding a commit to an open pull request", () => {
  /** PR #14 from `feature` into `main`; `head` is the branch tip, `merge-base` the commit it forked from. */
  function remote(over: { prState?: string; merged?: boolean; headRef?: string; headMessage?: string; headTree?: string } = {}) {
    let head = "head";
    const calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = [];
    h.call.mockImplementation(async (url: string, method: string, _headers: unknown, body?: Record<string, unknown>) => {
      const u = new URL(url), p = decodeURIComponent(u.pathname.replace("/repos/acme/contracts", ""));
      calls.push({ method, path: p, body });
      if (p === "/pulls/14" && method === "GET") return { number: 14, html_url: "https://github.com/acme/contracts/pull/14", state: over.prState ?? "open", merged_at: over.merged ? "t" : null, head: { ref: over.headRef ?? "feature", sha: head }, base: { ref: "main" } };
      if (p === "/pulls/14" && method === "PATCH") return { number: 14, html_url: "https://github.com/acme/contracts/pull/14", state: "open", draft: false, merged_at: null };
      if (p === "/compare/main...head") return { merge_base_commit: { sha: "merge-base" } };
      if (p === "/git/ref/heads/feature") return { object: { sha: head } };
      if (p === "/git/commits/head") return { message: over.headMessage ?? "Publish 1.0.0\n\nSuperSchema-Delivery: run-0 hash0", tree: { sha: over.headTree ?? "head-tree" } };
      if (p === "/git/commits/merge-base") return { tree: { sha: "merge-base-tree" } };
      if (p === "/git/trees" && method === "POST") return { sha: "new-tree" };
      if (p === "/git/commits" && method === "POST") return { sha: "new-commit" };
      if (p === "/git/refs/heads/feature" && method === "PATCH") { head = String(body!.sha); return {}; }
      throw new Error(`Unexpected API request ${method} ${p}`);
    });
    return { calls, push: () => { head = "someone-else"; } };
  }
  const client = () => new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" });
  const append = (over: Partial<Parameters<GitHubClient["appendToPullRequest"]>[0]> = {}) => client().appendToPullRequest({
    prNumber: 14, branch: "feature", baseBranch: "main", mergeBase: "merge-base", expectedHead: "head",
    files: [{ path: "schemas/a/1.0.0_snapshot/a.yaml", content: "v2" }], title: "Publish 1.0.1", body: "body", marker: "SuperSchema-Delivery: run-1 hash1", ...over,
  });

  it("reads the open PR's head and merge base", async () => {
    remote();
    await expect(client().openPullRequest({ prNumber: 14, branch: "feature", baseBranch: "main" })).resolves.toEqual({ headSha: "head", mergeBase: "merge-base", url: "https://github.com/acme/contracts/pull/14" });
  });

  it("refuses a PR that is closed, merged or no longer from that branch into that base", async () => {
    remote({ prState: "closed" });
    await expect(client().openPullRequest({ prNumber: 14, branch: "feature", baseBranch: "main" })).rejects.toThrow("PR #14 is no longer open");
    remote({ prState: "closed", merged: true });
    await expect(client().openPullRequest({ prNumber: 14, branch: "feature", baseBranch: "main" })).rejects.toThrow("PR #14 is no longer open");
    remote({ headRef: "other" });
    await expect(client().openPullRequest({ prNumber: 14, branch: "feature", baseBranch: "main" })).rejects.toThrow("no longer goes from feature into main");
  });

  it("commits the files on the merge base's tree, parented on the head, moves the branch without force, and retitles the PR", async () => {
    const state = remote();
    await expect(append()).resolves.toEqual({ outcome: "pr-updated", url: "https://github.com/acme/contracts/pull/14", prNumber: 14, branch: "feature", commitSha: "new-commit", state: "open" });
    const writes = state.calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /git/trees", "POST /git/commits", "PATCH /git/refs/heads/feature", "PATCH /pulls/14"]);
    expect(writes[0].body).toMatchObject({ base_tree: "merge-base-tree" });
    expect(writes[1].body).toMatchObject({ parents: ["head"], message: "Publish 1.0.1\n\nSuperSchema-Delivery: run-1 hash1" });
    expect(writes[2].body).toEqual({ sha: "new-commit", force: false });
    expect(writes[3].body).toEqual({ title: "Publish 1.0.1", body: "body" });
  });

  it("deletes the files a replaced snapshot folder no longer has, in the appended commit", async () => {
    const state = remote();
    await append({ deletions: ["schemas/a/1.0.0_snapshot/a.old.example.yaml"] });
    const [tree] = state.calls.filter((c) => c.method === "POST");
    expect(tree.body?.tree).toContainEqual({ path: "schemas/a/1.0.0_snapshot/a.old.example.yaml", mode: "100644", type: "blob", sha: null });
  });

  it("refuses when someone pushed to the PR since the preview, rather than overwrite it", async () => {
    const state = remote();
    state.push();
    h.call.mockImplementationOnce(async () => ({ object: { sha: "someone-else" } })).mockImplementationOnce(async () => ({ message: "manual fix", tree: { sha: "t" } }));
    await expect(append()).rejects.toThrow("PR #14 changed since the preview; publish again");
  });

  it("a retry whose commit is already the head writes nothing to the branch", async () => {
    const state = remote({ headMessage: "Publish 1.0.1\n\nSuperSchema-Delivery: run-1 hash1" });
    await expect(append()).resolves.toMatchObject({ outcome: "pr-updated", commitSha: "head" });
    expect(state.calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("refuses a commit that would change nothing", async () => {
    h.call.mockReset();
    remote({ headTree: "new-tree" });
    await expect(append()).rejects.toThrow("PR #14 already has exactly these files");
  });
});

describe("promotion reads", () => {
  const client = () => new GitHubClient("https://github.com/acme/contracts", { authType: "bearer", token: "secret" });
  it("pullCommits pages 100 at a time until a short page", async () => {
    const mk = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ sha: `s${from + i}`, commit: { message: `m${from + i}`, author: { name: "Ann", date: "2026-01-01T00:00:00Z" } } }));
    const seen: string[] = [];
    h.call.mockImplementation(async (url: string) => {
      const u = new URL(url); seen.push(u.pathname + u.search);
      return u.searchParams.get("page") === "1" ? mk(100, 0) : mk(2, 100);
    });
    const commits = await client().pullCommits(7);
    expect(seen).toEqual(["/repos/acme/contracts/pulls/7/commits?per_page=100&page=1", "/repos/acme/contracts/pulls/7/commits?per_page=100&page=2"]);
    expect(commits).toHaveLength(102);
    expect(commits[0]).toEqual({ sha: "s0", message: "m0", author: "Ann", date: "2026-01-01T00:00:00Z" });
  });
  it("commitFiles maps filename, status and previous_filename", async () => {
    h.call.mockImplementation(async (url: string) => {
      expect(new URL(url).pathname).toBe("/repos/acme/contracts/commits/abc");
      return { files: [{ filename: "a.yaml", status: "modified" }, { filename: "b.yaml", status: "renamed", previous_filename: "c.yaml" }] };
    });
    expect(await client().commitFiles("abc")).toEqual([{ path: "a.yaml", status: "modified" }, { path: "b.yaml", status: "renamed", previousPath: "c.yaml" }]);
  });
  it("pullCommits refuses a PR at GitHub's 250-commit cap, which truncates silently", async () => {
    h.call.mockImplementation(async (url: string) => {
      const page = Number(new URL(url).searchParams.get("page"));
      return Array.from({ length: page < 3 ? 100 : 50 }, (_, i) => ({ sha: `s${page}-${i}`, commit: { message: "m", author: null } }));
    });
    await expect(client().pullCommits(9)).rejects.toThrow("PR #9 has too many commits to promote safely");
  });
  it("commitFiles refuses a commit at GitHub's 300-file cap, which truncates silently", async () => {
    h.call.mockImplementation(async () => ({ files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}.yaml`, status: "added" })) }));
    await expect(client().commitFiles("abcdef1234567")).rejects.toThrow("Commit abcdef1 changes too many files to promote safely");
  });
  it("fileAt reads the base64 content at a ref and returns null on 404", async () => {
    h.call.mockImplementation(async (url: string, _m: string, _h: unknown, _b: unknown, allow404?: boolean) => {
      const u = new URL(url);
      expect(allow404).toBe(true);
      if (u.pathname.endsWith("missing.yaml")) return null;
      expect(u.pathname).toBe("/repos/acme/contracts/contents/dir/a%20b.yaml");
      expect(u.searchParams.get("ref")).toBe("abc");
      return { content: Buffer.from("hello").toString("base64"), encoding: "base64" };
    });
    expect(await client().fileAt("abc", "dir/a b.yaml")).toBe("hello");
    expect(await client().fileAt("abc", "dir/missing.yaml")).toBeNull();
  });
});
