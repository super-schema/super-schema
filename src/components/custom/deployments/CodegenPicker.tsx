"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import Lock from "lucide-react/icons/lock";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import ChevronDown from "lucide-react/icons/chevron-down";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { CODEGEN_TOOLS, getCodegenCatalog, type CodegenOptionField } from "@/lib/codegen/catalog";
import { codegenOutputDirs } from "@/lib/codegen/output-dirs";
import type { CodegenSelection, DerivedPackages } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";
import { DEFAULT_CODEGEN_LANGUAGE } from "@/lib/codegen/defaults";

type Value = string | boolean;
const PROVENANCE = { enforced: "Enforced by platform", tenant: "Platform default", custom: "Custom", default: "Default", derived: "Derived" } as const;
type Provenance = keyof typeof PROVENANCE;

function provenanceOf(g: CodegenGeneratorView, f: CodegenOptionField, chosen: Record<string, Value>): Provenance {
  if (g.locked.includes(f.key)) return "enforced";
  if (f.key in chosen && chosen[f.key] !== "") return "custom";
  if (f.key in g.tenantDefaults && g.tenantDefaults[f.key] !== "") return "tenant";
  return f.package ? "derived" : "default";
}

/**
 * Choose the code generators whose output joins an AsyncAPI Git PR. One line by default: a "Generate code" switch (off drops every
 * generator; on again restores the last selection) and a summary of what runs; "Options" expands the configuration (and `children`,
 * e.g. package names). Expanded: tick one or more languages in the selector on the right (Java, the default, first); each shows its generators and options. A language with nothing installed is listed disabled with how to make it available. Only tenant-enabled generators are offered. Each option
 * shows its effective value and where it comes from (default, platform default, enforced, derived package, custom); only the
 * options a deployer changes are stored, so later platform defaults still apply. A saved selection naming a generator that is
 * no longer offered is shown as removed and never sent again.
 */
