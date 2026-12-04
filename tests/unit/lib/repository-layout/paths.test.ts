import { describe, it, expect } from "vitest";
import {
  layoutName, levelFilePath, schemaDir, schemaConfigPath, versionDir, payloadFileName, eventFileName, exampleFileName,
  logicalSourceName, generatedLanguageDir, sharedTypePath, environmentManifestPath, LOGICAL_DIR,
} from "@/lib/repository-layout";

const id = { tenant: "acme", domain: "compliance", product: "onescm", schema: "scm-case-created" };

describe("repository layout paths", () => {
  it("builds the positional version directory with and without a root", () => {
    expect(versionDir("schemas", id, "1.0.0")).toBe("schemas/acme/compliance/onescm/scm-case-created/1.0.0");
    expect(versionDir(undefined, id, "1.0.0_snapshot")).toBe("acme/compliance/onescm/scm-case-created/1.0.0_snapshot");
    expect(versionDir("", id, "1.0.0")).toBe("acme/compliance/onescm/scm-case-created/1.0.0");
  });
  it("names level and schema configuration files after their owner", () => {
    expect(levelFilePath("schemas", "tenant", id)).toBe("schemas/acme/acme.tenant.yaml");
    expect(levelFilePath("schemas", "domain", id)).toBe("schemas/acme/compliance/compliance.domain.yaml");
    expect(levelFilePath("schemas", "product", id)).toBe("schemas/acme/compliance/onescm/onescm.product.yaml");
    expect(schemaDir("schemas", id)).toBe("schemas/acme/compliance/onescm/scm-case-created");
    expect(schemaConfigPath("schemas", id)).toBe("schemas/acme/compliance/onescm/scm-case-created/scm-case-created.yaml");
  });
  it("names payloads by format", () => {
    expect(payloadFileName("account", "avro")).toBe("account.schema.avsc");
    expect(payloadFileName("account", "json-schema")).toBe("account.schema.json");
    expect(payloadFileName("account", "protobuf")).toBe("account.proto");
    expect(payloadFileName("account", "bigquery")).toBe("account.bigquery.sql");
    expect(payloadFileName("account", "postgresql")).toBe("account.postgresql.sql");
    expect(payloadFileName("account", "spanner")).toBe("account.spanner.sql");
    expect(payloadFileName("account", "openapi3")).toBe("account.openapi.yaml");
    expect(payloadFileName("account", "custom")).toBe("account.custom");
  });
  it("names version-relative files", () => {
    expect(eventFileName("order-placed")).toBe("generated/asyncapi/order-placed.event.yaml");
    expect(exampleFileName("order-placed")).toBe("order-placed.example.yaml");
    expect(logicalSourceName("account", "tsp")).toBe(".superschema/account.tsp");
    expect(logicalSourceName("account", "superschema")).toBe(".superschema/account.superschema.yaml");
    expect(generatedLanguageDir("Java")).toBe("generated/java");
    expect(generatedLanguageDir("java", "Producer")).toBe("generated/java/producer");
    expect(LOGICAL_DIR).toBe(".superschema");
  });
  it("places shared types under the owning level's .superschema directory", () => {
    expect(sharedTypePath("schemas", { tenant: "acme" }, "Enum", "currency", "1.0.0")).toBe("schemas/acme/.superschema/enums/currency/1.0.0/currency.superschema.yaml");
    expect(sharedTypePath("schemas", { tenant: "acme", domain: "payments", product: "money" }, "Trait", "audit", "2.0.0_snapshot"))
      .toBe("schemas/acme/payments/money/.superschema/traits/audit/2.0.0_snapshot/audit.superschema.yaml");
  });
  it("keeps names exactly as written and rejects names that cannot name a file", () => {
    expect(layoutName("ScmCaseCreated")).toBe("ScmCaseCreated");
    expect(layoutName("Order_Placed.v2")).toBe("Order_Placed.v2");
    expect(layoutName("already-kebab")).toBe("already-kebab");
    expect(() => layoutName("  ")).toThrow(/file name/);
    expect(() => layoutName("Order Placed")).toThrow(/file name/);
    expect(() => layoutName(".hidden")).toThrow(/file name/);
    expect(() => layoutName("trailing.")).toThrow(/file name/);
    expect(() => layoutName("CON")).toThrow(/reserved device name/);
    expect(() => layoutName("日本")).toThrow(/file name/);
  });
  it("places an event schema directory under its name as written", () => {
    expect(schemaDir("schemas", { ...id, schema: "AccountActivationDecisionEvent" })).toBe(`${schemaDir("schemas", id).split("/").slice(0, -1).join("/")}/AccountActivationDecisionEvent`);
  });
  it("rejects invalid segments", () => {
    expect(() => versionDir("schemas", { ...id, domain: "Bad Domain" }, "1.0.0")).toThrow();
    expect(() => versionDir("schemas", id, "1.0")).toThrow();
    expect(() => versionDir("schemas", id, "../1.0.0")).toThrow();
  });
  it("puts the deployed-state manifest under the product's .superschema", () => {
    expect(environmentManifestPath("schemas", id, "staging")).toBe("schemas/acme/compliance/onescm/.superschema/environments/staging.json");
    expect(environmentManifestPath(undefined, id, "UAT env/1")).toBe("acme/compliance/onescm/.superschema/environments/UAT-env-1.json");
  });
});
