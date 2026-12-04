"use client";

// src/features/events/event-page/AlertsTab.tsx
// The Alerts tab: every open problem, warning and suggestion about the draft (`collectEventAlerts`), filterable by severity, each with
// a way to the Design section that fixes it. The list follows the unsaved draft, so an alert goes away the moment it is addressed.
import { useState } from "react";
import { AlertTriangle, ArrowRight, CircleCheck, CircleX, Lightbulb, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { BuilderSection } from "@/lib/navigation/asset-href";
import { countAlerts, type AlertCategory, type AlertSeverity, type EventAlert } from "@/features/events/builder/alerts";

type Filter = "all" | AlertSeverity;

const SEVERITY: Record<AlertSeverity, { icon: LucideIcon; label: string; plural: string; tone: string }> = {
  error: { icon: CircleX, label: "Error", plural: "Errors", tone: "text-destructive" },
  warning: { icon: AlertTriangle, label: "Warning", plural: "Warnings", tone: "text-warning" },
  suggestion: { icon: Lightbulb, label: "Suggestion", plural: "Suggestions", tone: "text-info" },
};

const CATEGORY_LABELS: Record<AlertCategory, string> = {
  validation: "Blocks save", "git-delivery": "Git delivery", references: "References", convention: "Naming convention", documentation: "Documentation",
};

export function AlertsTab({ alerts, dirty, onGoTo }: {
  alerts: EventAlert[];
  /** The draft has unsaved edits: the list reflects them. */
  dirty: boolean;
  onGoTo: (section: BuilderSection, item: string | null) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const counts = countAlerts(alerts);
  const shown = filter === "all" ? alerts : alerts.filter((a) => a.severity === filter);

  if (alerts.length === 0) {
    return (
      <div data-testid="alerts-empty" className="flex items-center gap-space-2 rounded-lg border border-border px-space-4 py-space-4 text-body-small text-muted-foreground">
        <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-success" />
        No alerts: nothing blocks this event, and there is nothing to suggest.
      </div>
    );
  }

  return (
    <div data-testid="alerts-tab" className="space-y-space-3">
      <div className="flex flex-wrap items-center justify-between gap-space-2">
        <Tabs value={filter} onValueChange={(next) => setFilter(next as Filter)}>
          <TabsList aria-label="Filter alerts by severity">
            <TabsTrigger value="all" data-testid="alerts-filter-all">All <span className="tabular-nums text-muted-foreground">{alerts.length}</span></TabsTrigger>
            {(Object.keys(SEVERITY) as AlertSeverity[]).map((s) => (
              <TabsTrigger key={s} value={s} data-testid={`alerts-filter-${s}`} disabled={counts[s] === 0}>
                {SEVERITY[s].plural} <span className="tabular-nums text-muted-foreground">{counts[s]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {dirty && <p data-testid="alerts-unsaved-note" className="text-caption text-muted-foreground">Includes your unsaved changes.</p>}
      </div>

      {shown.length === 0 ? (
        <p data-testid="alerts-filter-empty" className="text-body-small text-muted-foreground">Nothing of this kind.</p>
      ) : (
        <ul aria-label="Alerts" className="divide-y divide-border rounded-lg border border-border">
          {shown.map((a) => {
            const { icon: Icon, label, tone } = SEVERITY[a.severity];
            const section = a.section;
            return (
              <li key={a.id} data-testid="alert-row" data-severity={a.severity} data-category={a.category} className="flex items-start gap-space-3 px-space-3 py-space-2">
                <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", tone)} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="break-words text-body-small text-foreground"><span className="sr-only">{label}: </span>{a.message}</p>
                  <p className="text-caption text-muted-foreground">{a.where} · {CATEGORY_LABELS[a.category]}</p>
                </div>
                {section !== null && (
                  <Button type="button" variant="ghost" size="sm" data-testid="alert-go" className="shrink-0 gap-space-1" onClick={() => onGoTo(section, a.item)}>
                    Open in Design <ArrowRight aria-hidden="true" className="size-3.5" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
