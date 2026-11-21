"use client";

import type { DiffResult } from "@/services/version-history/version.types";

const show = (value: unknown): string => {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value;
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
};

/** The changed fields of a diff (added, modified, removed), each modified one with its property changes before → after. */
export function FieldDiffTable({ diff, caption }: { diff: DiffResult; caption?: string }) {
  const changed = diff.fields.filter((f) => f.changeType !== "unchanged");
  if (changed.length === 0) return <p className="text-caption text-muted-foreground" data-testid="field-diff-empty">No field changes.</p>;
  return (
    <div className="overflow-x-auto" data-testid="field-diff">
      <table className="w-full min-w-[28rem] text-caption">
        {caption && <caption className="mb-1 text-left text-muted-foreground">{caption}</caption>}
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="py-1 pr-space-2 font-medium">Field</th>
            <th className="py-1 pr-space-2 font-medium">Change</th>
            <th className="py-1 font-medium">Details</th>
          </tr>
        </thead>
        <tbody>
          {changed.map((f) => (
            <tr key={`${f.changeType}-${f.fieldName}`} data-testid="field-diff-row" data-change={f.changeType} className="border-t border-border/50 align-top">
              <td className="py-1 pr-space-2 font-mono">{f.fieldName}</td>
              <td className="py-1 pr-space-2 capitalize">{f.changeType}</td>
              <td className="py-1">
                {f.changeType === "added" && <span>{show(f.versionB?.type)}{f.versionB?.nullable ? ", optional" : ", required"}</span>}
                {f.changeType === "removed" && <span>was {show(f.versionA?.type)}</span>}
                {f.changeType === "modified" && (
                  <ul className="flex flex-col gap-0.5">
                    {(f.changedProperties ?? []).map((p) => (
                      <li key={p.property}>
                        <span className="text-muted-foreground">{p.property}:</span> {show(p.before)} → {show(p.after)}
                      </li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
