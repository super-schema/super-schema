import { describe, expect, it } from "vitest";

import { convertReadableFieldNames, convertReadableFieldNamesIn, countReadableFieldNames, isReadableFieldName } from "@/lib/importers/readable-field-names";

describe("readable field names in an imported schema", () => {
  it("counts only names with whitespace: kebab, dotted and snake names are identifiers", () => {
    expect(isReadableFieldName("Payment Status Code")).toBe(true);
    expect(["order-id", "order.id", "order_id", "orderId"].some(isReadableFieldName)).toBe(false);
    expect(countReadableFieldNames([{ fields: [{ name: "First Name" }, { name: "id" }] }, { fields: [{ name: "Last Name" }] }])).toBe(2);
  });

  it("converts readable names in the chosen style and keeps the original as the display name", () => {
    const out = convertReadableFieldNames([{ name: "Payment Status Code" }, { name: "order-id" }], "snake");
    expect(out).toEqual([{ name: "payment_status_code", displayName: "Payment Status Code" }, { name: "order-id" }]);
  });

  it("never takes a name another field has: the converted one gets a number", () => {
    const out = convertReadableFieldNames([{ name: "orderId" }, { name: "Order Id" }, { name: "Order  ID" }], "camel");
    expect(out.map((f) => f.name)).toEqual(["orderId", "orderId2", "orderId3"]);
  });

  it("keeps a display name the field already has", () => {
    expect(convertReadableFieldNames([{ name: "First Name", displayName: "Given name" }], "camel")).toEqual([{ name: "firstName", displayName: "Given name" }]);
  });

  it("converts every model of a multi-asset result and leaves the rest of it alone", () => {
    const result = { models: [{ name: "Customer", fields: [{ name: "First Name" }] }], namespace: "Sales" };
    expect(convertReadableFieldNamesIn(result, "kebab")).toEqual({
      models: [{ name: "Customer", fields: [{ name: "first-name", displayName: "First Name" }] }],
      namespace: "Sales",
    });
  });
});
