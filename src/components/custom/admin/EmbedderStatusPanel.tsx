"use client";

import { useEffect, useState } from "react";
import { Download, Loader2, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  clearEmbedderCacheAction,
  downloadEmbedderAction,
  getEmbedderStatusAction,
} from "@/app/(dashboard)/admin/actions";
import type { EmbedderCacheStatus } from "@/lib/ai/embed/downloader";

const FIELD_CLASS =
  "w-full rounded-md border border-input bg-background px-space-3 py-space-2 text-body-small text-foreground focus-visible:outline-2 focus-visible:outline-ring";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

/** Manages the server-side cached embedding model (downloaded on demand from HuggingFace or a custom mirror). */
export function EmbedderStatusPanel() {
  const [status, setStatus] = useState<EmbedderCacheStatus | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [busy, setBusy] = useState<"download" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getEmbedderStatusAction().then((res) => {
      if (!live) return;
      if ("data" in res && res.data) {
        setStatus(res.data);
        setSourceUrl(res.data.sourceUrl ?? "");
      } else if ("error" in res && res.error) {
        setError(res.error);
      }
    });
    return () => {
      live = false;
    };
  }, []);

  async function handleDownload() {
    setBusy("download");
    setError(null);
    const res = await downloadEmbedderAction({
      sourceUrl: sourceUrl.trim() || undefined,
      force: true,
    });
    setBusy(null);
    if ("data" in res && res.data) setStatus(res.data);
    else if ("error" in res && res.error) setError(res.error);
  }

  async function handleClear() {
    setBusy("clear");
    setError(null);
    const res = await clearEmbedderCacheAction();
    setBusy(null);
    if ("data" in res && res.data) setStatus(res.data);
    else if ("error" in res && res.error) setError(res.error);
  }

  return (
    <section
      aria-label="Enterprise field matching embedding model"
      data-testid="embedder-status"
      className="rounded-lg border border-border bg-card p-space-4 space-y-space-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-space-2">
        <div>
          <h3 className="text-heading-4 text-foreground">Embedding model (field matching)</h3>
          <p className="text-body-small text-muted-foreground">
            Used to match spoken and suggested field names to your enterprise model. Downloaded on demand from HuggingFace and cached locally—not bundled in git.
          </p>
        </div>
        {status && (
          <Badge variant={status.installed ? "success" : "warning"}>
            {status.installed ? `Installed (${formatBytes(status.totalBytes)})` : "Not installed"}
          </Badge>
        )}
      </div>

      {status && (
        <div className="space-y-space-2 text-body-small">
          <div className="text-muted-foreground">
            Default source: <code className="text-foreground">{status.repo}</code> (rev{" "}
            <code className="text-foreground">{status.revision.slice(0, 8)}</code>)
          </div>
          <div className="space-y-1">
            <label htmlFor="embedder-source-url" className="block text-body-small font-medium text-foreground">
              Custom mirror URL (optional)
            </label>
            <input
              id="embedder-source-url"
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder={`https://huggingface.co/${status.repo}/resolve/${status.revision}`}
              className={FIELD_CLASS}
            />
          </div>
          <div className="flex flex-wrap items-center gap-space-2 pt-1">
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void handleDownload()}>
              {busy === "download" ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="mr-1.5 size-4" aria-hidden="true" />
              )}
              {status.installed ? "Re-download model" : "Download model"}
            </Button>
            {status.installed && (
              <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => void handleClear()}>
                {busy === "clear" ? (
                  <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="mr-1.5 size-4" aria-hidden="true" />
                )}
                Clear cache
              </Button>
            )}
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-body-small text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
