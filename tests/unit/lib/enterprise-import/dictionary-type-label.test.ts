import { describe, expect, it } from "vitest";

import { describeDictionaryType } from "@/lib/enterprise-import/types";

// The Fields list shows an enterprise attribute with its limits, so the limits an import stored are visible.
describe("describeDictionaryType", () => {
  it("shows a string's maximum length and a decimal's precision and scale", () => {
    expect(describeDictionaryType({ type: "string", maxLength: 50 })).toBe("string(50)");
    expect(describeDictionaryType({ type: "decimal", precision: 19, scale: 4 })).toBe("decimal(19,4)");
    expect(describeDictionaryType({ type: "decimal", precision: 10, scale: null })).toBe("decimal(10,0)");
  });

  it("shows the bare type when the type has no limits", () => {
    expect(describeDictionaryType({ type: "string", maxLength: null })).toBe("string");
    expect(describeDictionaryType({ type: "integer", precision: null })).toBe("integer");
    expect(describeDictionaryType({ type: "plainDate" })).toBe("plainDate");
  });
});
