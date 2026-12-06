/**
 * Scores whole-entity proposals (a description that names no fields) on an eval set the admin uploads: tenant data and labels never live in
 * the repo. A proposed field counts by the enterprise field it came from, else its dictionary link, else its own name. Pure and browser-safe.
 */
import type { EntityDraft } from "@/lib/ai/edit/entity-ops";

export interface ProposalEvalCase {
  /** What the person types, e.g. "create a customer". */
  describe: string;
  /** The entity name, when the case gives one (otherwise the description is searched). */
  entity?: string;
  /** The enterprise field names a good proposal holds. */
  expect: string[];
}

export interface ProposalEvalReport {
  precision: number;
  recall: number;
  /** Proposed fields that match an expected name and carry a dictionary link, over proposed fields that match an expected name. */
  linkRight: number;
  perCase: { describe: string; proposed: string[]; missing: string[]; extra: string[] }[];
}

export function parseProposalEval(json: unknown): ProposalEvalCase[] {
  if (!Array.isArray(json)) throw new Error('The whole-entity eval must be a JSON array of {"describe", "entity"?, "expect": [...]} objects.');
  return json.map((item, i) => {
    const c = item as Partial<ProposalEvalCase> | null;
    if (!c || typeof c.describe !== "string" || !Array.isArray(c.expect) || c.expect.some((e) => typeof e !== "string") || (c.entity !== undefined && typeof c.entity !== "string")) {
      throw new Error(`Case ${i + 1} needs a "describe" string, an optional "entity" string and an "expect" list of enterprise field names.`);
    }
    return { describe: c.describe, ...(c.entity !== undefined ? { entity: c.entity } : {}), expect: c.expect };
  });
}

const fold = (name: string): string => name.replace(/ (Encrypt|Hashed)$/, "");
const share = (hits: number, total: number): number => (total === 0 ? 0 : hits / total);

export async function scoreProposals(cases: readonly ProposalEvalCase[], propose: (c: ProposalEvalCase) => Promise<EntityDraft>): Promise<ProposalEvalReport> {
  let proposedTotal = 0, expectedTotal = 0, hits = 0, linked = 0;
  const perCase: ProposalEvalReport["perCase"] = [];
  for (const c of cases) {
    const draft = await propose(c);
    const expected = new Set(c.expect.map(fold));
    const proposed = draft.fields.map((f) => ({ name: fold(f.origin?.enterprise?.name ?? f.dictionaryEntryName ?? f.name), linked: Boolean(f.dictionaryEntryName) }));
    const matched = proposed.filter((p) => expected.has(p.name));
    proposedTotal += proposed.length;
    expectedTotal += expected.size;
    hits += matched.length;
    linked += matched.filter((p) => p.linked).length;
    const names = proposed.map((p) => p.name);
    perCase.push({ describe: c.describe, proposed: names, missing: [...expected].filter((e) => !names.includes(e)), extra: names.filter((n) => !expected.has(n)) });
  }
  return { precision: share(hits, proposedTotal), recall: share(hits, expectedTotal), linkRight: share(linked, hits), perCase };
}
