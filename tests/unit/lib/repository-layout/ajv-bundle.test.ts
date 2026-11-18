import { it, expect } from "vitest";
import { createRequire } from "node:module";
import { bundleJsonSchema } from "@/lib/repository-layout";

// ajv 8 ships with the TypeSpec compiler (the root package is ajv 6, which has no 2020-12 dialect).
const req = createRequire(import.meta.url);
const Ajv2020 = createRequire(req.resolve("@typespec/compiler"))("ajv/dist/2020").default;
const D = "https://json-schema.org/draft/2020-12/schema";

it("a bundled closure validates through the embedded $id resources", () => {
  const out = JSON.parse(bundleJsonSchema([
    { path: "Account.json", content: JSON.stringify({ $schema: D, $id: "Account.json", type: "object", properties: { home: { $ref: "Address.json" } }, required: ["home"] }) },
    { path: "Address.json", content: JSON.stringify({ $schema: D, $id: "Address.json", type: "object", properties: { city: { type: "string" } }, required: ["city"] }) },
  ], "Account.json"));
  const validate = new Ajv2020({ strict: false }).compile(out);
  expect(validate({ home: { city: "x" } })).toBe(true);
  expect(validate({ home: { city: 1 } })).toBe(false);
});
