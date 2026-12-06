/**
 * The import planner (spec §7). Pure: it takes the normalized tables and a snapshot of what the tenant already holds, and returns
 * everything the apply step writes plus the preview report. Nothing here reads or writes the database, so the preview and the apply
 * cannot disagree: the apply re-plans inside its transaction from the same snapshot.
 *
 * Decisions kept here:
 * - Rows that cannot be placed (no name, no entity, an entity the Entities table does not list, a repeated name in one entity, a name
 *   longer than 128 characters, an alias of another dictionary entry) are skipped and reported, never invented.
 * - Every warning and every skipped row carries the records it covers: the row's own values (its line as the user sees it, its cells cut
 *   to ISSUE_TEXT_LIMIT characters) and a note with the reason, or the context of a derived issue (a type variant, the dictionary's type).
 *   At most MAX_ISSUE_RECORDS records are kept per warning; the counts stay exact.
 * - One dictionary entry per attribute name (case-insensitive, the most frequent spelling is the entry's). Its type is the most
 *   frequent mapped type across entities (ties: the widest); its description is the most frequent non-empty comment.
 * - Each library field keeps its own entity's type, limits, description and flags, and names its dictionary entry.
 * - Domains are the distinct subject areas of the library entities. Existing domains are kept; near-duplicates are warned, never merged.
 * - The type mapping counts the rows that will be imported; the skipped rows' types are listed apart (`skippedTypeMapping`).
 */

import { entityNameMessage } from "@/lib/entity-name";
import { DEFAULT_FIELD_NAME_STYLE, displayNameFor, formatFieldName, type FieldNameStyle } from "@/lib/field-name-style";
import { reservedFieldNameMessage } from "@/lib/reserved-field-names";
import { generateSlug, isReservedSchemaRouteSlug } from "@/lib/slug";
import { err, ok, type Result } from "@/types/result";

import type { AttributeRecord, EntityRecord, ImportTables, ReadNote } from "./read";
import { describeMappedType, mapSourceType, typeWidth, type LibraryField, type LogicalFieldType, type MappedType } from "./types";

/**
 * Why an entity name cannot become an entity through the wizard (the rules of `createTenantEntityAction`: a reserved URL segment, a built-in
 * type name, or no letter or digit for the URL slug), or null. The import refuses such a row here so the preview reports it.
 */
const entityNameRefusal = (name: string): string | null => entityNameMessage(name) ?? (generateSlug(name) === "" ? "no letter or digit" : null);

/** Key of a mapped type: two types are the same when every property agrees (see `sameMappedType`). */
const mappedKey = (t: MappedType): string => `${t.type}|${t.precision ?? ""}|${t.scale ?? ""}|${t.maxLength ?? ""}`;

// ─── Constants ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The sources the built-in libraries come from. A tenant library never takes one of their slugs. */
export const BUILT_IN_LIBRARY_SOURCES = ["schema.org", "financial", "healthcare-fhir", "fast", "icaew-fmc", "smart", "wso-formatting", "fibo"] as const;
export const DEFAULT_LIBRARY_NAME = "Enterprise Schema";

const MAX_LIBRARY_NAME = 64;
/** The longest dictionary entry name, entity name and attribute name (FieldDictionaryEntrySchema). */
const MAX_NAME = 128;
/** The longest domain name (createDomainRow). */
const MAX_DOMAIN_NAME = 64;
/** The most records one warning keeps, and the most skipped rows the report lists. The counts stay exact beyond them. */
export const MAX_ISSUE_RECORDS = 500;
/** The most issue records the warnings of one report carry in all (a report of many codes is cut here, not only per code). */
export const MAX_TOTAL_ISSUE_RECORDS = 1000;
/** A cell of an issue record is cut to this many characters. */
export const ISSUE_TEXT_LIMIT = 300;

// ─── Input ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PlanOptions {
  /** The library's name (user input). */
  libraryName: string;
  /** Create the domains that do not exist yet (off: their entities are still imported, the domain is reported as not created). */
  createDomains: boolean;
  /** Overwrite the type, description and limits of attributes that already exist. */
  updateExisting: boolean;
  /** An existing tenant library to replace; when absent the library is found by its slug (or created). */
  libraryId?: string | null;
  /** How an attribute name becomes a library field name (the sheet's spelling is kept as the field's display name). Default camelCase. */
  fieldNameStyle?: FieldNameStyle;
}

export interface ExistingDomain {
  name: string;
  slug: string;
}

export interface ExistingDictionaryEntry {
  id: string;
  name: string;
  aliases: string[];
  type: string;
  description: string;
  precision: number | null;
  scale: number | null;
  maxLength: number | null;
}

export interface ExistingLibraryEntity {
  name: string;
  description: string;
  category: string | null;
  fields: LibraryField[];
}

export interface ExistingLibrary {
  id: string;
  name: string;
  slug: string;
  version: string;
  entities: ExistingLibraryEntity[];
}

/** What the tenant holds before the import: the input the planner compares against. */
export interface PlanState {
  domains: ExistingDomain[];
  dictionary: ExistingDictionaryEntry[];
  libraries: ExistingLibrary[];
}

// ─── Output ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type PlanAction = "create" | "update" | "keep" | "skip";

export interface KindCounts {
  create: number;
  update: number;
  keep: number;
  /** Rows (entities, attributes) or names (domains) that were not written, with the reason in the warnings. */
  skip: number;
}

