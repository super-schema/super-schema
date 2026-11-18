import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseAsyncApiSource } from "@/lib/events/import/source";
it.each(["account-changed", "order-placed"])("%s sample contract parses as an importable AsyncAPI 3 source", (name) => {
  const r = parseAsyncApiSource(readFileSync(path.join(__dirname, `../../../../samples/codegen/${name}.asyncapi.yaml`), "utf8"));
  if (!r.success) console.log(r.error);
  expect(r.success).toBe(true);
});
