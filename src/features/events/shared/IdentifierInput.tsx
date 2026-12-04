"use client";

// src/features/events/shared/IdentifierInput.tsx
// The identifier that goes with a title (an event's catalog name, a message's `name`). It is generated from the title while the user
// has not typed one (`typed === null`), in the chosen style (kebab-case by default); typing takes it over, "Generate from title" hands it
// back. The style switch rewrites the current identifier in the new style. The rule is the event identifier's
// (`eventIdentifierProblem`): lowercase words joined by one separator.
import { RotateCcw } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import {
  EVENT_IDENTIFIER_MAX, IDENTIFIER_STYLE_LABELS, IDENTIFIER_STYLES, eventIdentifierProblem, toIdentifier, type IdentifierStyle,
} from "@/lib/events/identifier";

/** The identifier shown: what the user typed, else the one the title generates. */
export const identifierFor = (title: string, typed: string | null, style: IdentifierStyle): string => typed ?? toIdentifier(title, style);

export interface IdentifierState {
  /** What the user typed; null while the identifier follows the title. */
  typed: string | null;
  style: IdentifierStyle;
}

/** The next state when the style changes: a typed identifier is rewritten in the new style, a generated one follows by itself. */
export const withStyle = (state: IdentifierState, style: IdentifierStyle): IdentifierState => ({
  style, typed: state.typed === null ? null : toIdentifier(state.typed, style),
});

export function IdentifierInput({ id, title, state, onChange, error, hint, disabled, autoFocus, className, label = "Identifier", extra, layout = "stacked", onKeyDown }: {
  id: string;
  /** The title it is generated from. */
  title: string;
  state: IdentifierState;
  onChange: (next: IdentifierState) => void;
  /** An error from outside (taken, refused by the server); the rule's own problem is shown without it. */
  error?: string | null;
  hint?: ReactNode;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  label?: string;
  /** Rendered after the input, on the same row (Save / Cancel buttons of an inline editor). */
  extra?: ReactNode;
  /** `row`: the label on the left (9rem) and everything else on the right, like the builder's key/value forms. */
  layout?: "stacked" | "row";
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const value = identifierFor(title, state.typed, state.style);
  const problem = error ?? eventIdentifierProblem(value);
  const generated = toIdentifier(title, state.style);
  const canGenerate = state.typed !== null && generated !== "" && generated !== state.typed;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const row = layout === "row";
  return (
    <div
      data-testid={`${id}-field`}
      className={cn(row ? "space-y-space-1 sm:grid sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-start sm:gap-x-space-3 sm:space-y-0" : "space-y-space-1", className)}
    >
      <label htmlFor={id} className={cn("block text-caption text-muted-foreground", row && "sm:flex sm:min-h-8 sm:items-center")}>{label}</label>
      <div className="min-w-0 space-y-space-1">
        <div className="flex items-center gap-space-1">
          <Input
            id={id} data-testid={id} value={value} disabled={disabled} autoFocus={autoFocus} autoComplete="off" spellCheck={false}
            maxLength={EVENT_IDENTIFIER_MAX} className="min-w-0 flex-1 font-mono" placeholder={toIdentifier("Account activation decision", state.style)}
            aria-invalid={problem ? true : undefined} aria-describedby={[problem ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined}
            onChange={(e) => onChange({ ...state, typed: e.target.value })} onKeyDown={onKeyDown}
          />
          <NativeSelect
            className="h-8 w-auto shrink-0 text-caption" aria-label={`${label} style`} title={`${label} style`} data-testid={`${id}-style`} value={state.style} disabled={disabled}
            onChange={(e) => onChange(withStyle(state, e.target.value as IdentifierStyle))}
          >
            {IDENTIFIER_STYLES.map((s) => <option key={s} value={s}>{IDENTIFIER_STYLE_LABELS[s]}</option>)}
          </NativeSelect>
          {extra}
        </div>
        {canGenerate && (
          <Button
            type="button" variant="ghost" size="xs" data-testid={`${id}-generate`} disabled={disabled} className="h-auto gap-space-1 px-0 text-muted-foreground"
            onClick={() => onChange({ ...state, typed: null })}
          >
            <RotateCcw aria-hidden="true" className="size-3.5" /> Generate from title: <code className="font-mono text-foreground">{generated}</code>
          </Button>
        )}
        {hint && <p id={hintId} data-testid={hintId} className="text-caption text-muted-foreground">{hint}</p>}
        {problem && <p id={errorId} data-testid={errorId} className="text-body-small text-destructive">{problem}</p>}
      </div>
    </div>
  );
}

export const EVENT_IDENTIFIER_HINT = "Used everywhere a name is needed: the URL, the Git folder and the topic name. Keep it stable once published.";
