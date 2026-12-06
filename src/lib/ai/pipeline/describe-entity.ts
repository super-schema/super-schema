import type { EntityDraft } from "@/lib/ai/edit/entity-ops";
import type { AiEngine } from "@/lib/ai/engine/types";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import type { EnterpriseOptions } from "./enrich";
import { PhraseSession } from "./session";
import { DEFAULT_STRATEGY } from "./strategy";

const EMPTY_DRAFT: EntityDraft = { name: null, description: null, fields: [] };

/** A description as the phrases the pipeline runs: one per sentence or line (the on-device model's context is small). */
export function descriptionPhrases(description: string): string[] {
  return description
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim().replace(/[.!?;]+$/, "").trim())
    .filter((s) => s.length > 0);
}

/**
 * A natural-language description as an entity draft: each phrase runs, in order, as one utterance of a phrase session over an empty draft.
 * Pure and browser-safe (the engine is injected). `needsLook` lists the phrases nothing was understood from, with why.
 */
export async function describeEntity(args: {
  description: string;
  pack: TaxonomyPack;
  engine: AiEngine | null;
  enterprise?: EnterpriseOptions;
}): Promise<{ draft: EntityDraft; needsLook: { text: string; reason: string }[] }> {
  const session = new PhraseSession({ base: EMPTY_DRAFT, pack: args.pack, engine: args.engine, strategy: DEFAULT_STRATEGY, enterprise: args.enterprise });
  try {
    for (const phrase of descriptionPhrases(args.description)) await session.submit(phrase);
    const { draft, needsLook } = session.state;
    return { draft, needsLook: needsLook.map(({ text, reason }) => ({ text, reason })) };
  } finally {
    session.dispose();
  }
}
