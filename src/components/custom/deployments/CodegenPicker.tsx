"use client";

import { useState } from "react";
import Link from "next/link";
import Lock from "lucide-react/icons/lock";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import ChevronDown from "lucide-react/icons/chevron-down";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { getCodegenCatalog, type CodegenOptionField } from "@/lib/codegen/catalog";
import type { CodegenSelection, DerivedPackages } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";
import { DEFAULT_CODEGEN_LANGUAGE } from "@/lib/codegen/defaults";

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
 * Choose the code generators whose output joins an AsyncAPI Git PR: pick a language in the selector on the right (Java, the default,
 * first), then its generators and options. A language with nothing installed is listed disabled with how to make it available. Only tenant-enabled generators are offered. Each option
 * shows its effective value and where it comes from (default, tenant default, enforced, derived package, custom); only the
 * options a deployer changes are stored, so later tenant defaults still apply. A saved selection naming a generator that is
 * no longer offered is shown as removed and never sent again.
 */
export function CodegenPicker({ generators, value, onChange, configureHref, derivedPackages }: {
  generators: CodegenGeneratorView[];
  value: CodegenSelection;
  onChange: (value: CodegenSelection) => void;
  configureHref?: string | null;
  /** Packages that empty package options resolve to (shown as placeholders). */
  derivedPackages?: DerivedPackages;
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
  // Every catalogued language, Java first (the default), then by name: a language with nothing usable is listed disabled with how to
  // make it available, so the deployer sees what exists.
  const languages = [...new Set([...generators.map((g) => g.language), ...getCodegenCatalog().map((e) => e.language)])]
    .sort((a, b) => Number(b === DEFAULT_CODEGEN_LANGUAGE) - Number(a === DEFAULT_CODEGEN_LANGUAGE) || a.localeCompare(b));
  const usable = (language: string) => generators.some((g) => g.language === language && (g.available || selected(g.id)));
  const count = (language: string) => current.filter((s) => offered.get(s.generatorId)?.language === language).length;
  const unavailable = (language: string): string | null => {
    if (usable(language)) return null;
    return generators.some((g) => g.language === language)
      ? `The ${language} generator is enabled but not installed on this server. An administrator installs it in Admin › Workflows › Code generation.`
      : `No ${language} generator is enabled for this tenant. A tenant administrator enables one in Admin › Workflows › Code generation; an operator offers catalogued generators that are not verified yet with CODEGEN_ALLOW_UNVERIFIED=true.`;
  };
  const [chosenLanguage, setLanguage] = useState<string | null>(null);
  // Until the deployer picks one: the first language with a selection, else Java, else the first usable language.
  const language = chosenLanguage && usable(chosenLanguage) ? chosenLanguage
    : languages.find((l) => count(l) > 0) ?? (usable(DEFAULT_CODEGEN_LANGUAGE) ? DEFAULT_CODEGEN_LANGUAGE : languages.find(usable) ?? DEFAULT_CODEGEN_LANGUAGE);
  const shown = (l: string) => count(l) ? `${l} (${count(l)})` : l;

  return <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4" data-testid="codegen-picker">
    <legend className="px-1 text-sm font-medium">Generated code</legend>
    {generators.length > 0 && <div className="flex min-w-0 items-center justify-between gap-3">
      <p className="text-xs text-muted-foreground">{language} generators and their options</p>
      <DropdownMenu>
        <DropdownMenuTrigger data-testid="codegen-language" aria-label={`Language: ${shown(language)}`}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-sm font-medium hover:bg-accent">
          {shown(language)}<ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuRadioGroup value={language} onValueChange={(v) => setLanguage(String(v))}>
            {languages.map((l) => {
              const reason = unavailable(l);
              return <DropdownMenuRadioItem key={l} value={l} disabled={!!reason} title={reason ?? undefined} aria-label={reason ? `${l}: ${reason}` : shown(l)}>
                <span className="flex w-full min-w-0 items-center gap-2"><span>{shown(l)}</span>{reason && <span className="ml-auto text-xs text-muted-foreground">{generators.some((g) => g.language === l) ? "not installed" : "not enabled"}</span>}</span>
              </DropdownMenuRadioItem>;
            })}
          </DropdownMenuRadioGroup>
          <p className="border-t border-border px-2 pt-2 pb-1 text-xs text-muted-foreground">Unavailable languages: a tenant administrator enables and installs generators in Admin › Workflows › Code generation. Hover one for details.</p>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>}
    {stale.length > 0 && <div className="flex flex-wrap gap-2">{stale.map((s) => <Badge key={s.generatorId} variant="warning">{s.generatorId} — disabled by tenant settings</Badge>)}</div>}
    {!generators.length ? <p className="text-sm text-muted-foreground">No code generators are enabled for this tenant.{configureHref && <> <Link href={configureHref} className="text-primary underline">Code generation settings</Link></>}</p>
      : <div className="grid min-w-0 gap-3">{[language].map((language) => <div key={language} role="group" aria-label={language} className="flex min-w-0 flex-col gap-2">
        {generators.filter((g) => g.language === language).map((g) => {
          const choice = selected(g.id);
          const chosen = choice?.options ?? {};
          return <div key={g.id} className={cn("flex min-w-0 flex-col gap-2", !g.available && "opacity-70")}>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox className="mt-0.5" checked={!!choice} disabled={!g.available && !choice} onChange={(e) => toggle(g, e.target.checked)} />
              <span className="flex min-w-0 flex-col"><span>{g.label}</span><span className="text-xs text-muted-foreground">v{g.version}{choice ? ` · generated/${g.id}/` : ""}</span>{!g.available && g.reason && <span className="text-xs text-warning">{g.reason}{choice ? " · skipped in this preview" : ""}</span>}</span>
            </label>
            {choice && g.fields.length > 0 && <div className="ml-6 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">{[...g.fields.filter((f) => f.kind !== "boolean"), ...g.fields.filter((f) => f.kind === "boolean")].map((f, i, all) => {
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
