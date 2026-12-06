"use client";

import { useEffect, useMemo, useState } from "react";
import { NanoStatusPanel, useNanoStatus } from "@/components/custom/admin/NanoStatusPanel";
import { AiPlayground } from "@/components/custom/admin/AiPlayground";
import { AiBenchRunner } from "@/components/custom/admin/AiBenchRunner";
import { EnterpriseMatchBench } from "@/components/custom/admin/EnterpriseMatchBench";
import { loadEmbedderFromUrl } from "@/lib/ai/embed/embedder";
import type { EnterpriseOptions } from "@/lib/ai/pipeline/enrich";
import { createEnterpriseIndex, type EnterpriseIndex, type EnterpriseTaxonomy } from "@/lib/ai/taxonomy/enterprise";
import { createNanoEngine, probeNano } from "@/lib/ai/engine/nano";
import type { AiEngine } from "@/lib/ai/engine/types";

/** undefined while the browser is being probed, null when there is no on-device engine. */
type EngineState = AiEngine | null | undefined;

/** The admin bench page body: browser status, a phrase playground and the strategy benchmark, sharing one on-device engine when there is one. */
export function AiBench() {
  const [engine, setEngine] = useState<EngineState>(undefined);
  const nano = useNanoStatus();
  /** undefined while loading; null without an enterprise model (or when it could not be loaded: matching is then off). */
  const [index, setIndex] = useState<EnterpriseIndex | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    (async () => {
      const res = await fetch("/api/ai/enterprise-taxonomy");
      const taxonomy = res.ok ? ((await res.json()) as { enterprise: EnterpriseTaxonomy | null }).enterprise : null;
      const next = taxonomy ? createEnterpriseIndex(taxonomy, await loadEmbedderFromUrl()) : null;
      if (live) setIndex(next);
    })().catch(() => { if (live) setIndex(null); });
    return () => { live = false; };
  }, []);
  const enterprise = useMemo<EnterpriseOptions | undefined>(() => (index ? { index, llmPick: true } : undefined), [index]);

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
      {engine !== undefined && index !== undefined && <AiPlayground engine={engine} enterprise={enterprise} />}
      <EnterpriseMatchBench index={index ?? null} loading={index === undefined} engine={engine ?? null} />
      <AiBenchRunner engine={engine ?? null} />
    </div>
  );
}
