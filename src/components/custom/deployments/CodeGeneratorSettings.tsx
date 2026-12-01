"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { getCodeGeneratorSettingsAction, installCodeGeneratorsAction, saveCodeGeneratorSettingsAction } from "@/app/(dashboard)/admin/emitters/codegen/actions";
import type { CodegenCategory } from "@/lib/codegen/catalog";
import { DEFAULT_PACKAGE_PATTERN, PACKAGE_LANGUAGE_LABELS, renderPackagePattern, validatePackagePattern, type PackageLanguage } from "@/lib/codegen/packages";
import type { CodeGeneratorSettings as Settings } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const CATEGORIES: { key: CodegenCategory; label: string; description: string }[] = [
  { key: "code", label: "Code", description: "Producers, consumers and SDKs." },
  { key: "models", label: "Models", description: "Payload model classes only." },
  { key: "docs", label: "Docs", description: "Rendered documentation." },
];
const ENGINES: Record<CodegenGeneratorView["engine"], string> = { "asyncapi-template": "AsyncAPI template", zenwave: "Spring Cloud Stream producers and consumers, plus payload models", modelina: "Modelina" };
const EXAMPLE = { tenant: "acme", domain: "identity", product: "accounts", schema: "account-changed" };
const EXAMPLE_LANGUAGES: PackageLanguage[] = ["java", "csharp", "go"];
const EMPTY: Settings = { enabled: {}, defaults: {}, locked: {} };

/** The settings that are actually set: enabled generators, non-empty defaults and locks, a non-empty pattern. */
function normalized(s: Settings): Settings {
  return {
    enabled: Object.fromEntries(Object.entries(s.enabled).filter(([, on]) => on)),
    defaults: Object.fromEntries(Object.entries(s.defaults).filter(([, v]) => Object.keys(v).length)),
    locked: Object.fromEntries(Object.entries(s.locked).filter(([, v]) => v.length)),
    ...(s.packagePattern?.trim() ? { packagePattern: s.packagePattern.trim() } : {}),
  };
}

/**
 * Platform-wide code generation (one setting for every tenant): which generators deployers may add to AsyncAPI Git PRs, their default
 * options (which it can enforce, so workflows and deliveries cannot change them) and the one package naming pattern every language uses.
 */
