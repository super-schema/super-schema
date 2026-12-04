import { describe, expect, it } from "vitest";
import { buildAccessContext, type CommitInput, type Identity } from "@/lib/gitops/access-context";
import { serializeProductAccess } from "@/lib/gitops/product-access";

const ACCESS = "schemas/acme/payments/cards/.config/access.yaml";
const CARD = "schemas/acme/payments/cards/card/card.yaml";
const LOAN = "schemas/acme/payments/loans/loan/loan.yaml";
const baseYaml = serializeProductAccess(["roles/x", "roles/y"])!;

const id = (login: string | null, email: string | null = null, name: string | null = null): Identity => ({
  login,
  email,
  name,
});
const commit = (sha: string, over: Partial<CommitInput> = {}): CommitInput => ({
  sha,
  message: "msg",
  author: id("jdoe", "jdoe@acme.com"),
  committer: id("web-flow", "noreply@github.com"),
  verified: true,
  ...over,
});

function build(over: Partial<Parameters<typeof buildAccessContext>[0]> = {}) {
  return buildAccessContext({
    repository: "acme/contracts",
    root: "schemas",
    pullRequest: { number: 42, baseSha: "base", headSha: "head", author: { login: "jdoe", id: 1, type: "User" } },
    changedPaths: [CARD],
    productExistsInBase: () => true,
    readAccess: (side, path) => (side === "base" && path === ACCESS ? baseYaml : undefined),
    commits: [],
    complete: true,
    warnings: [],
    ...over,
  });
}

describe("buildAccessContext products", () => {
  it("unrestricted PR", () => {
    const ctx = build({
      changedPaths: ["schemas/acme/acme.tenant.yaml", "schemas/acme/.superschema/kinds/a.yaml"],
    });
    expect(ctx.products).toEqual([]);
    expect(ctx.restricted).toBe(false);
    expect(ctx.requiredRoles).toEqual([]);
    expect(ctx.version).toBe(1);
  });

  it("base roles apply", () => {
    const ctx = build();
    expect(ctx.products).toEqual([
      {
        path: "schemas/acme/payments/cards",
        tenant: "acme",
        domain: "payments",
        product: "cards",
        accessFile: ACCESS,
        rolesFrom: "base",
        requiredRoles: ["roles/x", "roles/y"],
        changedPaths: [CARD],
      },
    ]);
    expect(ctx.restricted).toBe(true);
    expect(ctx.requiredRoles).toEqual(["roles/x", "roles/y"]);
  });

  it("deleting access.yaml is judged by base", () => {
    const ctx = build({ changedPaths: [ACCESS] });
    expect(ctx.products[0].rolesFrom).toBe("base");
    expect(ctx.products[0].requiredRoles).toEqual(["roles/x", "roles/y"]);
    expect(ctx.restricted).toBe(true);
  });

  it("new product uses head", () => {
    const ctx = build({
      productExistsInBase: () => false,
      readAccess: (side, path) =>
        side === "head" && path === ACCESS ? serializeProductAccess(["roles/z"])! : undefined,
    });
    expect(ctx.products[0].rolesFrom).toBe("head");
    expect(ctx.products[0].requiredRoles).toEqual(["roles/z"]);
  });

  it("no file", () => {
    const ctx = build({ readAccess: () => undefined });
    expect(ctx.products[0].rolesFrom).toBe("none");
    expect(ctx.products[0].requiredRoles).toEqual([]);
    expect(ctx.restricted).toBe(false);
  });

  it("move across products", () => {
    const ctx = build({ changedPaths: [LOAN, CARD] });
    expect(ctx.products.map((p) => p.path)).toEqual([
      "schemas/acme/payments/cards",
      "schemas/acme/payments/loans",
    ]);
    expect(ctx.products[1].rolesFrom).toBe("none");
    expect(ctx.requiredRoles).toEqual(["roles/x", "roles/y"]);
  });

  it("bad base file throws", () => {
    expect(() =>
      build({
        readAccess: (side, path) =>
          side === "base" && path === ACCESS
            ? "apiVersion: superschema.io/v1\nkind: Nope\nrequiredRoles: []\n"
            : undefined,
      }),
    ).toThrow(`${ACCESS}: access.yaml must have kind ProductAccess`);
  });
});

