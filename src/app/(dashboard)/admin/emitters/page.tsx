"use client";

import { EmitterCardGrid } from "@/components/custom/admin/EmitterCardGrid";

/**
 * Admin › Code Generation › Target Schema generator.
 * Enable/disable emitters and manage type mapping policies.
 */
export default function AdminEmittersPage() {
  return (
    <div className="space-y-space-4">
      <p className="text-body-small text-muted-foreground">Enable or disable emitter targets and configure type mapping policies.</p>
      <EmitterCardGrid />
    </div>
  );
}
