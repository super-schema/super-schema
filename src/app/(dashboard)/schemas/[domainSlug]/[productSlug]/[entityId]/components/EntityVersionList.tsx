"use client";

import { useState } from "react";
import { GitCompare, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { formatDateTime } from "@/lib/date-format";
import type { EntityVersionComparison, EntityVersionSummary } from "@/lib/entity-versioning/types";
import { CompatibilityBadge, CompatibilityReportView, rowsOf } from "@/components/custom/compatibility/CompatibilityReportView";
import { FieldDiffTable } from "@/components/custom/compatibility/FieldDiffTable";

interface EntityVersionListProps {
  /** Newest first (as returned by listEntityVersionsAction). */
  versions: EntityVersionSummary[];
  /** Compares two versions (from → to). Absent: no compare control. */
  onCompare?: (from: string, to: string) => Promise<{ success: true; comparison: EntityVersionComparison } | { error: string }>;
  /** Deprecates a released version, or withdraws it (`input` null). Absent: no deprecation control (read-only viewers). */
  onDeprecate?: (label: string, input: { sunset?: string; reason?: string } | null) => Promise<{ success: true } | { error: string }>;
}

/** Deprecate one released version: an optional sunset date and reason. */
function DeprecateVersion({ label, onDeprecate, onDone }: { label: string; onDeprecate: NonNullable<EntityVersionListProps["onDeprecate"]>; onDone: () => void }) {
  const [sunset, setSunset] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    const answer = await onDeprecate(label, { ...(sunset ? { sunset } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) });
    setSaving(false);
    if ("error" in answer) { setError(answer.error); return; }
    onDone();
  }
  return (
    <div className="mt-space-2 flex flex-wrap items-end gap-space-2" data-testid="version-deprecate-form">
      <label className="flex flex-col gap-1 text-caption text-muted-foreground">
        Sunset date (optional)
        <Input id={`version-sunset-${label}`} type="date" value={sunset} onChange={(e) => setSunset(e.target.value)} className="h-8 w-40" data-testid="version-sunset" />
      </label>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-caption text-muted-foreground">
        Reason (optional)
        <Input id={`version-reason-${label}`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className="h-8" data-testid="version-deprecate-reason" />
      </label>
      <Button type="button" size="sm" onClick={() => void save()} disabled={saving} data-testid="version-deprecate-save">Deprecate v{label}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onDone} disabled={saving}>Cancel</Button>
      {error && <p role="alert" className="w-full text-caption text-destructive">{error}</p>}
    </div>
  );
}

