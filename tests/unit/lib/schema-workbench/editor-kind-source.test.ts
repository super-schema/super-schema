import { expect, it } from "vitest";
import { editorKindFor } from "@/lib/schema-workbench/editor-kind";

it("highlights generated source files as code, even when they start with a brace or are empty", () => {
  expect(editorKindFor("source-code", "package com.acme;\nclass A {}")).toEqual({ kind: "overlay", highlight: "code" });
  expect(editorKindFor("source-code", "{\n  const a = 1;\n}")).toEqual({ kind: "overlay", highlight: "code" });
  expect(editorKindFor("source-code", "# Title\n")).toEqual({ kind: "overlay", highlight: "code" });
});
