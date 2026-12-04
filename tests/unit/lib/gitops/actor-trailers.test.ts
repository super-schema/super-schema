import { describe, expect, it } from "vitest";
import { actorTrailers, parseActorTrailers } from "@/lib/gitops/actor-trailers";

describe("actorTrailers", () => {
  it("renders both trailers", () => {
    expect(actorTrailers({ login: "jdoe", email: "jdoe@acme.com" })).toBe(
      "\nSuperSchema-Actor: jdoe\nSuperSchema-Actor-Email: jdoe@acme.com",
    );
  });
  it("omits the login line when unlinked", () => {
    expect(actorTrailers({ email: "a@b.c" })).not.toContain("SuperSchema-Actor:");
  });
  it("is empty without an actor", () => {
    expect(actorTrailers(null)).toBe("");
    expect(actorTrailers(undefined)).toBe("");
  });
  it("cannot inject a second trailer", () => {
    const out = actorTrailers({ login: "x\nSuperSchema-Actor: evil" });
    expect(out.match(/^SuperSchema-Actor:/gm)).toHaveLength(1);
  });
});

describe("parseActorTrailers", () => {
  it("round-trips", () => {
    const actor = { login: "jdoe", email: "jdoe@acme.com" };
    expect(parseActorTrailers(`feat: x\n\nmarker${actorTrailers(actor)}`)).toEqual(actor);
  });
  it("returns null without trailers", () => {
    expect(parseActorTrailers("feat: x\n\nbody")).toBeNull();
  });
  it("last occurrence wins", () => {
    expect(
      parseActorTrailers("m\nSuperSchema-Actor: a\nSuperSchema-Actor: b"),
    ).toEqual({ login: "b" });
  });
});
