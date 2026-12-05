/** A pipeline configuration: the levers the benchmark (Task 9) varies and the product ships one of. */
export interface Strategy {
  id: string;
  /** Intent step then a narrow ops step, instead of one prompt for everything. */
  decomposed: boolean;
  /** Try the rule grammar before any model call. */
  rules: boolean;
  fewShot: 0 | 3 | 6;
  topK: 3 | 8 | 15;
  /** Put the JSON Schema in the prompt text as well as the response constraint. */
  inlineSchema: boolean;
  /** A separate type-picking step per added or retyped field. */
  typeStep: boolean;
}

export const DEFAULT_STRATEGY: Strategy = { id: "default", decomposed: true, rules: true, fewShot: 3, topK: 8, inlineSchema: true, typeStep: false };

export const BENCH_STRATEGIES: Strategy[] = [
  DEFAULT_STRATEGY,
  { ...DEFAULT_STRATEGY, id: "single-prompt", decomposed: false },
  { ...DEFAULT_STRATEGY, id: "rules-off", rules: false },
  { ...DEFAULT_STRATEGY, id: "fewshot-0", fewShot: 0 },
  { ...DEFAULT_STRATEGY, id: "fewshot-6", fewShot: 6 },
  { ...DEFAULT_STRATEGY, id: "topk-3", topK: 3 },
  { ...DEFAULT_STRATEGY, id: "topk-15", topK: 15 },
  { ...DEFAULT_STRATEGY, id: "inline-schema-off", inlineSchema: false },
  { ...DEFAULT_STRATEGY, id: "type-step", typeStep: true },
];
