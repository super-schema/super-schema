"use client";

import { useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Copy from "lucide-react/icons/copy";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { fileDiff } from "@/lib/deployments/file-diff";
import { generatorFolders, groupPlanFiles, isGeneratorGroup, sourceFormatFor } from "@/lib/deployments/file-groups";
import { buildFileTree, filterFileTree, type FileTreeFolder, type FileTreeNode } from "@/lib/deployments/file-tree";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import ChevronRight from "lucide-react/icons/chevron-right";
import FileIcon from "lucide-react/icons/file";
import Folder from "lucide-react/icons/folder";
import FolderOpen from "lucide-react/icons/folder-open";
import SquareDot from "lucide-react/icons/square-dot";
import SquarePlus from "lucide-react/icons/square-plus";
import type { PreparedPlan } from "@/lib/deployments/contracts";

const DetailPanel = dynamic(() => import("@/components/custom/SchemaWorkbench/DetailPanel").then((module) => module.DetailPanel), { loading: () => <p role="status" className="p-4 text-sm text-muted-foreground">Loading file content…</p> });
const unchanged = () => undefined;

export function GitPrPreview({ plan }: { plan: PreparedPlan }) {
  const files = useMemo(() => plan.files ?? [], [plan.files]);
  const [path, setPath] = useState(() => plan.fileChanges?.find((f) => f.status !== "unchanged")?.path ?? files[0]?.path ?? "");
  const selected = files.find((file) => file.path === path) ?? files[0];
  const change = plan.fileChanges?.find((file) => file.path === selected?.path);
  const diff = useMemo(() => selected && change ? fileDiff(change.before ?? "", selected.content) : null, [selected, change]);
  const count = plan.fileChanges?.filter((file) => file.status !== "unchanged").length;
  const deleted = useMemo(() => plan.fileChanges?.filter((file) => file.status === "deleted").map((file) => file.path) ?? [], [plan.fileChanges]);
  const groups = useMemo(() => groupPlanFiles(files), [files]);
  const generated = groups.filter(isGeneratorGroup);
  const generatedCount = generated.reduce((n, g) => n + g.files.length, 0);
  const common = commonDirectory(files.map((f) => f.path));
  const generatorDirs = useMemo(() => generatorFolders(files), [files]);
  const tree = useMemo(() => buildFileTree(files.map((f) => f.path), common, (p) => generatorDirs.has(p)), [files, common, generatorDirs]);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const statuses = useMemo(() => new Map(plan.fileChanges?.map((entry) => [entry.path, entry.status])), [plan.fileChanges]);
  const query = filter.trim().toLowerCase();
  const shownTree = useMemo(() => query || changedOnly ? filterFileTree(tree, (p) => (!query || p.toLowerCase().includes(query)) && (!changedOnly || statuses.get(p) !== "unchanged")) : tree, [tree, query, changedOnly, statuses]);
  // Large folders start closed unless they hold the selected file; a filter opens every folder so matches are visible.
  const isOpen = (folder: FileTreeFolder) => !!query || (toggled[folder.path] ?? !(folder.fileCount > 50 && !selected?.path.startsWith(`${folder.path}/`)));
  const renderNode = (node: FileTreeNode, depth: number): ReactNode => {
    const indent = { paddingLeft: `${depth * 0.625 + 0.25}rem` };
    if (node.kind === "folder") {
      const open = isOpen(node);
      const generator = generatorDirs.get(node.path);
      return <li key={node.path} className="flex min-w-0 flex-col">
        <Button variant="ghost" size="sm" className="h-7 w-full min-w-0 justify-start gap-1 pr-1 text-xs font-normal aria-expanded:bg-transparent hover:aria-expanded:bg-muted dark:hover:aria-expanded:bg-muted/50" style={indent} aria-expanded={open} title={node.path} onClick={() => setToggled((t) => ({ ...t, [node.path]: !open }))}>
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden="true" />
          {open ? <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <span className="min-w-0 truncate font-mono">{node.name}</span>
          {generator && <span className="min-w-0 truncate text-[10px] text-muted-foreground" title={generator}>{generator}</span>}
          <span className="ml-auto shrink-0 pl-1 text-[10px] text-muted-foreground">{node.fileCount}</span>
        </Button>
        {open && <ul className="flex flex-col">{node.children.map((child) => renderNode(child, depth + 1))}</ul>}
      </li>;
    }
    const status = statuses.get(node.path);
    const current = node.path === selected?.path;
    return <li key={node.path} className="min-w-0">
      <Button variant="ghost" size="sm" className={cn("h-7 w-full min-w-0 justify-start gap-1 pr-1 text-xs font-normal", current && "bg-accent text-accent-foreground")} style={indent} aria-current={current ? "true" : undefined} title={node.path} onClick={() => setPath(node.path)}>
        <span className="size-3.5 shrink-0" aria-hidden="true" />
        <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 truncate font-mono">{node.name}</span>
        <StatusIcon status={status} />
      </Button>
    </li>;
  };
  return <div className="flex min-w-0 flex-col gap-4" data-testid="git-pr-preview">
    <div className="flex min-w-0 flex-col gap-2"><p className="break-words text-sm font-medium" data-testid="git-preview-title">{plan.settings.title}</p><p className="break-all text-sm text-muted-foreground">{plan.connectionConfig.url}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Badge variant="outline">{plan.connectionConfig.baseBranch}</Badge><span>←</span><span className="break-all font-mono">{plan.branch}</span><span>Base {plan.baseSha?.slice(0, 12)}</span>{generated.length ? <span>{`${files.length} files${count !== undefined ? ` · ${count} changed` : ""} · schema ${files.length - generatedCount} · generated ${generatedCount} (${generated.length} ${generated.length === 1 ? "generator" : "generators"})`}</span> : <span>{files.length} files{count !== undefined ? ` · ${count} changed` : ""}</span>}</div>
    </div>
    {plan.codegenSkipped && <p role="status" data-testid="git-codegen-skipped" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-foreground">{plan.codegenSkipped}. You can still create the PR.</p>}
    {!files.length ? <p role="alert" className="text-sm text-destructive">The Git preview has no prepared files. Validate the workflow again.</p> : <div className="grid min-w-0 overflow-hidden rounded-lg border border-border lg:grid-cols-[minmax(18rem,0.42fr)_minmax(0,1fr)]">
      <nav aria-label="Files in Git PR" className="flex min-w-0 flex-col gap-2 border-b border-border bg-muted/15 p-2 lg:border-r lg:border-b-0">
        {common && <p className="px-1 font-mono text-[11px] leading-snug text-muted-foreground" title="Common folder of every file in this PR" data-testid="git-tree-root"><PathText path={`${common}/`} /></p>}
        {files.length > 10 && <div className="flex flex-col gap-1.5 px-1">
          <Input aria-label="Filter paths" placeholder="Filter paths…" className="h-7 text-xs" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {plan.fileChanges && <label className="flex items-center gap-2 text-xs text-muted-foreground"><Checkbox checked={changedOnly} onChange={(e) => setChangedOnly(e.target.checked)} />Changed only</label>}
        </div>}
        {shownTree.length ? <ul className="flex max-h-[36rem] flex-col overflow-y-auto" data-testid="git-file-tree">{shownTree.map((node) => renderNode(node, 0))}</ul> : <p className="px-1 text-xs text-muted-foreground">No files match.</p>}
      </nav>
      {selected && <div className="flex min-w-0 flex-col gap-3 p-3">
        <div className="flex min-w-0 items-start justify-between gap-2"><p className="min-w-0 font-mono text-xs" data-testid="git-selected-path" title={selected.path}><PathText path={selected.path} emphasizeName /></p><Button variant="ghost" size="sm" onClick={async () => { try { await navigator.clipboard.writeText(selected.content); toast.success("File content copied"); } catch { toast.error("Could not copy file content"); } }}><Copy data-icon="inline-start" />Copy</Button></div>
        <Tabs defaultValue="content" className="min-w-0"><TabsList variant="line" aria-label="File preview"><TabsTrigger value="content">Content</TabsTrigger><TabsTrigger value="changes" disabled={!change}>Changes</TabsTrigger></TabsList>
          <TabsContent value="content"><DetailPanel key={selected.path} label="Proposed file content" value={selected.content} onChange={unchanged} readOnly format={sourceFormatFor(selected.path)} /></TabsContent>
          <TabsContent value="changes" className="min-w-0">
            {change && diff ? <>
              <div className="max-h-[32rem] min-w-0 overflow-auto rounded-md border border-border" data-testid="git-file-diff"><table className="w-full border-collapse font-mono text-xs"><tbody>{diff.slice(0, 2000).map((line, index) => <tr key={index} className={cn(line.kind === "added" && "bg-success/10", line.kind === "removed" && "bg-destructive/10")}><td className="w-10 px-2 text-right text-muted-foreground select-none">{line.oldLine}</td><td className="w-10 px-2 text-right text-muted-foreground select-none">{line.newLine}</td><td className="w-4 text-center select-none">{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</td><td><pre className="whitespace-pre px-2">{line.text || " "}</pre></td></tr>)}</tbody></table></div>
              {diff.length > 2000 && <p className="mt-2 text-xs text-muted-foreground">Showing the first 2,000 diff lines. Content contains the complete proposed file.</p>}
              {change.status === "modified" && !diff.some((line) => line.kind !== "context") && <p className="mt-2 text-xs text-muted-foreground">The final newline changed. Content and Copy preserve the exact proposed file.</p>}
            </> : <p className="text-sm text-muted-foreground">This file is too large for an inline diff. Content contains the complete proposed file.</p>}
          </TabsContent>
        </Tabs>
      </div>}
    </div>}
    {!!deleted.length && <details data-testid="git-deleted-files" open={deleted.length <= 10}><summary className="cursor-pointer text-sm">{`Removed from the snapshot: ${deleted.length} ${deleted.length === 1 ? "file" : "files"}`}</summary><ul className="mt-2 flex flex-col gap-0.5 font-mono text-xs text-muted-foreground">{deleted.map((p) => <li key={p} className="break-all"><PathText path={p} /></li>)}</ul></details>}
    {count === 0 && <p role="status" className="text-sm text-muted-foreground">No file changes against the selected base commit.</p>}
    <details><summary className="cursor-pointer text-sm text-muted-foreground">Validation details</summary><ul className="mt-2 list-inside list-disc text-xs text-muted-foreground">{plan.validation.map((entry) => <li key={entry}>{entry}</li>)}</ul></details>
  </div>;
}

/** Longest folder shared by every path (whole segments), so long version roots are shown once. */
function commonDirectory(paths: string[]): string {
  if (paths.length < 2) return "";
  const split = paths.map((p) => p.split("/").slice(0, -1));
  const first = split[0];
  let n = 0;
  while (n < first.length && split.every((parts) => parts[n] === first[n])) n++;
  return first.slice(0, n).join("/");
}

/** A path that wraps only at `/` boundaries; the file name can be emphasised so it stands out from its folders. */
function PathText({ path, emphasizeName = false }: { path: string; emphasizeName?: boolean }) {
  const parts = path.split("/");
  const name = parts.pop() ?? "";
  return <>{parts.map((part, i) => <span key={i} className={emphasizeName ? "text-muted-foreground" : undefined}>{part}/<wbr /></span>)}<span className={emphasizeName ? "font-semibold text-foreground" : undefined}>{name}</span></>;
}

function StatusIcon({ status }: { status?: NonNullable<PreparedPlan["fileChanges"]>[number]["status"] }) {
  if (status === "added") return <span className="ml-auto flex shrink-0 pl-1" title="Added"><SquarePlus className="size-3.5 text-success" aria-hidden="true" /><span className="sr-only">added</span></span>;
  if (status === "modified") return <span className="ml-auto flex shrink-0 pl-1" title="Modified"><SquareDot className="size-3.5 text-warning" aria-hidden="true" /><span className="sr-only">modified</span></span>;
  return null;
}
