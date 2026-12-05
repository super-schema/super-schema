import { describe, expect, it } from "vitest";
import { PhraseSession } from "@/lib/ai/pipeline/session";
import { DEFAULT_STRATEGY, BENCH_STRATEGIES } from "@/lib/ai/pipeline/strategy";
import { DRAFT, PACK, fakeEngine } from "./fixtures";

const single = BENCH_STRATEGIES.find((s) => s.id === "single-prompt")!;
const ops = (...o: unknown[]) => JSON.stringify({ ops: o });

describe("PhraseSession", () => {
  it("queues phrases serially: changes in submit order and a phrase sees earlier phrases", async () => {
    const delays = [30, 15, 0];
    const { engine, calls } = fakeEngine(async (_t, input, n) => {
      await new Promise((r) => setTimeout(r, delays[n]));
      if (input.includes("first thing")) return ops({ op: "addField", name: "alpha", type: "string" });
      if (input.includes("second thing")) return ops({ op: "addField", name: "beta", type: "string" });
      return ops({ op: "setType", field: "beta", type: "integer" });
    });
    const session = new PhraseSession({ base: DRAFT, pack: PACK, engine, strategy: single });
    const all = [session.submit("first thing"), session.submit("second thing"), session.submit("third thing")];
    expect(session.state.pending).toBe(3);
    await Promise.all(all);
    expect(session.state.pending).toBe(0);
    expect(session.state.changes.map((c) => [c.utteranceId, c.op.op])).toEqual([["u1", "addField"], ["u2", "addField"], ["u3", "setType"]]);
    expect(calls[2].input).toContain("beta string");
    expect(session.state.draft.fields.find((f) => f.name === "beta")?.type).toBe("integer");
  });

  it("undo removes only the last utterance's changes", async () => {
    const { engine } = fakeEngine((_t, input) => (input.includes("one") ? ops({ op: "addField", name: "alpha", type: "string" }) : ops({ op: "addField", name: "beta", type: "string" })));
    const session = new PhraseSession({ base: DRAFT, pack: PACK, engine, strategy: single });
    await session.submit("add one");
    await session.submit("add two");
    session.undo();
    expect(session.state.draft.fields.map((f) => f.name)).toEqual(["email", "alpha"]);
    session.undo("u1");
    expect(session.state.draft.fields.map((f) => f.name)).toEqual(["email"]);
  });

  it("the undo command undoes the previous utterance and apply is only returned", async () => {
    const { engine } = fakeEngine(() => ops({ op: "addField", name: "alpha", type: "string" }));
    const session = new PhraseSession({ base: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    await session.submit("add something unusual");
    expect(session.state.draft.fields).toHaveLength(2);
    const undo = await session.submit("undo");
    expect(undo.command).toBe("undo");
    expect(session.state.draft.fields).toHaveLength(1);
    const apply = await session.submit("apply");
    expect(apply.command).toBe("apply");
    expect(session.state.changes).toEqual([]);
  });

  it("an undo command queued between phrases removes the earlier phrase and keeps the later one", async () => {
    const { engine } = fakeEngine((_t, input) => (input.includes("add x") ? ops({ op: "addField", name: "x", type: "string" }) : ops({ op: "addField", name: "y", type: "string" })));
    const session = new PhraseSession({ base: DRAFT, pack: PACK, engine, strategy: DEFAULT_STRATEGY });
    await Promise.all([session.submit("add x"), session.submit("undo"), session.submit("add y")]);
    expect(session.state.draft.fields.map((f) => f.name)).toEqual(["email", "y"]);
  });

  it("records needsLook with the phrase text and notifies subscribers", async () => {
    const session = new PhraseSession({ base: DRAFT, pack: PACK, engine: null, strategy: DEFAULT_STRATEGY });
    let notified = 0;
    const off = session.subscribe(() => (notified += 1));
    await session.submit("add loyalty tier");
    expect(session.state.needsLook).toEqual([{ utteranceId: "u1", text: "add loyalty tier", reason: "Needs Chrome's on-device AI" }]);
    expect(notified).toBeGreaterThan(0);
    off();
    session.undo();
    expect(session.state.needsLook).toEqual([]);
  });

  it("reuses one task per kind across phrases and disposes them", async () => {
    const { engine, created } = fakeEngine(() => ops());
    const session = new PhraseSession({ base: DRAFT, pack: PACK, engine, strategy: single });
    await session.submit("add one");
    await session.submit("add two");
    expect(created.filter((s) => s.id === "single")).toHaveLength(1);
    session.dispose();
  });
});
