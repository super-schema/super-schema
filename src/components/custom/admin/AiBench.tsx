"use client";

import { useEffect, useState } from "react";
import { NanoStatusPanel, useNanoStatus } from "@/components/custom/admin/NanoStatusPanel";
import { AiPlayground } from "@/components/custom/admin/AiPlayground";
import { AiBenchRunner } from "@/components/custom/admin/AiBenchRunner";
import { createNanoEngine, probeNano } from "@/lib/ai/engine/nano";
import type { AiEngine } from "@/lib/ai/engine/types";

/** undefined while the browser is being probed, null when there is no on-device engine. */
type EngineState = AiEngine | null | undefined;

/** The admin bench page body: browser status, a phrase playground and the strategy benchmark, sharing one on-device engine when there is one. */
export function AiBench() {
  const [engine, setEngine] = useState<EngineState>(undefined);
  const nano = useNanoStatus();

  useEffect(() => {
    let live = true;
    let created: AiEngine | null = null;
    (async () => {
      const status = await probeNano();
      const next = status.state === "available" ? await createNanoEngine() : null;
      if (!live) { next?.dispose(); return; }
      created = next;
      setEngine(next);
    })().catch(() => { if (live) setEngine(null); });
    return () => { live = false; created?.dispose(); };
  }, []);

  return (
    <div className="space-y-space-4">
      <div className="rounded-lg border border-border p-space-4"><NanoStatusPanel nano={nano} /></div>
      {engine !== undefined && <AiPlayground engine={engine} />}
      <AiBenchRunner engine={engine ?? null} />
    </div>
  );
}
