"use client";

import { CheckCircle2, ShieldAlert, ShieldQuestion } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { CompatibilityReport } from "@/lib/compatibility/types";
import { describeCompatibility, type EffectiveCompatibility } from "@/lib/compatibility/policy";

/** One checked artifact: what it is (a target, or an event message's payload) and its report. */
export interface CompatibilityRow {
  label: string;
  report: CompatibilityReport;
}

/** The rows of a `{ target: report }` map, in target order. */
export function rowsOf(reports: Record<string, CompatibilityReport> | undefined): CompatibilityRow[] {
  return Object.entries(reports ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, report]) => ({ label, report }));
}

/** Compatible / incompatible / not checked, with the mode and whether it is enforced. */
export function CompatibilityBadge({ report }: { report: CompatibilityReport }) {
  if (report.checkedAgainst.length === 0) {
    return <Badge variant="outline" data-testid="compat-badge" data-state="unchecked"><ShieldQuestion className="size-3" aria-hidden="true" /> Nothing to check</Badge>;
  }
  return report.compatible ? (
    <Badge variant="outline" data-testid="compat-badge" data-state="compatible" className="border-success/40 text-success">
      <CheckCircle2 className="size-3" aria-hidden="true" /> Compatible ({report.mode})
    </Badge>
  ) : (
    <Badge variant="outline" data-testid="compat-badge" data-state="incompatible" className={report.enforced ? "border-destructive/40 text-destructive" : "border-warning/40 text-warning"}>
      <ShieldAlert className="size-3" aria-hidden="true" /> {report.enforced ? "Incompatible" : "Incompatible (advisory)"} ({report.mode})
    </Badge>
  );
}

/**
 * The compatibility section of a publish dialog, a version history entry or a schema version: the effective policy and, per checked
 * artifact, the verdict and its findings.
 */
export function CompatibilityReportView({ policy, rows, emptyText }: { policy?: EffectiveCompatibility; rows: ReadonlyArray<CompatibilityRow>; emptyText?: string }) {
  return (
    <section aria-label="Compatibility" data-testid="compatibility-report" className="flex flex-col gap-space-2">
      {policy && (
        <p className="text-caption text-muted-foreground" data-testid="compat-policy">
          Compatibility policy: <span className="text-foreground">{describeCompatibility(policy)}</span>
        </p>
      )}
      {rows.length === 0 ? (
        emptyText ? <p className="text-caption text-muted-foreground" data-testid="compat-empty">{emptyText}</p> : null
      ) : (
        <ul className="flex flex-col gap-space-2">
          {rows.map(({ label, report }) => (
            <li key={label} data-testid="compat-row" data-label={label} className="min-w-0 rounded-md border border-border/60 p-space-2">
              <div className="flex flex-wrap items-center gap-space-2">
                <span className="font-mono text-caption text-foreground">{label}</span>
                <CompatibilityBadge report={report} />
                {report.checkedAgainst.length > 0 && (
                  <span className="text-caption text-muted-foreground">
                    against version{report.checkedAgainst.length > 1 ? "s" : ""} {report.checkedAgainst.join(", ")}
                    {report.group !== undefined ? ` (major ${report.group})` : ""}
                  </span>
                )}
              </div>
              {report.findings.length > 0 && (
                <ul className="mt-space-1 list-disc pl-5 text-caption">
                  {report.findings.map((f, i) => (
                    <li key={`${f.path}-${i}`} data-testid="compat-finding" data-severity={f.severity} className={f.severity === "breaking" ? "text-foreground" : "text-muted-foreground"}>
                      <span className="font-mono">{f.path}</span> ({f.direction}, v{f.against}): {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
