import type { FieldTargetTypeOverride } from "@/lib/schema-targets/field-type-overrides";
import type { EntityRef } from "@/lib/references/entity-reference";
import type { EmittedFile } from "@/lib/typespec-official/closure-emit";
import type { CompatibilityReport } from "@/lib/compatibility/types";

/** Pure types (nothing here is a runtime import): a generated schema version as read from `schema_versions` (src/services/schema-versions.store.ts). */

export interface FieldTypeMapping {
  fieldName: string;
  sourceType: string;
  targetType: string;
}

/**
 * Which version of each entity of a closure a generation used (multi-entity emission). The ROOT is the first entry (its `ref.entityId`
 * is the entity the schema was generated for); the others are the entities it references, directly or transitively.
 *
 * - `mode`: how unpinned references were resolved. `published`: to the latest PUBLISHED version of each entity (never a draft).
 *   `draft`: to the latest saved definition (drafts included).
 * - `preview`: true when ANY entity's content came from unpublished rows. Such output is a preview and cannot be published as is.
 * - `entities[].source`: `published` / `draft` as the mode resolved it, `pinned` when a field pinned a published version (a pin
 *   overrides the mode). `version` is the MAJOR.MINOR label and is absent for a `draft` source.
 */
export interface SchemaVersionResolution {
  mode: "published" | "draft";
  preview: boolean;
  entities: { ref: EntityRef; version?: string; source: "published" | "draft" | "pinned" }[];
  /** How the references were resolved when that is worth knowing, one sentence each (a pin used for an unpinned edge too, ...). Absent when there is nothing to say. */
  notes?: string[];
}

export interface SchemaVersion {
  version: number;
  status: "draft" | "published" | "deployed";
  /** The bundled `===== path =====` string of `files` (a single file is its bare content); always present, for existing consumers. */
  output: string;
  generatedAt: string;
  entityVersion: number;
  /**
   * The structured form of `output`, one file per entity, each tagged by target. Written by the closure targets (JSON Schema,
   * OpenAPI 3, Protobuf, Avro, Java POJO); absent for the DB targets and for versions stored before multi-entity emission.
   * Do not assume every entity has a file of its own (see `ClosureEmission.entityFiles`).
   */
  files?: EmittedFile[];
  /** The file that serves the root, including a Protobuf cycle shared with another entity. */
  primaryFile?: string;
  /** Absent exactly when `files` is (same targets, same age). */
  resolution?: SchemaVersionResolution;
  fieldTypeMappings?: FieldTypeMapping[];
  typeOverrideSnapshot?: FieldTargetTypeOverride[];
  overrideDriftSummary?: {
    activeCount: number;
    staleCount: number;
  };
  publishedAt?: string;
  deployedAt?: string;
  /** Format-native compatibility checked when this version was published (Avro, Protobuf, JSON Schema targets only). */
  compatibility?: CompatibilityReport;
  /** Built from the Git canonical source (Git-stored tenants): its commit and canonical version. */
  gitCanonicalCommit?: string;
  gitCanonicalVersion?: string;
  /**
   * Set ONLY on a copy handed to a reader (never stored): the files of entities that reader's roles do not cover were taken out of `files`, `output`
   * was rebuilt from what is left and the resolution lost those entities (KD-046, `redactSchemaVersionsMap`). Absent on a version shown whole.
   */
  redacted?: SchemaVersionRedaction;
}

/** What was held back from a reader of a stored version: how many files, and how many entities of the closure they belonged to. */
export interface SchemaVersionRedaction {
  hiddenFiles: number;
  hiddenEntities: number;
}

export type SchemaVersionsMap = Record<string, SchemaVersion[]>;
