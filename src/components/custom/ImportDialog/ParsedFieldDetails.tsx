"use client";

/**
 * Shared, presentational "what did the import do with this?" views, used by both import review screens
 * (`FieldPreview` for a single entity, `TypeSpecImportReviewScreen` for several assets).
 *
 * Everything the importer produced is shown, in three labeled groups (the label is the signal; the colour only
 * reinforces it): "Used" (mapped into the model), "Preserved (kept, not interpreted)" (extensions) and
 * "Ignored (not supported)" (standard keywords the importer recognized but cannot map).
 */

import { memo, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ValidationIndicator } from "@/components/custom/ValidationIndicator";
import { getClassificationConfig } from "@/lib/importers/classification-config";
import type { ImportConfidence, ParsedEntity, ParsedField } from "@/lib/importers/types";

// ---------------------------------------------------------------------------
// Group chrome — success / info / warning tokens, the same ones ConfidenceBadge and ValidationIndicator use.
// ---------------------------------------------------------------------------

/** Longest slice of a pretty-printed extension value rendered as text before "show all". */
export const MAX_VALUE_CHARS = 2000;
/** A model with more fields than this mounts a field's details panel only while that field is expanded. */
export const MOUNT_DETAILS_ONLY_WHEN_EXPANDED_ABOVE = 50;

type GroupKind = "used" | "preserved" | "ignored";

const GROUP_STYLE: Record<GroupKind, { label: string; box: string; title: string }> = {
  used: { label: "Used", box: "border-success/30 bg-success/5", title: "text-success" },
  preserved: {
    label: "Preserved (kept, not interpreted)",
    box: "border-info/30 bg-info/5",
    title: "text-info",
  },
  ignored: { label: "Not used by the app (also kept under Preserved)", box: "border-warning/30 bg-warning/5", title: "text-warning" },
};

