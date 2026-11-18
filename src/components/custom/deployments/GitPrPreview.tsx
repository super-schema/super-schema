"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Copy from "lucide-react/icons/copy";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { fileDiff } from "@/lib/deployments/file-diff";
import { groupPlanFiles, isGeneratorGroup, sourceFormatFor } from "@/lib/deployments/file-groups";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import ChevronRight from "lucide-react/icons/chevron-right";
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
  const groups = useMemo(() => groupPlanFiles(files), [files]);
  const generated = groups.filter(isGeneratorGroup);
  const generatedCount = generated.reduce((n, g) => n + g.files.length, 0);
  const common = commonDirectory(files.map((f) => f.path));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => Object.fromEntries(groups.map((g) => [g.key, g.files.length > 50])));
  const [filter, setFilter] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const statusOf = (p: string) => plan.fileChanges?.find((entry) => entry.path === p)?.status;
  const visible = (file: { path: string }) => (!filter.trim() || file.path.toLowerCase().includes(filter.trim().toLowerCase())) && (!changedOnly || statusOf(file.path) !== "unchanged");
  return <div className="flex min-w-0 flex-col gap-4" data-testid="git-pr-preview">
    <div className="flex min-w-0 flex-col gap-2"><p className="break-words text-sm font-medium" data-testid="git-preview-title">{plan.settings.title}</p><p className="break-all text-sm text-muted-foreground">{plan.connectionConfig.url}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Badge variant="outline">{plan.connectionConfig.baseBranch}</Badge><span>←</span><span className="break-all font-mono">{plan.branch}</span><span>Base {plan.baseSha?.slice(0, 12)}</span>{generated.length ? <span>{`${files.length} files${count !== undefined ? ` · ${count} changed` : ""} · schema ${files.length - generatedCount} · generated ${generatedCount} (${generated.length} ${generated.length === 1 ? "generator" : "generators"})`}</span> : <span>{files.length} files{count !== undefined ? ` · ${count} changed` : ""}</span>}</div>
    </div>
    {!files.length ? <p role="alert" className="text-sm text-destructive">The Git preview has no prepared files. Validate the workflow again.</p> : <div className="grid min-w-0 overflow-hidden rounded-lg border border-border lg:grid-cols-[minmax(14rem,0.35fr)_minmax(0,1fr)]">
      <nav aria-label="Files in Git PR" className="flex min-w-0 flex-col gap-2 border-b border-border bg-muted/15 p-2 lg:border-r lg:border-b-0">
        {common && <p className="break-all px-1 font-mono text-[11px] text-muted-foreground" title="Common folder of every file in this PR">{common}/</p>}
        {(generated.length > 0 || files.length > 10) && <div className="flex flex-col gap-1.5 px-1">
          <Input aria-label="Filter paths" placeholder="Filter paths…" className="h-7 text-xs" value={filter} onChange={(e) => setFilter(e.target.value)} />
          {plan.fileChanges && <label className="flex items-center gap-2 text-xs text-muted-foreground"><Checkbox checked={changedOnly} onChange={(e) => setChangedOnly(e.target.checked)} />Changed only</label>}
        </div>}
        <ul className="flex max-h-[32rem] flex-col gap-1 overflow-y-auto">{groups.map((group) => {
          const shown = group.files.filter(visible);
          if (!shown.length && groups.length > 1) return null;
          const open = !collapsed[group.key] || !!filter.trim();
          return <li key={group.key} className="flex min-w-0 flex-col gap-1">
            {groups.length > 1 && <Button variant="ghost" size="sm" className="h-auto justify-start gap-1 px-1 py-1 text-left text-xs font-semibold whitespace-normal" aria-expanded={open} onClick={() => setCollapsed((c) => ({ ...c, [group.key]: open }))}><ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} aria-hidden="true" />{group.label} — {group.files.length}</Button>}
            {open && <ul className="flex flex-col gap-1">{shown.map((file) => {
              const status = statusOf(file.path);
              return <li key={file.path}><Button variant={file.path === selected?.path ? "outline" : "ghost"} className="h-auto w-full min-w-0 justify-start py-2 whitespace-normal" aria-current={file.path === selected?.path ? "true" : undefined} onClick={() => setPath(file.path)}><span className="flex min-w-0 flex-1 flex-col items-start gap-1"><span className="break-all text-left font-mono text-xs">{common ? file.path.slice(common.length + 1) : file.path}</span><Badge variant={status === "added" ? "success" : status === "modified" ? "warning" : "outline"}>{status ?? "planned"}</Badge></span></Button></li>;
            })}</ul>}
          </li>;
        })}</ul>
      </nav>
      {selected && <div className="flex min-w-0 flex-col gap-3 p-3">
        <div className="flex min-w-0 items-start justify-between gap-2"><p className="min-w-0 break-all font-mono text-xs" data-testid="git-selected-path">{selected.path}</p><Button variant="ghost" size="sm" onClick={async () => { try { await navigator.clipboard.writeText(selected.content); toast.success("File content copied"); } catch { toast.error("Could not copy file content"); } }}><Copy data-icon="inline-start" />Copy</Button></div>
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