export interface PlannedDomain {
  /** The existing domain's name for `keep`; the trimmed sheet name otherwise. */
  name: string;
  action: "create" | "keep" | "skip";
  reason?: string;
  /** Library entities whose subject area is this domain. */
  entityCount: number;
}

export interface PlannedAttribute {
  /** The dictionary entry's name: the existing entry's name when there is one. */
  name: string;
  action: "create" | "update" | "keep";
  existingId: string | null;
  mapped: MappedType;
  description: string;
  /** Distinct entities that use the attribute. */
  entityCount: number;
}

export interface PlannedEntity {
  name: string;
  description: string;
  category: string | null;
  fields: LibraryField[];
  action: "create" | "update" | "keep";
}

export interface PlannedLibrary {
  action: "create" | "update";
  /** The library being replaced; null when it is created. */
  id: string | null;
  name: string;
  slug: string;
  /** The version the library gets after this import ("1" for a new library, bumped on each re-import). */
  version: string;
  /** Entities of the library that are no longer in the sheet: removed. */
  removedEntities: string[];
}

/**
 * One row of a source table as an issue shows it: the line the user sees (header = line 1), the row's own mapped columns, and a note with
 * the reason or the derived context. A whole file or sheet has no line. Every text is cut to ISSUE_TEXT_LIMIT characters.
 */
export interface IssueRecord {
  /** The file name, or `file / sheet`. */
  source: string;
  /** The line as Excel or the CSV shows it (the header is line 1); null when the issue is about a whole file or sheet. */
  line: number | null;
  entity: string;
  attribute: string;
  dataType: string;
  primary: boolean;
  foreign: boolean;
  mandatory: boolean;
  domain: string;
  /** The function column of the attributes table. */
  role: string;
  comment: string;
  /** Why the row is reported, or the context of a derived issue (a type variant and its entities, the dictionary's type, the spellings). */
  note: string;
}

export interface SkippedRow {
  table: "entities" | "attributes";
  /** The warning code this row is reported under. */
  code: string;
  record: IssueRecord;
}

export interface ImportWarning {
  code: string;
  message: string;
  /** How many items the warning covers (rows, attribute names, domains), counted in full. */
  count: number;
  /** The records shown for the warning: at most MAX_ISSUE_RECORDS. */
  records: IssueRecord[];
  /**
   * Records in total. Equal to `count` except where one item has several records (a type conflict has one per type variant). The number
   * not kept is `recordCount - records.length`.
   */
  recordCount: number;
}

export interface TypeMappingRow {
  /** The source type text, as written in the first row that has it. */
  source: string;
  mapped: string;
  known: boolean;
  count: number;
}

export interface ImportPlan {
  sourceName: string;
  options: PlanOptions;
  library: PlannedLibrary;
  domains: PlannedDomain[];
  attributes: PlannedAttribute[];
  entities: PlannedEntity[];
  skipped: SkippedRow[];
  warnings: ImportWarning[];
  /** The types of the attribute rows that will be imported. */
  typeMapping: TypeMappingRow[];
  /** The types of the attribute rows that are skipped, listed apart from `typeMapping`. */
  skippedTypeMapping: TypeMappingRow[];
  ignoredColumns: { table: string; columns: string[] }[];
  rowCounts: { entities: number; attributes: number };
  /** True when no Entities table was uploaded and the entities were derived from the attribute rows. */
  derivedEntities: boolean;
}

/** The preview (and result) of an import: counts per kind, every warning, the type mapping. Serializable. */
export interface ImportReport {
  sourceName: string;
  library: { name: string; slug: string; action: "create" | "update"; version: string };
  counts: {
    domains: KindCounts;
    attributes: KindCounts;
    entities: KindCounts & { removed: number };
  };
  rows: { entities: number; attributes: number };
  /** Skipped rows, at most MAX_ISSUE_RECORDS of them; `skippedTotal` is the full number. */
  skipped: SkippedRow[];
  skippedTotal: number;
  warnings: ImportWarning[];
  typeMapping: TypeMappingRow[];
  skippedTypeMapping: TypeMappingRow[];
  ignoredColumns: { table: string; columns: string[] }[];
}

// ─── Small helpers ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Trimmed, single-spaced, lower case: the key names are compared by (attribute, entity, domain names). */
const keyOf = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/** Domain names that look alike: case, a trailing plural `s`, and punctuation or spacing ignored (`Case` / `Cases` / `case`). */
export function nearDuplicateKey(name: string): string {
  const letters = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return letters.length > 3 && letters.endsWith("s") ? letters.slice(0, -1) : letters;
}

/**
 * The library slug of a name: ASCII, lower case, words joined by hyphens. Empty when the name has no Latin letter or digit: the caller then
 * takes the hashed slug of `generateSlug`, as domain names do.
 */
export function librarySlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The slug each built-in source would have as a library, plus the source names themselves. */
const RESERVED_SLUGS = new Set<string>([...BUILT_IN_LIBRARY_SOURCES, ...BUILT_IN_LIBRARY_SOURCES.map(librarySlug)]);

/** Most frequent item; on a tie, the one seen first. */
function mostFrequent<T>(items: readonly T[], keyFn: (item: T) => string): T | undefined {
  const counts = new Map<string, { item: T; count: number }>();
  for (const item of items) {
    const k = keyFn(item);
    const entry = counts.get(k);
    if (entry) entry.count += 1;
    else counts.set(k, { item, count: 1 });
  }
  let best: { item: T; count: number } | undefined;
  for (const entry of counts.values()) if (!best || entry.count > best.count) best = entry;
  return best?.item;
}

