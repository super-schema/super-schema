/**
 * Deprecation of an entity and of single released versions (gap report G11). Pure and client-safe: reading what an entity's metadata
 * says, and the sentences shown where a deprecated entity or version is pinned.
 */
export interface VersionDeprecation {
  deprecatedAt: string;
  /** YYYY-MM-DD. */
  sunset?: string;
  reason?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const SUNSET = /^\d{4}-\d{2}-\d{2}$/;

/** The deprecated versions an entity's metadata records, by label (malformed entries are skipped). */
export function readVersionDeprecations(metadata: unknown): Record<string, VersionDeprecation> {
  const map = isRecord(metadata) ? metadata.versionDeprecations : undefined;
  if (!isRecord(map)) return {};
  const out: Record<string, VersionDeprecation> = {};
  for (const [label, value] of Object.entries(map)) {
    if (!isRecord(value) || typeof value.deprecatedAt !== "string") continue;
    out[label] = {
      deprecatedAt: value.deprecatedAt,
      ...(typeof value.sunset === "string" && SUNSET.test(value.sunset) ? { sunset: value.sunset } : {}),
      ...(typeof value.reason === "string" && value.reason ? { reason: value.reason } : {}),
    };
  }
  return out;
}

/** The entity-level sunset date, when the deprecation notice names one. */
export function entitySunset(metadata: unknown): string | undefined {
  const dep = isRecord(metadata) && isRecord(metadata.deprecation) ? metadata.deprecation : undefined;
  return typeof dep?.sunset === "string" && SUNSET.test(dep.sunset) ? dep.sunset : undefined;
}

/** "sunset 2027-01-31" or "sunset passed on 2026-10-01", relative to `today` (YYYY-MM-DD). */
export function sunsetText(sunset: string, today: string): string {
  return sunset < today ? `its sunset date ${sunset} has passed` : `sunset ${sunset}`;
}

/**
 * Why a pinned reference deserves a look: the entity is deprecated or retired, or the exact version pinned is deprecated. Null when
 * neither holds.
 */
export function deprecatedPinNotice(
  pin: { entityName: string; version: string; status: string; metadata: unknown },
  today: string
): string | null {
  const version = readVersionDeprecations(pin.metadata)[pin.version.replace(/_snapshot$/, "")];
  if (pin.status === "RETIRED") return `${pin.entityName} is retired; v${pin.version} still pins it. Move to its replacement.`;
  if (pin.status === "DEPRECATED") {
    const sunset = entitySunset(pin.metadata);
    return `${pin.entityName} is deprecated${sunset ? ` (${sunsetText(sunset, today)})` : ""}; this version pins v${pin.version}. Plan the move to its replacement.`;
  }
  if (version) {
    return `${pin.entityName} v${pin.version} is deprecated${version.sunset ? ` (${sunsetText(version.sunset, today)})` : ""}${version.reason ? `: ${version.reason}` : ""}. Pin a newer version.`;
  }
  return null;
}
