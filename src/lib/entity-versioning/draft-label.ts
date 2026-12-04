import { formatVersionLabel } from "./version-math";
import type { VersionNumber, VersionStage } from "./types";

/** What the entity header shows about Draft + Publish (spec §5.3). Client-safe. */
export interface DraftVersionState {
  latestVersionLabel: string | null;
  hasUnpublishedChanges: boolean;
  /** The version the saved draft would publish as (from the publish check); absent until it is known. */
  nextVersionLabel?: string | null;
}

export function describeDraftState(state: DraftVersionState): string {
  if (state.hasUnpublishedChanges && state.nextVersionLabel) {
    return `Draft v${state.nextVersionLabel} · ${state.latestVersionLabel ? `latest v${state.latestVersionLabel}` : "never published"}`;
  }
  if (!state.latestVersionLabel) return "Never published";
  if (state.hasUnpublishedChanges) return `Draft · unpublished changes · latest v${state.latestVersionLabel}`;
  return `Published · v${state.latestVersionLabel}`;
}

/**
 * Page loaders call this with the entity row: `latestVersion` (the latest release, or the snapshot while there is none, with its stage) and
 * `openSnapshot` (the entity's open snapshot, if any). The header names the NEWEST published version, the one the draft is compared with:
 * the open snapshot when there is one, else the latest version, each with its stage ("1.1.0_snapshot", "1.0.0").
 */
export function toDraftVersionState(entity: {
  hasUnpublishedChanges: boolean;
  latestVersion: (VersionNumber & { stage?: VersionStage }) | null;
  openSnapshot?: VersionNumber | null;
}): DraftVersionState {
  const label = entity.openSnapshot
    ? formatVersionLabel(entity.openSnapshot, "SNAPSHOT")
    : entity.latestVersion
      ? formatVersionLabel(entity.latestVersion, entity.latestVersion.stage)
      : null;
  return { latestVersionLabel: label, hasUnpublishedChanges: entity.hasUnpublishedChanges };
}
