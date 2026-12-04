import { z } from "zod";
import { EventPlatformSchema } from "./event-platform";
import { RetentionPolicySchema } from "./retention-policy.schema";
import { FieldCompletenessPolicySchema } from "./field-completeness-policy";
import { COMPATIBILITY_MODES } from "@/lib/compatibility/types";

export const QualityRuleTemplateSchema = z.object({
  type: z.string(),
  params: z.record(z.string(), z.unknown()),
});

// ---------------------------------------------------------------------------
// Completeness Requirements — per-requirement shape
// ---------------------------------------------------------------------------

export const CompletenessRequirementSchema = z.object({
  enabled: z.boolean(),
  severity: z.enum(["error", "warning"]),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type CompletenessRequirement = z.infer<typeof CompletenessRequirementSchema>;

export const CompletenessRequirementsSchema = z.object({
  ownerRequired: CompletenessRequirementSchema.optional(),
  descriptionRequired: CompletenessRequirementSchema.optional(),
  tagsMinCount: CompletenessRequirementSchema.optional(),
  retentionPolicyRequired: CompletenessRequirementSchema.optional(),
  fieldDescriptionRequired: CompletenessRequirementSchema.optional(),
  fieldClassificationExplicit: CompletenessRequirementSchema.optional(),
});

export type CompletenessRequirements = z.infer<typeof CompletenessRequirementsSchema>;

// ---------------------------------------------------------------------------
// Policy Template
// ---------------------------------------------------------------------------

export const PolicyTemplateSchema = z
  .object({
    classification: z
      .enum(["PII", "SENSITIVE", "INTERNAL", "PUBLIC", "NEVER_STORED"])
      .optional(),
    retention: z.string().optional(),
    retentionPolicy: RetentionPolicySchema.optional(),
    qualityRules: z.array(QualityRuleTemplateSchema).optional(),
    namingConventions: z.string().optional(),
    completenessRequirements: CompletenessRequirementsSchema.optional(),
    fieldCompleteness: FieldCompletenessPolicySchema.optional(),
    /**
     * Schema compatibility mode enforced when an Avro, Protobuf or JSON Schema version of this domain's entities is published
     * (Confluent semantics, checked within one entity MAJOR version). Absent = advisory: checked and recorded, never refused.
     */
    compatibility: z.enum(COMPATIBILITY_MODES).optional(),
    /** A MAJOR release of this domain's entities and events needs an approved governance request first (overrides the tenant default). */
    requireMajorApproval: z.boolean().optional(),
    /** The messaging platform this domain's events are delivered on: how the builder writes a suggested channel address. */
    eventPlatform: EventPlatformSchema.optional(),
    /** Per attribute key: this domain's `requiredWhen` override and default value. */
    metadataAttributes: z
      .record(
        z.string(),
        z.object({
          requiredWhen: z.enum(["never", "always", "primitive"]).optional(),
          default: z.unknown().optional(),
        }),
      )
      .optional(),
  })
  .partial();

export type PolicyTemplate = z.infer<typeof PolicyTemplateSchema>;

export const CreateDomainAdminInputSchema = z.object({
  name: z
    .string()
    .min(1, "Domain name is required")
    .max(64, "Domain name must be 64 characters or less"),
  description: z.string().optional(),
  policyTemplate: PolicyTemplateSchema.optional(),
});

export type CreateDomainAdminInput = z.infer<typeof CreateDomainAdminInputSchema>;

export const UpdateDomainAdminInputSchema = z.object({
  id: z.string().min(1, "Domain ID is required"),
  name: z.string().min(1).max(64).optional(),
  description: z.string().optional(),
  policyTemplate: PolicyTemplateSchema.optional(),
});

export type UpdateDomainAdminInput = z.infer<typeof UpdateDomainAdminInputSchema>;

/**
 * Metadata tracking which decorator keys were inherited from a domain template.
 */
export const InheritedMetadataSchema = z.object({
  domainId: z.string(),
  domainName: z.string(),
  keys: z.array(z.string()),
});

export type InheritedMetadata = z.infer<typeof InheritedMetadataSchema>;

export interface DomainWithStats {
  id: string;
  name: string;
  description: string;
  policyTemplate: PolicyTemplate | null;
  policyTemplateStatus: "Configured" | "No template";
  entityCount: number;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
}
