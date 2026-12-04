// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { resolveCommitActor } from "@/services/commit-actor.service";

type Db = Parameters<typeof resolveCommitActor>[0];
const db = (user: { email: string } | null, link: { login: string } | null) =>
  ({
    user: { findUnique: vi.fn(async () => user) },
    gitUserLink: { findUnique: vi.fn(async () => link) },
  }) as unknown as Db;

describe("resolveCommitActor", () => {
  it("returns login and email for a linked user", async () => {
    expect(await resolveCommitActor(db({ email: "jdoe@acme.com" }, { login: "jdoe" }), "u1")).toEqual({ login: "jdoe", email: "jdoe@acme.com" });
  });
  it("omits the login when the user has no GitHub link", async () => {
    expect(await resolveCommitActor(db({ email: "jdoe@acme.com" }, null), "u1")).toEqual({ email: "jdoe@acme.com" });
  });
  it("returns null without a user id or when the user is missing", async () => {
    const d = db(null, { login: "x" });
    expect(await resolveCommitActor(d, null)).toBeNull();
    expect(await resolveCommitActor(d, undefined)).toBeNull();
    expect(await resolveCommitActor(d, "gone")).toBeNull();
  });
});
