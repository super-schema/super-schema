"use client";

import { useEffect, useMemo, useState } from "react";
import Loader2 from "lucide-react/icons/loader-circle";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { FileDiffTable, MAX_DIFF_ROWS } from "@/components/custom/deployments/FileDiffTable";
import { fileDiff } from "@/lib/deployments/file-diff";
import type { PromotionBoard } from "@/lib/deployments/promotion-board";
import { compareEventEnvironmentsAction } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-deployment-actions";

type Comparison = { a: string | null; b: string | null; files: { path: string; a: string | null; b: string | null }[] };

/**
 * Two environments side by side: the versions (by delivered label) one has and the other lacks, read off the board, and the file diff
 * between the newest version recorded on each, read on the server because the board carries no file contents. The diff reads from A to B.
 */
export function CompareEnvironments({ eventId, productId, board, onClose }: { eventId: string; productId: string; board: PromotionBoard; onClose: () => void }) {
  const names = board.columns.map((c) => c.environment);
  const [a, setA] = useState(names.at(-2) ?? names[0] ?? "");
  const [b, setB] = useState(names.at(-1) ?? "");
  // Versions are matched by sequence, not label: the label is what was delivered to each environment (a snapshot on dev, the release on staging).
  const { onlyA, onlyB } = useMemo(() => {
    const cards = (environment: string) => board.columns.find((c) => c.environment === environment)?.cards ?? [];
    const lacking = (from: string, other: string) => {
      const have = new Set(cards(other).map((card) => card.sequence));
      return cards(from).filter((card) => !have.has(card.sequence)).map((card) => card.label);
    };
    return { onlyA: lacking(a, b), onlyB: lacking(b, a) };
  }, [board, a, b]);

  const [result, setResult] = useState<{ key: string; comparison: Comparison } | { key: string; error: string } | null>(null);
  const key = `${a}\n${b}`;
  const same = a === b;
  useEffect(() => {
    if (same) return;
    // An answer for a pair the user has since changed is dropped, never shown under the new selection.
    let cancelled = false;
    void compareEventEnvironmentsAction(eventId, productId, { workflowId: board.workflowId, a, b })
      .then((r) => { if (!cancelled) setResult("error" in r ? { key, error: r.error } : { key, comparison: r.data }); })
      .catch(() => { if (!cancelled) setResult({ key, error: "The comparison failed. Try again." }); });
    return () => { cancelled = true; };
  }, [eventId, productId, board.workflowId, a, b, key, same]);
  const current = result?.key === key ? result : null;

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-5xl max-h-[90vh] overflow-y-auto" data-testid="compare-environments">
      <DialogHeader>
        <DialogTitle>Compare environments</DialogTitle>
        <DialogDescription>The versions each environment has, and the files that differ between the newest of each.</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">A<NativeSelect value={a} onChange={(e) => setA(e.target.value)}>{names.map((n) => <option key={n} value={n}>{n}</option>)}</NativeSelect></label>
        <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">B<NativeSelect value={b} onChange={(e) => setB(e.target.value)}>{names.map((n) => <option key={n} value={n}>{n}</option>)}</NativeSelect></label>
      </div>
      {same ? <p className="text-sm text-muted-foreground">Choose two different environments.</p> : <>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <VersionList testId="compare-only-a" title={`On ${a}, not on ${b}`} labels={onlyA} />
        <VersionList testId="compare-only-b" title={`On ${b}, not on ${a}`} labels={onlyB} />
      </div>
      <section className="flex min-w-0 flex-col gap-3" aria-label="File differences">
        {!current ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Comparing…</p>
          : "error" in current ? <p role="alert" className="text-sm text-destructive">{current.error}</p>
          : <>
            <p className="text-sm font-medium">{current.comparison.a ?? "Nothing"} on {a} → {current.comparison.b ?? "nothing"} on {b}</p>
            {current.comparison.files.length === 0 && <p className="text-sm text-muted-foreground">No files differ.</p>}
            {current.comparison.files.map((file) => <FileChange key={file.path} file={file} />)}
          </>}
      </section>
      </>}
    </DialogContent>
  </Dialog>;
}

function VersionList({ testId, title, labels }: { testId: string; title: string; labels: string[] }) {
  return <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
    <p className="text-xs font-medium text-muted-foreground">{title}</p>
    {labels.length ? <ul className="flex flex-wrap gap-1.5">{labels.map((label) => <li key={label} className="rounded-full border border-border px-2 py-0.5 font-mono text-xs">{label}</li>)}</ul>
      : <p className="text-xs text-muted-foreground">None</p>}
  </div>;
}

function FileChange({ file }: { file: { path: string; a: string | null; b: string | null } }) {
  const diff = useMemo(() => fileDiff(file.a ?? "", file.b ?? ""), [file.a, file.b]);
  const state = file.a === null ? "only on B" : file.b === null ? "only on A" : "differs";
  return <div className="flex min-w-0 flex-col gap-1">
    <p className="flex min-w-0 flex-wrap items-baseline gap-2"><span className="break-all font-mono text-xs">{file.path}</span><span className="text-xs text-muted-foreground">{state}</span></p>
    {diff
      ? <><FileDiffTable path={file.path} before={file.a ?? ""} after={file.b ?? ""} diff={diff} />{diff.length > MAX_DIFF_ROWS && <p className="text-xs text-muted-foreground">Showing the first 2,000 diff lines.</p>}</>
      : <p className="text-xs text-muted-foreground">This file is too large to diff here.</p>}
  </div>;
}
