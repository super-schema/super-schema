"use client";

// src/features/events/shared/HeaderSourceSelect.tsx
// Where one message header's value comes from: set by the caller, a CloudEvents attribute, a payload field, a runtime supplier or a fixed
// value. Presentational: the caller supplies the payload's fields (as RFC 6901 pointers) and stores what `onChange` reports. Every kind
// except "Set by caller" is a default; a caller-supplied value always wins, which the hint says. `onChange` only ever receives a VALID
// source: while the user is still typing a pointer or a supplier name, the draft stays here and the source is not reported.
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { CLOUDEVENTS_ATTRIBUTES, POINTER, SUPPLIER_NAME, type CloudEventsAttribute, type HeaderSource } from "@/lib/events/header-sources";

type Kind = HeaderSource["kind"];

export const HEADER_SOURCE_KINDS: ReadonlyArray<{ kind: Kind; label: string }> = [
  { kind: "caller", label: "Set by caller" },
  { kind: "cloudevents", label: "CloudEvents" },
  { kind: "payload", label: "From payload" },
  { kind: "supplier", label: "Runtime supplier" },
  { kind: "constant", label: "Fixed value" },
];
export const HEADER_SOURCE_HINT = "default; the caller can override";

export interface HeaderSourceSelectProps {
  header: string;
  value: HeaderSource | undefined;
  /** Payload fields as RFC 6901 pointers (`/customer/id`). Empty = the pointer is typed. */
  payloadFields: string[];
  onChange: (next: HeaderSource | undefined) => void;
  disabled?: boolean;
}

const isAttribute = (s: string): s is CloudEventsAttribute => (CLOUDEVENTS_ATTRIBUTES as readonly string[]).includes(s);

export function HeaderSourceSelect({ header, value, payloadFields, onChange, disabled }: HeaderSourceSelectProps) {
  const id = useId();
  // The kind the user picked while its value is still incomplete (payload without a field, supplier without a name).
  const [pending, setPending] = useState<Kind | null>(null);
  const [draft, setDraft] = useState("");
  const kind: Kind = pending ?? value?.kind ?? "caller";
  // CloudEvents is offered for a CloudEvents attribute name, and kept while it is what is stored (so it can be changed away from).
  const kinds = HEADER_SOURCE_KINDS.filter((k) => k.kind !== "cloudevents" || isAttribute(header) || kind === "cloudevents");

  function pick(next: Kind) {
    setDraft("");
    if (next === "caller") { setPending(null); return onChange(undefined); }
    // The attribute IS the header's name: `isAttribute` is what makes the option available at all.
    if (next === "cloudevents") { setPending(null); return isAttribute(header) ? onChange({ kind: "cloudevents", attribute: header }) : undefined; }
    setPending(next); // payload / supplier / fixed value: wait for a valid value; what was stored stays until then
  }

  const pointer = value?.kind === "payload" ? value.pointer : "";
  const fields = pointer && !payloadFields.includes(pointer) ? [pointer, ...payloadFields] : payloadFields;
  const supplier = value?.kind === "supplier" ? value.name : draft;
  const typedPointer = value?.kind === "payload" ? value.pointer : draft;
  const pointerInvalid = typedPointer !== "" && !POINTER.test(typedPointer);
  const constantText = value?.kind === "constant" ? value.value : draft;
  const supplierInvalid = supplier !== "" && !SUPPLIER_NAME.test(supplier);

  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={`header-source-${header}`}>
      <div className="flex flex-wrap items-center gap-space-2">
        <NativeSelect aria-label={`${header} source`} className="w-44" value={kind} disabled={disabled} onChange={(e) => pick(e.target.value as Kind)}>
          {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
        </NativeSelect>
        {kind === "cloudevents" && (
          <span className="text-xs text-muted-foreground" data-testid="cloudevents-attribute">
            attribute <code>{value?.kind === "cloudevents" ? value.attribute : header}</code>
          </span>
        )}
        {kind === "payload" && (fields.length > 0 ? (
          <NativeSelect
            aria-label="Payload field" className="w-56" disabled={disabled} value={pointer}
            onChange={(e) => e.target.value && onChange({ kind: "payload", pointer: e.target.value })}
          >
            {pointer === "" && <option value="">Choose a field</option>}
            {fields.map((f) => <option key={f} value={f}>{f.replace(/^\//, "")}</option>)}
          </NativeSelect>
        ) : (
          <Input
            aria-label="Payload field" className="w-56 font-mono text-xs" placeholder="/customer/id" spellCheck={false} disabled={disabled}
            value={typedPointer} aria-invalid={pointerInvalid || undefined} aria-describedby={pointerInvalid ? `${id}-err` : undefined}
            onChange={(e) => { setDraft(e.target.value); if (POINTER.test(e.target.value)) onChange({ kind: "payload", pointer: e.target.value }); }}
          />
        ))}
        {kind === "supplier" && (
          <Input
            aria-label="Supplier name" className="w-56 font-mono text-xs" placeholder="tenantSupplier" spellCheck={false} disabled={disabled}
            value={supplier} aria-invalid={supplierInvalid || undefined} aria-describedby={supplierInvalid ? `${id}-supplier-err` : undefined}
            onChange={(e) => { setDraft(e.target.value); if (SUPPLIER_NAME.test(e.target.value)) onChange({ kind: "supplier", name: e.target.value }); }}
          />
        )}
        {kind === "constant" && (
          <Input
            aria-label="Fixed value" className="w-56 text-xs" disabled={disabled}
            value={constantText}
            onChange={(e) => { setDraft(e.target.value); onChange(e.target.value === "" ? undefined : { kind: "constant", value: e.target.value }); }}
          />
        )}
      </div>
      {pointerInvalid && kind === "payload" && <p id={`${id}-err`} className="text-caption text-destructive">A JSON Pointer to a payload field, such as /customer/id</p>}
      {supplierInvalid && kind === "supplier" && <p id={`${id}-supplier-err`} className="text-caption text-destructive">Letters, digits and underscore; not starting with a digit</p>}
      {kind !== "caller" && <p className="text-caption text-muted-foreground">{HEADER_SOURCE_HINT}</p>}
    </div>
  );
}
