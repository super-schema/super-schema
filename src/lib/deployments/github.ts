import { createSign } from "node:crypto";
import { safePath, validateFiles } from "./artifact";
import { DeliveryError, type ArtifactFile, type ChecksSummary, type Credentials, type DeliveryReceipt, type PullRequestHealth, type PullRequestState } from "./contracts";
import { externalJson } from "./http";
import type { SourceCommit } from "./promotion-squash";
import { commitMessage } from "@/lib/gitops/actor-trailers";

interface GitHubPull { number: number; html_url: string; state: string; draft?: boolean; merged_at?: string | null; }
/** GitHub reports only open/closed; merged and draft come from `merged_at` and `draft`. */
export function pullRequestState(pr: Pick<GitHubPull, "state" | "draft" | "merged_at">): PullRequestState {
  if (pr.merged_at) return "merged";
  if (pr.state === "closed") return "closed";
  return pr.draft ? "draft" : "open";
}

/** Check-run conclusions that block a merge; neutral and skipped count as passed. */
const FAILED_CONCLUSIONS = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"]);

/** Bounds the pages read per checks list (2000 entries), so a runaway list ends as `unknown` instead of an endless loop. */
const MAX_CHECK_PAGES = 20;

export interface GitRepository { host: string; owner: string; repo: string; api: string; web: string; }
export function parseRepository(raw: string): GitRepository {
  const normalized = raw.startsWith("git@") ? raw.replace(/^git@([^:]+):/, "https://$1/") : raw;
  const u = new URL(normalized);
  const allowed = (process.env.DEPLOYMENT_GIT_HOSTS ?? "github.com").split(",").map((h) => h.trim().toLowerCase());
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash || !allowed.includes(u.hostname.toLowerCase())) throw new DeliveryError("Configure an allowed GitHub host in DEPLOYMENT_GIT_HOSTS and use an HTTPS repository URL");
  const parts = u.pathname.replace(/\.git\/?$/, "").replace(/^\/|\/$/g, "").split("/");
  if (parts.length !== 2 || parts.some((p) => !/^[A-Za-z0-9_.-]+$/.test(p) || p === "." || p === "..")) throw new DeliveryError("Use a GitHub repository URL with owner and repository");
  return { host: u.hostname, owner: parts[0], repo: parts[1], api: u.hostname === "github.com" ? "https://api.github.com" : `${u.origin}/api/v3`, web: `${u.origin}/${parts.join("/")}` };
}

