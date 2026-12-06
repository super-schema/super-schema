import type { EntityDraft } from "@/lib/ai/edit/entity-ops";
import { loadEmbedderFromUrl } from "@/lib/ai/embed/embedder";
import { createNanoEngine } from "@/lib/ai/engine/nano";
import { describeEntity } from "@/lib/ai/pipeline/describe-entity";
import type { EnterpriseOptions } from "@/lib/ai/pipeline/enrich";
import { createEnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import type { TaxonomyPack } from "@/lib/ai/taxonomy/types";

/** What the on-device run gives the wizard: the draft, or why there is none. `server` means the server now names a server engine. */
export type OnDeviceOutcome =
  | { kind: "draft"; draft: EntityDraft }
  | { kind: "server" }
  | { kind: "error"; message: string };

/**
 * Generates an entity from a description in this browser (the `builtin` engine): the domain's taxonomy pack grounds Chrome's on-device model,
 * and the tenant's enterprise model, when it has one, names and types the fields. Loaded on demand by the wizard.
 */
export async function generateEntityOnDevice(description: string, domainId: string): Promise<OnDeviceOutcome> {
  const res = await fetch(`/api/ai/taxonomy-pack?domainId=${encodeURIComponent(domainId)}`, { credentials: "same-origin" });
  const body = (await res.json().catch(() => ({}))) as { pack?: TaxonomyPack; error?: string };
  if (!res.ok || !body.pack) return { kind: "error", message: body.error ?? `Request failed with status ${res.status}` };
  const pack = body.pack;
  if (pack.serverEngine) return { kind: "server" };

  const engine = await createNanoEngine();
  try {
    let enterprise: EnterpriseOptions | undefined;
    if (pack.enterprise) {
      // Matching is a bonus: without the embedder the fields keep the model's names and types.
      const embedder = await loadEmbedderFromUrl().catch(() => null);
      if (embedder) enterprise = { index: createEnterpriseIndex(pack.enterprise, embedder), llmPick: true };
    }
    const { draft, needsLook } = await describeEntity({ description, pack, engine, enterprise });
    if (draft.fields.length === 0) {
      const reason = needsLook[0]?.reason ?? "No fields were understood.";
      return { kind: "error", message: `The on-device model did not produce any fields: ${reason} Try naming the fields, e.g. "a customer with name, email and loyalty tier".` };
    }
    return { kind: "draft", draft };
  } finally {
    engine.dispose();
  }
}
