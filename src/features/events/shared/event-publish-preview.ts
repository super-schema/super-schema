// What the event Publish dialog shows, built from the server's analysis. Client-safe: it imports types from the compatibility modules
// (erased at build time), never the checkers themselves.
//
// The shared publish dialog renders the compatibility findings from `policy` (the effective mode and where it comes from) and
// `compatibility` (one row per message artifact that was compared). The dialog component itself is shared with entities and is
// not changed here.
import type { PublishPreview } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/PublishEntityDialog";
import type { CompatibilityReport } from "@/lib/compatibility/types";
import type { EffectiveCompatibility } from "@/lib/compatibility/policy";
import { foldPublishBlockers } from "@/lib/events/publish-blockers";
import type { EventPublishAnalysis } from "@/lib/events/publish-plan";

/** One compared message artifact: what it is and the report of its check. */
export interface EventCompatibilityRow {
  label: string;
  report: CompatibilityReport;
}

/** The event preview: the shared dialog's preview plus the compatibility policy and rows (rendered by the dialog once it shows them). */
export type EventPublishPreview = PublishPreview & {
  /** The event's effective compatibility mode (absent before the analysis says it). */
  policy?: EffectiveCompatibility;
  compatibility: EventCompatibilityRow[];
};

/** "OrderCreated payload (avro)", `OrderCreated headers of trait "CloudEvents" (json-schema)`. */
export function compatibilityRowLabel(entry: { message: string; subject: string; trait?: string; format: string }): string {
  const subject = entry.subject === "trait-headers" ? `headers of trait "${entry.trait ?? ""}"` : entry.subject;
  return `${entry.message} ${subject} (${entry.format})`;
}

/** The preview the shared dialog renders for an event: blockers folded to one row per message, warnings, and the compatibility data. */
export function eventPublishPreview(analysis: EventPublishAnalysis): EventPublishPreview {
  const folded = foldPublishBlockers(analysis);
  return {
    ...folded,
    ...(analysis.compatibility ? { policy: analysis.compatibility } : {}),
    compatibility: (analysis.payloadCompatibility ?? []).map((entry) => ({ label: compatibilityRowLabel(entry), report: entry.report })),
  };
}
