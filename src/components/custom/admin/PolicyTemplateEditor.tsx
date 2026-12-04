"use client";

import { useState } from "react";
import type { PolicyTemplate, CompletenessRequirements, CompletenessRequirement } from "@/types/schemas/domain-policy";
import type { MetadataAttributeDefinition } from "@/types/schemas/metadata-attribute";
import { AttributeValueEditor } from "@/components/custom/metadata/AttributeValueEditor";
import { FieldCompletenessPolicyEditor } from "./FieldCompletenessPolicyEditor";
import { EventPlatformEditor } from "./EventPlatformEditor";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { COMPATIBILITY_MODES } from "@/lib/compatibility/types";
import { COMPATIBILITY_LABELS } from "@/components/custom/CompatibilitySetting";
type AttributeOverride = NonNullable<PolicyTemplate["metadataAttributes"]>[string];

interface PolicyTemplateEditorProps {
  value: PolicyTemplate | null;
  /** The tenant's field-attribute definitions; the "Metadata attributes" section is shown when there are any. */
  attributeDefinitions?: MetadataAttributeDefinition[];
  onChange: (template: PolicyTemplate) => void;
}

const CLASSIFICATION_OPTIONS = ["PII", "SENSITIVE", "INTERNAL", "PUBLIC", "NEVER_STORED"] as const;
const RETENTION_OPTIONS = [
  "30 days",
  "90 days",
  "1 year",
  "3 years",
  "7 years",
  "Indefinite",
] as const;

// ---------------------------------------------------------------------------
// Completeness requirement definitions
// ---------------------------------------------------------------------------

interface RequirementDef {
  key: keyof CompletenessRequirements;
  label: string;
  hasMinCount?: boolean;
}

const REQUIREMENT_DEFS: RequirementDef[] = [
  { key: "ownerRequired", label: "Owner required" },
  { key: "descriptionRequired", label: "Description required" },
  { key: "tagsMinCount", label: "Tags minimum count", hasMinCount: true },
  { key: "retentionPolicyRequired", label: "Retention policy required" },
  { key: "fieldDescriptionRequired", label: "Field descriptions required" },
  { key: "fieldClassificationExplicit", label: "Field classification explicit" },
];

const DEFAULT_REQ: CompletenessRequirement = { enabled: false, severity: "warning" };

