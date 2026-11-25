"use client";

import Link from "next/link";
import Lock from "lucide-react/icons/lock";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import type { CodegenOptionField } from "@/lib/codegen/catalog";
import type { CodegenSelection, DerivedPackages } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

/** Shown when the event sets any header value source. */
export const HEADER_SOURCES_NOTE = "Only the Code generator fills headers from their value sources";
type Value = string | boolean;
const PROVENANCE = { enforced: "Enforced by tenant", tenant: "Tenant default", custom: "Custom", default: "Default", derived: "Derived" } as const;
type Provenance = keyof typeof PROVENANCE;

function provenanceOf(g: CodegenGeneratorView, f: CodegenOptionField, chosen: Record<string, Value>): Provenance {
  if (g.locked.includes(f.key)) return "enforced";
  if (f.key in chosen && chosen[f.key] !== "") return "custom";
  if (f.key in g.tenantDefaults && g.tenantDefaults[f.key] !== "") return "tenant";
  return f.package ? "derived" : "default";
}

/**
 * Choose the code generators whose output joins an AsyncAPI Git PR. Only tenant-enabled generators are offered. Each option
 * shows its effective value and where it comes from (default, tenant default, enforced, derived package, custom); only the
 * options a deployer changes are stored, so later tenant defaults still apply. A saved selection naming a generator that is
 * no longer offered is shown as removed and never sent again.
 */
