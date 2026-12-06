import type { EntityDraft } from "@/lib/ai/edit/entity-ops";
import { loadEmbedderFromUrl, type Embedder } from "@/lib/ai/embed/embedder";
import { createNanoEngine } from "@/lib/ai/engine/nano";
import type { AiEngine, JsonSchema } from "@/lib/ai/engine/types";
import { createSuperSchemaMcp, type ModelChoose } from "@/lib/ai/mcp/superschema-mcp";
import { describeEntity } from "@/lib/ai/pipeline/describe-entity";
import type { EnterpriseOptions } from "@/lib/ai/pipeline/enrich";
import type { TaskKind } from "@/lib/ai/pipeline/prompts";
import { nearestEnterpriseEntities, proposeFromAi, proposeFromEnterprise, type ProposalMode } from "@/lib/ai/pipeline/propose-fields";
import { createTaskCache } from "@/lib/ai/pipeline/run-phrase";
import { DEFAULT_STRATEGY } from "@/lib/ai/pipeline/strategy";
import { createEnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";

export type ModeState = { ok: true } | { ok: false; reason: string };

/** Which whole-entity modes can run here, and why not. */
export interface ModeAvailability {
  enterprise: ModeState;
  ai: ModeState;
}

/** Proposes a whole entity's fields in either mode, over an engine and enterprise index it keeps alive until `dispose`. */
export interface FieldProposer {
  readonly modes: ModeAvailability;
  readonly defaultMode: ProposalMode;
  propose(mode: ProposalMode): Promise<EntityDraft>;
  dispose(): void;
}

/**
 * What the on-device run gives the wizard: the draft; a choice of modes when the description names no fields; or why there is none.
 * `server` means the server now names a server engine.
 */
export type OnDeviceOutcome =
  | { kind: "draft"; draft: EntityDraft }
  | { kind: "choose"; entityName: string | null; description: string; proposer: FieldProposer }
  | { kind: "server" }
  | { kind: "error"; message: string };

interface Deps {
  createEngine?: () => Promise<AiEngine>;
  loadEmbedder?: () => Promise<Embedder>;
  fetchPack?: (domainId: string) => Promise<TaxonomyPack>;
}

const NAME_HINT = 'Try naming the fields, e.g. "a customer with name, email and loyalty tier".';

async function fetchPackFromServer(domainId: string): Promise<TaxonomyPack> {
  const res = await fetch(`/api/ai/taxonomy-pack?domainId=${encodeURIComponent(domainId)}`, { credentials: "same-origin" });
  const body = (await res.json().catch(() => ({}))) as { pack?: TaxonomyPack; error?: string };
  if (!res.ok || !body.pack) throw new Error(body.error ?? `Request failed with status ${res.status}`);
  return body.pack;
}

/**
 * Generates an entity from a description in this browser (the `builtin` engine): the domain's taxonomy pack grounds Chrome's on-device model,
 * and the tenant's enterprise model, when it has one, names and types the fields. When the description names no fields, the wizard gets a
 * proposer for the two whole-entity modes; the engine then stays alive until the proposer is disposed. Loaded on demand by the wizard.
 */
export async function generateEntityOnDevice(description: string, domainId: string, deps: Deps = {}): Promise<OnDeviceOutcome> {
  let pack: TaxonomyPack;
  try {
    pack = await (deps.fetchPack ?? fetchPackFromServer)(domainId);
  } catch (error) {
    return { kind: "error", message: error instanceof Error ? error.message : "The taxonomy could not be loaded." };
  }
  if (pack.serverEngine) return { kind: "server" };

  const engine = await (deps.createEngine ?? createNanoEngine)().catch(() => null);
  let enterprise: EnterpriseOptions | undefined;
  let embedderFailed = false;
  if (pack.enterprise) {
    // Matching is a bonus: without the embedder the fields keep the model's names and types.
    const embedder = await (deps.loadEmbedder ?? (() => loadEmbedderFromUrl()))().catch(() => null);
    if (embedder) enterprise = { index: createEnterpriseIndex(pack.enterprise, embedder), llmPick: true };
    else embedderFailed = true;
  }

  let handedOver = false;
  try {
    const { draft } = await describeEntity({ description, pack, engine, enterprise });
    if (draft.fields.length > 0) return { kind: "draft", draft };

    const entityName = draft.name;
    const near = enterprise ? nearestEnterpriseEntities(createSuperSchemaMcp({ pack, enterprise }), { entityName, description }) : [];
    const modes: ModeAvailability = {
      enterprise: !pack.enterprise
        ? { ok: false, reason: "No enterprise model" }
        : embedderFailed
          ? { ok: false, reason: "Enterprise search unavailable" }
          : near.length === 0
            ? { ok: false, reason: "No close enterprise entity" }
            : { ok: true },
      ai: engine ? { ok: true } : { ok: false, reason: "On-device model unavailable" },
    };
    if (!modes.enterprise.ok && !modes.ai.ok) {
      return { kind: "error", message: `The on-device model did not produce any fields (${modes.enterprise.reason}; ${modes.ai.reason}). ${NAME_HINT}` };
    }
    handedOver = true;
    return { kind: "choose", entityName, description, proposer: createProposer({ pack, engine, enterprise, modes, entityName, description }) };
  } finally {
    if (!handedOver) engine?.dispose();
  }
}

function createProposer(args: {
  pack: TaxonomyPack;
  engine: AiEngine | null;
  enterprise: EnterpriseOptions | undefined;
  modes: ModeAvailability;
  entityName: string | null;
  description: string;
}): FieldProposer {
  const { pack, engine, enterprise, modes, entityName, description } = args;
  const tasks = engine ? createTaskCache(engine, DEFAULT_STRATEGY) : null;
  let disposed = false;
  const choose: ModelChoose | null = tasks
    ? async (kind: TaskKind, input: string, schema: JsonSchema) => (await tasks.get(kind)).run(input, schema, { inlineSchema: DEFAULT_STRATEGY.inlineSchema })
    : null;

  return {
    modes,
    defaultMode: modes.enterprise.ok ? "enterprise" : "ai",
    async propose(mode) {
      if (disposed) throw new Error("The proposer was disposed.");
      const state = modes[mode];
      if (!state.ok) throw new Error(state.reason);
      const mcp = createSuperSchemaMcp({ pack, enterprise, choose });
      if (mode === "enterprise") return (await proposeFromEnterprise(mcp, { entityName, description })).draft;
      return proposeFromAi(mcp, { entityName, description });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      tasks?.dispose();
      engine?.dispose();
    },
  };
}
