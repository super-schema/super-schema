"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import AlertCircle from "lucide-react/icons/alert-circle";
import Check from "lucide-react/icons/check";
import Loader2 from "lucide-react/icons/loader-2";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { getCodeGeneratorSettingsAction, installCodeGeneratorsAction, saveCodeGeneratorSettingsAction } from "@/app/(dashboard)/admin/emitters/codegen/actions";
import { CODEGEN_TOOLKIT_PARTS, CODEGEN_TOOLS, type CodegenCategory, type CodegenToolkitPart } from "@/lib/codegen/catalog";
import { DEFAULT_PACKAGE_PATTERN, PACKAGE_LANGUAGE_LABELS, renderPackagePattern, validatePackagePattern, type PackageLanguage } from "@/lib/codegen/packages";
import type { CodeGeneratorSettings as Settings } from "@/lib/codegen/settings";
import type { CodegenGeneratorView } from "@/lib/codegen/view";

const CATEGORIES: { key: CodegenCategory; label: string; description: string }[] = [
  { key: "code", label: "Code", description: "Producers, consumers and SDKs." },
  { key: "models", label: "Models", description: "Payload model classes only." },
  { key: "docs", label: "Docs", description: "Rendered documentation." },
];
/** What a generator writes, when its label does not say it: shown before the tool and version. */
const WRITES: Partial<Record<CodegenGeneratorView["engine"], string>> = { zenwave: "Spring Cloud Stream producers and consumers, plus payload models" };
/** Install fetches a whole part: the Node generators share one pinned lockfile, so they install together. */
const TOOLKIT: Record<CodegenToolkitPart, { label: string; description: string }> = {
  node: { label: "Node generators", description: "Modelina models and AsyncAPI templates. Installing needs npm." },
  java: { label: "Java code generator", description: "Spring Cloud Stream producers, consumers and payload models. Installing needs Maven; running needs Java 17+." },
};
const EXAMPLE = { tenant: "acme", domain: "identity", product: "accounts", schema: "account-changed" };
const EXAMPLE_LANGUAGES: PackageLanguage[] = ["java", "kotlin", "go"];
const EMPTY: Settings = { enabled: {}, defaults: {}, locked: {} };
/** Every change saves itself this long after the last one (a typed pattern or text default saves once typing pauses). */
const AUTOSAVE_MS = 500;
type SaveState = { state: "idle" | "saving" | "saved" | "invalid" } | { state: "error"; message: string };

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
  const [saveState, setSaveState] = useState<SaveState>({ state: "idle" });
  const [saving, setSaving] = useState(false);
  // The payload of the last failed save: not retried until the settings change again.
  const [failed, setFailed] = useState<string | null>(null);
  const [installing, setInstalling] = useState<CodegenToolkitPart[] | null>(null);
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
  const payload = JSON.stringify(normalized(draft));
  const dirty = payload !== saved;
  const loaded = !!generators;

  // Autosave: one save at a time, AUTOSAVE_MS after the last change. A change made while a save runs is sent when it finishes (the
  // baseline moves, the draft still differs). The server validates the whole object again, so a client check never stands alone.
  const save = useCallback((body: string) => {
    setSaving(true); setSaveState({ state: "saving" });
    void saveCodeGeneratorSettingsAction(JSON.parse(body) as Settings).then((r) => {
      if ("error" in r) throw new Error(r.error);
      setSaved(body); setFailed(null); setSaveState({ state: "saved" });
    }).catch((e: Error) => { setFailed(body); setSaveState({ state: "error", message: e.message }); }).finally(() => setSaving(false));
  }, []);
  useEffect(() => {
    if (!loaded || saving || !dirty || payload === failed) return;
    if (invalid) return;
    const timer = setTimeout(() => save(payload), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [loaded, saving, dirty, invalid, payload, failed, save]);
  // Leaving the page within the debounce still saves the last valid change.
  const latest = useRef({ payload, dirty, invalid, loaded });
  useEffect(() => { latest.current = { payload, dirty, invalid, loaded }; });
  useEffect(() => () => {
    const l = latest.current;
    if (l.loaded && l.dirty && !l.invalid) void saveCodeGeneratorSettingsAction(JSON.parse(l.payload) as Settings);
  }, []);
  // One row per toolkit part that backs an offered generator: installed when every generator of the part is available. A part
  // that is missing but not installable has no usable toolkit folder, except the Java part, which can be installed but lack a JRE:
  // its generator row says so, and the part repeats it because that is the one thing Install cannot fix.
  const toolkit = (generators ?? []).length ? CODEGEN_TOOLKIT_PARTS.flatMap((part) => {
    const rows = generators!.filter((g) => g.part === part);
    if (!rows.length) return [];
    const missing = rows.filter((g) => !g.available);
    const installable = missing.some((g) => g.installable);
    return [{ part, count: rows.length, installed: !missing.length, installable, reason: part === "java" && !installable ? missing[0]?.reason : undefined }];
  }) : [];
  const installableParts = toolkit.filter((t) => t.installable).map((t) => t.part);
  // A language listed more than once (e.g. Java: the code generator and Modelina models) shows each row's flavor under it.
  const sharedLanguages = new Set((generators ?? []).map((g) => g.language).filter((l, i, all) => all.indexOf(l) !== i));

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
  function install(parts: CodegenToolkitPart[]) {
    setInstalling(parts); setError(null);
    void installCodeGeneratorsAction(parts).then((r) => {
      if ("error" in r) throw new Error(r.error);
      setGenerators(r.data.generators);
      const names = parts.map((part) => TOOLKIT[part].label).join(" and ");
      const needsJava = parts.includes("java") && r.data.generators.some((g) => g.part === "java" && !g.available && !g.installable);
      toast.success(needsJava ? `${names} installed; the Java code generator still needs Java 17+ to run` : `${names} installed`);
    }).catch((e: Error) => setError(e.message)).finally(() => setInstalling(null));
  }

  return <section className="flex min-w-0 max-w-4xl flex-col gap-5 rounded-lg border border-border p-4" aria-labelledby="codegen-heading" data-testid="code-generator-settings">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1"><h2 id="codegen-heading" className="text-base font-semibold">Code generators</h2><p className="text-sm text-muted-foreground">Applies to every tenant. Choose the generators deployers may add to AsyncAPI Git PRs, their default options and how generated packages are named. Generated code is reviewed with the contract and delivered in the same PR, under the version&apos;s <span className="font-mono">generated/</span> folder. Generators are off until enabled here. Changes save automatically.</p></div>
      <SaveStatus status={dirty && invalid && !saving ? { state: "invalid" } : saveState} />
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

    {toolkit.length > 0 && <section aria-labelledby="codegen-toolkit" className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2"><h3 id="codegen-toolkit" className="text-sm font-semibold">Toolkit</h3><span className="text-xs text-muted-foreground">What this server can run. Install only the parts you need.</span></div>
        {installableParts.length > 1 && <Button type="button" variant="outline" size="sm" disabled={!!installing} onClick={() => install(installableParts)}>{installing && installing.length > 1 ? "Installing…" : "Install all"}</Button>}
      </div>
      <ul className="divide-y divide-border rounded-md border border-border">{toolkit.map((t) => <li key={t.part} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2">
        <span className="flex min-w-0 flex-1 flex-col"><span className="text-sm font-medium">{TOOLKIT[t.part].label}</span><span className="text-xs text-muted-foreground">{TOOLKIT[t.part].description} {t.count} {t.count === 1 ? "generator" : "generators"}.</span>{t.reason && <span className="text-xs text-warning">{t.reason}</span>}</span>
        {t.installable
          ? <Button type="button" variant="outline" size="sm" disabled={!!installing} aria-label={`Install ${TOOLKIT[t.part].label}`} onClick={() => install([t.part])}>{installing?.includes(t.part) ? "Installing…" : "Install"}</Button>
          : <Badge variant={t.installed ? "success" : "warning"}>{t.installed ? "Installed" : "Not installed"}</Badge>}
      </li>)}</ul>
    </section>}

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
              <span className="flex w-28 shrink-0 flex-col text-sm text-muted-foreground"><span>{g.language}</span>{sharedLanguages.has(g.language) && g.flavor && <span className="text-xs" data-testid={`codegen-flavor-${g.id}`}>{g.flavor}</span>}</span>
              <span className="flex min-w-0 flex-1 flex-col"><span className="text-sm font-medium">{g.label}</span><span className="text-xs text-muted-foreground">{WRITES[g.engine] ? `${WRITES[g.engine]} · ` : ""}{CODEGEN_TOOLS[g.engine]} v{g.version}</span>{!g.available && g.reason && <span className="text-xs text-warning">{g.reason}</span>}</span>
              {enabled && styleFields.length > 0 && <Button type="button" variant="ghost" size="sm" aria-label={`Configure ${g.label}`} aria-expanded={!!open[g.id]} onClick={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))}>Configure{(draft.locked[g.id]?.length ?? 0) > 0 ? ` · ${draft.locked[g.id]!.length} enforced` : ""}</Button>}
              <Badge variant={g.available ? "success" : "warning"}>{g.available ? "Available" : "Not installed"}</Badge>
              <Switch aria-label={`Enable ${g.label}`} checked={enabled} onCheckedChange={(on: boolean) => setDraft((d) => ({ ...d, enabled: { ...d.enabled, [g.id]: on } }))} />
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

/** "Saving…" / "All changes saved" / why the last change was not saved. */
function SaveStatus({ status }: { status: SaveState }) {
  if (status.state === "idle") return null;
  const body = status.state === "saving" ? <><Loader2 className="size-3 animate-spin" aria-hidden="true" />Saving…</>
    : status.state === "saved" ? <><Check className="size-3 text-success" aria-hidden="true" />All changes saved</>
    : status.state === "invalid" ? <><AlertCircle className="size-3 text-warning" aria-hidden="true" />Fix the package pattern to save</>
    : "message" in status ? <><AlertCircle className="size-3" aria-hidden="true" /><span className="max-w-[18rem] truncate" title={status.message}>Save failed: {status.message}</span></> : null;
  return <span role="status" aria-live="polite" data-testid="codegen-save-status" data-state={status.state}
    className={`inline-flex shrink-0 items-center gap-1 text-xs ${status.state === "error" ? "text-destructive" : "text-muted-foreground"}`}>{body}</span>;
}
