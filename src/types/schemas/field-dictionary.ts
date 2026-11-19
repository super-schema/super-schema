import { z } from "zod";

/** A tenant field dictionary entry as the service input: the canonical name, its aliases and the defaults a field created from it gets. */
export const FieldDictionaryEntrySchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(128),
  aliases: z.array(z.string().trim().min(1).max(128)).default([]),
  type: z.string().trim().min(1, "Type is required"),
  description: z.string().default(""),
  classification: z.string().trim().min(1).nullish(),
  /** Default metadata attribute values, x-key to value. */
  attributes: z.record(z.string(), z.unknown()).default({}),
  conceptId: z.string().min(1).nullish(),
  /** Full type: numeric precision and scale (decimal), maximum length (string). Null or absent when the type has none. */
  precision: z.number().int().min(1).max(1000).nullish(),
  scale: z.number().int().min(0).max(1000).nullish(),
  maxLength: z.number().int().min(1).max(10_000_000).nullish(),
});

export type FieldDictionaryInput = z.input<typeof FieldDictionaryEntrySchema>;
export type FieldDictionaryEntryData = z.infer<typeof FieldDictionaryEntrySchema>;

/** A stored dictionary entry. */
export interface DictionaryEntry {
  id: string;
  tenantId: string;
  name: string;
  aliases: string[];
  type: string;
  description: string;
  classification: string | null;
  attributes: Record<string, unknown>;
  conceptId: string | null;
  /** Full type (see FieldDictionaryEntrySchema). Optional so that a stub entry without them still type-checks; a stored entry always has them. */
  precision?: number | null;
  scale?: number | null;
  maxLength?: number | null;
  createdAt: Date;
  updatedAt: Date;
}