/** Key-order independent JSON, so two field lists compare by content. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** A count of entities in words: `1 entity`, `3 entities`. */
const entityCount = (n: number): string => `${n} entit${n === 1 ? "y" : "ies"}`;

/** A text cut to ISSUE_TEXT_LIMIT characters, the cut marked with an ellipsis. */
const clip = (text: string): string => (text.length > ISSUE_TEXT_LIMIT ? `${text.slice(0, ISSUE_TEXT_LIMIT - 1)}…` : text);

/** The cells of an issue record (the columns of the source tables). Missing cells are empty or false. */
interface IssueCells {
  entity?: string;
  attribute?: string;
  dataType?: string;
  primary?: boolean;
  foreign?: boolean;
  mandatory?: boolean;
  domain?: string;
  role?: string;
  comment?: string;
}

/** An issue record: the place (source, line), the cells that are known, and the note. Every text is cut to ISSUE_TEXT_LIMIT. */
function issue(source: string, line: number | null, note: string, cells: IssueCells = {}): IssueRecord {
  return {
    source: clip(source),
    line,
    entity: clip(cells.entity ?? ""),
    attribute: clip(cells.attribute ?? ""),
    dataType: clip(cells.dataType ?? ""),
    primary: cells.primary ?? false,
    foreign: cells.foreign ?? false,
    mandatory: cells.mandatory ?? false,
    domain: clip(cells.domain ?? ""),
    role: clip(cells.role ?? ""),
    comment: clip(cells.comment ?? ""),
    note: clip(note),
  };
}

/** The issue record of an entities-table row. */
const entityIssue = (source: string, rec: EntityRecord, note: string): IssueRecord =>
  issue(source, rec.row, note, { entity: rec.name, domain: rec.domain, comment: rec.comment });

/** The issue record of an attributes-table row, with every mapped column. */
const attributeIssue = (source: string, rec: AttributeRecord, note: string): IssueRecord =>
  issue(source, rec.row, note, {
    entity: rec.entity,
    attribute: rec.name,
    dataType: rec.dataType,
    primary: rec.primary,
    foreign: rec.foreign,
    mandatory: rec.mandatory,
    domain: rec.domain,
    role: rec.role,
    comment: rec.comment,
  });

/** Collects warnings, grouped by code. Each item has one record; a further record of the same item is added with `item` false. */
class Notices {
  private readonly items = new Map<string, { count: number; records: IssueRecord[]; recordCount: number }>();
  constructor(private readonly summaries: Record<string, (count: number) => string>) {}

  add(code: string, record: IssueRecord, item = true): void {
    let entry = this.items.get(code);
    if (!entry) {
      entry = { count: 0, records: [], recordCount: 0 };
      this.items.set(code, entry);
    }
    if (item) entry.count += 1;
    entry.recordCount += 1;
    if (entry.records.length < MAX_ISSUE_RECORDS) entry.records.push(record);
  }

  /** The warnings, with their records cut so that all of them together keep at most MAX_TOTAL_ISSUE_RECORDS (the counts stay exact). */
  list(): ImportWarning[] {
    let budget = MAX_TOTAL_ISSUE_RECORDS;
    return [...this.items].map(([code, e]) => {
      const records = e.records.slice(0, budget);
      budget -= records.length;
      return {
        code,
        message: (this.summaries[code] ?? ((n: number) => `${n} item(s): ${code}`))(e.count),
        count: e.count,
        records,
        recordCount: e.recordCount,
      };
    });
  }
}

const SUMMARIES: Record<string, (n: number) => string> = {
  "junk-row": (n) => `${n} row(s) skipped: no name, no entity, or a name longer than 128 characters`,
  "reserved-entity-name": (n) => `${n} row(s) skipped: the entity name cannot be used (a reserved address or a built-in type name)`,
  "reserved-field-name": (n) => `${n} attribute row(s) skipped: the attribute name is reserved by the system`,
  "attribute-kept-differs": (n) => `${n} existing enterprise attribute(s) differ from the sheet and are kept (type, limits or description); choose Update existing to overwrite them`,
  "orphan-attribute": (n) => `${n} attribute row(s) name an entity that the Entities table does not list; skipped, not invented`,
  "duplicate-entity": (n) => `${n} entity row(s) repeat an entity already listed; the first row is kept`,
  "duplicate-field-name": (n) => `${n} attribute row(s) become a field name another attribute of the same entity already has; the first row is kept`,
  "duplicate-attribute": (n) => `${n} attribute row(s) repeat an attribute already in the same entity; the first row is kept`,
  "attribute-alias-conflict": (n) => `${n} attribute row(s) use a name that is already an alias of another dictionary entry; skipped`,
  "unknown-type": (n) => `${n} attribute row(s) have a data type that is not recognized, or limits the dictionary cannot hold; imported as string`,
  "type-conflict": (n) => `${n} attribute(s) have a different type in different entities; the most frequent type is used`,
  "description-conflict": (n) => `${n} attribute(s) have different descriptions in different entities; the most frequent one is used`,
  "attribute-name-case": (n) => `${n} attribute name(s) are spelled differently in different entities; the most frequent spelling is used`,
  "near-duplicate-domain": (n) => `${n} domain name(s) look alike (case, plural); they are not merged`,
  "domain-skipped": (n) => `${n} domain(s) are not created`,
  "derived-entities": (n) => `No Entities table: ${n} entit${n === 1 ? "y" : "ies"} derived from the attribute rows (no descriptions)`,
  "entity-without-attributes": (n) => `${n} entit${n === 1 ? "y has" : "ies have"} no attributes`,
  "read-note": (n) => `${n} note(s) from reading the file`,
};

