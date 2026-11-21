import { z } from "zod";
import { COMPATIBILITY_MODES } from "@/lib/compatibility/types";

/** The tenant default schema policy (`tenants.schemaPolicy`). A domain's policyTemplate overrides each key; a product, entity or event may override the mode. */
export const TenantSchemaPolicySchema = z
  .object({
    /** The compatibility mode every schema and event payload of the tenant is held to unless a lower level sets its own. */
    compatibility: z.enum(COMPATIBILITY_MODES).optional(),
    /** A MAJOR release needs an approved governance request first. */
    requireMajorApproval: z.boolean().optional(),
  })
  .strict();
export type TenantSchemaPolicy = z.infer<typeof TenantSchemaPolicySchema>;

export const CompatibilityModeSchema = z.enum(COMPATIBILITY_MODES);
