import { describe, it, expect } from "vitest";
import { artifactTargetFiles } from "@/lib/repository-layout";

describe("artifactTargetFiles", () => {
  it("delivers an event's YAML as generated/asyncapi/<slug>.event.yaml and drops the JSON copy", () => {
    expect(artifactTargetFiles("order-placed", "asyncapi", [{ path: "order-placed.asyncapi.json", content: "{}" }, { path: "order-placed.asyncapi.yaml", content: "asyncapi: 3.0.0\n" }], "e"))
      .toEqual([{ path: "generated/asyncapi/order-placed.event.yaml", content: "asyncapi: 3.0.0\n" }]);
  });
  it("renames an entity's self-contained payload and bundles JSON Schema", () => {
    expect(artifactTargetFiles("account", "avro", [{ path: "Account.avsc", content: "{}", entityId: "a" }, { path: "Address.avsc", content: "{}", entityId: "b" }], "a"))
      .toEqual([{ path: "account.schema.avsc", content: "{}" }]);
    const json = artifactTargetFiles("account", "json-schema", [{ path: "Account.json", content: '{"$id":"Account.json","properties":{"h":{"$ref":"Address.json"}}}', entityId: "a" }, { path: "Address.json", content: '{"$id":"Address.json"}', entityId: "b" }], "a");
    expect(json.map((f) => f.path)).toEqual(["account.schema.json"]);
    expect(JSON.parse(json[0].content).$defs.Address.$id).toBe("Address.json");
    expect(artifactTargetFiles("account", "bigquery", [{ path: "account.bigquery", content: "CREATE" }], "a")).toEqual([{ path: "account.bigquery.sql", content: "CREATE" }]);
  });
  it("keeps Protobuf closure files as emitted and puts Java under generated/java", () => {
    const proto = [{ path: "A.proto", content: "a", entityId: "a" }, { path: "B.proto", content: "b", entityId: "b" }];
    expect(artifactTargetFiles("account", "protobuf", proto, "a")).toEqual([{ path: "A.proto", content: "a" }, { path: "B.proto", content: "b" }]);
    expect(artifactTargetFiles("account", "java-pojo", [{ path: "com/a/A.java", content: "x", entityId: "a" }], "a")).toEqual([{ path: "generated/java/com/a/A.java", content: "x" }]);
  });
});
