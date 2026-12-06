/**
 * Field name styles: how a human-readable name ("Payment Status Code") becomes a field name, the identifier a schema uses. The readable
 * name is kept on the field as its `displayName` (Super Schema only; an emitter uses it only where the target has a slot for it).
 * Pure and client-safe.
 */

export const FIELD_NAME_STYLES = ["camel", "pascal", "snake", "kebab", "keep"] as const;
export type FieldNameStyle = (typeof FIELD_NAME_STYLES)[number];
export const DEFAULT_FIELD_NAME_STYLE: FieldNameStyle = "camel";

export const FIELD_NAME_STYLE_LABELS: Record<FieldNameStyle, string> = {
  camel: "camelCase (paymentStatusCode)",
  pascal: "PascalCase (PaymentStatusCode)",
  snake: "snake_case (payment_status_code)",
  kebab: "kebab-case (payment-status-code)",
  keep: "Keep as written (Payment Status Code)",
};

/**
 * The words of a name: accents removed, split on anything that is not an ASCII letter or digit and on camelCase boundaries
 * (`orderId` -> order, Id; `XMLHttpRequest` -> XML, Http, Request).
 */
function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

const capitalized = (w: string): string => w[0].toUpperCase() + w.slice(1).toLowerCase();

/**
 * `text` as a field name in `style`. camelCase keeps a name that is already camelCase (`orderID` stays). "keep" only trims. A name with no
 * ASCII letter or digit gives "" in every style but "keep".
 */
export function formatFieldName(text: string, style: FieldNameStyle): string {
  const trimmed = text.trim();
  if (style === "keep") return trimmed;
  if (style === "camel" && /^[a-z][A-Za-z0-9]*$/.test(trimmed)) return trimmed;
  const parts = words(trimmed);
  switch (style) {
    case "camel":
      return parts.map((w, i) => (i === 0 ? w.toLowerCase() : capitalized(w))).join("");
    case "pascal":
      return parts.map(capitalized).join("");
    case "snake":
      return parts.map((w) => w.toLowerCase()).join("_");
    case "kebab":
      return parts.map((w) => w.toLowerCase()).join("-");
  }
}

/** The display name to keep for a field named `fieldName` from `source`: the trimmed source when it differs from the field name, else undefined. */
export function displayNameFor(source: string, fieldName: string): string | undefined {
  const readable = source.trim().replace(/\s+/g, " ");
  return readable !== "" && readable !== fieldName ? readable : undefined;
}
