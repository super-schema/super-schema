"use client";

// One compatibility-mode choice of a level (an entity, a product or an event), with what applies to it now and from where. The level
// decides what "inherit" means: the label names the level above it. The page passes the saved mode and the effective description it loaded.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { COMPATIBILITY_MODES, type CompatibilityMode } from "@/lib/compatibility/types";
import { GENERIC_ACTION_ERROR } from "@/types/action-result";

/** What each mode lets a new schema version do, in the words a steward reads. */
export const COMPATIBILITY_LABELS: Record<CompatibilityMode, string> = {
  NONE: "None: no checks",
  BACKWARD: "Backward: new schema reads the previous version's data",
  BACKWARD_TRANSITIVE: "Backward transitive: new schema reads every earlier version's data",
  FORWARD: "Forward: previous version reads the new schema's data",
  FORWARD_TRANSITIVE: "Forward transitive: every earlier version reads the new schema's data",
  FULL: "Full: backward and forward with the previous version",
  FULL_TRANSITIVE: "Full transitive: backward and forward with every earlier version",
};

export interface CompatibilitySettingProps {
  /** The select's id: unique on the page. */
  id: string;
  /** The mode this level stores; null = inherit. */
  value: CompatibilityMode | null;
  /** The first option, which stores nothing: "Inherit from the domain", ... */
  inheritLabel: string;
  /** What applies now, as the policy names it: "FULL (from the domain)" or "None set (advisory ...)". */
  effective: string;
  /** Saves the choice; resolves to the message to show, or null when saved. */
  onSave: (mode: CompatibilityMode | null) => Promise<string | null>;
}

export function CompatibilitySetting({ id, value, inheritLabel, effective, onSave }: CompatibilitySettingProps) {
  const router = useRouter();
  // The mode last saved here: the draft is compared with it, and a refresh of the page reads the same value back.
  const [saved, setSaved] = useState<CompatibilityMode | null>(value);
  const [draft, setDraft] = useState<CompatibilityMode | null>(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = draft !== saved;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const message = await onSave(draft);
      if (message) {
        setError(message);
        return;
      }
      setSaved(draft);
      toast.success("Schema compatibility saved");
      router.refresh();
    } catch {
      setError(GENERIC_ACTION_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-space-2" aria-labelledby={`${id}-heading`} data-testid={`${id}-setting`}>
      <h3 id={`${id}-heading`} className="block text-body-small font-medium text-muted-foreground">Schema compatibility</h3>
      <div className="flex flex-wrap items-center gap-space-2">
        <label htmlFor={id} className="sr-only">Schema compatibility mode</label>
        <NativeSelect
          id={id}
          data-testid={id}
          value={draft ?? ""}
          disabled={busy}
          onChange={(e) => {
            setDraft((e.target.value || null) as CompatibilityMode | null);
            setError(null);
          }}
          className="min-w-64"
        >
          <option value="">{inheritLabel}</option>
          {COMPATIBILITY_MODES.map((mode) => (
            <option key={mode} value={mode}>{COMPATIBILITY_LABELS[mode]}</option>
          ))}
        </NativeSelect>
        <Button type="button" size="sm" variant="outline" disabled={!dirty || busy} onClick={() => void save()} data-testid={`${id}-save`}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
      <p className="text-caption text-muted-foreground" data-testid={`${id}-effective`}>
        In effect: {effective}
      </p>
      {error && <p role="alert" className="text-body-small text-destructive">{error}</p>}
    </section>
  );
}
