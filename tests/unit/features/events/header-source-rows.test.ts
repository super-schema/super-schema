import { describe, expect, it } from "vitest";
import { headerRows, payloadPointers } from "@/features/events/builder/header-source-rows";

describe("payloadPointers", () => {
  it("lists top-level and nested object fields, escaping tokens, and does not enter arrays", () => {
    const schema = {
      type: "object",
      properties: {
        orderId: { type: "string" },
        "a/b": { type: "string" },
        "x~y": { type: "string" },
        customer: { type: "object", properties: { id: { type: "string" } } },
        lines: { type: "array", items: { type: "object", properties: { sku: { type: "string" } } } },
        address: { $ref: "#/$defs/Address" },
      },
      $defs: { Address: { type: "object", properties: { zip: { type: "string" } } } },
    };
    expect(payloadPointers(schema)).toEqual([
      "/orderId", "/a~1b", "/x~0y", "/customer", "/customer/id", "/lines", "/address", "/address/zip",
    ]);
  });
  it("is empty without a schema", () => {
    expect(payloadPointers(null)).toEqual([]);
  });
});

describe("headerRows", () => {
  const ce = { name: "CloudEvents", schema: { properties: { id: { type: "string" }, type: { type: "string" } }, required: ["id"] }, sources: { id: { kind: "cloudevents", attribute: "id" } as const } };
  const own = { name: "Tenant", schema: { properties: { tenant: { type: "string" } }, required: ["tenant"] }, sources: { tenant: { kind: "supplier", name: "tenantSupplier" } as const } };

  it("merges traits, unions required and prefixes CloudEvents names by protocol", () => {
    const rows = headerRows({ contributors: [ce, own], protocol: "kafka" });
    expect(rows.map((r) => [r.header, r.emitted, r.required, r.definedBy, r.sourceFrom])).toEqual([
      ["id", "ce_id", true, "CloudEvents", "CloudEvents"],
      ["type", "type", false, "CloudEvents", undefined],
      ["tenant", "tenant", true, "Tenant", "Tenant"],
    ]);
    expect(headerRows({ contributors: [ce], protocol: "http" })[0].emitted).toBe("ce-id");
  });

  it("lets the last trait and then the message override the source", () => {
    const later = { name: "Later", schema: { properties: {} }, sources: { tenant: { kind: "constant", value: "x" } as const } };
    expect(headerRows({ contributors: [own, later], protocol: "kafka" })[0].sourceFrom).toBe("Later");
    const rows = headerRows({ contributors: [own, later], overrides: { tenant: { kind: "payload", pointer: "/t" } }, protocol: "kafka" });
    expect(rows[0].source).toEqual({ kind: "payload", pointer: "/t" });
    expect(rows[0].sourceFrom).toBe("message");
  });
});