export function PolicyTemplateEditor({ value, attributeDefinitions = [], onChange }: PolicyTemplateEditorProps) {
  const [showConfirm, setShowConfirm] = useState(false);
  const [draft, setDraft] = useState<PolicyTemplate>(value ?? {});

  const completeness: CompletenessRequirements = draft.completenessRequirements ?? {};
  // Policy defaults and `requiredWhen` apply to fields and entities only: an event-, channel- or operation-only definition is not listed.
  const policyDefinitions = attributeDefinitions.filter((d) => d.targets.includes("field") || d.targets.includes("entity"));

  function getReq(key: keyof CompletenessRequirements): CompletenessRequirement {
    return completeness[key] ?? DEFAULT_REQ;
  }

  function setReq(key: keyof CompletenessRequirements, updated: CompletenessRequirement) {
    setDraft({
      ...draft,
      completenessRequirements: {
        ...completeness,
        [key]: updated,
      },
    });
  }

  function setAttributeOverride(key: string, patch: Partial<AttributeOverride>) {
    const next: AttributeOverride = { ...draft.metadataAttributes?.[key], ...patch };
    if (next.requiredWhen === undefined) delete next.requiredWhen;
    if (next.default === undefined) delete next.default;
    const all = { ...draft.metadataAttributes };
    if (Object.keys(next).length === 0) delete all[key];
    else all[key] = next;
    setDraft({ ...draft, metadataAttributes: Object.keys(all).length ? all : undefined });
  }

  function handleSave() {
    if (value) {
      setShowConfirm(true);
    } else {
      onChange(draft);
    }
  }

  function confirmSave() {
    onChange(draft);
    setShowConfirm(false);
  }

  return (
    <div className="space-y-space-4">
      {/* Classification */}
      <div className="space-y-space-2">
        <label className="block text-body-small text-muted-foreground">
          Default Classification
        </label>
        <NativeSelect
          value={draft.classification ?? ""}
          onChange={(e) =>
            setDraft({
              ...draft,
              classification: (e.target.value || undefined) as PolicyTemplate["classification"],
            })
          }
          className="w-full"
        >
          <option value="">None</option>
          {CLASSIFICATION_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </NativeSelect>
      </div>

      {/* Retention */}
      <div className="space-y-space-2">
        <label className="block text-body-small text-muted-foreground">
          Default Retention Period
        </label>
        <NativeSelect
          value={draft.retention ?? ""}
          onChange={(e) =>
            setDraft({ ...draft, retention: e.target.value || undefined })
          }
          className="w-full"
        >
          <option value="">None</option>
          {RETENTION_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </NativeSelect>
      </div>

      {/* Schema compatibility */}
      <div className="space-y-space-2">
        <label htmlFor="policy-compatibility" className="block text-body-small text-muted-foreground">
          Schema Compatibility Mode
        </label>
        <NativeSelect
          id="policy-compatibility"
          value={draft.compatibility ?? ""}
          onChange={(e) =>
            setDraft({ ...draft, compatibility: (e.target.value || undefined) as PolicyTemplate["compatibility"] })
          }
          className="w-full"
        >
          <option value="">Advisory: check and record, never block</option>
          {COMPATIBILITY_MODES.map((mode) => (
            <option key={mode} value={mode}>{COMPATIBILITY_LABELS[mode]}</option>
          ))}
        </NativeSelect>
        <p className="text-caption text-muted-foreground">
          Checked when an Avro, Protobuf or JSON Schema version is published, against earlier versions of the same entity MAJOR
          version. A new MAJOR version starts over.
        </p>
      </div>

      {/* MAJOR approval: inherit the tenant default, or set it for this domain (tri-state: the key is absent when inheriting) */}
      <div className="space-y-space-2">
        <label htmlFor="policy-require-major-approval" className="block text-body-small text-muted-foreground">
          Approval for MAJOR versions
        </label>
        <NativeSelect
          id="policy-require-major-approval"
          value={draft.requireMajorApproval === undefined ? "" : draft.requireMajorApproval ? "yes" : "no"}
          onChange={(e) =>
            setDraft({
              ...draft,
              requireMajorApproval: e.target.value === "" ? undefined : e.target.value === "yes",
            })
          }
          className="w-full"
        >
          <option value="">Inherit from the tenant default</option>
          <option value="yes">Required: a MAJOR release needs an approved governance request</option>
          <option value="no">Not required</option>
        </NativeSelect>
      </div>

      {/* Event platform: how the event builder suggests channels for this domain */}
      <EventPlatformEditor
        value={draft.eventPlatform}
        onChange={(eventPlatform) => {
          const next = { ...draft, eventPlatform };
          if (!eventPlatform) delete next.eventPlatform;
          setDraft(next);
        }}
      />

      {/* Naming Conventions */}
      <div className="space-y-space-2">
        <label className="block text-body-small text-muted-foreground">
          Naming Conventions
        </label>
        <input
          type="text"
          placeholder="e.g., snake_case fields, PascalCase entities"
          value={draft.namingConventions ?? ""}
          onChange={(e) =>
            setDraft({ ...draft, namingConventions: e.target.value || undefined })
          }
          className="w-full bg-muted rounded-md px-space-3 py-1.5 text-body-small text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>

      {/* Completeness Requirements */}
      <div className="space-y-space-2">
        <label className="block text-body-small text-muted-foreground font-medium">
          Completeness Requirements
        </label>
        <p className="text-caption text-muted-foreground">
          Define what metadata and field properties are required for entities in this domain.
        </p>
        <div className="space-y-space-2 mt-space-2">
          {REQUIREMENT_DEFS.map((def) => {
            const r = getReq(def.key);
            return (
              <div
                key={def.key}
                className="flex items-center gap-space-3 rounded-md border border-border/50 px-space-3 py-space-2"
              >
                {/* Enable checkbox */}
                <Checkbox
                  checked={r.enabled}
                  onChange={(e) =>
                    setReq(def.key, { ...r, enabled: e.target.checked })
                  }
                  id={`req-${def.key}`}
                />
                <label
                  htmlFor={`req-${def.key}`}
                  className="flex-1 text-body-small text-foreground cursor-pointer select-none"
                >
                  {def.label}
                </label>

                {/* Min count input for tags */}
                {def.hasMinCount && r.enabled && (
                  <input
                    type="number"
                    min={1}
                    value={(r.params?.minCount as number) ?? 1}
                    onChange={(e) =>
                      setReq(def.key, {
                        ...r,
                        params: { ...r.params, minCount: Math.max(1, parseInt(e.target.value) || 1) },
                      })
                    }
                    className="w-14 bg-muted rounded px-1.5 py-0.5 text-caption text-foreground outline-none text-center"
                  />
                )}

                {/* Severity dropdown */}
                <NativeSelect
                  value={r.severity}
                  onChange={(e) =>
                    setReq(def.key, {
                      ...r,
                      severity: e.target.value as "error" | "warning",
                    })
                  }
                  disabled={!r.enabled}
                  className="text-caption"
                >
                  <option value="warning">Warning</option>
                  <option value="error">Error</option>
                </NativeSelect>
              </div>
            );
          })}
        </div>
      </div>

      {policyDefinitions.length > 0 && (
        <div className="space-y-space-2">
          <label className="block text-body-small text-muted-foreground font-medium">Metadata attributes</label>
          <p className="text-caption text-muted-foreground">Per attribute: when it is required in this domain, and the value a new field starts with.</p>
          {policyDefinitions.map((d) => {
            const o = draft.metadataAttributes?.[d.key] ?? {};
            return (
              <div key={d.key} className="space-y-space-2 rounded-md border border-border/50 px-space-3 py-space-2">
                <div className="flex items-center gap-space-3">
                  <span className="flex-1 text-body-small text-foreground">{d.label} <span className="text-caption text-muted-foreground">({d.key})</span></span>
                  <NativeSelect
                    aria-label={`Required when for ${d.key}`}
                    value={o.requiredWhen ?? ""}
                    onChange={(e) => setAttributeOverride(d.key, { requiredWhen: (e.target.value || undefined) as AttributeOverride["requiredWhen"] })}
                    className="text-caption"
                  >
                    <option value="">Dictionary default ({d.requiredWhen})</option>
                    <option value="never">Never required</option>
                    <option value="always">Always required</option>
                    <option value="primitive">Required on primitive fields</option>
                  </NativeSelect>
                </div>
                {d.valueSchema && d.targets.includes("field") && (
                  <AttributeValueEditor
                    schema={d.valueSchema}
                    value={o.default}
                    derivedKeys={Object.keys(d.derive ?? {})}
                    label={`Default for ${d.key}`}
                    onChange={(v) => setAttributeOverride(d.key, { default: v })}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Save */}
      <FieldCompletenessPolicyEditor value={draft.fieldCompleteness} onChange={(fieldCompleteness) => setDraft({ ...draft, fieldCompleteness })} />

      <Button onClick={handleSave}>
        Save Template
      </Button>

      {/* Confirmation dialog */}
      {showConfirm && (
        <div className="p-space-3 rounded-md border border-warning bg-warning/10 space-y-space-2">
          <p className="text-body-small text-foreground">
            Completeness checks apply to existing and future fields. Other template defaults apply to future entities.
          </p>
          <div className="flex gap-space-2">
            <Button size="xs" onClick={confirmSave}>
              Confirm
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setShowConfirm(false)}
              className="text-muted-foreground"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
