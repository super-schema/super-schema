import { z } from "zod";
import { EventPlatformSchema } from "./event-platform";
import { FieldCompletenessPolicySchema } from "./field-completeness-policy";
import { COMPATIBILITY_MODES } from "@/lib/compatibility/types";

export const PolicyTemplateSchema = z
  .object({
    defaultClassification: z
      .enum(["PII", "SENSITIVE", "INTERNAL", "PUBLIC"])
      .optional(),
    defaultRetention: z.string().optional(),
    defaultQualityRules: z
      .array(
        z.object({
          type: z.string(),
          params: z.record(z.string(), z.unknown()),
        })
      )
      .optional(),
    namingConventions: z.string().optional(),
    fieldCompleteness: FieldCompletenessPolicySchema.optional(),
    // The schema policy keys the admin schema (domain-policy.ts) declares: a parse here must not drop them.
    compatibility: z.enum(COMPATIBILITY_MODES).optional(),
    requireMajorApproval: z.boolean().optional(),
    /** The messaging platform this domain's events are delivered on: how the builder writes a suggested channel address. */
    eventPlatform: EventPlatformSchema.optional(),
  })
  .partial();

export type PolicyTemplate = z.infer<typeof PolicyTemplateSchema>;

export const CreateDomainInputSchema = z.object({
  name: z
    .string()
    .min(1, "Domain name is required")
    .max(64, "Domain name must be 64 characters or less"),
  description: z.string().default(""),
  policyTemplate: PolicyTemplateSchema.optional(),
});

export type CreateDomainInput = z.infer<typeof CreateDomainInputSchema>;
