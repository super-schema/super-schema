// A Git-mode tenant keeps its field dictionary in `.config/dictionary.yaml`; entries are keyed by name.
import type { ConfigBodies } from "@/lib/gitops/config-files";
import type { FieldDictionaryEntryData } from "@/types/schemas/field-dictionary";
import type { ServiceContext } from "@/types/service-context";
import { readConfigBody, saveConfigDraft } from "@/services/gitops/config-drafts";
import type { ConfigDraft } from "@/services/deployments/config-in-git";

export type DictionaryBody = ConfigBodies["Dictionary"];
export type DictionaryFileEntry = DictionaryBody["entries"][string];

export async function readDictionary(tenantId: string, ctx: ServiceContext): Promise<DictionaryBody> {
  const body = await readConfigBody({ tenantId }, "Dictionary", ctx);
  return { entries: { ...(body?.entries ?? {}) } };
}

/** The file entry of an entry's data; `concept` is the business concept's name. Empty values are left out. */
export function dictionaryEntry(d: FieldDictionaryEntryData, concept: string | null): DictionaryFileEntry {
  return {
    ...(d.aliases.length ? { aliases: [...d.aliases] } : {}),
    type: d.type,
    ...(d.description ? { description: d.description } : {}),
    ...(d.classification ? { classification: d.classification } : {}),
    ...(Object.keys(d.attributes).length ? { attributes: JSON.parse(JSON.stringify(d.attributes)) } : {}),
    ...(concept ? { concept } : {}),
    ...(d.precision != null ? { precision: d.precision } : {}),
    ...(d.scale != null ? { scale: d.scale } : {}),
    ...(d.maxLength != null ? { maxLength: d.maxLength } : {}),
  };
}

export async function draftDictionary(tenantId: string, body: DictionaryBody, ctx: ServiceContext): Promise<ConfigDraft> {
  return { draft: await saveConfigDraft({ tenantId, kind: "Dictionary", body }, ctx) };
}