// ─── The planner ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface EntityDraft {
  name: string;
  description: string;
  /** The subject area from the Entities table, or null. */
  sheetDomain: string | null;
  /** Subject areas of the entity's accepted attribute rows (most frequent wins when the sheet has none). */
  attributeDomains: string[];
  derived: boolean;
  /** Where the entity is listed: its Entities row, or its first attribute row when it is derived. */
  source: string;
  line: number;
  attributes: { record: AttributeRecord; key: string; fieldName: string }[];
  /** The attribute names placed in this entity (by key), with the line of their first row. */
  seen: Map<string, number>;
  /** The field names placed in this entity (lower case), with the attribute name and line that took each. */
  seenFieldNames: Map<string, { name: string; line: number }>;
}

/** One type that the rows of an attribute name map to, with the rows and entities that use it. `first` is the first such row. */
interface TypeVariant {
  mapped: MappedType;
  count: number;
  entities: string[];
  first: AttributeRecord;
}

interface AttributeAggregate {
  key: string;
  /** Spellings with their counts, in order of first appearance. */
  spellings: Map<string, number>;
  types: TypeVariant[];
  /** The `types` entries by `mappedKey`, so a row finds its type in one lookup. */
  typeByKey: Map<string, TypeVariant>;
  descriptions: string[];
  entities: Set<string>;
  /** Every row that names the attribute, in order. */
  records: AttributeRecord[];
}

/**
 * Plans the import of `tables` against the state of the tenant. Refusals (a library name that cannot stand, a library that does not exist,
 * an import with no attribute row that can be placed) come back as a Result; everything else is in the plan's skipped rows and warnings.
 */
