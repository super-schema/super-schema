"use client";

// src/features/events/builder/sections/OptionalFields.tsx
// Optional properties as key/value rows that take no room until wanted: a field shows while it holds a value, reports a problem, or the
// user just added it from "+ Add field"; each row has a remove button that clears it. A required field (a binding's `namespace`) is
// always shown, without a remove button: the user fills it in, never has to find and add it. The value is a plain AsyncAPI-shaped object; the
// next value is cleaned like TemplateForm's (empty values removed). Every field lays out as a key/value row: the label on the left, the
// control on the right (a group's fields in a bordered box), the same for every protocol.
import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FieldTemplate } from "@/lib/events/templates";
import type { FormEnv, FormProblem, TemplateFormContext } from "../template/controls/types";
import { FieldControl } from "../template/FieldControl";
import { errorsFor, isFieldSet, omitKey, setField, whenMatches } from "../template/value";
import { AddPicker } from "./AddPicker";

export interface OptionalFieldsProps {
  fields: FieldTemplate[];
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  /** Ids are `${idPrefix}-${field.key}`; the picker is `${idPrefix}-add`, a row's remove button `${idPrefix}-${field.key}-remove`. */
  idPrefix: string;
  errorPrefix: string;
  errors?: FormProblem[];
  context?: TemplateFormContext;
  disabled?: boolean;
  /** The picker's text, default "Add field". */
  addLabel?: string;
  /** Fields the user may not set here: never offered; a stored value shows read-only (with `reason` under it) and can still be removed. */
  locked?: { keys: readonly string[]; reason: string };
}

export function OptionalFields({ fields, value, onChange, idPrefix, errorPrefix, errors, context, disabled, addLabel = "Add field", locked }: OptionalFieldsProps) {
  const [added, setAdded] = useState<string[]>([]);
  const env: FormEnv = { context, errors, disabled, compactHelp: true, inlineLabels: true, keyValueRows: true };
  // A field that only applies to another value of a sibling (`when`) is offered only while it applies.
  const applicable = fields.filter((f) => whenMatches(f, value));
  const isLocked = (f: FieldTemplate) => Boolean(locked?.keys.includes(f.key));
  const shown = applicable.filter((f) => Boolean(f.required) || (added.includes(f.key) && !isLocked(f)) || isFieldSet(f, value)
    || errorsFor(errors, `${errorPrefix}/${f.key}`).length > 0);
  const available = applicable.filter((f) => !shown.includes(f) && !isLocked(f));

  function change(field: FieldTemplate, next: unknown) {
    const map = field.kind === "keyValue" || (field.kind === "list" && Boolean(field.mapKeyLabel));
    onChange(setField(value, field.key, next, { keepEmptyEntries: map }));
  }
  function remove(field: FieldTemplate) {
    setAdded((prev) => prev.filter((k) => k !== field.key));
    onChange(omitKey(value, field.key));
  }

  return (
    <div className="space-y-space-3">
      {shown.map((field) => (
        <div key={field.key} data-testid={`${idPrefix}-${field.key}-row`} className="flex items-start gap-space-2">
          <div className="min-w-0 flex-1">
            <FieldControl
              field={field} value={value[field.key]} onChange={(next) => change(field, next)} idPrefix={idPrefix} errorPrefix={errorPrefix}
              env={isLocked(field) ? { ...env, disabled: true } : env}
            />
            {isLocked(field) && (
              <p data-testid={`${idPrefix}-${field.key}-locked`} className="mt-space-1 text-caption text-muted-foreground sm:pl-[calc(9rem+var(--spacing-space-3))]">
                {locked?.reason}
              </p>
            )}
          </div>
          {field.required ? (
            // Keeps the column of remove buttons aligned.
            <span aria-hidden="true" className="size-7 shrink-0" />
          ) : (
            <Button
              type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${field.label}`} data-testid={`${idPrefix}-${field.key}-remove`}
              disabled={disabled} onClick={() => remove(field)}
              className="mt-space-6 text-muted-foreground sm:mt-0"
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          )}
        </div>
      ))}
      {available.length > 0 && (
        <AddPicker
          label={addLabel} testId={`${idPrefix}-add`} disabled={disabled}
          items={available.map((f) => ({ value: f.key, label: f.label, hint: f.help }))}
          onPick={(key) => setAdded((prev) => (prev.includes(key) ? prev : [...prev, key]))}
        />
      )}
    </div>
  );
}