export function CodegenPicker({ generators, value, onChange, destination, configureHref, derivedPackages, hasHeaderSources }: {
  generators: CodegenGeneratorView[];
  value: CodegenSelection;
  onChange: (value: CodegenSelection) => void;
  /** Destination contract version shown in the header, e.g. "1.2.0" → "goes to 1.2.0/generated/". */
  destination?: string;
  configureHref?: string | null;
  /** Packages that empty package options resolve to (shown as placeholders). */
  derivedPackages?: DerivedPackages;
  /** The event sets header value sources: says which generator fills them. */
  hasHeaderSources?: boolean;
}) {
  const offered = new Map(generators.map((g) => [g.id, g]));
  const current = value.filter((s) => offered.has(s.generatorId));
  const stale = value.filter((s) => !offered.has(s.generatorId));
  const selected = (id: string) => current.find((s) => s.generatorId === id);
  const emit = (next: CodegenSelection) => onChange(next.filter((s) => offered.has(s.generatorId)));
  const toggle = (g: CodegenGeneratorView, on: boolean) => emit(on ? [...current, { generatorId: g.id, options: {} }] : current.filter((s) => s.generatorId !== g.id));
  const setOption = (g: CodegenGeneratorView, key: string, v: Value | undefined) => emit(current.map((s) => {
    if (s.generatorId !== g.id) return s;
    const options = { ...s.options };
    if (v === undefined || v === "") delete options[key]; else options[key] = v;
    return { ...s, options };
  }));
  const languages = [...new Set(generators.map((g) => g.language))];

  return <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4" data-testid="codegen-picker">
    <legend className="px-1 text-sm font-medium">Generated code</legend>
    <p className="text-xs text-muted-foreground">{current.length ? `${current.length} selected · goes to ${destination ? `${destination}/` : ""}generated/` : "None selected · the PR carries the schema files only"}</p>
    {hasHeaderSources && <p data-testid="codegen-header-sources-note" className="text-xs text-muted-foreground">{HEADER_SOURCES_NOTE}</p>}
    {stale.length > 0 && <div className="flex flex-wrap gap-2">{stale.map((s) => <Badge key={s.generatorId} variant="warning">{s.generatorId} — disabled by tenant settings</Badge>)}</div>}
    {!generators.length ? <p className="text-sm text-muted-foreground">No code generators are enabled for this tenant.{configureHref && <> <Link href={configureHref} className="text-primary underline">Code generation settings</Link></>}</p>
      : <div className={cn("grid min-w-0 gap-3", languages.length > 1 && "md:grid-cols-2")}>{languages.map((language) => <div key={language} role="group" aria-label={language} className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
        <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{language}</p>
        {generators.filter((g) => g.language === language).map((g) => {
          const choice = selected(g.id);
          const chosen = choice?.options ?? {};
          return <div key={g.id} className={cn("flex min-w-0 flex-col gap-2", !g.available && "opacity-70")}>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox className="mt-0.5" checked={!!choice} disabled={!g.available && !choice} onChange={(e) => toggle(g, e.target.checked)} />
              <span className="flex min-w-0 flex-col"><span>{g.label}</span><span className="text-xs text-muted-foreground">v{g.version}{choice ? ` · generated/${g.id}/` : ""}</span>{!g.available && g.reason && <span className="text-xs text-warning">{g.reason}{choice ? " · skipped in this preview" : ""}</span>}</span>
            </label>
            {choice && g.fields.length > 0 && <div className={cn("ml-6 grid min-w-0 gap-3 sm:grid-cols-2", languages.length === 1 && "lg:grid-cols-4")}>{[...g.fields.filter((f) => f.kind !== "boolean"), ...g.fields.filter((f) => f.kind === "boolean")].map((f, i, all) => {
              const id = `codegen-${g.id}-${f.key}`;
              const provenance = provenanceOf(g, f, chosen);
              const locked = provenance === "enforced";
              const effective: Value = locked ? (g.defaults[f.key] ?? f.default) : (f.key in chosen ? chosen[f.key] : (g.defaults[f.key] ?? f.default));
              const derived = f.package ? (derivedPackages?.[f.package.source][f.package.language] ?? derivedPackages?.event[f.package.language]) : undefined;
              const badge = <span data-testid={`provenance-${g.id}-${f.key}`} className={cn("inline-flex items-center gap-1 text-[11px]", provenance === "custom" ? "text-primary" : "text-muted-foreground")}>{locked && <Lock className="size-3" aria-hidden="true" />}{PROVENANCE[provenance]}</span>;
              const reset = provenance === "custom" && <Button type="button" variant="ghost" size="xs" aria-label={`Reset ${f.label}`} onClick={() => setOption(g, f.key, undefined)}>Reset</Button>;
              // Yes/no options share one wrapping row under the text and select options.
              if (f.kind === "boolean") return all[i - 1]?.kind === "boolean" ? null : <div key="flags" className="col-span-full flex flex-wrap items-center gap-x-6 gap-y-2">{all.slice(i).map((b) => {
                const bid = `codegen-${g.id}-${b.key}`, bp = provenanceOf(g, b, chosen), bl = bp === "enforced";
                const bv: Value = bl ? (g.defaults[b.key] ?? b.default) : (b.key in chosen ? chosen[b.key] : (g.defaults[b.key] ?? b.default));
                return <div key={b.key} className="flex items-center gap-2 text-xs"><label className="flex items-center gap-2"><Checkbox id={bid} checked={bv === true} disabled={bl} onChange={(e) => setOption(g, b.key, e.target.checked)} />{b.label}</label><span data-testid={`provenance-${g.id}-${b.key}`} className={cn("inline-flex items-center gap-1 text-[11px]", bp === "custom" ? "text-primary" : "text-muted-foreground")}>{bl && <Lock className="size-3" aria-hidden="true" />}{PROVENANCE[bp]}</span>{bp === "custom" && <Button type="button" variant="ghost" size="xs" aria-label={`Reset ${b.label}`} onClick={() => setOption(g, b.key, undefined)}>Reset</Button>}</div>;
              })}</div>;
              return <div key={f.key} className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2"><label htmlFor={id} className="text-xs font-medium">{f.label}</label>{badge}{reset}</div>
                {f.kind === "select"
                  ? <NativeSelect id={id} value={String(effective)} disabled={locked} onChange={(e) => setOption(g, f.key, e.target.value)}>{f.choices!.map((c) => <option key={c} value={c}>{c}</option>)}</NativeSelect>
                  : <Input id={id} className="font-mono text-xs" spellCheck={false} maxLength={250} disabled={locked} placeholder={f.package ? (derived ?? "Derived from the schema's place in the hierarchy") : undefined} value={String(effective ?? "")} onChange={(e) => setOption(g, f.key, e.target.value)} />}
                {f.help && !f.package && <p className="text-xs text-muted-foreground">{f.help}</p>}
              </div>;
            })}</div>}
          </div>;
        })}
      </div>)}</div>}
  </fieldset>;
}