export function buildPlan(tables: ImportTables, rawOptions: PlanOptions, state: PlanState): Result<ImportPlan> {
  const options: PlanOptions = { ...rawOptions, libraryName: rawOptions.libraryName.trim() };
  const fieldNameStyle = options.fieldNameStyle ?? DEFAULT_FIELD_NAME_STYLE;
  const notices = new Notices(SUMMARIES);
  const skipped: SkippedRow[] = [];
  const entitySource = tables.entities?.source ?? "";
  const attributeSource = tables.attributes.source;
  const skip = (table: SkippedRow["table"], code: string, record: IssueRecord) => {
    skipped.push({ table, code, record });
    notices.add(code, record);
  };

  // 1. The library: name, slug, and the library it replaces.
  const nameLength = [...options.libraryName].length;
  if (nameLength < 1 || nameLength > MAX_LIBRARY_NAME) {
    return err({ code: "LIBRARY_NAME_INVALID", message: `The library name must be 1 to ${MAX_LIBRARY_NAME} characters`, suggestedFix: "Choose a shorter name." });
  }
  // A name with no Latin letter or digit takes the hashed slug that domain names take (`generateSlug`); a name with neither has no slug at all.
  const slug = librarySlug(options.libraryName) || generateSlug(options.libraryName);
  if (slug === "") {
    return err({ code: "LIBRARY_NAME_INVALID", message: "The library name must contain a letter or digit", suggestedFix: "Choose another name." });
  }
  if (RESERVED_SLUGS.has(slug)) {
    return err({ code: "LIBRARY_NAME_RESERVED", message: `"${options.libraryName}" is the name of a built-in library`, suggestedFix: "Choose another library name." });
  }
  let target: ExistingLibrary | undefined;
  if (options.libraryId) {
    target = state.libraries.find((l) => l.id === options.libraryId);
    if (!target) return err({ code: "LIBRARY_NOT_FOUND", message: "The library to replace does not exist", suggestedFix: "Refresh and choose a library again." });
  } else {
    target = state.libraries.find((l) => l.slug === slug);
  }
  const nameOwner = state.libraries.find((l) => l.name === options.libraryName && l.id !== target?.id);
  const slugOwner = state.libraries.find((l) => l.slug === slug && l.id !== target?.id);
  if (nameOwner || slugOwner) {
    return err({ code: "LIBRARY_NAME_TAKEN", message: `Another library already has the name "${options.libraryName}"`, suggestedFix: "Choose another library name or replace that library." });
  }

  // 2. Entities: from the Entities table, or derived from the attribute rows.
  const drafts = new Map<string, EntityDraft>();
  /** The first line of each entity name the Entities table lists (accepted or refused), by key. */
  const firstEntityLine = new Map<string, number>();
  /** Keys of entity names the wizard would refuse, with the reason: their rows are skipped, not created. */
  const reservedEntityReason = new Map<string, string>();
  const derivedEntities = tables.entities === null;
  if (tables.entities) {
    for (const rec of tables.entities.rows) {
      const name = rec.name.trim();
      if (name === "") {
        skip("entities", "junk-row", entityIssue(entitySource, rec, "No name in the Name column"));
        continue;
      }
      if (name.length > MAX_NAME) {
        skip("entities", "junk-row", entityIssue(entitySource, rec, `The name is longer than ${MAX_NAME} characters`));
        continue;
      }
      const key = keyOf(name);
      const earlier = firstEntityLine.get(key);
      if (earlier !== undefined) {
        skip("entities", "duplicate-entity", entityIssue(entitySource, rec, `Already listed at line ${earlier}; the first row is kept`));
        continue;
      }
      firstEntityLine.set(key, rec.row);
      const refusal = entityNameRefusal(name);
      if (refusal !== null) {
        reservedEntityReason.set(key, refusal);
        skip("entities", "reserved-entity-name", entityIssue(entitySource, rec, `Cannot be used as an entity: ${refusal}`));
        continue;
      }
      drafts.set(key, {
        name,
        description: rec.comment,
        sheetDomain: rec.domain.trim() || null,
        attributeDomains: [],
        derived: false,
        source: entitySource,
        line: rec.row,
        attributes: [],
        seen: new Map(),
        seenFieldNames: new Map(),
      });
    }
  }

  // 3. Attribute rows: each is placed in its entity or skipped with a reason.
  for (const rec of tables.attributes.rows) {
    const attrName = rec.name.trim();
    const entityName = rec.entity.trim();
    const at = (note: string) => attributeIssue(attributeSource, rec, note);
    if (attrName === "") {
      skip("attributes", "junk-row", at("No attribute name in the Attribute column"));
      continue;
    }
    if (attrName.length > MAX_NAME) {
      skip("attributes", "junk-row", at(`The attribute name is longer than ${MAX_NAME} characters`));
      continue;
    }
    if (entityName === "") {
      skip("attributes", "junk-row", at("No entity in the Entity column"));
      continue;
    }
    if (entityName.length > MAX_NAME) {
      skip("attributes", "junk-row", at(`The entity name is longer than ${MAX_NAME} characters`));
      continue;
    }
    const entityKey = keyOf(entityName);
    const fieldName = formatFieldName(attrName, fieldNameStyle);
    if (fieldName === "") {
      skip("attributes", "junk-row", at("The attribute name has no letter or digit to make a field name of"));
      continue;
    }
    const fieldRefusal = reservedFieldNameMessage(attrName) ?? reservedFieldNameMessage(fieldName);
    if (fieldRefusal !== null) {
      skip("attributes", "reserved-field-name", at(fieldRefusal));
      continue;
    }
    const reservedReason = reservedEntityReason.get(entityKey);
    if (reservedReason !== undefined) {
      skip("attributes", "reserved-entity-name", at(`Entity "${entityName}" cannot be used: ${reservedReason}`));
      continue;
    }
    let draft = drafts.get(entityKey);
    if (!draft) {
      if (!derivedEntities) {
        skip("attributes", "orphan-attribute", at(`Entity "${entityName}" is not in the Entities table`));
        continue;
      }
      const refusal = entityNameRefusal(entityName);
      if (refusal !== null) {
        reservedEntityReason.set(entityKey, refusal);
        skip("attributes", "reserved-entity-name", at(`Entity "${entityName}" cannot be used: ${refusal}`));
        continue;
      }
      draft = {
        name: entityName,
        description: "",
        sheetDomain: null,
        attributeDomains: [],
        derived: true,
        source: attributeSource,
        line: rec.row,
        attributes: [],
        seen: new Map(),
        seenFieldNames: new Map(),
      };
      drafts.set(entityKey, draft);
    }
    const attrKey = keyOf(attrName);
    const firstLine = draft.seen.get(attrKey);
    if (firstLine !== undefined) {
      skip("attributes", "duplicate-attribute", at(`Already in "${draft.name}" at line ${firstLine}; the first row is kept`));
      continue;
    }
    const sameField = draft.seenFieldNames.get(fieldName.toLowerCase());
    if (sameField !== undefined) {
      skip(
        "attributes",
        "duplicate-field-name",
        at(`Becomes the field name "${fieldName}", which "${sameField.name}" at line ${sameField.line} already has in "${draft.name}"; the first row is kept`),
      );
      continue;
    }
    draft.seen.set(attrKey, rec.row);
    draft.seenFieldNames.set(fieldName.toLowerCase(), { name: attrName, line: rec.row });
    draft.attributes.push({ record: rec, key: attrKey, fieldName });
    if (rec.domain.trim()) draft.attributeDomains.push(rec.domain.trim());
  }

  // Entity subject area: the Entities table's, else the most frequent one among the attribute rows.
  const entityDrafts = [...drafts.values()];
  const entityCategory = (d: EntityDraft): string | null => d.sheetDomain ?? mostFrequent(d.attributeDomains, (x) => x) ?? null;
  for (const d of entityDrafts) {
    if (d.attributes.length === 0) {
      notices.add(
        "entity-without-attributes",
        issue(d.source, d.line, "No attribute rows for this entity", { entity: d.name, domain: d.sheetDomain ?? "", comment: d.description }),
      );
    }
  }
  if (derivedEntities) {
    for (const d of entityDrafts) {
      notices.add("derived-entities", issue(d.source, d.line, "Derived from the attribute rows: no description", { entity: d.name }));
    }
  }
  for (const note of tables.notes) notices.add("read-note", readNoteIssue(note));

  // 4. Enterprise attributes: one dictionary entry per attribute name, aggregated across the entities that use it.
  const aggregates = new Map<string, AttributeAggregate>();
  for (const d of entityDrafts) {
    for (const { record, key } of d.attributes) {
      let agg = aggregates.get(key);
      if (!agg) {
        agg = { key, spellings: new Map(), types: [], typeByKey: new Map(), descriptions: [], entities: new Set(), records: [] };
        aggregates.set(key, agg);
      }
      const spelling = record.name.trim();
      agg.spellings.set(spelling, (agg.spellings.get(spelling) ?? 0) + 1);
      const mapped = mapSourceType(record.dataType);
      const typeKey = mappedKey(mapped);
      const known = agg.typeByKey.get(typeKey);
      if (known) {
        known.count += 1;
        known.entities.push(d.name);
      } else {
        const added: TypeVariant = { mapped, count: 1, entities: [d.name], first: record };
        agg.types.push(added);
        agg.typeByKey.set(typeKey, added);
      }
      if (record.comment.trim()) agg.descriptions.push(record.comment.trim());
      agg.entities.add(d.name);
      agg.records.push(record);
    }
  }

  const dictionaryByKey = new Map<string, ExistingDictionaryEntry[]>();
  for (const entry of state.dictionary) {
    const list = dictionaryByKey.get(keyOf(entry.name)) ?? [];
    list.push(entry);
    dictionaryByKey.set(keyOf(entry.name), list);
  }
  const aliasOwners = new Map<string, ExistingDictionaryEntry>();
  for (const entry of state.dictionary) for (const alias of entry.aliases) aliasOwners.set(keyOf(alias), entry);

  const plannedAttributes: PlannedAttribute[] = [];
  const entryNameByKey = new Map<string, string>();
  const rejectedKeys = new Set<string>();
  for (const agg of aggregates.values()) {
    const first = agg.records[0];
    const spelling = mostFrequent([...agg.spellings.keys()], (s) => s) ?? "";
    const existingCandidates = dictionaryByKey.get(agg.key) ?? [];
    const existing = existingCandidates.find((e) => e.name === spelling) ?? existingCandidates[0] ?? null;
    const aliasOwner = existing ? undefined : aliasOwners.get(agg.key);
    if (aliasOwner) {
      rejectedKeys.add(agg.key);
      for (const record of agg.records) {
        skip(
          "attributes",
          "attribute-alias-conflict",
          attributeIssue(attributeSource, record, `"${record.name.trim()}" is already an alias of the dictionary entry "${aliasOwner.name}"; skipped`),
        );
      }
      continue;
    }
    if (agg.spellings.size > 1) {
      const spellings = [...agg.spellings.keys()].map((s) => `"${s}"`).join(", ");
      notices.add("attribute-name-case", attributeIssue(attributeSource, first, `Spelled ${spellings} in different entities; the most frequent spelling is used`));
    }

    // The chosen type: most frequent across entities; ties go to the widest.
    const ranked = [...agg.types].sort((a, b) => b.count - a.count || typeWidth(b.mapped) - typeWidth(a.mapped));
    const mapped: MappedType = ranked[0].mapped;
    if (ranked.length > 1) {
      // One record per type variant: its type, the entities that use it, and whether the import uses it.
      ranked.forEach((variant, i) => {
        const rows = `${variant.count} row${variant.count === 1 ? "" : "s"}`;
        const used = i === 0 ? "used" : "not used";
        notices.add(
          "type-conflict",
          issue(attributeSource, variant.first.row, `Mapped to ${describeMappedType(variant.mapped)} (${rows}); ${used}`, {
            entity: [...new Set(variant.entities)].join(", "),
            attribute: variant.first.name.trim(),
            dataType: variant.first.dataType,
            domain: variant.first.domain,
          }),
          i === 0,
        );
      });
    }
    // A sheet with no comment for the attribute keeps the existing description: an update never blanks it.
    const description = agg.descriptions.length > 0 ? (mostFrequent(agg.descriptions, (x) => x) ?? "") : (existing?.description ?? "");
    const distinctDescriptions = new Set(agg.descriptions).size;
    if (distinctDescriptions > 1) {
      notices.add(
        "description-conflict",
        attributeIssue(attributeSource, first, `${distinctDescriptions} different descriptions across entities; the most frequent is used: "${description}"`),
      );
    }

    const typeDiffers =
      !!existing &&
      (existing.type !== mapped.type ||
        (existing.precision ?? null) !== (mapped.precision ?? null) ||
        (existing.scale ?? null) !== (mapped.scale ?? null) ||
        (existing.maxLength ?? null) !== (mapped.maxLength ?? null));
    const descriptionDiffers = !!existing && (existing.description ?? "") !== description;
    const differs = typeDiffers || descriptionDiffers;
    const action: PlannedAttribute["action"] = !existing ? "create" : differs && options.updateExisting ? "update" : "keep";
    if (existing && differs && action === "keep") {
      const current = describeMappedType({
        type: existing.type as LogicalFieldType,
        precision: existing.precision ?? undefined,
        scale: existing.scale ?? undefined,
        maxLength: existing.maxLength ?? undefined,
        known: true,
      });
      const parts: string[] = [];
      if (typeDiffers) parts.push(`dictionary type ${current}, sheet type ${describeMappedType(mapped)}`);
      if (descriptionDiffers) parts.push("description differs");
      notices.add("attribute-kept-differs", attributeIssue(attributeSource, first, parts.join("; ")));
    }
    const name = existing ? existing.name : spelling;
    entryNameByKey.set(agg.key, name);
    plannedAttributes.push({ name, action, existingId: existing?.id ?? null, mapped, description, entityCount: agg.entities.size });
  }

  // Unknown types, per row, with the source text.
  for (const d of entityDrafts) {
    for (const { record, key } of d.attributes) {
      if (rejectedKeys.has(key)) continue;
      if (!mapSourceType(record.dataType).known) {
        notices.add(
          "unknown-type",
          attributeIssue(attributeSource, record, "The data type is not recognized, or its limits do not fit the dictionary; stored as string"),
        );
      }
    }
  }

  // 5. Entities and their fields.
  const planned: PlannedEntity[] = [];
  // Matched by key (case and spacing ignored, as the sheet's own duplicates are): a case-only change keeps the entity and its spelling.
  const existingEntities = new Map((target?.entities ?? []).map((e) => [keyOf(e.name), e]));
  for (const d of entityDrafts) {
    const fields: LibraryField[] = [];
    for (const { record, key, fieldName } of d.attributes) {
      const entryName = entryNameByKey.get(key);
      if (!entryName) continue;
      const mapped = mapSourceType(record.dataType);
      const displayName = displayNameFor(record.name, fieldName);
      fields.push({
        name: fieldName,
        ...(displayName !== undefined ? { displayName } : {}),
        type: mapped.type,
        ...(mapped.precision !== undefined ? { precision: mapped.precision } : {}),
        ...(mapped.scale !== undefined ? { scale: mapped.scale } : {}),
        ...(mapped.maxLength !== undefined ? { maxLength: mapped.maxLength } : {}),
        nullable: !record.mandatory,
        isKey: record.primary,
        isForeignKey: record.foreign,
        ...(record.role.trim() ? { role: record.role.trim() } : {}),
        description: record.comment.trim(),
        dictionaryEntryName: entryName,
      });
    }
    const category = entityCategory(d);
    const current = existingEntities.get(keyOf(d.name));
    const next = { description: d.description.trim(), category, fields };
    const action: PlannedEntity["action"] = !current
      ? "create"
      : canonical({ description: current.description, category: current.category, fields: current.fields }) === canonical(next)
        ? "keep"
        : "update";
    planned.push({ name: current ? current.name : d.name, description: next.description, category, fields, action });
  }

  if (planned.every((e) => e.fields.length === 0)) {
    return err({
      code: "NOTHING_TO_IMPORT",
      message: "No attribute row can be imported: every row is skipped (see the preview's warnings)",
      suggestedFix: "Check the Entity and Attribute columns of the attributes table.",
    });
  }

  // 6. Domains: the distinct subject areas of the library's entities.
  const domainNames = [...new Set(planned.flatMap((e) => (e.category ? [e.category] : [])))];
  const entityCountByDomain = new Map<string, number>();
  for (const e of planned) if (e.category) entityCountByDomain.set(e.category, (entityCountByDomain.get(e.category) ?? 0) + 1);
  /** Where each domain first appears: the entity that carries it, and that entity's line. Domain issues point there. */
  const domainHome = new Map<string, { source: string; line: number; entity: string }>();
  for (const d of entityDrafts) {
    const category = entityCategory(d);
    if (category && !domainHome.has(category)) domainHome.set(category, { source: d.source, line: d.line, entity: d.name });
  }
  const domainIssue = (domain: string, note: string): IssueRecord => {
    const home = domainHome.get(domain);
    return issue(home?.source ?? "", home?.line ?? null, note, { entity: home?.entity ?? "", domain });
  };
  const existingDomainByLower = new Map(state.domains.map((d) => [d.name.toLowerCase(), d]));
  const existingSlugs = new Map(state.domains.map((d) => [d.slug, d.name]));
  const plannedSlugs = new Map<string, string>();
  const plannedDomains: PlannedDomain[] = [];
  for (const name of domainNames) {
    const count = entityCountByDomain.get(name) ?? 0;
    const existing = existingDomainByLower.get(name.toLowerCase());
    if (existing) {
      if (existing.name !== name) {
        notices.add("near-duplicate-domain", domainIssue(name, `Differs in case from the existing domain "${existing.name}"; the existing name is kept`));
      }
      plannedDomains.push({ name: existing.name, action: "keep", entityCount: count });
      continue;
    }
    const slug = generateSlug(name);
    let reason: string | null = null;
    if (name.length > MAX_DOMAIN_NAME) reason = `longer than ${MAX_DOMAIN_NAME} characters`;
    else if (slug === "") reason = "no letter or digit";
    else if (isReservedSchemaRouteSlug(slug)) reason = "a reserved page name";
    else if (existingSlugs.has(slug)) reason = `the same address as the existing domain "${existingSlugs.get(slug)}"`;
    else if (plannedSlugs.has(slug)) reason = `the same address as the domain "${plannedSlugs.get(slug)}"`;
    if (reason) {
      plannedDomains.push({ name, action: "skip", reason, entityCount: count });
      notices.add("domain-skipped", domainIssue(name, `Not created: ${reason}`));
      continue;
    }
    plannedSlugs.set(slug, name);
    if (!options.createDomains) {
      plannedDomains.push({ name, action: "skip", reason: "domain creation is off", entityCount: count });
      notices.add("domain-skipped", domainIssue(name, "Not created: domain creation is off"));
      continue;
    }
    plannedDomains.push({ name, action: "create", entityCount: count });
  }
  // Near-duplicates among the planned names: each spelling, with its own entity count and the others it looks like.
  const byNearKey = new Map<string, string[]>();
  for (const name of domainNames) {
    const k = nearDuplicateKey(name);
    byNearKey.set(k, [...(byNearKey.get(k) ?? []), name]);
  }
  // A name flagged here is counted once: the existing-domain pass below does not flag it again.
  const flaggedNear = new Set<string>();
  for (const names of byNearKey.values()) {
    if (names.length < 2) continue;
    for (const name of names) {
      const others = names
        .filter((other) => other !== name)
        .map((other) => `"${other}" (${entityCount(entityCountByDomain.get(other) ?? 0)})`)
        .join(", ");
      const own = entityCount(entityCountByDomain.get(name) ?? 0);
      notices.add("near-duplicate-domain", domainIssue(name, `Used by ${own}; looks like ${others}; not merged`));
      flaggedNear.add(name);
    }
  }
  // Against existing domains that are not the same name in another case.
  const existingByNearKey = new Map<string, ExistingDomain>();
  for (const d of state.domains) if (!existingByNearKey.has(nearDuplicateKey(d.name))) existingByNearKey.set(nearDuplicateKey(d.name), d);
  for (const name of domainNames) {
    if (existingDomainByLower.has(name.toLowerCase()) || flaggedNear.has(name)) continue;
    const match = existingByNearKey.get(nearDuplicateKey(name));
    if (match) notices.add("near-duplicate-domain", domainIssue(name, `Looks like the existing domain "${match.name}"; not merged`));
  }

  // 7. The library.
  const plannedKeys = new Set(planned.map((e) => keyOf(e.name)));
  const removedEntities = target ? target.entities.map((e) => e.name).filter((n) => !plannedKeys.has(keyOf(n))) : [];
  const library: PlannedLibrary = {
    action: target ? "update" : "create",
    id: target?.id ?? null,
    name: options.libraryName,
    slug,
    version: target ? String(Number.isFinite(Number(target.version)) ? Number(target.version) + 1 : 2) : "1",
    removedEntities,
  };

  // The type mapping counts the rows that are imported (a row skipped as an alias conflict is not); the skipped rows' types are apart.
  const importedTypes = entityDrafts.flatMap((d) => d.attributes.filter((a) => !rejectedKeys.has(a.key)).map((a) => a.record.dataType));
  const typeMapping = typeMappingRows(importedTypes);
  const skippedTypeMapping = typeMappingRows(skipped.filter((s) => s.table === "attributes").map((s) => s.record.dataType));

  return ok({
    sourceName: tables.sourceName,
    options,
    library,
    domains: plannedDomains,
    attributes: plannedAttributes,
    entities: planned,
    skipped,
    warnings: notices.list(),
    typeMapping,
    skippedTypeMapping,
    ignoredColumns: [
      ...(tables.entities && tables.entities.ignoredColumns.length > 0 ? [{ table: "entities", columns: tables.entities.ignoredColumns }] : []),
      ...(tables.attributes.ignoredColumns.length > 0 ? [{ table: "attributes", columns: tables.attributes.ignoredColumns }] : []),
    ],
    rowCounts: { entities: tables.entities?.rows.length ?? entityDrafts.length, attributes: tables.attributes.rows.length },
    derivedEntities,
  });
}

