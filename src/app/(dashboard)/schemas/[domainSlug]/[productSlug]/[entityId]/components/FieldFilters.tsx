"use client";

import { useId } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export interface FieldFilterValues {
  search: string;
  type: string;
  classification: string;
  completeness: string;
  nullability: "" | "nullable" | "non-nullable";
  keysOnly: boolean;
}

const EMPTY: FieldFilterValues = { search: "", type: "", classification: "", completeness: "", nullability: "", keysOnly: false };

export function FieldFilters({ value, onChange, types, classifications }: {
  value: FieldFilterValues;
  onChange: (next: FieldFilterValues) => void;
  types: [string, string][];
  classifications: { value: string; label: string }[];
}) {
  const id = useId();
  function set<K extends keyof FieldFilterValues>(key: K, next: FieldFilterValues[K]) { onChange({ ...value, [key]: next }); }
  const active = [
    ...(value.type ? [{ id: "type", label: `Type: ${types.find(([key]) => key === value.type)?.[1] ?? value.type}`, remove: () => set("type", "") }] : []),
    ...(value.classification ? [{ id: "classification", label: classifications.find((option) => option.value === value.classification)?.label ?? value.classification, remove: () => set("classification", "") }] : []),
    ...(value.completeness ? [{ id: "completeness", label: value.completeness === "complete" ? "Complete" : "Needs attention", remove: () => set("completeness", "") }] : []),
    ...(value.nullability ? [{ id: "nullability", label: value.nullability === "nullable" ? "Nullable" : "Non-nullable", remove: () => set("nullability", "") }] : []),
    ...(value.keysOnly ? [{ id: "keys", label: "Key fields", remove: () => set("keysOnly", false) }] : []),
  ];
  const hasFilters = active.length > 0 || value.search !== "";

  return <div className="mb-space-3 flex min-w-0 flex-col gap-2" data-testid="field-filters">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="relative min-w-40 flex-1">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input aria-label="Search fields" value={value.search} onChange={(event) => set("search", event.currentTarget.value)} placeholder="Search fields..." className="pl-9" />
      </div>
      <Popover>
        <PopoverTrigger render={<Button type="button" variant="outline" size="sm" />}>
          <SlidersHorizontal data-icon="inline-start" aria-hidden="true" /> Filters
          {active.length > 0 && <Badge variant="outline">{active.length}</Badge>}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))]" aria-label="Filter fields">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h3 className="text-sm font-medium">Filter fields</h3>
            <Button type="button" variant="ghost" size="xs" disabled={!hasFilters} onClick={() => onChange(EMPTY)}>Clear filters</Button>
          </div>
          <FieldGroup className="gap-3">
            <Field>
              <FieldLabel htmlFor={`${id}-type`}>Data type</FieldLabel>
              <NativeSelect id={`${id}-type`} aria-label="Filter by type" value={value.type} onChange={(event) => set("type", event.currentTarget.value)} className="w-full">
                <option value="">All types</option>
                {types.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-classification`}>Classification</FieldLabel>
              <NativeSelect id={`${id}-classification`} aria-label="Filter by classification" value={value.classification} onChange={(event) => set("classification", event.currentTarget.value)} className="w-full">
                <option value="">All classifications</option>
                {classifications.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-nullability`}>Nullability</FieldLabel>
              <NativeSelect id={`${id}-nullability`} value={value.nullability} onChange={(event) => set("nullability", event.currentTarget.value as FieldFilterValues["nullability"])} className="w-full">
                <option value="">All fields</option><option value="non-nullable">Non-nullable</option><option value="nullable">Nullable</option>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-readiness`}>Readiness</FieldLabel>
              <NativeSelect id={`${id}-readiness`} aria-label="Filter by completeness" value={value.completeness} onChange={(event) => set("completeness", event.currentTarget.value)} className="w-full">
                <option value="">All fields</option><option value="complete">Complete</option><option value="incomplete">Needs attention</option>
              </NativeSelect>
            </Field>
            <Field className="flex-row items-center gap-2">
              <Checkbox id={`${id}-keys`} checked={value.keysOnly} onChange={(event) => set("keysOnly", event.currentTarget.checked)} />
              <FieldLabel htmlFor={`${id}-keys`}>Key fields only</FieldLabel>
            </Field>
          </FieldGroup>
        </PopoverContent>
      </Popover>
    </div>
    {hasFilters && <div className="flex flex-wrap items-center gap-2" aria-label="Active field filters">
      {active.map((filter) => <Button key={filter.id} type="button" variant="outline" size="xs" onClick={filter.remove} aria-label={`Remove ${filter.label} filter`}>
        {filter.label}<X data-icon="inline-end" aria-hidden="true" />
      </Button>)}
      <Button type="button" variant="ghost" size="xs" onClick={() => onChange(EMPTY)}>Clear all</Button>
    </div>}
  </div>;
}
