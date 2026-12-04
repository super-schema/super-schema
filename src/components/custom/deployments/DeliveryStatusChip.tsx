import { AlertTriangle, Check, Clock, Minus, X, type LucideIcon } from "lucide-react";
import type { DeliveryStatus, StatusTone } from "@/lib/deployments/delivery-status";

const ICONS: Record<DeliveryStatus["icon"], LucideIcon> = { check: Check, clock: Clock, x: X, alert: AlertTriangle, minus: Minus };
const TONES: Record<StatusTone, string> = {
  green: "bg-success/15 text-success",
  yellow: "bg-warning/15 text-warning",
  red: "bg-destructive/15 text-destructive",
  grey: "bg-muted text-muted-foreground",
};

/** Colour, icon and word together: the word and icon carry the meaning so the chip never relies on colour alone. */
export function DeliveryStatusChip({ status }: { status: DeliveryStatus }) {
  const Icon = ICONS[status.icon];
  return (
    <span data-testid="status-chip" data-tone={status.tone} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-medium ${TONES[status.tone]}`}>
      <Icon className="size-3" aria-hidden="true" />
      {status.word}
    </span>
  );
}