/** A read note as an issue record: its file or sheet, its line when a record is named, and its message. */
function readNoteIssue(note: ReadNote): IssueRecord {
  return issue(note.source, note.line, note.message);
}

/** The type mapping of the source type texts: each distinct text once, with its row count (blank texts are "(empty)"). */
export function typeMappingRows(sources: readonly string[]): TypeMappingRow[] {
  const rows = new Map<string, TypeMappingRow>();
  for (const raw of sources) {
    const text = raw.trim();
    const k = keyOf(text);
    const mapped = mapSourceType(text);
    const row = rows.get(k);
    if (row) row.count += 1;
    else rows.set(k, { source: text === "" ? "(empty)" : text, mapped: describeMappedType(mapped), known: mapped.known, count: 1 });
  }
  return [...rows.values()].sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
}

/** The counts and the lists the preview shows, from a plan. */
export function summarize(plan: ImportPlan): ImportReport {
  const count = (items: readonly PlanAction[]): KindCounts => ({
    create: items.filter((a) => a === "create").length,
    update: items.filter((a) => a === "update").length,
    keep: items.filter((a) => a === "keep").length,
    skip: 0,
  });
  const domains = count(plan.domains.map((d) => d.action));
  domains.skip = plan.domains.filter((d) => d.action === "skip").length;
  const attributes = count(plan.attributes.map((a) => a.action));
  attributes.skip = plan.skipped.filter((s) => s.table === "attributes").length;
  const entities = count(plan.entities.map((e) => e.action));
  entities.skip = plan.skipped.filter((s) => s.table === "entities").length;
  return {
    sourceName: plan.sourceName,
    library: { name: plan.library.name, slug: plan.library.slug, action: plan.library.action, version: plan.library.version },
    counts: { domains, attributes, entities: { ...entities, removed: plan.library.removedEntities.length } },
    rows: plan.rowCounts,
    skipped: plan.skipped.slice(0, MAX_ISSUE_RECORDS),
    skippedTotal: plan.skipped.length,
    warnings: plan.warnings,
    typeMapping: plan.typeMapping,
    skippedTypeMapping: plan.skippedTypeMapping,
    ignoredColumns: plan.ignoredColumns,
  };
}
