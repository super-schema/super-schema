"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Wand2, AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useNanoStatus } from "@/components/custom/admin/NanoStatusPanel";
import type { NanoStatus } from "@/lib/ai/engine/types";

interface NaturalLanguageInputProps {
  onSubmit: (description: string) => void;
  onBack: () => void;
  isLoading?: boolean;
  /** Where AI runs: a configured server, or `builtin`, Chrome's on-device model, which this browser must be able to run. */
  aiEngine?: "server" | "builtin";
  /** The person may set the AI provider: the notice points them at Admin > AI instead of at their administrator. */
  canManageAi?: boolean;
  error?: string | null;
}

export function NaturalLanguageInput({
  onSubmit,
  onBack,
  isLoading = false,
  aiEngine = "builtin",
  canManageAi = false,
  error,
}: NaturalLanguageInputProps) {
  const [description, setDescription] = useState("");
  const nano = useNanoStatus();
  const onDevice = aiEngine === "builtin";
  const isAiReady = !onDevice || nano.status?.state === "available";
  const unavailable = onDevice ? unavailableReason(nano.status, nano.error) : null;

  return (
    <div className="space-y-space-4">
      <Button
        variant="ghost"
        size="sm"
        onClick={onBack}
        className="text-muted-foreground"
      >
        <ArrowLeft className="size-4" />
        Back
      </Button>

      <div>
        <h3 className="text-heading-2 text-foreground mb-space-2">
          Describe your entity
        </h3>
        <p className="text-body-small text-muted-foreground mb-space-4">
          Describe the entity you want to create in natural language. The AI will generate
          a schema with suggested fields, types, and classifications.
        </p>
      </div>

      <details className="rounded-lg border border-border bg-muted/30 p-space-3" data-testid="nl-modeling-context">
        <summary className="cursor-pointer text-body-small font-medium text-foreground">How Super Schema models your request</summary>
        <dl className="mt-space-3 flex flex-col gap-space-2 text-body-small">
          <div><dt className="font-medium text-foreground">Entities</dt><dd className="text-muted-foreground">Reusable business data with typed fields, descriptions and governance.</dd></div>
          <div><dt className="font-medium text-foreground">Events</dt><dd className="text-muted-foreground">AsyncAPI specifications with CloudEvents message traits and entity-backed payloads.</dd></div>
          <div><dt className="font-medium text-foreground">Shared entities and data types</dt><dd className="text-muted-foreground">Common structures reused across your schemas.</dd></div>
        </dl>
        <p className="mt-space-3 text-caption text-muted-foreground">This step suggests one entity for review. To build an event, create or select its payload entity, then use New Event to define the event specification.</p>
      </details>

      {onDevice && (nano.status?.state === "downloadable" || nano.status?.state === "downloading") && (
        <div data-testid="nl-ai-download" role="status" className="flex flex-wrap items-center gap-space-3 p-space-4 rounded-lg border border-border bg-muted/30 text-body-small text-foreground">
          {nano.status.state === "downloading" ? (
            <span className="inline-flex items-center gap-space-2">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Downloading the on-device model… {Math.round((nano.progress ?? 0) * 100)}%
            </span>
          ) : (
            <>
              <span className="text-muted-foreground">AI runs on-device in this browser. Chrome needs a one-time download of its model first.</span>
              <Button type="button" variant="outline" size="sm" data-testid="nl-ai-download-button" onClick={() => void nano.download()}>
                Download on-device model
              </Button>
            </>
          )}
        </div>
      )}

      {unavailable && (
        <div data-testid="nl-ai-not-configured" role="status" className="flex items-start gap-space-3 p-space-4 rounded-lg border border-amber-500/30 bg-amber-500/5">
          <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-body-small text-foreground font-medium">
              On-device AI not available
            </p>
            <p className="text-caption text-muted-foreground mt-1">
              {unavailable}
              {canManageAi ? (
                <>
                  {" "}Or choose a server provider in{" "}
                  <Link href="/admin/ai" data-testid="nl-ai-settings-link" className="text-primary underline-offset-4 hover:underline">
                    Admin &gt; AI
                  </Link>
                  .
                </>
              ) : (
                <> Or ask your administrator to set up a server provider.</>
              )}{" "}
              You can still use other creation methods.
            </p>
          </div>
        </div>
      )}

      <textarea
        data-testid="nl-description"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={`Example: "A customer entity for an e-commerce platform with name, email, shipping address, phone number, account creation date, and loyalty tier (bronze, silver, gold, platinum)"`}
        className="w-full h-32 bg-muted rounded-lg p-space-4 text-body text-foreground placeholder:text-muted-foreground/50 outline-none resize-none border border-border/50 focus:border-primary/40 transition-colors"
        disabled={!isAiReady || isLoading}
        autoFocus={isAiReady}
      />

      {error && (
        <p className="text-body-small text-destructive">{error}</p>
      )}

      <Button
        data-testid="nl-generate"
        onClick={() => onSubmit(description)}
        disabled={!description.trim() || !isAiReady || isLoading || description.trim().length < 10}
        className="gap-2"
      >
        <Wand2 className="w-4 h-4" />
        {isLoading ? "Generating..." : "Generate Schema"}
      </Button>
    </div>
  );
}

/** Why this browser cannot run the on-device model, or null when it can (or is still checking, or only needs the download). */
function unavailableReason(status: NanoStatus | null, error: string | null): string | null {
  if (error && !status) return "This browser's on-device AI could not be checked.";
  if (status?.state !== "unavailable") return null;
  if (status.reason === "unsupported-browser") return "AI is set to run on-device, which needs Chrome's built-in AI (Chrome 148 or later on desktop).";
  if (status.reason === "device-ineligible") return "AI is set to run on-device, but this device can't run Chrome's built-in model.";
  return "AI is set to run on-device, but this browser's model could not be checked.";
}
