import { vi } from "vitest";
import type { EntityDraft } from "@/lib/ai/edit/entity-ops";
import type { AiEngine, TaskSpec } from "@/lib/ai/engine/types";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";
import { CLASSIFICATION_OPTIONS, SUPPORTED_TYPES } from "@/lib/ai/vocabulary";

export const PACK: TaxonomyPack = {
  preferredTypes: [...SUPPORTED_TYPES],
  classifications: [...CLASSIFICATION_OPTIONS],
  standards: [],
  dictionary: [{ name: "loyaltyTier", type: "enum", aliases: ["tier"], description: "Loyalty tier", origin: "dictionary" }],
  existingEntityNames: [],
  enterprise: null,
  serverEngine: null,
};

export const DRAFT: EntityDraft = { name: "Customer", description: null, fields: [{ name: "email", type: "string", required: false }] };

export interface Call { task: string; input: string; schema: Record<string, unknown> }

/** A fake engine whose tasks answer through `answer(taskId, input, callIndex)`. */
export function fakeEngine(answer: (task: string, input: string, n: number) => string | Promise<string>) {
  const calls: Call[] = [];
  const created: TaskSpec[] = [];
  const dispose = vi.fn();
  const engine: AiEngine = {
    id: "nano",
    label: "fake",
    async createTask(spec) {
      created.push(spec);
      return {
        async run(input, schema) {
          calls.push({ task: spec.id, input, schema });
          return answer(spec.id, input, calls.length - 1);
        },
        dispose: vi.fn(),
      };
    },
    dispose,
  };
  return { engine, calls, created, dispose };
}
