import { afterEach, describe, expect, it, vi } from "vitest";
import { createNanoEngine, probeNano, startNanoDownload } from "@/lib/ai/engine/nano";
import type { TaskSpec } from "@/lib/ai/engine/types";

interface FakeSession {
  clone: ReturnType<typeof vi.fn>;
  prompt: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

const spec: TaskSpec = {
  id: "t",
  system: "sys",
  examples: [
    { input: "a", output: "A" },
    { input: "b", output: "B" },
  ],
};

function setGlobal(value: unknown): void {
  (globalThis as Record<string, unknown>).LanguageModel = value;
}

function makeSession(promptImpl?: () => Promise<string>): FakeSession {
  const session: FakeSession = {
    clone: vi.fn(),
    prompt: vi.fn(promptImpl ?? (async () => "ok")),
    destroy: vi.fn(),
  };
  return session;
}

function installModel(availability: string, base: FakeSession[] = [], clones: FakeSession[] = []) {
  const create = vi.fn(async (...args: unknown[]) => {
    void args;
    const s = base[create.mock.calls.length - 1] ?? makeSession();
    s.clone.mockImplementation(async () => {
      const c = clones.shift() ?? makeSession();
      return c;
    });
    return s;
  });
  const model = { availability: vi.fn(async () => availability), create };
  setGlobal(model);
  return model;
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).LanguageModel;
});

describe("probeNano", () => {
  it("reports unsupported-browser without a LanguageModel global", async () => {
    expect(await probeNano()).toEqual({ state: "unavailable", reason: "unsupported-browser" });
  });

  it("maps unavailable to device-ineligible", async () => {
    installModel("unavailable");
    expect(await probeNano()).toEqual({ state: "unavailable", reason: "device-ineligible" });
  });

  it("maps a throwing availability to error", async () => {
    setGlobal({
      availability: async () => {
        throw new Error("boom");
      },
      create: async () => makeSession(),
    });
    expect(await probeNano()).toMatchObject({ state: "unavailable", reason: "error", detail: "boom" });
  });

  it("maps downloadable, downloading and available", async () => {
    installModel("downloadable");
    expect(await probeNano()).toEqual({ state: "downloadable" });
    installModel("downloading");
    expect(await probeNano()).toEqual({ state: "downloading", progress: null });
    installModel("available");
    expect(await probeNano()).toEqual({ state: "available" });
  });
});

describe("createNanoEngine", () => {
  it("throws when Nano is not available", async () => {
    installModel("downloadable");
    await expect(createNanoEngine()).rejects.toThrow();
  });

  it("creates one base session and clones per run", async () => {
    const model = installModel("available");
    const engine = await createNanoEngine();
    expect(engine.id).toBe("nano");
    const task = await engine.createTask(spec);
    expect(model.create).toHaveBeenCalledTimes(1);
    const arg = model.create.mock.calls[0][0] as { initialPrompts: { role: string; content: string }[] };
    expect(arg.initialPrompts).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "a" },
      { role: "assistant", content: "A" },
      { role: "user", content: "b" },
      { role: "assistant", content: "B" },
    ]);
    const base = (await model.create.mock.results[0].value) as FakeSession;
    const c1 = makeSession();
    const c2 = makeSession();
    base.clone.mockResolvedValueOnce(c1).mockResolvedValueOnce(c2);
    expect(await task.run("x", {})).toBe("ok");
    await task.run("y", {});
    expect(base.clone).toHaveBeenCalledTimes(2);
    expect(c1.destroy).toHaveBeenCalledTimes(1);
    expect(c2.destroy).toHaveBeenCalledTimes(1);
    expect(base.destroy).not.toHaveBeenCalled();
  });

  it("omits the schema from the input when inlineSchema is false", async () => {
    const model = installModel("available");
    const task = await (await createNanoEngine()).createTask(spec);
    const base = (await model.create.mock.results[0].value) as FakeSession;
    const clone = makeSession();
    base.clone.mockResolvedValueOnce(clone);
    const schema = { type: "object" };
    await task.run("x", schema, { inlineSchema: false });
    expect(clone.prompt).toHaveBeenCalledWith(
      "x",
      expect.objectContaining({ responseConstraint: schema, omitResponseConstraintInput: true }),
    );
  });

  it("rebuilds the base once on QuotaExceededError and retries", async () => {
    const model = installModel("available");
    const task = await (await createNanoEngine()).createTask(spec);
    const base1 = (await model.create.mock.results[0].value) as FakeSession;
    const overflow = makeSession(async () => {
      throw new DOMException("full", "QuotaExceededError");
    });
    base1.clone.mockResolvedValueOnce(overflow);
    const result = await task.run("x", {});
    expect(result).toBe("ok");
    expect(model.create).toHaveBeenCalledTimes(2);
    expect(base1.destroy).toHaveBeenCalledTimes(1);
    expect(overflow.destroy).toHaveBeenCalledTimes(1);
  });

  it("throws ContextOverflow on a second overflow", async () => {
    const model = installModel("available");
    const task = await (await createNanoEngine()).createTask(spec);
    const base1 = (await model.create.mock.results[0].value) as FakeSession;
    const failing = () =>
      makeSession(async () => {
        throw new DOMException("full", "QuotaExceededError");
      });
    base1.clone.mockResolvedValueOnce(failing());
    // second base is created lazily by the fake; make its clone overflow too
    const origCreate = model.create.getMockImplementation()!;
    model.create.mockImplementationOnce(async () => {
      const s = (await origCreate()) as FakeSession;
      s.clone.mockResolvedValueOnce(failing());
      return s;
    });
    const err = await task.run("x", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe("ContextOverflow");
  });

  it("dispose destroys base sessions", async () => {
    const model = installModel("available");
    const engine = await createNanoEngine();
    await engine.createTask(spec);
    await engine.createTask({ ...spec, id: "u" });
    const bases = await Promise.all(model.create.mock.results.map((r) => r.value as Promise<FakeSession>));
    engine.dispose();
    for (const b of bases) expect(b.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("startNanoDownload", () => {
  it("forwards downloadprogress and returns the fresh status", async () => {
    const session = makeSession();
    let available = false;
    const model = {
      availability: vi.fn(async () => (available ? "available" : "downloadable")),
      create: vi.fn(async (opts: { monitor: (m: EventTarget) => void }) => {
        const target = new EventTarget();
        opts.monitor(target);
        for (const loaded of [0.25, 1]) {
          target.dispatchEvent(Object.assign(new Event("downloadprogress"), { loaded }));
        }
        available = true;
        return session;
      }),
    };
    setGlobal(model);
    const seen: number[] = [];
    const status = await startNanoDownload((f) => seen.push(f));
    expect(seen).toEqual([0.25, 1]);
    expect(session.destroy).toHaveBeenCalledTimes(1);
    expect(status).toEqual({ state: "available" });
  });
});
