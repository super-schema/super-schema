"use client";

// The product's own compatibility mode, in the product page's Configuration tab. Saving goes through `updateProductAction`, which keeps the
// product's other fields as they are (the service only writes the fields it is given).
import { CompatibilitySetting } from "@/components/custom/CompatibilitySetting";
import type { CompatibilityMode } from "@/lib/compatibility/types";
import { updateProductAction } from "../product-actions";

export function ProductCompatibility({ productId, value, effective }: {
  productId: string;
  /** The product's stored mode; null inherits the domain's. */
  value: CompatibilityMode | null;
  /** What applies to the product now, and from where. */
  effective: string;
}) {
  return (
    <CompatibilitySetting
      id="product-compatibility"
      value={value}
      inheritLabel="Inherit from the domain"
      effective={effective}
      onSave={async (mode) => {
        const result = await updateProductAction(productId, { compatibilityMode: mode });
        return "error" in result && result.error ? result.error : null;
      }}
    />
  );
}
