import { describe, expect, it } from "vitest";
import {
  accessFilePath,
  isAccessFilePath,
  parseProductAccess,
  serializeProductAccess,
} from "@/lib/gitops/product-access";

const p = { tenant: "acme", domain: "payments", product: "cards" };
const head = "apiVersion: superschema.io/v1\nkind: ProductAccess\n";

describe("product access file", () => {
  it("path round trip", () => {
    const path = accessFilePath("schemas", p);
    expect(path).toBe("schemas/acme/payments/cards/.config/access.yaml");
    expect(isAccessFilePath("schemas", path)).toEqual(p);
    expect(isAccessFilePath("schemas", "schemas/acme/.config/access.yaml")).toBeNull();
    expect(accessFilePath("", p)).toBe("acme/payments/cards/.config/access.yaml");
    expect(isAccessFilePath("", "acme/payments/cards/.config/access.yaml")).toEqual(p);
  });

  it("serialize sorts, dedupes, trims", () => {
    expect(serializeProductAccess([" roles/b", "roles/a", "roles/b"])).toBe(
      `${head}requiredRoles:\n  - roles/a\n  - roles/b\n`,
    );
    expect(serializeProductAccess([])).toBeNull();
  });

  it("parse rejects", () => {
    expect(() => parseProductAccess("apiVersion: superschema.io/v1\nkind: Other\nrequiredRoles: []\n")).toThrow(
      "access.yaml must have kind ProductAccess",
    );
    expect(() => parseProductAccess(`${head}roles: []\n`)).toThrow('Unknown key "roles"');
    expect(() => parseProductAccess(`${head}requiredRoles: [""]\n`)).toThrow('Invalid role "": empty');
    const long = "r".repeat(257);
    expect(() => parseProductAccess(`${head}requiredRoles: [${long}]\n`)).toThrow(
      `Invalid role "${long}": longer than 256 characters`,
    );
    expect(() => parseProductAccess(`${head}requiredRoles: ["a\\tb"]\n`)).toThrow(
      'Invalid role "a\tb": control character',
    );
  });

  it("parse accepts empty list", () => {
    expect(parseProductAccess(`${head}requiredRoles: []\n`)).toEqual([]);
  });
});