export function appJwt(credentials: Credentials): string {
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const token = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iat: now - 60, exp: now + 540, iss: credentials.appId })}`;
  try { return `${token}.${createSign("RSA-SHA256").update(token).sign(credentials.privateKey!, "base64url")}`; }
  catch { throw new DeliveryError("The GitHub App private key is invalid"); }
}

export class GitHubClient {
  readonly repository: GitRepository;
  private token: string | undefined;
  constructor(url: string, private readonly credentials: Credentials) { this.repository = parseRepository(url); }
  async request<T>(method: "GET" | "POST" | "PATCH", path: string, data?: unknown, allow404 = false): Promise<T | null> {
    if (!this.token) {
      if (this.credentials.authType === "github-app") {
        if (!/^\d+$/.test(this.credentials.installationId ?? "")) throw new DeliveryError("Invalid GitHub App installation ID");
        const result = await externalJson<{ token: string }>(`${this.repository.api}/app/installations/${this.credentials.installationId}/access_tokens`, "POST", { Authorization: `Bearer ${appJwt(this.credentials)}`, "User-Agent": "SuperSchema" }, {});
        if (!result?.token) throw new DeliveryError("GitHub did not return an installation token");
        this.token = result.token;
      } else if (this.credentials.authType === "bearer" && this.credentials.token) this.token = this.credentials.token;
      else throw new DeliveryError("Git PR delivery requires a token or GitHub App credentials");
    }
    return externalJson<T>(`${this.repository.api}/repos/${this.repository.owner}/${this.repository.repo}${path}`, method,
      { Authorization: `Bearer ${this.token}`, "User-Agent": "SuperSchema", "X-GitHub-Api-Version": "2022-11-28" }, data, allow404);
  }
  async verify(): Promise<{ repository: string; writable: boolean }> {
    const result = await this.request<{ permissions?: { push?: boolean }; html_url: string }>("GET", "");
    if (!result?.permissions?.push) throw new DeliveryError("The connection cannot create branches in this repository");
    return { repository: this.repository.web, writable: true };
  }
  async branchExists(branch: string): Promise<boolean> {
    return !!(await this.request<{ object: { sha: string } }>("GET", `/git/ref/heads/${encodeURIComponent(branch)}`, undefined, true));
  }
  /** Creates `branch` at `sha` (a custom base branch, from the environment's branch head the preview read); an existing one must still be there. */
  async ensureBranch(branch: string, sha: string): Promise<void> {
    const existing = await this.request<{ object: { sha: string } }>("GET", `/git/ref/heads/${encodeURIComponent(branch)}`, undefined, true);
    if (existing) {
      if (existing.object.sha !== sha) throw new DeliveryError(`Branch ${branch} was created meanwhile at another commit; create a new validated preview`);
      return;
    }
    await this.request("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha });
  }
  async base(branch: string): Promise<string> {
    if (!branch || /[\x00-\x20~^:?*\[\\]/.test(branch) || branch.includes("..") || branch.startsWith("-") || branch.endsWith("/")) throw new DeliveryError("Invalid Git base branch");
    const result = await this.request<{ object: { sha: string } }>("GET", `/git/ref/heads/${encodeURIComponent(branch)}`, undefined, true);
    if (!result?.object?.sha) throw new DeliveryError(`Base branch ${branch} was not found in ${this.repository.owner}/${this.repository.repo}. Choose another base branch, or set the environment's branch in deployment settings.`);
    return result.object.sha;
  }
  async tree(commit: string): Promise<{ path: string; sha: string; type: string; mode: string }[]> {
    const result = await this.request<{ tree: { path: string; sha: string; type: string; mode: string }[]; truncated: boolean }>("GET", `/git/trees/${encodeURIComponent(commit)}?recursive=1`);
    if (!result || result.truncated) throw new DeliveryError("Repository tree is too large for a complete validated preview");
    return result.tree;
  }
  async blob(sha: string): Promise<string> {
    const result = await this.request<{ content: string; encoding: string; size: number }>("GET", `/git/blobs/${encodeURIComponent(sha)}`);
    if (!result || result.encoding !== "base64" || result.size > 5 * 1024 * 1024) throw new DeliveryError("Repository file cannot be read within the size limit");
    return Buffer.from(result.content.replace(/\s/g, ""), "base64").toString("utf8");
  }
  async readFiles(commit: string, select: (path: string) => boolean): Promise<ArtifactFile[]> {
    const entries = (await this.tree(commit)).filter((e) => e.type === "blob" && select(e.path));
    if (entries.length > 3000) throw new DeliveryError("The selected repository content exceeds the preparation limit");
    const files: ArtifactFile[] = [];
    let totalBytes = 0;
    // Small bounded batches avoid provider rate bursts.
    for (let i = 0; i < entries.length; i += 8) {
      const batch = await Promise.all(entries.slice(i, i + 8).map(async (entry) => {
      if (entry.mode !== "100644" && entry.mode !== "100755") throw new DeliveryError("Repository preparation does not follow symlinks");
      return { path: safePath(entry.path), content: await this.blob(entry.sha) };
      }));
      totalBytes += batch.reduce((sum, f) => sum + Buffer.byteLength(f.content), 0);
      if (totalBytes > 50 * 1024 * 1024) throw new DeliveryError("Repository preparation exceeds the total size limit");
      files.push(...batch);
    }
    return files;
  }
  /**
   * Every item of a paginated list endpoint, 100 a page, until a short page. A list that cannot be read in full is an error rather than a
   * partial one, because a failing check on a page not read would otherwise leave the PR looking green.
   */
  private async allPages<T>(path: string, items: (page: unknown) => T[] | undefined): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= MAX_CHECK_PAGES; page++) {
      const batch = items(await this.request<unknown>("GET", `${path}?per_page=100&page=${page}`)) ?? [];
      all.push(...batch);
      if (batch.length < 100) return all;
    }
    throw new DeliveryError("Too many checks to read");
  }
  /** The PR's commits, oldest first (the order GitHub lists them in), read in full so a squash never misses a late commit. */
  async pullCommits(number: number): Promise<{ sha: string; message: string; author: string; date: string }[]> {
    const raw = await this.allPages<{ sha: string; commit: { message: string; author?: { name?: string; date?: string } | null } }>(`/pulls/${number}/commits`, (r) => r as never[] | undefined);
    // GitHub lists at most 250 commits of a PR and says nothing when it stops there, so a full list may be missing later commits.
    if (raw.length >= 250) throw new DeliveryError(`PR #${number} has too many commits to promote safely`);
    return raw.map((c) => ({ sha: c.sha, message: c.commit.message, author: c.commit.author?.name ?? "", date: c.commit.author?.date ?? "" }));
  }
  /** The files one commit changed (GitHub lists at most 300 per commit). */
  async commitFiles(sha: string): Promise<SourceCommit["files"]> {
    const result = await this.request<{ files?: { filename: string; status: string; previous_filename?: string }[] }>("GET", `/commits/${encodeURIComponent(sha)}`);
    if (!result) throw new DeliveryError(`Commit ${sha} not found`);
    // Beyond 300 files GitHub drops the rest without a marker, which would silently leave paths out of the squash.
    if ((result.files?.length ?? 0) >= 300) throw new DeliveryError(`Commit ${sha.slice(0, 7)} changes too many files to promote safely`);
    return (result.files ?? []).map((f) => {
      // GitHub also reports copied/changed/unchanged; for a squash they read as a write or a plain edit.
      const status = f.status === "added" || f.status === "removed" || f.status === "renamed" ? f.status : f.status === "copied" ? "added" : "modified";
      return f.previous_filename ? { path: f.filename, status, previousPath: f.previous_filename } : { path: f.filename, status };
    });
  }
  /** A file's text at a commit, or null when it does not exist there. */
  async fileAt(sha: string, path: string): Promise<string | null> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const result = await this.request<{ content?: string; encoding?: string }>("GET", `/contents/${encoded}?ref=${encodeURIComponent(sha)}`, undefined, true);
    if (!result) return null;
    if (result.encoding !== "base64" || typeof result.content !== "string") throw new DeliveryError(`${path} cannot be read as a file`);
    return Buffer.from(result.content.replace(/\s/g, ""), "base64").toString("utf8");
  }
  /**
   * The PR's state with its mergeability and the checks on its head commit. Checks are read on their own, so a token that cannot see them
   * (or a host without the checks API) leaves the state intact and the checks `unknown` rather than failing the whole confirmation.
   */
  async prHealth(number: number): Promise<PullRequestHealth> {
    const pr = await this.request<GitHubPull & { head: { sha: string }; merge_commit_sha?: string | null; mergeable?: boolean | null; mergeable_state?: string | null }>("GET", `/pulls/${number}`);
    if (!pr) throw new DeliveryError("Pull request not found");
    const head = pr.head.sha;
    let passed = 0, failed = 0, pending = 0, readable = true;
    try {
      for (const run of await this.allPages<{ status: string; conclusion: string | null }>(`/commits/${encodeURIComponent(head)}/check-runs`, (r) => (r as { check_runs?: never[] } | null)?.check_runs)) {
        if (run.status !== "completed") pending++;
        else if (run.conclusion && FAILED_CONCLUSIONS.has(run.conclusion)) failed++;
        else passed++;
      }
    } catch { readable = false; }
    try {
      for (const status of await this.allPages<{ state: string }>(`/commits/${encodeURIComponent(head)}/status`, (r) => (r as { statuses?: never[] } | null)?.statuses)) {
        if (status.state === "pending") pending++;
        else if (status.state === "success") passed++;
        else failed++;
      }
    } catch { readable = false; }
    const overall: ChecksSummary["overall"] = !readable ? "unknown" : failed ? "failed" : pending ? "pending" : passed ? "passed" : "none";
    return {
      state: pullRequestState(pr), url: pr.html_url, headSha: head, mergeCommitSha: pr.merge_commit_sha ?? null,
      mergeable: pr.mergeable ?? null, mergeableState: pr.mergeable_state ?? null, checks: { passed, failed, pending, overall }, mergedAt: pr.merged_at ?? null,
    };
  }
  /**
   * An open pull request a delivery adds a commit to: still open, from `branch` into `baseBranch`. Returns its head and the merge base, which
   * the new commit's tree is built on, so the PR's diff stays exactly the delivered files even if the base branch moved since it opened.
   */
  async openPullRequest(input: { prNumber: number; branch: string; baseBranch: string }): Promise<{ headSha: string; mergeBase: string; url: string }> {
    const pr = await this.request<GitHubPull & { head: { ref: string; sha: string }; base: { ref: string } }>("GET", `/pulls/${input.prNumber}`, undefined, true);
    if (!pr || pullRequestState(pr) === "merged" || pr.state !== "open") throw new DeliveryError(`PR #${input.prNumber} is no longer open; open a new PR instead`);
    if (pr.head.ref !== input.branch || pr.base.ref !== input.baseBranch) throw new DeliveryError(`PR #${input.prNumber} no longer goes from ${input.branch} into ${input.baseBranch}; open a new PR instead`);
    const compare = await this.request<{ merge_base_commit: { sha: string } }>("GET", `/compare/${encodeURIComponent(input.baseBranch)}...${pr.head.sha}`);
    if (!compare?.merge_base_commit?.sha) throw new DeliveryError("GitHub did not return the pull request's merge base");
    return { headSha: pr.head.sha, mergeBase: compare.merge_base_commit.sha, url: pr.html_url };
  }
  /**
   * Adds one commit to an open PR's branch: the delivered files on the merge base's tree (files of an earlier delivery the new one no longer
   * has are dropped), parented on the head the preview saw. A head that moved since is refused rather than overwritten; a head that already
   * is this run's commit (a retry) is returned as it is. The PR's title and body follow the new delivery. `deletions`: merge-base files the
   * change removes (a replaced event snapshot folder's files it no longer has), deleted in the same commit.
   */
  async appendToPullRequest(input: { prNumber: number; branch: string; baseBranch: string; mergeBase: string; expectedHead: string; files: ArtifactFile[]; deletions?: string[]; title: string; body: string; marker: string; trailers?: string }): Promise<DeliveryReceipt> {
    validateFiles(input.files);
    const deletions = input.deletions ?? [];
    const ref = await this.request<{ object: { sha: string } }>("GET", `/git/ref/heads/${encodeURIComponent(input.branch)}`, undefined, true);
    if (!ref) throw new DeliveryError(`The branch of PR #${input.prNumber} was deleted; open a new PR instead`);
    let commitSha = ref.object.sha;
    const head = await this.request<{ message: string; tree: { sha: string } }>("GET", `/git/commits/${commitSha}`);
    if (!head?.message.includes(input.marker)) {
      if (commitSha !== input.expectedHead) throw new DeliveryError(`PR #${input.prNumber} changed since the preview; publish again`);
      const base = await this.request<{ tree: { sha: string } }>("GET", `/git/commits/${input.mergeBase}`);
      if (!base) throw new DeliveryError("The pull request's merge base was not found");
      const tree = await this.request<{ sha: string }>("POST", "/git/trees", { base_tree: base.tree.sha, tree: [...input.files.map((f) => ({ path: f.path, mode: "100644", type: "blob", content: f.content })), ...deletions.map((path) => ({ path, mode: "100644", type: "blob", sha: null }))] });
      if (!tree?.sha) throw new DeliveryError("GitHub did not return a tree");
      if (tree.sha === head?.tree.sha) throw new DeliveryError(`PR #${input.prNumber} already has exactly these files`);
      const commit = await this.request<{ sha: string }>("POST", "/git/commits", { message: commitMessage(input.title, input.marker, input.trailers), tree: tree.sha, parents: [commitSha] });
      if (!commit?.sha) throw new DeliveryError("GitHub did not return a commit");
      // Not forced: a push to the branch after the check above makes this fail instead of being overwritten.
      await this.request("PATCH", `/git/refs/heads/${encodeURIComponent(input.branch)}`, { sha: commit.sha, force: false });
      commitSha = commit.sha;
    }
    const pr = await this.request<GitHubPull>("PATCH", `/pulls/${input.prNumber}`, { title: input.title, body: input.body });
    if (!pr?.number || !pr.html_url) throw new DeliveryError("GitHub did not return the pull request", false, true);
    return { outcome: "pr-updated", url: pr.html_url, prNumber: pr.number, branch: input.branch, commitSha, state: pullRequestState(pr) };
  }
  /** `deletions`: base-commit files the change removes (a replaced event snapshot folder's files it no longer has). */
  async deliver(input: { baseBranch: string; baseSha: string; branch: string; files: ArtifactFile[]; deletions?: string[]; title: string; body: string; marker: string; trailers?: string }): Promise<DeliveryReceipt> {
    validateFiles(input.files);
    const deletions = input.deletions ?? [];
    const branchPath = `/git/ref/heads/${encodeURIComponent(input.branch)}`;
    const existing = await this.request<{ object: { sha: string } }>("GET", branchPath, undefined, true);
    let commitSha: string;
    if (existing) {
      const commit = await this.request<{ message: string; tree: { sha: string }; parents: { sha: string }[] }>("GET", `/git/commits/${existing.object.sha}`);
      if (!commit?.message.includes(input.marker)) throw new DeliveryError("The delivery branch already belongs to another change");
      if (commit.parents.length !== 1 || commit.parents[0].sha !== input.baseSha) throw new DeliveryError("The delivery branch changed; review a new preview");
      // A marker alone is insufficient after a user edits the branch. Verify every intended file.
      const tree = await this.tree(existing.object.sha);
      const baseTree = await this.tree(input.baseSha);
      const intended = new Set([...input.files.map((f) => f.path), ...deletions]);
      const originals = new Map(baseTree.filter((e) => e.type !== "tree").map((e) => [e.path, e]));
      const remaining = tree.filter((e) => e.type !== "tree" && !intended.has(e.path));
      if (remaining.length !== [...originals.keys()].filter((p) => !intended.has(p)).length || remaining.some((e) => {
        const original = originals.get(e.path);
        return !original || original.sha !== e.sha || original.mode !== e.mode || original.type !== e.type;
      })) throw new DeliveryError("The delivery branch contains unrelated changes; review a new preview");
      if (deletions.some((path) => tree.some((e) => e.path === path))) throw new DeliveryError("The delivery branch changed; review a new preview");
      for (const file of input.files) {
        const entry = tree.find((e) => e.path === file.path && e.type === "blob" && e.mode === "100644");
        if (!entry || await this.blob(entry.sha) !== file.content) throw new DeliveryError("The delivery branch changed; review a new preview");
      }
      commitSha = existing.object.sha;
    } else {
      if (await this.base(input.baseBranch) !== input.baseSha) throw new DeliveryError("The base branch changed; create a new validated preview");
      const base = await this.request<{ tree: { sha: string } }>("GET", `/git/commits/${input.baseSha}`);
      if (!base) throw new DeliveryError("Base commit not found");
      const tree = await this.request<{ sha: string }>("POST", "/git/trees", { base_tree: base.tree.sha, tree: [...input.files.map((f) => ({ path: f.path, mode: "100644", type: "blob", content: f.content })), ...deletions.map((path) => ({ path, mode: "100644", type: "blob", sha: null }))] });
      const commit = await this.request<{ sha: string }>("POST", "/git/commits", { message: commitMessage(input.title, input.marker, input.trailers), tree: tree?.sha, parents: [input.baseSha] });
      if (!commit?.sha) throw new DeliveryError("GitHub did not return a commit");
      commitSha = commit.sha;
      await this.request("POST", "/git/refs", { ref: `refs/heads/${input.branch}`, sha: commitSha });
    }
    const head = `${this.repository.owner}:${input.branch}`;
    const prs = await this.request<GitHubPull[]>("GET", `/pulls?state=all&head=${encodeURIComponent(head)}&base=${encodeURIComponent(input.baseBranch)}`);
    const existingPr = prs?.[0];
    const pr = existingPr ?? await this.request<GitHubPull>("POST", "/pulls", { title: input.title, body: input.body, head: input.branch, base: input.baseBranch });
    if (!pr?.number || !pr.html_url) throw new DeliveryError("GitHub did not return a pull request", false, true);
    return { outcome: "pr-opened", url: pr.html_url, prNumber: pr.number, branch: input.branch, commitSha, state: pullRequestState(pr) };
  }
}
