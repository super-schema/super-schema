// src/lib/repository-layout/kebab.ts
// The kebab-case name Git writers derive from a catalog name (event folder, message file segment). Pure — client-safe, so the editors
// can say while typing what delivery would refuse.

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `ScmCaseCreated` / `Order Placed` → `scm-case-created` / `order-placed`. Throws when nothing usable is left. */
export function kebabName(name: string): string {
  // Accents are transliterated (É → E); any other non-ASCII character makes the name unusable rather than silently dropped.
  const ascii = String(name).normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  if (/[^\x20-\x7e]/.test(ascii)) throw new Error(`"${name}" needs a lowercase kebab-case name (letters a-z, digits, hyphens)`);
  const s = ascii
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!s || !KEBAB.test(s) || s.length > 100) throw new Error(`"${name}" needs a lowercase kebab-case name (letters a-z, digits, hyphens)`);
  return s;
}

/** `kebabName`, or null when delivery would refuse the name. */
export function kebabNameOrNull(name: string): string | null {
  try { return kebabName(name); } catch { return null; }
}
