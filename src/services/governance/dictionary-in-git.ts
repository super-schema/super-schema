// A Git-mode tenant keeps its field dictionary in `.config/dictionary.yaml`; entries are keyed by name.
import type { ConfigBodies } from "@/lib/gitops/config-files";
import type { FieldDictionaryEntryData } from "@/types/schemas/field-dictionary";
import type { ServiceContext } from "@/types/service-context";
import { readConfigBody, readOpenDraft, saveConfigDraft } from "@/services/gitops/config-drafts";
import type { DictionaryEntry } from "@/types/schemas/field-dictionary";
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

/**
 * The tenant's entries as the author's open draft of dictionary.yaml has them, or undefined when they have none. `rows` are every stored
 * entry (identity and timestamps); `conceptIds` maps a concept's name to its id. An entry only in the draft gets a placeholder id.
 */
export async function overlayDictionaryEntries(
  tenantId: string,
  ctx: ServiceContext,
  load: (conceptNames: string[]) => Promise<{ rows: DictionaryEntry[]; conceptIds: ReadonlyMap<string, string> }>,
): Promise<DictionaryEntry[] | undefined> {
  // Nothing is loaded unless the author has a draft; then only the tenant's entries and the concepts the draft names.
  const draft = await readOpenDraft({ tenantId }, "Dictionary", ctx);
  if (!draft) return undefined;
  const { rows, conceptIds } = await load([...new Set(Object.values(draft.body?.entries ?? {}).flatMap((e) => (e.concept === undefined ? [] : [e.concept])))]);
  return Object.entries(draft.body?.entries ?? {})
    .map(([name, e]) => {
      const row = rows.find((r) => r.name === name);
      return {
        id: row?.id ?? `draft:${name}`,
        tenantId,
        name,
        aliases: e.aliases ?? [],
        type: e.type,
        description: e.description ?? "",
        classification: e.classification ?? null,
        attributes: e.attributes ?? {},
        conceptId: e.concept === undefined ? null : (conceptIds.get(e.concept) ?? null),
        precision: e.precision ?? null,
        scale: e.scale ?? null,
        maxLength: e.maxLength ?? null,
        createdAt: row?.createdAt ?? new Date(0),
        updatedAt: row?.updatedAt ?? new Date(0),
      } as DictionaryEntry;
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
