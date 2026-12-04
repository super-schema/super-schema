/**
 * Browser-safe AI vocabulary: the preferred field types, the classification
 * options, and the helpers that normalize model output to them. No server
 * imports: client code and server code both use this module.
 */

export const SUPPORTED_TYPES = [
  "string",
  "integer",
  "decimal",
  "boolean",
  "enum",
  "array",
  "map",
  "reference",
  "date",
  "timestamp",
] as const;

export const CLASSIFICATION_OPTIONS = [
  "PII",
  "SENSITIVE",
  "INTERNAL",
  "PUBLIC",
] as const;

export type SupportedType = (typeof SUPPORTED_TYPES)[number];
export type Classification = (typeof CLASSIFICATION_OPTIONS)[number];

/**
 * Extract JSON from LLM response text.
 * Handles: raw JSON, markdown code blocks (```json ... ```), leading/trailing text.
 */
export function extractJsonFromResponse(raw: string): string {
  // Try to extract from markdown code blocks first
  const codeBlockMatch = raw.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (codeBlockMatch) {
    return codeBlockMatch[1].trim();
  }

  // Try to find JSON object or array boundaries
  const objectMatch = raw.match(/\{[\s\S]*\}/);
  const arrayMatch = raw.match(/\[[\s\S]*\]/);

  if (objectMatch && arrayMatch) {
    // Return whichever starts first
    const objectIndex = raw.indexOf(objectMatch[0]);
    const arrayIndex = raw.indexOf(arrayMatch[0]);
    return objectIndex < arrayIndex
      ? objectMatch[0]
      : arrayMatch[0];
  }

  if (objectMatch) return objectMatch[0];
  if (arrayMatch) return arrayMatch[0];

  // Return as-is if no JSON boundaries found
  return raw.trim();
}

/** Common spoken and engine type aliases mapped to supported types. */
const TYPE_ALIASES: Record<string, string> = {
  str: "string",
  text: "string",
  varchar: "string",
  char: "string",
  int: "integer",
  int32: "integer",
  int64: "integer",
  bigint: "integer",
  smallint: "integer",
  number: "decimal",
  float: "decimal",
  double: "decimal",
  numeric: "decimal",
  money: "decimal",
  bool: "boolean",
  datetime: "timestamp",
  utcdatetime: "timestamp",
  plaindateTime: "timestamp",
  plaindate: "date",
  localdate: "date",
  object: "map",
  json: "map",
  ref: "reference",
  foreignkey: "reference",
  list: "array",
};

/** True when the word is a supported type or a known alias (so `normalizeType` is not just falling back to string). */
export function isKnownTypeWord(word: string): boolean {
  const w = word.toLowerCase().trim();
  return (SUPPORTED_TYPES as readonly string[]).includes(w) || Object.hasOwn(TYPE_ALIASES, w);
}

/**
 * Normalize a type string to a supported type.
 * Returns the supported type if recognized, otherwise falls back to "string".
 */
export function normalizeType(type: string): string {
  const normalized = type.toLowerCase().trim();

  // Direct match
  if ((SUPPORTED_TYPES as readonly string[]).includes(normalized)) {
    return normalized;
  }

  return TYPE_ALIASES[normalized] ?? "string";
}
