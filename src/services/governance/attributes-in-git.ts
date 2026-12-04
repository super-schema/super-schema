// A Git-mode tenant keeps its metadata attribute definitions in `.config/attributes.yaml`. These helpers edit that file's current body (the
// author's open draft, else the indexed file) and stage it with `saveConfigDraft`. Option numbers are never reused: a deleted attribute's
// number moves to `reserved`, and a new one takes past the highest number the file has ever handed out.
import type { ConfigBodies } from "@/lib/gitops/config-files";
import { PROTOBUF_OPTION_RANGE } from "@/lib/gitops/config-validate";
import type { MetadataAttributeDefinition } from "@/types/schemas/metadata-attribute";
import type { ServiceContext } from "@/types/service-context";
import { readConfigBody, readOpenDraft, saveConfigDraft } from "@/services/gitops/config-drafts";
import type { MetadataAttributeRecord } from "@/types/schemas/metadata-attribute";
import type { ConfigDraft } from "@/services/deployments/config-in-git";

export type AttributesBody = ConfigBodies["Attributes"];
export type AttributeEntry = AttributesBody["attributes"][string];

/** Numbers below this are never handed out; the first attribute of a tenant is option 50000. */
const FLOOR = PROTOBUF_OPTION_RANGE.min - 1;

export async function readAttributes(tenantId: string, ctx: ServiceContext): Promise<AttributesBody> {
  const body = await readConfigBody({ tenantId }, "Attributes", ctx);
  return body ? { attributes: { ...body.attributes }, reserved: [...body.reserved] } : { attributes: {}, reserved: [] };
}

/** The file entry of a definition; `number` is the option number it keeps. */
export function attributeEntry(d: MetadataAttributeDefinition, number: number): AttributeEntry {
  return {
    label: d.label,
    description: d.description,
    valueSchema: JSON.parse(JSON.stringify(d.valueSchema)),
    targets: [...d.targets],
    scope: d.scope,
    placement: d.placement,
    ...(d.derive ? { derive: { ...d.derive } } : {}),
    requiredWhen: d.requiredWhen,
    ...(d.pack ? { pack: d.pack } : {}),
    protobufOptionNumber: number,
  };
}

/** The definition an entry holds, as the service merges a patch into it (defaults are those of the projection). */
export function definitionOf(key: string, e: AttributeEntry): Record<string, unknown> {
  return {
    key,
    label: e.label,
    description: e.description ?? "",
    valueSchema: e.valueSchema,
    targets: e.targets,
    scope: e.scope ?? "schema",
    placement: e.placement ?? "field",
    derive: (e.derive as Record<string, string> | undefined) ?? null,
    requiredWhen: e.requiredWhen ?? "never",
    pack: e.pack ?? null,
  };
}

/** `max(assigned ∪ reserved ∪ {49999}) + 1`, or null when the range is used up. */
export function nextOptionNumber(body: AttributesBody): number | null {
  const used = [FLOOR, ...body.reserved, ...Object.values(body.attributes).flatMap((a) => (a.protobufOptionNumber === undefined ? [] : [a.protobufOptionNumber]))];
  const next = Math.max(...used) + 1;
  return next > PROTOBUF_OPTION_RANGE.max ? null : next;
}

/** Remove `key` from the body; its option number is reserved so it is never handed out again. */
export function withoutAttribute(body: AttributesBody, key: string): AttributesBody {
  const { [key]: removed, ...rest } = body.attributes;
  const number = removed?.protobufOptionNumber;
  const reserved = number === undefined || body.reserved.includes(number) ? body.reserved : [...body.reserved, number].sort((a, b) => a - b);
  return { attributes: rest, reserved };
}

export async function draftAttributes(tenantId: string, body: AttributesBody, ctx: ServiceContext): Promise<ConfigDraft> {
  return { draft: await saveConfigDraft({ tenantId, kind: "Attributes", body }, ctx) };
}

/**
 * The attribute list as the author's open draft of attributes.yaml has it (rows give identity and timestamps; an attribute only in the draft
 * gets a placeholder id until the change set merges). Without a draft the rows are returned as they are.
 */
export async function overlayAttributeRecords(tenantId: string, ctx: ServiceContext, rows: MetadataAttributeRecord[]): Promise<MetadataAttributeRecord[]> {
  const draft = await readOpenDraft({ tenantId }, "Attributes", ctx);
  if (!draft) return rows;
  return Object.entries(draft.body?.attributes ?? {})
    .map(([key, e]) => {
      const row = rows.find((r) => r.key === key);
      return {
        ...definitionOf(key, e),
        id: row?.id ?? `draft:${key}`,
        tenantId,
        protobufOptionNumber: e.protobufOptionNumber ?? null,
        createdAt: row?.createdAt ?? new Date(0),
        updatedAt: row?.updatedAt ?? new Date(0),
      } as unknown as MetadataAttributeRecord;
    })
    .sort((a, b) => a.key.localeCompare(b.key));
}
