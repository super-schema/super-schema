import { describe, expect, it } from "vitest";

import { displayNameFor, formatFieldName } from "@/lib/field-name-style";

describe("formatFieldName", () => {
  it.each([
    ["camel", "Payment Status Code", "paymentStatusCode"],
    ["pascal", "Payment Status Code", "PaymentStatusCode"],
    ["snake", "Payment Status Code", "payment_status_code"],
    ["kebab", "Payment Status Code", "payment-status-code"],
    ["keep", "  Payment Status Code ", "Payment Status Code"],
  ] as const)("%s: %s -> %s", (style, input, expected) => {
    expect(formatFieldName(input, style)).toBe(expected);
  });

  it("splits camelCase, acronyms and punctuation into words", () => {
    expect(formatFieldName("orderId", "snake")).toBe("order_id");
    expect(formatFieldName("XMLHttpRequest", "kebab")).toBe("xml-http-request");
    expect(formatFieldName("Order-ID (primary)", "camel")).toBe("orderIdPrimary");
    expect(formatFieldName("Café Größe", "snake")).toBe("cafe_gro_e");
  });

  it("keeps a name that is already camelCase", () => {
    expect(formatFieldName("orderID", "camel")).toBe("orderID");
  });

  it("gives an empty name when nothing is left", () => {
    expect(formatFieldName("—", "camel")).toBe("");
    expect(formatFieldName("—", "keep")).toBe("—");
  });
});

describe("displayNameFor", () => {
  it("keeps the readable name only when it differs from the field name", () => {
    expect(displayNameFor(" Payment  Status Code ", "paymentStatusCode")).toBe("Payment Status Code");
    expect(displayNameFor("email", "email")).toBeUndefined();
  });
});
