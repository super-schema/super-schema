import { describe, expect, it } from "vitest";
import { buildFileTree, filterFileTree, type FileTreeNode } from "@/lib/deployments/file-tree";

const shape = (nodes: FileTreeNode[]): unknown[] => nodes.map((n) => n.kind === "file" ? n.name : { [`${n.name} (${n.fileCount})`]: shape(n.children) });

describe("buildFileTree", () => {
  const paths = ["v1/b.yaml", "v1/a.yaml", "v1/generated/code/src/main/java/A.java", "v1/generated/code/src/main/java/B.java", "v1/generated/ts/M.ts", "v1/file10.txt", "v1/file2.txt"];
  it("nests folders first, sorts naturally and compacts single-folder chains", () => {
    expect(shape(buildFileTree(paths, "v1"))).toEqual([
      { "generated (3)": [{ "code/src/main/java (2)": ["A.java", "B.java"] }, { "ts (1)": ["M.ts"] }] },
      "a.yaml", "b.yaml", "file2.txt", "file10.txt",
    ]);
  });
  it("keeps a requested folder on its own row and uses full paths", () => {
    const tree = buildFileTree(paths, "v1", (p) => p === "v1/generated/code");
    expect(shape(tree)[0]).toEqual({ "generated (3)": [{ "code (2)": [{ "src/main/java (2)": ["A.java", "B.java"] }] }, { "ts (1)": ["M.ts"] }] });
    const code = (tree[0] as Extract<FileTreeNode, { kind: "folder" }>).children[0];
    expect(code.path).toBe("v1/generated/code");
  });
  it("works without a root", () => {
    expect(shape(buildFileTree(["a/x", "b"]))).toEqual([{ "a (1)": ["x"] }, "b"]);
  });
});

describe("filterFileTree", () => {
  it("drops empty folders and recounts", () => {
    const tree = buildFileTree(["v/a/x.ts", "v/a/y.java", "v/b/z.java"], "v");
    expect(shape(filterFileTree(tree, (p) => p.endsWith(".ts")))).toEqual([{ "a (1)": ["x.ts"] }]);
  });
});