function Group({ kind, testId, children }: { kind: GroupKind; testId: string; children: React.ReactNode }) {
  const style = GROUP_STYLE[kind];
  return (
    <section className={`rounded-md border px-2.5 py-1.5 ${style.box}`} data-testid={testId} aria-label={style.label}>
      <h5 className={`text-[11px] font-semibold uppercase tracking-wide mb-1 ${style.title}`}>{style.label}</h5>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-caption">
      <dt className="text-muted-foreground min-w-[7rem]">{label}</dt>
      <dd className="text-foreground font-mono break-all">{children}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Confidence + dangling reference
// ---------------------------------------------------------------------------

const CONFIDENCE_STYLE: Record<ImportConfidence, { dot: string; text: string }> = {
  high: { dot: "bg-success", text: "High" },
  medium: { dot: "bg-warning", text: "Medium" },
  low: { dot: "bg-destructive", text: "Low" },
};

function ConfidenceTag({ confidence }: { confidence: ImportConfidence }) {
  const style = CONFIDENCE_STYLE[confidence] ?? CONFIDENCE_STYLE.low;
  return (
    <span className="inline-flex items-center gap-1" data-testid="parsed-field-confidence">
      <span className={`w-2 h-2 rounded-full ${style.dot}`} aria-hidden="true" />
      {style.text} confidence
    </span>
  );
}

/**
 * Dangling reference of a field: the importer's own `danglingRef` marker (URL import) wins; otherwise a
 * low-confidence `reference` whose target is not an entity of this import (when `entityNames` is known).
 */
export function danglingReferenceOf(
  field: ParsedField,
  entityNames?: ReadonlySet<string>,
): { ref: string; reason: string; resolvedUri?: string } | undefined {
  if (field.danglingRef) {
    return { ref: field.danglingRef.ref, reason: field.danglingRef.reason, resolvedUri: field.danglingRef.resolvedUri };
  }
  const refLike = field.type === "reference" || field.arrayElementType === "reference";
  if (
    refLike &&
    field.confidence === "low" &&
    field.referencedEntityName &&
    entityNames &&
    !entityNames.has(field.referencedEntityName)
  ) {
    return {
      ref: field.referencedEntityName,
      reason: `"${field.referencedEntityName}" is not an entity in this import; it must already exist in the catalog.`,
    };
  }
  return undefined;
}

function DanglingBadge({ dangling }: { dangling: { ref: string; reason: string; resolvedUri?: string } }) {
  const where = dangling.resolvedUri ? ` (resolved to ${dangling.resolvedUri})` : "";
  return (
    <span className="inline-flex items-center gap-1 text-warning" data-testid="parsed-field-dangling">
      <ValidationIndicator status="suggestion" tooltipContent={`${dangling.ref}${where}: ${dangling.reason}`} />
      <span>
        Dangling reference <span className="font-mono">{dangling.ref}</span>
        {where} — {dangling.reason}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Extension values (pretty JSON; long ones collapsed but always in the DOM)
// ---------------------------------------------------------------------------

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function ExtensionValue({ name, value }: { name: string; value: unknown }) {
  const text = useMemo(() => prettyJson(value), [value]);
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > MAX_VALUE_CHARS;
  const shown = isLong && !expanded ? text.slice(0, MAX_VALUE_CHARS) : text;
  return (
    <div>
      <pre
        className="text-[11px] font-mono text-foreground whitespace-pre-wrap break-all"
        data-testid={`parsed-extension-value-${name}`}
        data-collapsed={isLong && !expanded ? "true" : "false"}
      >
        {shown}
      </pre>
      {isLong && (
        <Button
          type="button"
          variant="link"
          size="xs"
          onClick={() => setExpanded((v) => !v)}
          className="h-auto px-0 text-[10px] text-info"
          aria-expanded={expanded}
        >
          {expanded ? "Collapse value" : `… ${text.length - MAX_VALUE_CHARS} more characters — show all`}
        </Button>
      )}
    </div>
  );
}

function ExtensionList({
  extensions,
  classificationKey,
}: {
  extensions: Record<string, unknown>;
  classificationKey?: string;
}) {
  return (
    <ul className="space-y-1">
      {Object.entries(extensions).map(([key, value]) => (
        <li key={key} className="text-caption">
          <span className="font-mono text-foreground">{key}</span>
          {classificationKey === key && (
            <Badge variant="outline" className="ml-1.5 text-[9px] h-3.5">
              raw classification block
            </Badge>
          )}
          <ExtensionValue name={key} value={value} />
        </li>
      ))}
    </ul>
  );
}

function KeywordList({ keywords }: { keywords: string[] }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {keywords.map((keyword) => (
        <li key={keyword}>
          <Badge variant="outline" className="font-mono text-[10px] h-4 border-warning/40 text-warning">
            {keyword}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Field
// ---------------------------------------------------------------------------

const CONSTRAINT_LABEL: Record<string, string> = {
  minLength: "min length",
  maxLength: "max length",
  pattern: "pattern",
  minValue: "min value",
  maxValue: "max value",
  minItems: "min items",
  maxItems: "max items",
};

const MAX_CHIP_VALUE_CHARS = 28;

/** The imported facts a reviewer looks for first, as short `label value` chips (the full list is in the field's details). */
function importedFactChips(field: ParsedField): { key: string; text: string; title?: string }[] {
  const chips: { key: string; text: string; title?: string }[] = [];
  const clip = (value: string) => (value.length > MAX_CHIP_VALUE_CHARS ? `${value.slice(0, MAX_CHIP_VALUE_CHARS)}…` : value);
  for (const c of field.constraints ?? []) {
    const label = CONSTRAINT_LABEL[c.type] ?? c.type;
    const value = String(c.value);
    chips.push({ key: `constraint:${c.type}`, text: `${label} ${clip(value)}`, title: `${label}: ${value}` });
  }
  if (field.minValueExclusive !== undefined) chips.push({ key: "exclusiveMin", text: `exclusive min ${field.minValueExclusive}` });
  if (field.maxValueExclusive !== undefined) chips.push({ key: "exclusiveMax", text: `exclusive max ${field.maxValueExclusive}` });
  if (field.format) chips.push({ key: "format", text: `format ${clip(field.format)}`, title: `format: ${field.format}` });
  if (field.enumValues && field.enumValues.length > 0) {
    chips.push({ key: "enum", text: `enum (${field.enumValues.length})`, title: `enum: ${field.enumValues.join(", ")}` });
  }
  if (field.governance?.dataClass && field.governance.dataClass !== field.classification) {
    chips.push({ key: "dataClass", text: `data class ${field.governance.dataClass}` });
  }
  if (field.governance?.dataCategory) chips.push({ key: "dataCategory", text: `category ${field.governance.dataCategory}` });
  if (field.deprecated) chips.push({ key: "deprecated", text: "deprecated" });
  if (field.secret) chips.push({ key: "secret", text: "secret" });
  return chips;
}

/** Compact badges for a field's summary row: nothing here is the only place a fact appears. */
export const ParsedFieldSummaryBadges = memo(function ParsedFieldSummaryBadges({
  field,
  entityNames,
}: {
  field: ParsedField;
  entityNames?: ReadonlySet<string>;
}) {
  const dangling = danglingReferenceOf(field, entityNames);
  const preservedKeys = Object.keys(field.extensions ?? {});
  const preserved = preservedKeys.length;
  const ignored = field.ignoredKeywords?.length ?? 0;
  return (
    <>
      {field.isKey && (
        <Badge variant="outline" className="text-[9px] h-3.5">
          key
        </Badge>
      )}
      {(!field.nullable || field.requiredNullable) && (
        <Badge variant="outline" className="text-[9px] h-3.5">
          required
        </Badge>
      )}
      {field.classification && (
        <Badge variant="outline" className="text-[9px] h-3.5">
          {field.classification}
        </Badge>
      )}
      {field.precision !== undefined && (
        <Badge variant="outline" className="text-[9px] h-3.5 font-mono" title="Declared precision and scale">
          ({field.precision},{field.scale ?? 0})
        </Badge>
      )}
      {importedFactChips(field).map((chip) => (
        <Badge key={chip.key} variant="secondary" className="text-[9px] h-3.5 font-mono" title={chip.title} data-testid="parsed-field-chip">
          {chip.text}
        </Badge>
      ))}
      {dangling && (
        <Badge variant="outline" className="text-[9px] h-3.5 border-warning/40 text-warning">
          dangling ref
        </Badge>
      )}
      {preserved > 0 && (
        <Badge variant="outline" className="text-[9px] h-3.5 border-info/40 text-info" title={`Kept as-is: ${preservedKeys.join(", ")}`}>
          {preserved} preserved
        </Badge>
      )}
      {ignored > 0 && (
        <Badge variant="outline" className="text-[9px] h-3.5 border-warning/40 text-warning">
          {ignored} ignored
        </Badge>
      )}
    </>
  );
});

interface ParsedFieldDetailsProps {
  field: ParsedField;
  /** Names of the entities in this import; lets a low-confidence reference to a missing one show as dangling. */
  entityNames?: ReadonlySet<string>;
  /** Hide the details visually (they stay in the DOM). */
  collapsed?: boolean;
  /** Entity-level extension key used to tag the raw classification block (defaults to the configured key). */
  classificationKey?: string;
}

export const ParsedFieldDetails = memo(function ParsedFieldDetails({ field, entityNames, collapsed = false, classificationKey }: ParsedFieldDetailsProps) {
  const dangling = danglingReferenceOf(field, entityNames);
  const extensions = field.extensions && Object.keys(field.extensions).length > 0 ? field.extensions : undefined;
  const ignored = field.ignoredKeywords && field.ignoredKeywords.length > 0 ? field.ignoredKeywords : undefined;
  const key = classificationKey ?? getClassificationConfig().extensionKey;
  const typeDiffers = field.originalType && field.originalType !== field.type;

  return (
    <div
      className="space-y-1.5 py-1"
      hidden={collapsed}
      data-testid={`parsed-field-details-${field.name}`}
    >
      <Group kind="used" testId="parsed-field-used">
        <dl className="space-y-0.5">
          <Row label="Name">{field.name}</Row>
          {field.displayName && <Row label="Display name">{field.displayName}</Row>}
          <Row label="Type">{field.type}</Row>
          {typeDiffers && <Row label="Original type">{field.originalType}</Row>}
          <Row label="Required">{field.nullable && !field.requiredNullable ? "No (nullable)" : "Yes (required)"}</Row>
          {field.nullableType && (
            <Row label="Nullable type">{field.requiredNullable ? "Yes: the value may be null, the property must be present" : "Yes: the value may be null"}</Row>
          )}
          <Row label="Key">{field.isKey ? "Yes" : "No"}</Row>
          {field.description && <Row label="Description">{field.description}</Row>}
          {field.format && <Row label="Format">{field.format}</Row>}
          {field.precision !== undefined && <Row label="Precision">{String(field.precision)}</Row>}
          {field.precision !== undefined && <Row label="Scale">{String(field.scale ?? 0)}</Row>}
          {field.constraints?.map((c) => (
            <Row key={`${c.type}`} label={`Constraint: ${CONSTRAINT_LABEL[c.type] ?? c.type}`}>
              {String(c.value)}
            </Row>
          ))}
          {field.minValueExclusive !== undefined && (
            <Row label="Exclusive min value">{String(field.minValueExclusive)}</Row>
          )}
          {field.maxValueExclusive !== undefined && (
            <Row label="Exclusive max value">{String(field.maxValueExclusive)}</Row>
          )}
          {field.deprecated && (
            <Row label="Deprecated">{field.deprecatedMessage ? `Yes — ${field.deprecatedMessage}` : "Yes"}</Row>
          )}
          {field.classification && <Row label="Classification">{field.classification}</Row>}
          {field.governance?.dataClass && <Row label="Data class">{field.governance.dataClass}</Row>}
          {field.governance?.dataCategory && <Row label="Data category">{field.governance.dataCategory}</Row>}
          {field.enumName && <Row label="Enum">{field.enumName}</Row>}
          {field.scalarName && <Row label="Scalar">{field.scalarName}</Row>}
          {field.defaultValue !== undefined && <Row label="Default">{String(field.defaultValue)}</Row>}
          {field.itemDescription && <Row label="Item description">{field.itemDescription}</Row>}
          {field.enumValues && field.enumValues.length > 0 && (
            <Row label="Enum values">{field.enumValues.join(", ")}</Row>
          )}
          {field.enumValueDescriptions && Object.keys(field.enumValueDescriptions).length > 0 && (
            <Row label="Value descriptions">
              {Object.entries(field.enumValueDescriptions)
                .map(([symbol, text]) => `${symbol}: ${text}`)
                .join(" · ")}
            </Row>
          )}
          {field.referencedEntityName && <Row label="References">{field.referencedEntityName}</Row>}
          {field.arrayElementType && <Row label="Array element type">{field.arrayElementType}</Row>}
          {field.mapKeyType && <Row label="Map key type">{field.mapKeyType}</Row>}
          {field.mapValueType && <Row label="Map value type">{field.mapValueType}</Row>}
          {field.unionName && <Row label="Union">{field.unionName}</Row>}
          {field.unionMembers && field.unionMembers.length > 0 && (
            <Row label="Union members">{field.unionMembers.join(" | ")}</Row>
          )}
          {field.summary && <Row label="Summary">{field.summary}</Row>}
          {field.visibility && field.visibility.length > 0 && <Row label="Visibility">{field.visibility.join(", ")}</Row>}
          {field.encode && <Row label="Encode">{field.encode}</Row>}
          {field.encodeSubType && <Row label="Encode sub-type">{field.encodeSubType}</Row>}
          {field.secret && <Row label="Secret">Yes</Row>}
          {field.discriminator && <Row label="Discriminator">{field.discriminator}</Row>}
          {field.governance?.protobufOneofGroup && <Row label="Oneof group">{field.governance.protobufOneofGroup}</Row>}
          {field.governance?.avroFixedSize !== undefined && <Row label="Fixed size">{String(field.governance.avroFixedSize)}</Row>}
          {field.fieldNumber != null && <Row label="Field number">{String(field.fieldNumber)}</Row>}
          <Row label="Confidence">
            <ConfidenceTag confidence={field.confidence} />
          </Row>
        </dl>
        {dangling && (
          <div className="mt-1">
            <DanglingBadge dangling={dangling} />
          </div>
        )}
      </Group>

      {extensions && (
        <Group kind="preserved" testId="parsed-field-preserved">
          <ExtensionList extensions={extensions} classificationKey={field.governance?.dataClass ? key : undefined} />
        </Group>
      )}

      {ignored && (
        <Group kind="ignored" testId="parsed-field-ignored">
          <KeywordList keywords={ignored} />
        </Group>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Entity
// ---------------------------------------------------------------------------

interface ParsedEntityDetailsProps {
  entity: Pick<ParsedEntity, "name" | "description" | "extends" | "extensions" | "ignoredKeywords" | "deprecated"> &
    Partial<Pick<ParsedEntity, "sourceFormat">>;
  /** Every warning of the import — all of them, none truncated. */
  warnings?: string[];
  /** Hide the "Used" group (name / description / extends) when the host screen already shows those prominently. */
  showUsed?: boolean;
}

export function ParsedEntityDetails({ entity, warnings = [], showUsed = true }: ParsedEntityDetailsProps) {
  const extensions = entity.extensions && Object.keys(entity.extensions).length > 0 ? entity.extensions : undefined;
  const ignored = entity.ignoredKeywords && entity.ignoredKeywords.length > 0 ? entity.ignoredKeywords : undefined;
  return (
    <div className="space-y-1.5" data-testid="parsed-entity-details">
      {entity.sourceFormat && (
        <p className="text-caption text-muted-foreground" data-testid="parsed-entity-source-format">
          Source format: <span className="font-mono text-foreground">{entity.sourceFormat}</span>
        </p>
      )}
      {showUsed && (
        <Group kind="used" testId="parsed-entity-used">
          <dl className="space-y-0.5">
            <Row label="Entity name">{entity.name}</Row>
            {entity.description && <Row label="Description">{entity.description}</Row>}
            {entity.extends && <Row label="Extends">{entity.extends}</Row>}
            {entity.deprecated && <Row label="Deprecated">Yes (marked deprecated in the source)</Row>}
          </dl>
        </Group>
      )}
      {extensions && (
        <Group kind="preserved" testId="parsed-entity-preserved">
          <ExtensionList extensions={extensions} />
        </Group>
      )}
      {ignored && (
        <Group kind="ignored" testId="parsed-entity-ignored">
          <KeywordList keywords={ignored} />
        </Group>
      )}
      {warnings.length > 0 && (
        <div className="rounded-md border border-warning/30 bg-warning/5 p-2 space-y-1" data-testid="import-warnings">
          <h5 className="text-[11px] font-semibold uppercase tracking-wide text-warning">
            Warnings ({warnings.length})
          </h5>
          {warnings.map((warning, index) => (
            <p key={index} className="text-caption text-muted-foreground">
              {warning}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
