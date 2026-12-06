"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { benchPack } from "@/lib/ai/bench/pack";
import type { EntityOp, StagedChange } from "@/lib/ai/edit/entity-ops";
import type { AiEngine } from "@/lib/ai/engine/types";
import { PhraseSession } from "@/lib/ai/pipeline/session";
import { DEFAULT_STRATEGY } from "@/lib/ai/pipeline/strategy";
import type { PhraseResult } from "@/lib/ai/pipeline/run-phrase";
import type { EnterpriseOptions } from "@/lib/ai/pipeline/enrich";

const FIELD_CLASS = "w-full rounded-md border border-input bg-background px-space-3 py-space-2 text-body-small text-foreground focus-visible:outline-2 focus-visible:outline-ring";
const CELL = "px-space-2 py-1 text-left";
const EMPTY_DRAFT = { name: null, description: null, fields: [] };

const describeOp = (op: EntityOp): string => {
  const { op: kind, ...rest } = op;
  return `${kind} ${Object.values(rest).join(" → ")}`;
};

interface LogEntry { id: string; phrase: string; result: PhraseResult | null }

/** Phrases typed here run against one session that starts from an empty draft; the engine label is always shown. */
export function AiPlayground({ engine, enterprise }: { engine: AiEngine | null; enterprise?: EnterpriseOptions }) {
  const [session, setSession] = useState<PhraseSession | null>(null);
  const [text, setText] = useState("");
  const [log, setLog] = useState<LogEntry[]>([]);

  useEffect(() => {
    const next = new PhraseSession({ base: EMPTY_DRAFT, pack: benchPack(), engine, strategy: DEFAULT_STRATEGY, enterprise });
    // The session is an external object that only exists once mounted (dispose aborts it for good).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSession(next);
    return () => { next.dispose(); setSession(null); setLog([]); };
  }, [engine, enterprise]);

  const state = useSyncExternalStore(
    (fn) => (session ? session.subscribe(fn) : () => undefined),
    () => session?.state ?? null,
    () => null,
  );

  function submit() {
    const phrase = text.trim();
    if (!phrase || !session) return;
    const id = `u${log.length + 1}`;
    setText("");
    setLog((entries) => [...entries, { id, phrase, result: null }]);
    session.submit(phrase).then(
      (result) => setLog((entries) => entries.map((e) => (e.id === id ? { ...e, result } : e))),
      () => undefined,
    );
  }

  const phraseOf = (id: string) => log.find((e) => e.id === id)?.phrase ?? id;
  const groups = (state?.changes ?? []).reduce<Map<string, StagedChange[]>>((map, c) => map.set(c.utteranceId, [...(map.get(c.utteranceId) ?? []), c]), new Map());

  return (
    <section aria-label="Playground" className="space-y-space-3 rounded-lg border border-border p-space-4">
      <div className="flex items-baseline justify-between gap-space-3">
        <h3 className="text-heading-4 text-foreground">Playground</h3>
        <span data-testid="engine-label" className="text-body-small text-muted-foreground">{engine ? "On-device (Chrome)" : "Rules only"}{enterprise ? " · enterprise matching on" : ""}</span>
      </div>
      <label className="block text-body-small text-foreground">
        Phrase
        <input
          className={FIELD_CLASS}
          value={text}
          placeholder='Try "add amount", then "amount is a decimal"'
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }}
        />
      </label>

      <table data-testid="draft-table" className="w-full text-body-small text-foreground">
        <caption className="text-left text-muted-foreground">{state?.draft.name ? `Entity: ${state.draft.name}` : "Draft entity"}</caption>
        <thead><tr><th className={CELL}>Field</th><th className={CELL}>Type</th><th className={CELL}>Required</th><th className={CELL}>Classification</th><th className={CELL}>Enterprise field</th></tr></thead>
        <tbody>
          {(state?.draft.fields ?? []).map((f) => (
            <tr key={f.name}><td className={CELL}>{f.name}</td><td className={CELL}>{f.type}</td><td className={CELL}>{f.required ? "yes" : "no"}</td><td className={CELL}>{f.classification ?? ""}</td><td className={CELL}>{f.dictionaryEntryName ?? ""}</td></tr>
          ))}
        </tbody>
      </table>

      {[...groups].map(([id, changes]) => (
        <div key={id} data-testid="change-group" className="flex items-start justify-between gap-space-3 text-body-small text-foreground">
          <div>
            <p className="text-muted-foreground">{phraseOf(id)}</p>
            <ul>{changes.map((c, i) => <li key={i}>{describeOp(c.op)}</li>)}</ul>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => session?.undo(id)}>Undo</Button>
        </div>
      ))}

      {(state?.needsLook ?? []).length > 0 && (
        <div data-testid="needs-look" className="text-body-small text-foreground">
          <p className="text-muted-foreground">Needs a look</p>
          <ul>{state?.needsLook.map((n, i) => <li key={i}>{n.text}: {n.reason}</li>)}</ul>
        </div>
      )}

      {log.length > 0 && (
        <ul aria-label="Phrases" className="text-body-small text-muted-foreground">
          {log.map((e) => (
            <li key={e.id}>{e.phrase}: {e.result ? `via ${e.result.via}, ${Math.round(e.result.totalMs)} ms` : "working…"}
              {e.result && e.result.trace.length > 0 && (
                <span data-testid="playground-trace" className="block text-caption text-muted-foreground">ops: {e.result.trace.map((t) => t.op).join(" → ")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
