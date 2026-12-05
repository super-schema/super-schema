import type { GoldenCase } from "./types";

/** The phrases a case sends to the engine: a create case's phrases, an edit case's steps. */
export function phraseCount(cases: readonly GoldenCase[]): number {
  return cases.reduce((n, c) => n + (c.kind === "create" ? c.phrases.length : c.steps.length), 0);
}

/**
 * Whole cases whose phrases fit `budget`, for a shorter bench run. Create and edit cases alternate so a subset keeps both kinds; a case that
 * no longer fits is skipped and smaller ones after it still fill the budget. At least one case always runs. The whole set when it fits.
 */
export function selectCases(cases: readonly GoldenCase[], budget: number): GoldenCase[] {
  if (phraseCount(cases) <= budget) return [...cases];
  const creates = cases.filter((c) => c.kind === "create");
  const edits = cases.filter((c) => c.kind === "edit");
  const order: GoldenCase[] = [];
  for (let i = 0; i < Math.max(creates.length, edits.length); i++) {
    if (creates[i]) order.push(creates[i]);
    if (edits[i]) order.push(edits[i]);
  }
  const picked: GoldenCase[] = [];
  let used = 0;
  for (const c of order) {
    const n = phraseCount([c]);
    if (used + n <= budget) {
      picked.push(c);
      used += n;
    }
  }
  return picked.length > 0 ? picked : order.slice(0, 1);
}
