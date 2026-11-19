/** A folder in the PR file tree. `name` may hold several segments (`src/main/java`) when single-folder chains are compacted. */
export type FileTreeFolder = { kind: "folder"; name: string; path: string; children: FileTreeNode[]; fileCount: number };
export type FileTreeFile = { kind: "file"; name: string; path: string };
export type FileTreeNode = FileTreeFolder | FileTreeFile;

/**
 * GitHub-style file tree of `paths` below `root` (a folder prefix shared by every path, `""` for none): folders first, then
 * files, both by name; a folder whose only child is a folder is merged into it (`a/b/c`) unless `keep(path)` asks to show it alone.
 */
export function buildFileTree(paths: readonly string[], root = "", keep: (path: string) => boolean = () => false): FileTreeNode[] {
  const top: FileTreeFolder = { kind: "folder", name: "", path: root, children: [], fileCount: 0 };
  const folders = new Map<string, FileTreeFolder>([[root, top]]);
  for (const path of paths) {
    const parts = (root ? path.slice(root.length + 1) : path).split("/");
    let parent = top;
    parent.fileCount++;
    for (let i = 0; i < parts.length - 1; i++) {
      const folderPath = parent.path ? `${parent.path}/${parts[i]}` : parts[i];
      let folder = folders.get(folderPath);
      if (!folder) {
        folder = { kind: "folder", name: parts[i], path: folderPath, children: [], fileCount: 0 };
        folders.set(folderPath, folder);
        parent.children.push(folder);
      }
      folder.fileCount++;
      parent = folder;
    }
    parent.children.push({ kind: "file", name: parts.at(-1)!, path });
  }
  return finish(top.children, keep);
}

function finish(nodes: FileTreeNode[], keep: (path: string) => boolean): FileTreeNode[] {
  return nodes.map((node) => {
    if (node.kind === "file") return node;
    let folder = node;
    while (!keep(folder.path) && folder.children.length === 1 && folder.children[0].kind === "folder") {
      const only: FileTreeFolder = folder.children[0];
      folder = { ...only, name: `${folder.name}/${only.name}` };
    }
    return { ...folder, children: finish(folder.children, keep) };
  }).sort((a, b) => a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Keeps files for which `show(path)` holds and the folders that still contain one, with recounted file totals. */
export function filterFileTree(nodes: readonly FileTreeNode[], show: (path: string) => boolean): FileTreeNode[] {
  return nodes.flatMap((node): FileTreeNode[] => {
    if (node.kind === "file") return show(node.path) ? [node] : [];
    const children = filterFileTree(node.children, show);
    return children.length ? [{ ...node, children, fileCount: countFiles(children) }] : [];
  });
}

const countFiles = (nodes: readonly FileTreeNode[]): number => nodes.reduce((n, c) => n + (c.kind === "file" ? 1 : c.fileCount), 0);
