import { replay, type EntityDraft, type NeedsLook, type StagedChange } from "@/lib/ai/edit/entity-ops";
import type { AiEngine } from "@/lib/ai/engine/types";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import type { EnterpriseOptions } from "./enrich";
import { createTaskCache, runPhrase, type PhraseResult, type TaskCache } from "./run-phrase";
import type { Strategy } from "./strategy";

export interface SessionState { draft: EntityDraft; changes: StagedChange[]; needsLook: NeedsLook[]; pending: number }

interface Utterance { id: string; phrase: string; changes: StagedChange[]; needsLook: NeedsLook[]; settled: boolean }

/**
 * The phrases of one editing session. Phrases run one after another, each against the draft all earlier phrases produced; the state is always a
 * replay of every kept utterance's changes over the base, so undoing an utterance just drops its changes.
 */
export class PhraseSession {
  private readonly base: EntityDraft;
  private readonly pack: TaxonomyPack;
  private readonly engine: AiEngine | null;
  private readonly strategy: Strategy;
  private readonly tasks: TaskCache | null;
  private readonly enterprise: EnterpriseOptions | undefined;
  private readonly abort = new AbortController();
  private readonly listeners = new Set<() => void>();
  private utterances: Utterance[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private counter = 0;
  private snapshot: SessionState;

  constructor(args: { base: EntityDraft; pack: TaxonomyPack; engine: AiEngine | null; strategy: Strategy; enterprise?: EnterpriseOptions }) {
    this.base = args.base;
    this.pack = args.pack;
    this.engine = args.engine;
    this.strategy = args.strategy;
    this.enterprise = args.enterprise;
    this.tasks = args.engine ? createTaskCache(args.engine, args.strategy) : null;
    this.snapshot = this.compute();
  }

  get state(): SessionState {
    return this.snapshot;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  submit(phrase: string): Promise<PhraseResult> {
    this.counter += 1;
    const utterance: Utterance = { id: `u${this.counter}`, phrase, changes: [], needsLook: [], settled: false };
    this.utterances.push(utterance);
    this.refresh();
    const run = this.queue.then(() => this.execute(utterance));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Drops an utterance's changes: the given one, or the last one that is still kept. */
  undo(utteranceId?: string): void {
    const target = utteranceId ? this.utterances.find((u) => u.id === utteranceId) : this.utterances[this.utterances.length - 1];
    if (!target) return;
    this.utterances = this.utterances.filter((u) => u !== target);
    this.refresh();
  }

  dispose(): void {
    this.abort.abort();
    this.tasks?.dispose();
    this.listeners.clear();
  }

  private async execute(utterance: Utterance): Promise<PhraseResult> {
    const draft = replay(this.base, this.keptChanges(), this.pack.preferredTypes).draft;
    const result = await runPhrase({ phrase: utterance.phrase, draft, pack: this.pack, engine: this.engine, strategy: this.strategy, signal: this.abort.signal, tasks: this.tasks ?? undefined, enterprise: this.enterprise });
    if (!this.utterances.includes(utterance)) return result; // undone while it ran
    if (result.command) {
      // The target is the nearest earlier kept utterance, never a later queued phrase.
      const at = this.utterances.indexOf(utterance);
      const target = result.command === "undo" ? this.utterances[at - 1] : undefined;
      this.utterances = this.utterances.filter((u) => u !== utterance && u !== target);
    } else {
      utterance.changes = result.ops.map((op) => ({ utteranceId: utterance.id, op }));
      utterance.needsLook = result.needsLook.map((n) => ({ utteranceId: utterance.id, text: n.text, reason: n.reason }));
      utterance.settled = true;
    }
    this.refresh();
    return result;
  }

  private keptChanges(): StagedChange[] {
    return this.utterances.flatMap((u) => u.changes);
  }

  private compute(): SessionState {
    const replayed = replay(this.base, this.keptChanges(), this.pack.preferredTypes);
    const text = new Map(this.utterances.map((u) => [u.id, u.phrase]));
    const skipped = replayed.needsLook.map((n) => ({ ...n, text: text.get(n.utteranceId) ?? n.text }));
    return {
      draft: replayed.draft,
      changes: replayed.applied,
      needsLook: [...this.utterances.flatMap((u) => u.needsLook), ...skipped],
      pending: this.utterances.filter((u) => !u.settled).length,
    };
  }

  private refresh(): void {
    this.snapshot = this.compute();
    for (const fn of [...this.listeners]) fn();
  }
}