describe("buildAccessContext people", () => {
  it("dedupes and excludes committers", () => {
    const ctx = build({
      commits: [
        commit("c1"),
        commit("c2", { author: id("asmith", "as@acme.com") }),
      ],
    });
    expect(ctx.people).toEqual([
      { login: "asmith", email: "as@acme.com", sources: ["commit:c2"] },
      { login: "jdoe", email: "jdoe@acme.com", sources: ["pr-author", "commit:c1"] },
    ]);
    expect(JSON.stringify(ctx.people)).not.toContain("web-flow");
  });

  it("trusted actor replaces the bot", () => {
    const ctx = build({
      appBotLogin: "super-schema[bot]",
      pullRequest: { number: 1, baseSha: "b", headSha: "h", author: null },
      commits: [
        commit("c1", {
          author: id("super-schema[bot]"),
          message: "m\n\nSuperSchema-Actor: jdoe\nSuperSchema-Actor-Email: jdoe@acme.com",
        }),
      ],
    });
    expect(ctx.commits[0].actor).toEqual({ login: "jdoe", email: "jdoe@acme.com", trusted: true });
    expect(ctx.people.map((p) => p.login)).toEqual(["jdoe"]);
  });

  it("untrusted actor", () => {
    const ctx = build({
      appBotLogin: "super-schema[bot]",
      pullRequest: { number: 1, baseSha: "b", headSha: "h", author: null },
      commits: [
        commit("c1", {
          author: id("mallory"),
          verified: false,
          message: "m\n\nSuperSchema-Actor: jdoe\nSuperSchema-Actor-Email: jdoe@acme.com",
        }),
      ],
    });
    expect(ctx.commits[0].actor?.trusted).toBe(false);
    expect(ctx.people.map((p) => p.login)).toEqual(["mallory"]);
  });

  const TRAILERS = "m\n\nSuperSchema-Actor: jdoe\nSuperSchema-Actor-Email: jdoe@acme.com";
  const noPr = { number: 1, baseSha: "b", headSha: "h", author: null };

  it.each([false, null])("bot author with verified %s is untrusted", (verified) => {
    const ctx = build({
      appBotLogin: "super-schema[bot]",
      pullRequest: noPr,
      commits: [commit("c1", { author: id("super-schema[bot]"), verified, message: TRAILERS })],
    });
    expect(ctx.commits[0].actor?.trusted).toBe(false);
    expect(ctx.people.map((p) => p.login)).toEqual(["super-schema[bot]"]);
  });

  it("verified non-bot author with trailers is untrusted", () => {
    const ctx = build({
      appBotLogin: "super-schema[bot]",
      pullRequest: noPr,
      commits: [commit("c1", { author: id("mallory"), verified: true, message: TRAILERS })],
    });
    expect(ctx.commits[0].actor?.trusted).toBe(false);
    expect(ctx.people.map((p) => p.login)).toEqual(["mallory"]);
  });

  it("bot without appBotLogin", () => {
    const ctx = build({
      pullRequest: { number: 1, baseSha: "b", headSha: "h", author: null },
      commits: [
        commit("c1", {
          author: id("super-schema[bot]"),
          message: "m\n\nSuperSchema-Actor: jdoe",
        }),
      ],
    });
    expect(ctx.commits[0].actor?.trusted).toBe(false);
    expect(ctx.people.map((p) => p.login)).toEqual(["super-schema[bot]"]);
  });

  it("null login kept, sorted after logins", () => {
    const ctx = build({
      commits: [commit("c1", { author: id(null, "x@acme.com") })],
    });
    expect(ctx.people).toEqual([
      { login: "jdoe", email: null, sources: ["pr-author"] },
      { login: null, email: "x@acme.com", sources: ["commit:c1"] },
    ]);
  });

  it("passes through complete, warnings and null author", () => {
    const ctx = build({
      pullRequest: { number: 0, baseSha: "b", headSha: "h", author: null },
      complete: false,
      warnings: ["w"],
    });
    expect(ctx.complete).toBe(false);
    expect(ctx.warnings).toEqual(["w"]);
    expect(ctx.pullRequest.author).toBeNull();
    expect(ctx.people).toEqual([]);
  });
});

describe("buildAccessContext bot-authored PRs", () => {
  const BOT = "super-schema[bot]";
  const botPr = { number: 1, baseSha: "b", headSha: "h", author: { login: BOT, id: 9, type: "Bot" } };
  const trailered = (sha: string, login: string) =>
    commit(sha, { author: id(BOT), message: `m\n\nSuperSchema-Actor: ${login}` });

  it("omits the bot when every commit has a trusted actor", () => {
    const ctx = build({
      appBotLogin: BOT,
      pullRequest: botPr,
      commits: [trailered("c1", "jdoe"), trailered("c2", "asmith")],
    });
    expect(ctx.people.map((p) => p.login)).toEqual(["asmith", "jdoe"]);
    expect(ctx.commits.every((c) => c.actor?.trusted)).toBe(true);
  });

  it("keeps the bot when one commit has no trailers", () => {
    const ctx = build({
      appBotLogin: BOT,
      pullRequest: botPr,
      commits: [trailered("c1", "jdoe"), commit("c2", { author: id(BOT), message: "m" })],
    });
    const bot = ctx.people.find((p) => p.login === BOT);
    expect(bot?.sources).toContain("pr-author");
    expect(ctx.people.map((p) => p.login)).toContain("jdoe");
  });

  it("keeps the bot when there are no commits", () => {
    const ctx = build({ appBotLogin: BOT, pullRequest: botPr, commits: [] });
    expect(ctx.people.map((p) => p.login)).toEqual([BOT]);
  });

  it("keeps the bot without appBotLogin", () => {
    const ctx = build({ pullRequest: botPr, commits: [trailered("c1", "jdoe")] });
    expect(ctx.people.map((p) => p.login)).toContain(BOT);
  });
});

describe("buildAccessContext people without login or email", () => {
  it("keeps each such person separate, keyed by commit", () => {
    const ctx = build({
      pullRequest: { number: 1, baseSha: "b", headSha: "h", author: null },
      commits: [
        commit("c1", { author: id(null, null, "Ann") }),
        commit("c2", { author: id(null, null, "Bob") }),
      ],
    });
    expect(ctx.people).toEqual([
      { login: null, email: null, sources: ["commit:c1"] },
      { login: null, email: null, sources: ["commit:c2"] },
    ]);
  });
});