/** Compare any two versions: what changed field by field, and the bump that change carries. */
function CompareVersions({ versions, onCompare }: { versions: EntityVersionSummary[]; onCompare: NonNullable<EntityVersionListProps["onCompare"]> }) {
  const labels = versions.map((v) => v.label);
  const [from, setFrom] = useState(labels[1] ?? labels[0]);
  const [to, setTo] = useState(labels[0]);
  const [result, setResult] = useState<EntityVersionComparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function compare() {
    setLoading(true);
    setError(null);
    const answer = await onCompare(from, to);
    setLoading(false);
    if ("error" in answer) { setResult(null); setError(answer.error); return; }
    setResult(answer.comparison);
  }

  return (
    <section aria-label="Compare versions" data-testid="version-compare" className="flex flex-col gap-space-2 rounded-lg border border-border/50 p-space-3">
      <div className="flex flex-wrap items-end gap-space-2">
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          From
          <NativeSelect id="version-compare-from" data-testid="version-compare-from" value={from} onChange={(e) => setFrom(e.target.value)}>
            {labels.map((l) => <option key={l} value={l}>v{l}</option>)}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-caption text-muted-foreground">
          To
          <NativeSelect id="version-compare-to" data-testid="version-compare-to" value={to} onChange={(e) => setTo(e.target.value)}>
            {labels.map((l) => <option key={l} value={l}>v{l}</option>)}
          </NativeSelect>
        </label>
        <Button type="button" size="sm" variant="outline" onClick={() => void compare()} disabled={loading || from === to} data-testid="version-compare-run">
          {loading ? <Loader2 className="size-4 animate-spin" /> : <GitCompare className="size-4" />} Compare
        </Button>
      </div>
      {error && <p role="alert" className="text-caption text-destructive">{error}</p>}
      {result && (
        <div className="flex flex-col gap-space-2" data-testid="version-compare-result">
          <p className="text-caption text-muted-foreground">
            v{result.from} → v{result.to}: a <strong className="text-foreground">{result.bump}</strong> change
          </p>
          <FieldDiffTable diff={result.diff} />
          {result.reasons.length > 0 && (
            <ul className="list-disc pl-5 text-caption text-muted-foreground">
              {result.reasons.map((r, i) => <li key={`${i}-${r}`}>{r}</li>)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export function EntityVersionList({ versions, onCompare, onDeprecate }: EntityVersionListProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [deprecating, setDeprecating] = useState<string | null>(null);
  if (versions.length === 0) {
    return (
      <p className="text-body-small text-muted-foreground" data-testid="entity-version-list-empty">
        Not published yet. Publish to cut version 1.0.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-space-3">
      {onCompare && versions.length > 1 && <CompareVersions versions={versions} onCompare={onCompare} />}
      <ul className="space-y-space-2" data-testid="entity-version-list">
        {versions.map((v) => {
          const rows = rowsOf(v.compatibility?.formats);
          const incompatible = rows.some((r) => !r.report.compatible);
          return (
            <li key={v.id} data-testid="entity-version-item" data-label={v.label} className="rounded-lg border border-border/50 px-space-4 py-space-3">
              <div className="flex flex-wrap items-center justify-between gap-space-3">
                <div className="flex min-w-0 flex-wrap items-center gap-space-3">
                  <span data-testid="entity-version-label" className="font-mono text-body-small font-medium text-foreground">v{v.label}</span>
                  <Badge data-testid="entity-version-change-kind" variant="secondary">{v.changeKind}</Badge>
                  {rows.length > 0 && (
                    <button
                      type="button"
                      className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-expanded={open === v.id}
                      aria-label={`Compatibility of v${v.label}`}
                      onClick={() => setOpen(open === v.id ? null : v.id)}
                    >
                      {incompatible ? <CompatibilityBadge report={rows.find((r) => !r.report.compatible)!.report} /> : <CompatibilityBadge report={rows[0].report} />}
                    </button>
                  )}
                  {v.deprecation && (
                    <Badge variant="outline" data-testid="entity-version-deprecated" className="border-warning/40 text-warning" title={v.deprecation.reason}>
                      Deprecated{v.deprecation.sunset ? ` · sunset ${v.deprecation.sunset}` : ""}
                    </Badge>
                  )}
                  {v.changeSummary && <span data-testid="entity-version-summary" className="truncate text-caption text-muted-foreground">{v.changeSummary}</span>}
                  {onDeprecate && v.stage === "RELEASED" && (
                    v.deprecation ? (
                      <Button type="button" size="sm" variant="ghost" className="h-6 text-caption" data-testid="version-undeprecate" onClick={() => void onDeprecate(v.label, null)}>
                        Withdraw deprecation
                      </Button>
                    ) : deprecating !== v.id && (
                      <Button type="button" size="sm" variant="ghost" className="h-6 text-caption" data-testid="version-deprecate" onClick={() => setDeprecating(v.id)}>
                        Deprecate
                      </Button>
                    )
                  )}
                </div>
                <span className="shrink-0 text-caption text-muted-foreground">
                  {v.publishedByName ?? "Unknown"} · {formatDateTime(v.publishedAt)}
                </span>
              </div>
              {onDeprecate && deprecating === v.id && <DeprecateVersion label={v.label} onDeprecate={onDeprecate} onDone={() => setDeprecating(null)} />}
              {open === v.id && (
                <div className="mt-space-2" data-testid="entity-version-compatibility">
                  <CompatibilityReportView policy={v.compatibility?.policy} rows={rows} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
