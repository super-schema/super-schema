"use client";

// The entity's own compatibility mode, on the governance tab. Saved as the entity's metadata (`compatibility`, the key the action gates
// with entity.write); inherit removes the key, so the product, domain or tenant decides again.
import { CompatibilitySetting } from "@/components/custom/CompatibilitySetting";
import type { CompatibilityMode } from "@/lib/compatibility/types";
import { updateEntityMetadataAction } from "../actions";

export function EntityCompatibility({ entityId, value, effective, onSaved }: {
  entityId: string;
  /** The entity's stored mode; null inherits. */
  value: CompatibilityMode | null;
  /** What applies to the entity now, and from where. */
  effective: string;
  /** Called after a successful save (the workspace marks its draft as changed). */
  onSaved?: () => void;
}) {
  return (
    <CompatibilitySetting
      id="entity-compatibility"
      value={value}
      inheritLabel="Inherit from the product, domain or tenant"
      effective={effective}
      onSave={async (mode) => {
        const res = await updateEntityMetadataAction(entityId, { compatibility: mode });
        if (res && "error" in res && res.error) return res.error;
        onSaved?.();
        return null;
      }}
    />
  );
}