export function CodeGeneratorSettings() {
  const [generators, setGenerators] = useState<CodegenGeneratorView[] | null>(null);
  const [draft, setDraft] = useState<Settings>(EMPTY);
  const [saved, setSaved] = useState(JSON.stringify(EMPTY));
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const load = useCallback(async () => {
    const r = await getCodeGeneratorSettingsAction();
    if ("error" in r) throw new Error(r.error);
    const s = { ...EMPTY, ...r.data.settings };
    setGenerators(r.data.generators); setDraft(s); setSaved(JSON.stringify(normalized(s))); setError(null);
  }, []);
  useEffect(() => {
    // Loading updates state only after the server action resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load().catch((e: Error) => setError(e.message));
  }, [load]);
  const pattern = draft.packagePattern ?? "";
  const patternProblem = pattern.trim() ? validatePackagePattern(pattern) : null;
  const invalid = !!patternProblem;
  const dirty = JSON.stringify(normalized(draft)) !== saved;

  function setDefault(g: CodegenGeneratorView, key: string, value: string | boolean, catalogDefault: string | boolean) {
    setDraft((d) => {
      const current = { ...d.defaults[g.id] };
      if (value === catalogDefault) delete current[key]; else current[key] = value;
      return { ...d, defaults: { ...d.defaults, [g.id]: current } };
    });
  }
  function setLocked(g: CodegenGeneratorView, key: string, on: boolean) {
    setDraft((d) => {
      const keys = new Set(d.locked[g.id] ?? []);
      if (on) keys.add(key); else keys.delete(key);
      return { ...d, locked: { ...d.locked, [g.id]: [...keys] } };
    });
  }
  function install() {
    setInstalling(true); setError(null);
    void installCodeGeneratorsAction().then((r) => {
      if ("error" in r) throw new Error(r.error);
      setGenerators(r.data.generators);
      toast.success(r.data.generators.some((g) => g.engine === "zenwave" && !g.available) ? "Code generator installed; it still needs Java 17+ to run" : "Code generator installed");
    }).catch((e: Error) => setError(e.message)).finally(() => setInstalling(false));
  }
  function save() {
    setBusy(true); setError(null);
    void saveCodeGeneratorSettingsAction(normalized(draft)).then(async (r) => {
      if ("error" in r) throw new Error(r.error);
      await load(); toast.success("Code generation settings saved");
    }).catch((e: Error) => setError(e.message)).finally(() => setBusy(false));
  }

  return <section className="flex min-w-0 max-w-4xl flex-col gap-5 rounded-lg border border-border p-4" aria-labelledby="codegen-heading" data-testid="code-generator-settings">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1"><h2 id="codegen-heading" className="text-base font-semibold">Code generation</h2><p className="text-sm text-muted-foreground">Applies to every tenant. Choose the generators deployers may add to AsyncAPI Git PRs, their default options and how generated packages are named. Generated code is reviewed with the contract and delivered in the same PR, under the version&apos;s <span className="font-mono">generated/</span> folder. Generators are off until enabled here.</p></div>
      <Button disabled={busy || !generators || !dirty || invalid} onClick={save}>Save code generation</Button>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

    {generators && CATEGORIES.map((c) => {
      const rows = generators.filter((g) => g.category === c.key);
      if (!rows.length) return null;
      return <section key={c.key} aria-labelledby={`codegen-${c.key}`} className="flex min-w-0 flex-col gap-1">
        <div className="flex items-baseline gap-2"><h3 id={`codegen-${c.key}`} className="text-sm font-semibold">{c.label}</h3><span className="text-xs text-muted-foreground">{c.description}</span></div>
        <ul className="divide-y divide-border rounded-md border border-border">{rows.map((g) => {
          const enabled = !!draft.enabled[g.id];
          const styleFields = g.fields.filter((f) => !f.package);
          const label = `Defaults for ${g.label}`;
          return <li key={g.id} className="flex min-w-0 flex-col gap-2 px-3 py-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className="w-24 shrink-0 text-sm text-muted-foreground">{g.language}</span>
              <span className="flex min-w-0 flex-1 flex-col"><span className="text-sm font-medium">{g.label}</span><span className="text-xs text-muted-foreground">{ENGINES[g.engine]} · v{g.version}</span>{!g.available && g.reason && <span className="text-xs text-warning">{g.reason}</span>}</span>
              {enabled && styleFields.length > 0 && <Button type="button" variant="ghost" size="sm" aria-label={`Configure ${g.label}`} aria-expanded={!!open[g.id]} onClick={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))}>Configure{(draft.locked[g.id]?.length ?? 0) > 0 ? ` · ${draft.locked[g.id]!.length} enforced` : ""}</Button>}
              {g.installable
                ? <Button type="button" variant="outline" size="sm" disabled={installing} aria-label={`Install ${g.label}`} onClick={install}>{installing ? "Installing…" : "Install"}</Button>
                : <Badge variant={g.available ? "success" : "warning"}>{g.available ? "Available" : "Not installed"}</Badge>}
              <Switch aria-label={`Enable ${g.label}`} checked={enabled} disabled={busy} onCheckedChange={(on: boolean) => setDraft((d) => ({ ...d, enabled: { ...d.enabled, [g.id]: on } }))} />
            </div>
            {enabled && open[g.id] && <fieldset role="group" aria-label={label} className="ml-0 grid min-w-0 gap-3 rounded-md bg-muted/20 p-3 sm:ml-28 sm:grid-cols-2">
              <p className="text-xs text-muted-foreground sm:col-span-2">Workflows start from these values. <strong>Enforce</strong> keeps one fixed for every workflow and deployment.</p>
              {styleFields.map((f) => {
                const id = `tenant-${g.id}-${f.key}`;
                const value = draft.defaults[g.id]?.[f.key] ?? f.default;
                const locked = draft.locked[g.id]?.includes(f.key) ?? false;
                const enforce = <label className="flex items-center gap-1.5 text-xs text-muted-foreground"><Checkbox aria-label={`Enforce ${f.label}`} checked={locked} onChange={(e) => setLocked(g, f.key, e.target.checked)} />Enforce</label>;
                if (f.kind === "boolean") return <div key={f.key} className="flex flex-wrap items-center justify-between gap-2 text-sm"><label className="flex items-center gap-2"><Checkbox id={id} checked={value === true} onChange={(e) => setDefault(g, f.key, e.target.checked, f.default)} />{f.label}</label>{enforce}</div>;
                return <div key={f.key} className="flex min-w-0 flex-col gap-1">
                  <div className="flex items-center justify-between gap-2"><label htmlFor={id} className="text-xs font-medium">{f.label}</label>{enforce}</div>
                  {f.kind === "select"
                    ? <NativeSelect id={id} value={String(value)} onChange={(e) => setDefault(g, f.key, e.target.value, f.default)}>{f.choices!.map((ch) => <option key={ch} value={ch}>{ch}</option>)}</NativeSelect>
                    : <Input id={id} className="text-xs" maxLength={250} value={String(value)} onChange={(e) => setDefault(g, f.key, e.target.value, f.default)} />}
                </div>;
              })}
            </fieldset>}
          </li>;
        })}</ul>
      </section>;
    })}

    {generators && <section aria-labelledby="codegen-packages" className="flex min-w-0 flex-col gap-2">
      <div><h3 id="codegen-packages" className="text-sm font-semibold">Package naming</h3><p className="text-xs text-muted-foreground">One pattern for every language. Each schema gets its package from its place in the hierarchy: <span className="font-mono">{"{tenant}"}</span>, <span className="font-mono">{"{domain}"}</span>, <span className="font-mono">{"{product}"}</span>, <span className="font-mono">{"{schema}"}</span>, written in each language&apos;s casing (Go keeps the last segment). Shared entities keep their owner&apos;s package. A single schema can override its package from an event&apos;s Deployments tab.</p></div>
      <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
        <label htmlFor="package-pattern" className="text-xs font-medium">Package pattern</label>
        <Input id="package-pattern" className="font-mono text-xs" spellCheck={false} maxLength={250} placeholder={DEFAULT_PACKAGE_PATTERN} value={pattern} aria-invalid={!!patternProblem} onChange={(e) => setDraft((d) => ({ ...d, packagePattern: e.target.value }))} />
        {patternProblem ? <p className="text-xs text-destructive">{patternProblem}</p>
          : <dl className="grid gap-x-3 gap-y-0.5 text-xs text-muted-foreground sm:grid-cols-[auto_1fr]">{EXAMPLE_LANGUAGES.map((l) => <div key={l} className="contents"><dt>{PACKAGE_LANGUAGE_LABELS[l]}</dt><dd data-testid={`package-example-${l}`} className="break-all font-mono">{renderPackagePattern(l, pattern.trim() || DEFAULT_PACKAGE_PATTERN, EXAMPLE)}</dd></div>)}</dl>}
      </div>
    </section>}
  </section>;
}
