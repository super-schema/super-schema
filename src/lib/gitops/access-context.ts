import { parseActorTrailers } from "./actor-trailers";
import { GitOpsError } from "./contracts";
import { accessFilePath, parseProductAccess, type ProductPath } from "./product-access";

export type Identity = { name: string | null; email: string | null; login: string | null };

export type CommitInput = {
  sha: string;
  message: string;
  author: Identity;
  committer: Identity;
  verified: boolean | null;
};

export type AccessContextProduct = {
  path: string;
  tenant: string;
  domain: string;
  product: string;
  accessFile: string;
  rolesFrom: "base" | "head" | "none";
  requiredRoles: string[];
  changedPaths: string[];
};

export type AccessContextPerson = {
  login: string | null;
  email: string | null;
  sources: string[];
};

export type AccessContextCommit = {
  sha: string;
  author: Identity;
  committer: Identity;
  verified: boolean | null;
  actor: { login: string | null; email: string | null; trusted: boolean } | null;
};

export type AccessContext = {
  version: 1;
  repository: string;
  root: string;
  pullRequest: {
    number: number;
    baseSha: string;
    headSha: string;
    author: { login: string; id: number; type: string } | null;
  };
  restricted: boolean;
  requiredRoles: string[];
  products: AccessContextProduct[];
  people: AccessContextPerson[];
  commits: AccessContextCommit[];
  complete: boolean;
  warnings: string[];
};

export type AccessContextInput = {
  repository: string;
  root: string;
  pullRequest: AccessContext["pullRequest"];
  changedPaths: string[];
  productExistsInBase: (p: ProductPath) => boolean;
  readAccess: (side: "base" | "head", path: string) => string | undefined;
  commits: CommitInput[];
  appBotLogin?: string;
  complete: boolean;
  warnings: string[];
};

function productOf(root: string, path: string): ProductPath | null {
  const prefix = root ? `${root}/` : "";
  if (!path.startsWith(prefix)) return null;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length < 4) return null;
  const [tenant, domain, product] = parts;
  if ([tenant, domain, product].some((s) => !s || s.startsWith("."))) return null;
  return { tenant, domain, product };
}

function rolesFor(
  input: AccessContextInput,
  p: ProductPath,
  accessFile: string,
): { rolesFrom: "base" | "head" | "none"; requiredRoles: string[] } {
  const side = input.productExistsInBase(p) ? "base" : "head";
  const text = input.readAccess(side, accessFile);
  if (text === undefined) return { rolesFrom: "none", requiredRoles: [] };
  try {
    return { rolesFrom: side, requiredRoles: parseProductAccess(text) };
  } catch (e) {
    if (e instanceof GitOpsError) throw new GitOpsError(`${accessFile}: ${e.message}`);
    throw e;
  }
}

export function buildAccessContext(input: AccessContextInput): AccessContext {
  const byProduct = new Map<string, { p: ProductPath; paths: string[] }>();
  for (const path of input.changedPaths) {
    const p = productOf(input.root, path);
    if (!p) continue;
    const key = `${p.tenant}/${p.domain}/${p.product}`;
    const entry = byProduct.get(key) ?? { p, paths: [] };
    entry.paths.push(path);
    byProduct.set(key, entry);
  }

  const products: AccessContextProduct[] = [...byProduct.values()].map(({ p, paths }) => {
    const accessFile = accessFilePath(input.root, p);
    return {
      path: accessFile.slice(0, accessFile.length - "/.config/access.yaml".length),
      tenant: p.tenant,
      domain: p.domain,
      product: p.product,
      accessFile,
      ...rolesFor(input, p, accessFile),
      changedPaths: [...paths].sort(),
    };
  });
  products.sort((a, b) => a.path.localeCompare(b.path));
  const requiredRoles = [...new Set(products.flatMap((p) => p.requiredRoles))].sort();

  const people = new Map<string, AccessContextPerson>();
  const addPerson = (login: string | null, email: string | null, source: string) => {
    const key = login ?? (email !== null ? `email:${email}` : source);
    const existing = people.get(key);
    if (existing) {
      existing.email ??= email;
      existing.sources.push(source);
    } else {
      people.set(key, { login, email, sources: [source] });
    }
  };

  const commits: AccessContextCommit[] = input.commits.map((c) => {
    const trailers = parseActorTrailers(c.message);
    const trusted =
      !!trailers &&
      c.verified === true &&
      !!input.appBotLogin &&
      c.author.login === input.appBotLogin;
    const actor = trailers
      ? { login: trailers.login ?? null, email: trailers.email ?? null, trusted }
      : null;
    return { sha: c.sha, author: c.author, committer: c.committer, verified: c.verified, actor };
  });

  // A PR the Super Schema bot opened for people is not about the bot: when every commit names a trusted actor, those
  // actors are the people. Otherwise the bot stays listed and the script decides.
  const author = input.pullRequest.author;
  const botOpenedForPeople =
    !!author &&
    !!input.appBotLogin &&
    author.login === input.appBotLogin &&
    commits.length > 0 &&
    commits.every((c) => c.actor?.trusted === true);
  if (author && !botOpenedForPeople) addPerson(author.login, null, "pr-author");

  input.commits.forEach((c, i) => {
    const actor = commits[i].actor;
    if (actor?.trusted) addPerson(actor.login, actor.email, `commit:${c.sha}`);
    else addPerson(c.author.login, c.author.email, `commit:${c.sha}`);
  });

  const sorted = [...people.values()].sort((a, b) => {
    if (a.login !== null && b.login !== null) return a.login.localeCompare(b.login);
    if (a.login !== null) return -1;
    if (b.login !== null) return 1;
    return (a.email ?? "").localeCompare(b.email ?? "");
  });

  return {
    version: 1,
    repository: input.repository,
    root: input.root,
    pullRequest: input.pullRequest,
    restricted: requiredRoles.length > 0,
    requiredRoles,
    products,
    people: sorted,
    commits,
    complete: input.complete,
    warnings: input.warnings,
  };
}