export function CodegenPicker({ generators, value, onChange, configureHref, derivedPackages, defaultOpen = false, children }: {
  generators: CodegenGeneratorView[];
  value: CodegenSelection;
  onChange: (value: CodegenSelection) => void;
  configureHref?: string | null;
  /** Packages that empty package options resolve to (shown as placeholders). */
  derivedPackages?: DerivedPackages;
  /** Start expanded (a workflow's defaults are edited there; a delivery starts collapsed). */
  defaultOpen?: boolean;
  /** More configuration shown when expanded, under the generators. */
  children?: ReactNode;
}) {
  const offered = new Map(generators.map((g) => [g.id, g]));
  const current = value.filter((s) => offered.has(s.generatorId));
  const stale = value.filter((s) => !offered.has(s.generatorId));
  const selected = (id: string) => current.find((s) => s.generatorId === id);
  // The folder each selected generator writes in the PR (the same rule the preview uses).
  const dirOf = new Map(codegenOutputDirs(current.map((s) => { const g = offered.get(s.generatorId)!; return { id: g.id, language: g.language, options: { ...g.defaults, ...s.options } }; }))
    .map((dir, i) => [current[i].generatorId, dir]));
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
      ? `The ${language} generator is enabled but not installed on this server. A platform administrator installs it in Admin › Code Generation › Code generators.`
      : `No ${language} generator is enabled. A platform administrator enables one in Admin › Code Generation › Code generators; an operator offers catalogued generators that are not verified yet with CODEGEN_ALLOW_UNVERIFIED=true.`;
  };
  // Several languages at once: every language with a selected generator is shown. Ticking a language in the menu selects its first
  // available generator (the code generator before models); unticking it drops all of that language's generators. With nothing selected,
  // the default language (Java, else the first usable one) is shown so a generator can be ticked.
  const fallback = usable(DEFAULT_CODEGEN_LANGUAGE) ? DEFAULT_CODEGEN_LANGUAGE : languages.find(usable) ?? DEFAULT_CODEGEN_LANGUAGE;
  const shownLanguages = languages.some((l) => count(l) > 0) ? languages.filter((l) => count(l) > 0) : [fallback];
  const language = shownLanguages[0];
  const toggleLanguage = (l: string, next: boolean) => {
    if (!next) { emit(current.filter((s) => offered.get(s.generatorId)?.language !== l)); return; }
    const first = generators.find((g) => g.language === l && g.available);
    if (first && !selected(first.id)) emit([...current, { generatorId: first.id, options: {} }]);
  };
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  // The selection before "Generate code" was unticked, restored when it is ticked again.
  const remembered = useRef<CodegenSelection>([]);
  const on = current.length > 0;
  const toggleAll = (next: boolean) => {
    if (!next) { remembered.current = current; emit([]); return; }
    const restore = remembered.current.filter((s) => offered.get(s.generatorId)?.available);
    const first = generators.find((g) => g.language === language && g.available) ?? generators.find((g) => g.available);
    emit(restore.length ? restore : first ? [{ generatorId: first.id, options: {} }] : []);
  };
  const summary = languages.filter((l) => count(l) > 0)
    .map((l) => ({ language: l, labels: current.filter((s) => offered.get(s.generatorId)?.language === l).map((s) => offered.get(s.generatorId)!.label) }));

  return <fieldset aria-label="Generated code" className="flex min-w-0 flex-col rounded-lg border border-border" data-testid="codegen-picker">
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
      <label className="flex shrink-0 items-center gap-2 text-sm font-medium">
        <Checkbox checked={on} disabled={!on && !generators.some((g) => g.available)} onChange={(e) => toggleAll(e.target.checked)} data-testid="codegen-enabled" />Generate code
      </label>
      {!generators.length
        ? <p className="min-w-0 flex-1 text-xs text-muted-foreground">No code generators are enabled.{configureHref && <> <Link href={configureHref} className="text-primary underline">Code generation settings</Link></>}</p>
        : <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground" data-testid="codegen-summary" title={summary.map((g) => `${g.language}: ${g.labels.join(", ")}`).join(" · ") || undefined}>
          {summary.length ? summary.map((g, i) => <span key={g.language}>{i > 0 && " · "}{!g.labels.every((l) => l.startsWith(g.language)) && <><span className="font-medium text-foreground">{g.language}</span> </>}{g.labels.join(", ")}</span>) : "Off: the PR carries the contract only"}
        </p>}
      {generators.length > 0 && <div className="ml-auto flex shrink-0 items-center gap-1">
        {open && <DropdownMenu>
          <DropdownMenuTrigger data-testid="codegen-language" aria-label={`Languages: ${shownLanguages.join(", ")}`}
            className="inline-flex max-w-64 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-sm font-medium hover:bg-accent">
            <span className="truncate">{shownLanguages.join(", ")}</span><ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">Generate code in one or more languages.</p>
            {languages.map((l) => {
              const reason = unavailable(l);
              return <DropdownMenuCheckboxItem key={l} checked={count(l) > 0} disabled={!!reason} title={reason ?? undefined} aria-label={reason ? `${l}: ${reason}` : l}
                onCheckedChange={(next: boolean) => toggleLanguage(l, next)}>
                <span className="flex w-full min-w-0 items-center gap-2"><span>{l}</span>
                  {count(l) > 0 && <span className="ml-auto text-xs text-muted-foreground">{count(l)} selected</span>}
                  {reason && <span className="ml-auto text-xs text-muted-foreground">{generators.some((g) => g.language === l) ? "not installed" : "not enabled"}</span>}</span>
              </DropdownMenuCheckboxItem>;
            })}
            <p className="border-t border-border px-2 pt-2 pb-1 text-xs text-muted-foreground">Unavailable languages: a platform administrator enables and installs generators in Admin › Code Generation › Code generators. Hover one for details.</p>
          </DropdownMenuContent>
        </DropdownMenu>}
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={bodyId} data-testid="codegen-toggle" onClick={() => setOpen(!open)}>
          Options<ChevronDown data-icon="inline-end" className={cn("transition-transform", open && "rotate-180")} aria-hidden="true" />
        </Button>
      </div>}
    </div>
    {stale.length > 0 && <div className="flex flex-wrap gap-2 px-4 pb-2.5">{stale.map((s) => <Badge key={s.generatorId} variant="warning">{s.generatorId} — disabled in code generation settings</Badge>)}</div>}
    {open && generators.length > 0 && <div id={bodyId} className="flex min-w-0 flex-col gap-3 border-t border-border px-4 py-3">
      <div className="grid min-w-0 gap-3">{shownLanguages.map((language) => <div key={language} role="group" aria-label={language} className="flex min-w-0 flex-col gap-2">
        {shownLanguages.length > 1 && <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{language}</h4>}
        {generators.filter((g) => g.language === language).map((g) => {
          const choice = selected(g.id);
          const chosen = choice?.options ?? {};
          return <div key={g.id} className={cn("flex min-w-0 flex-col gap-2", !g.available && "opacity-70")}>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox className="mt-0.5" checked={!!choice} disabled={!g.available && !choice} onChange={(e) => toggle(g, e.target.checked)} />
              <span className="flex min-w-0 flex-col"><span>{g.label}</span><span className="text-xs text-muted-foreground" data-testid={`codegen-subtitle-${g.id}`}>{CODEGEN_TOOLS[g.engine]} v{g.version}{dirOf.has(g.id) ? ` · ${dirOf.get(g.id)}/` : ""}</span>{!g.available && g.reason && <span className="text-xs text-warning">{g.reason}{choice ? " · skipped in this preview" : ""}</span>}</span>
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
      </div>)}</div>
      {children}
    </div>}
  </fieldset>;
}
