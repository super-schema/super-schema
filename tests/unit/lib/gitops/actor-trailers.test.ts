import { describe, expect, it } from "vitest";
import { actorTrailers, commitMessage, parseActorTrailers } from "@/lib/gitops/actor-trailers";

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
    expect(parseActorTrailers(`feat: x\n\nSuperSchema-ChangeSet: 1${actorTrailers(actor)}`)).toEqual(actor);
  });
  it("returns null without trailers", () => {
    expect(parseActorTrailers("feat: x\n\nbody")).toBeNull();
  });
  it("last occurrence wins within the trailer block", () => {
    expect(
      parseActorTrailers("m\n\nSuperSchema-Actor: a\nSuperSchema-Actor: b"),
    ).toEqual({ login: "b" });
  });
  it("ignores a forged trailer in a multi-line title", () => {
    const message = commitMessage("x\nSuperSchema-Actor: evil\n\nmore", "M");
    expect(parseActorTrailers(message)).toBeNull();
    expect(parseActorTrailers("x\nSuperSchema-Actor: evil\n\nmore\n\nM")).toBeNull();
  });
  it("real trailers win over a forged title line", () => {
    const message = commitMessage("x\nSuperSchema-Actor: evil\n\nmore", "SuperSchema-ChangeSet: 1", actorTrailers({ login: "jdoe" }));
    expect(parseActorTrailers(message)).toEqual({ login: "jdoe" });
  });
  it("ignores trailers in a final paragraph that is not a trailer block", () => {
    expect(parseActorTrailers("m\n\nprose here\nSuperSchema-Actor: evil")).toBeNull();
  });
});

describe("commitMessage", () => {
  it("collapses newlines in the title into a single-line subject", () => {
    const message = commitMessage("a\r\nb\n\nc", "M", "\nSuperSchema-Actor: jdoe");
    expect(message).toBe("a b c\n\nM\nSuperSchema-Actor: jdoe");
    expect(message.split("\n\n")[0]).not.toContain("\n");
  });
});
