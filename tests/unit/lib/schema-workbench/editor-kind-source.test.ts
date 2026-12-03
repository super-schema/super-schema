import { describe, expect, it } from "vitest";
import { editorKindFor, editorKindForPath, sameKind } from "@/lib/schema-workbench/editor-kind";

describe("editorKindForPath", () => {
  it("keeps JSON (Avro schemas too) and YAML on their own editors", () => {
    for (const p of ["a.json", "x/schema.avsc", "tsconfig.jsonc"]) expect(editorKindForPath(p), p).toEqual({ kind: "codemirror", language: "json" });
    for (const p of ["a.yaml", "b/c.yml"]) expect(editorKindForPath(p), p).toEqual({ kind: "codemirror", language: "yaml" });
  });

  it("keeps TypeSpec on the coloured layer, which CodeMirror has no grammar for", () => {
    expect(editorKindForPath("main.tsp")).toEqual({ kind: "overlay", highlight: "code" });
  });

  it("hands every other file to CodeMirror by its name, without sniffing the text", () => {
    for (const p of ["src/A.java", "a.py", "pom.xml", "Dockerfile", "build.gradle", "a.toml", "a.proto", "a.sql", "notes.txt"]) {
      expect(editorKindForPath(p), p).toEqual({ kind: "codemirror", language: "text", filename: p });
    }
  });
});

describe("editorKindFor", () => {
  it("still sniffs schema text without a file name", () => {
    expect(editorKindFor("protobuf", "message A {}")).toEqual({ kind: "overlay", highlight: "code" });
    expect(editorKindFor(null, '{"a": 1}')).toEqual({ kind: "codemirror", language: "json" });
  });
});

describe("sameKind", () => {
  it("tells named files apart", () => {
    expect(sameKind(editorKindForPath("A.java"), editorKindForPath("A.java"))).toBe(true);
    expect(sameKind(editorKindForPath("A.java"), editorKindForPath("a.py"))).toBe(false);
    expect(sameKind(editorKindForPath("a.json"), { kind: "codemirror", language: "json" })).toBe(true);
    expect(sameKind(editorKindForPath("a.tsp"), editorKindForPath("A.java"))).toBe(false);
  });
});
