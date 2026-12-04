import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { basePath } from "../src/lib/gitops/contracts";
import { buildAccessContext, type CommitInput, type Identity } from "../src/lib/gitops/access-context";
import { accessFilePath } from "../src/lib/gitops/product-access";

// Credential-free by design: reads Git objects only (git show/log/diff/ls-tree) and never executes PR head code.
// It writes facts; the organization's own check decides access.

type Deps = { fetch?: typeof fetch };
type ApiCommit = {
  sha: string;
  author?: { login?: string } | null;
  committer?: { login?: string } | null;
  commit?: { verification?: { verified?: boolean } };
};
type PullRequestEvent = {
  number?: number;
  user?: { login: string; id: number; type: string };
  base?: { sha?: string };
  head?: { sha?: string };
  commits?: number;
};

class CliError extends Error {}

const empty = (v: string | undefined) => (v === undefined || v === "" ? undefined : v);

export async function run(argv: string[], deps: Deps = {}): Promise<number> {
  try {
    return await execute(argv, deps);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

async function execute(argv: string[], deps: Deps): Promise<number> {
  const env = process.env;
  const { values } = parseArgs({
    args: argv,
    options: {
      repo: { type: "string", default: env.GITHUB_WORKSPACE ?? "." },
      root: { type: "string", default: env.INPUT_ROOT ?? "" },
      "base-ref": { type: "string", default: env.INPUT_BASE_REF },
      "head-ref": { type: "string", default: env.INPUT_HEAD_REF },
      output: { type: "string", default: env.INPUT_OUTPUT },
      "github-token": { type: "string", default: env.INPUT_GITHUB_TOKEN },
      "app-bot-login": { type: "string", default: env.INPUT_APP_BOT_LOGIN },
      "pr-number": { type: "string" },
      "pr-author": { type: "string" },
    },
  });
  const repo = resolve(values.repo!);
  const root = basePath.parse(values.root ?? "");
  const token = empty(values["github-token"]);
  const appBotLogin = empty(values["app-bot-login"]);
  const output = resolve(empty(values.output) ?? join(env.RUNNER_TEMP ?? tmpdir(), "superschema-access.json"));
  const repository = env.GITHUB_REPOSITORY ?? "";
  const apiUrl = (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "");

  const git = (...a: string[]) =>
    execFileSync("git", a, { cwd: repo, encoding: "utf8", maxBuffer: 100 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const tryGit = (...a: string[]) => {
    try {
      return git(...a);
    } catch {
      return undefined;
    }
  };

  const existsAt = (sha: string, path: string) => git("ls-tree", sha, "--", path).trim() !== "";

  let pr: PullRequestEvent | undefined;
  if (env.GITHUB_EVENT_PATH)
    pr = (JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) as { pull_request?: PullRequestEvent }).pull_request;
  const baseRef = empty(values["base-ref"]) ?? pr?.base?.sha;
  let headRef = empty(values["head-ref"]) ?? pr?.head?.sha;
  if (!baseRef || !headRef) throw new CliError("base-ref and head-ref are required (no pull request event)");

  const number = pr?.number ?? (values["pr-number"] ? Number(values["pr-number"]) : 0);
  if (!Number.isInteger(number) || number < 0) throw new CliError(`Invalid pr-number: ${values["pr-number"]}`);

  const resolveCommit = (ref: string) => tryGit("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)?.trim();
  if (!resolveCommit(headRef) && number > 0) {
    // Fork PR heads are not fetched by checkout; fetch the PR ref only (no code is executed).
    git("fetch", "--no-tags", "origin", `+refs/pull/${number}/head:refs/superschema/pr-head`);
    headRef = "refs/superschema/pr-head";
  }
  const baseSha = resolveCommit(baseRef);
  const headSha = resolveCommit(headRef);
  if (!baseSha) throw new CliError(`Cannot resolve base-ref: ${baseRef}`);
  if (!headSha) throw new CliError(`Cannot resolve head-ref: ${headRef}`);

  const warnings: string[] = [];
  let complete = true;
  let author: { login: string; id: number; type: string } | null = null;
  if (pr?.user) author = { login: pr.user.login, id: pr.user.id, type: pr.user.type };
  else if (values["pr-author"]) author = { login: values["pr-author"], id: 0, type: "User" };
  if (!author) {
    warnings.push("No pull request event: PR author unknown");
    complete = false;
  }

  const changedPaths = git("diff", "--name-only", "-z", "--no-renames", `${baseSha}...${headSha}`)
    .split("\0")
    .filter(Boolean);

  const identity = (name: string, email: string): Identity => ({ name: name || null, email: email || null, login: null });
  // One process per commit: fields are read per SHA so message content can never forge a record boundary.
  const commits: CommitInput[] = git("rev-list", "--reverse", `${baseSha}..${headSha}`)
    .split("\n")
    .filter(Boolean)
    .map((sha) => {
      if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new CliError(`Unexpected commit id from git: ${sha}`);
      const [an, ae, cn, ce, ...msg] = git("show", "-s", "--format=%an%x00%ae%x00%cn%x00%ce%x00%B", sha).split("\0");
      if (msg.length === 0) throw new CliError(`Cannot parse commit ${sha}`);
      return { sha, message: msg.join("\0"), author: identity(an, ae), committer: identity(cn, ce), verified: null };
    });

  if (token) {
    if (number === 0)
      throw new CliError("--pr-number is required with github-token when there is no pull request event");
    const doFetch = deps.fetch ?? fetch;
    const listed = new Map<string, ApiCommit>();
    for (let page = 1; page <= 10; page++) {
      const path = `/repos/${repository}/pulls/${number}/commits?per_page=100&page=${page}`;
      const res = await doFetch(`${apiUrl}${path}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      if (!res.ok) throw new CliError(`GitHub API ${res.status} for ${path}`);
      const batch = (await res.json()) as ApiCommit[];
      if (batch.length === 0) break;
      for (const c of batch) listed.set(c.sha, c);
      if (batch.length < 100) break;
    }
    for (const c of commits) {
      const api = listed.get(c.sha);
      if (!api) continue;
      c.author.login = api.author?.login ?? null;
      c.committer.login = api.committer?.login ?? null;
      c.verified = api.commit?.verification?.verified ?? null;
    }
    const missing = commits.filter((c) => !listed.has(c.sha)).length;
    if (missing > 0) {
      warnings.push(`GitHub did not list ${missing} commit(s) in the pull request`);
      complete = false;
    }
    const total = pr?.commits;
    if (total !== undefined && total > listed.size) {
      warnings.push(`GitHub listed ${listed.size} of ${total} commits`);
      complete = false;
    }
  } else {
    warnings.push("No github-token: commit logins and signatures unavailable");
    complete = false;
  }

  const context = buildAccessContext({
    repository,
    root,
    pullRequest: { number, baseSha, headSha, author },
    changedPaths,
    productExistsInBase: (p) => {
      const dir = accessFilePath(root, p).replace(/\/\.config\/access\.yaml$/, "");
      return existsAt(baseSha, dir);
    },
    readAccess: (side, path) => {
      const sha = side === "base" ? baseSha : headSha;
      // Only "absent" means unrestricted; any other git failure throws and fails the run.
      return existsAt(sha, path) ? git("show", `${sha}:${path}`) : undefined;
    },
    commits,
    appBotLogin,
    complete,
    warnings,
  });

  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(context, null, 2)}\n`);
  if (env.GITHUB_OUTPUT)
    appendFileSync(
      env.GITHUB_OUTPUT,
      `context-path=${output}\nrestricted=${context.restricted}\ncomplete=${context.complete}\n`,
    );
  console.log(
    `Access context: ${context.products.length} product(s), restricted=${context.restricted}, complete=${context.complete} → ${output}`,
  );
  return 0;
}

if (require.main === module) {
  run(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
