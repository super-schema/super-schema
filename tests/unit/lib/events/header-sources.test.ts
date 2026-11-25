// tests/unit/lib/events/header-sources.test.ts
import { describe, expect, it } from "vitest";
import { describeHeaderSource, readHeaderSources, resolvedSpecHasHeaderSources, splitHeaderSources } from "@/lib/events/header-sources";

describe("readHeaderSources", () => {
  it("accepts every source kind", () => {
    const input = {
      tenantId: { kind: "payload", pointer: "/tenantId" },
      id: { kind: "cloudevents", attribute: "id" },
      trace: { kind: "supplier", name: "traceId" },
      version: { kind: "constant", value: "1" },
    };
    const r = readHeaderSources(input, "/x");
    expect(r.sources).toEqual(input);
    expect(r.problems).toEqual([]);
  });

  it("drops caller entries (absent = caller)", () => {
    const r = readHeaderSources({ caller: { kind: "caller" } }, "/x");
    expect(r.sources).toEqual({});
    expect(r.problems).toEqual([]);
  });

  it("keeps caller entries for a message's overrides, where caller clears a trait's source", () => {
    const r = readHeaderSources({ id: { kind: "caller" } }, "/x", { keepCaller: true });
    expect(r.sources).toEqual({ id: { kind: "caller" } });
    expect(r.problems).toEqual([]);
  });

  it.each([
    ["an array", []],
    ["an unknown kind", { a: { kind: "nope" } }],
    ["an empty pointer", { a: { kind: "payload", pointer: "" } }],
    ["a pointer without a leading slash", { a: { kind: "payload", pointer: "tenantId" } }],
    ["an unknown CloudEvents attribute", { a: { kind: "cloudevents", attribute: "bogus" } }],
    ["a CloudEvents attribute that differs from the header name", { tenantId: { kind: "cloudevents", attribute: "id" } }],
    ["a supplier name starting with a digit", { a: { kind: "supplier", name: "1x" } }],
    ["a non-string constant", { a: { kind: "constant", value: 1 } }],
    ["a source that is not an object", { a: "payload" }],
  ])("reports one problem under the pointer for %s", (_label, value) => {
    const r = readHeaderSources(value, "/x");
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0].pointer.startsWith("/x")).toBe(true);
  });

  it("points at the offending header and escapes its name", () => {
    const r = readHeaderSources({ "a/b": { kind: "nope" } }, "/x");
    expect(r.problems[0].pointer).toBe("/x/a~1b");
  });

  it("keeps a header named __proto__ as an own entry", () => {
    const r = readHeaderSources(JSON.parse('{"__proto__":{"kind":"constant","value":"v"}}'), "/x");
    expect(Object.keys(r.sources)).toEqual(["__proto__"]);
  });
});

describe("splitHeaderSources", () => {
  it("removes the key from the spec and returns its sources", () => {
    const r = splitHeaderSources({ summary: "s", "x-header-sources": { id: { kind: "cloudevents", attribute: "id" } } }, "/t");
    expect(r.spec).toEqual({ summary: "s" });
    expect(r.sources.id.kind).toBe("cloudevents");
    expect(r.problems).toEqual([]);
  });

  it("returns the spec unchanged when there is no key", () => {
    expect(splitHeaderSources({ summary: "s" }, "/t")).toEqual({ spec: { summary: "s" }, sources: {}, problems: [] });
  });

  it("reports a malformed value at the key's pointer", () => {
    const r = splitHeaderSources({ "x-header-sources": [] }, "/t");
    expect(r.problems.map((p) => p.pointer)).toEqual(["/t/x-header-sources"]);
    expect(r.spec).toEqual({});
  });
});

describe("describeHeaderSource", () => {
  it("gives stable text per kind", () => {
    expect(describeHeaderSource({ kind: "payload", pointer: "/tenantId" })).toBe("payload /tenantId");
    expect(describeHeaderSource({ kind: "cloudevents", attribute: "type" })).toBe("cloudevents type");
    expect(describeHeaderSource({ kind: "supplier", name: "trace" })).toBe("supplier trace");
    expect(describeHeaderSource({ kind: "constant", value: "1.0" })).toBe('constant "1.0"');
    expect(describeHeaderSource({ kind: "caller" })).toBe("caller");
  });
});

describe("resolvedSpecHasHeaderSources", () => {
  it("finds a message override or a trait source, and tolerates any shape", () => {
    expect(resolvedSpecHasHeaderSources({ messages: [{ headerSources: { a: { kind: "supplier", name: "s" } } }], traits: [] })).toBe(true);
    expect(resolvedSpecHasHeaderSources({ messages: [{}], traits: [{ headerSources: { id: { kind: "cloudevents", attribute: "id" } } }] })).toBe(true);
    expect(resolvedSpecHasHeaderSources({ messages: [{ headerSources: {} }], traits: [{}] })).toBe(false);
    expect(resolvedSpecHasHeaderSources(null)).toBe(false);
    expect(resolvedSpecHasHeaderSources({ messages: "x" })).toBe(false);
  });
});
