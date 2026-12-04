"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { probeNano, startNanoDownload } from "@/lib/ai/engine/nano";
import type { NanoStatus } from "@/lib/ai/engine/types";

const UNSUPPORTED = "Needs Chrome's on-device AI (Chrome 148 or later on desktop)";
const INELIGIBLE = "This device can't run Chrome's on-device AI (needs 22 GB free disk and a GPU with more than 4 GB, or 16 GB RAM)";
const downloading = (fraction: number | null) => `Downloading on-device model… ${Math.round((fraction ?? 0) * 100)}%`;

/** Reports whether this browser can run the built-in on-device model, and starts its download. */
export function NanoStatusPanel() {
  const [status, setStatus] = useState<NanoStatus | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    probeNano().then((next) => { if (live) setStatus(next); }, () => { if (live) setError("Could not check this browser's on-device AI."); });
    return () => { live = false; };
  }, []);

  async function download() {
    setError(null);
    setProgress(0);
    setStatus({ state: "downloading", progress: 0 });
    try {
      setStatus(await startNanoDownload((fraction) => { setProgress(fraction); setStatus({ state: "downloading", progress: fraction }); }));
    } catch {
      setError("The on-device model download failed. Retry.");
      setStatus({ state: "downloadable" });
    }
  }

  let body: React.ReactNode = <span className="text-muted-foreground">Checking this browser…</span>;
  if (status?.state === "available") body = "This browser: on-device AI ready";
  else if (status?.state === "downloadable") body = (
    <Button type="button" variant="outline" data-testid="nano-download" onClick={() => void download()}>Download on-device model</Button>
  );
  else if (status?.state === "downloading") body = (
    <span data-testid="nano-progress" className="inline-flex items-center gap-space-2">
      <Loader2 className="size-4 animate-spin" aria-hidden="true" />{downloading(progress ?? status.progress)}
    </span>
  );
  else if (status?.state === "unavailable") body = status.reason === "device-ineligible" ? INELIGIBLE : status.reason === "unsupported-browser" ? UNSUPPORTED : "On-device AI could not be checked in this browser.";

  return (
    <section aria-label="On-device AI in this browser" data-testid="nano-status" className="flex flex-col gap-1 rounded-lg border border-border p-space-4 text-body-small text-foreground">
      <div aria-live="polite">{body}</div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  );
}
