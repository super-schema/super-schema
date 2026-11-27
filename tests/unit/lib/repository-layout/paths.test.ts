import { describe, it, expect } from "vitest";
import {
  kebabName, levelFilePath, schemaDir, schemaConfigPath, versionDir, payloadFileName, eventFileName, exampleFileName,
  logicalSourceName, generatedLanguageDir, sharedTypePath, LOGICAL_DIR,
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
  it("derives kebab-case names and rejects names that have none", () => {
    expect(kebabName("ScmCaseCreated")).toBe("scm-case-created");
    expect(kebabName("Order Placed (v2)")).toBe("order-placed-v2");
    expect(kebabName("already-kebab")).toBe("already-kebab");
    expect(() => kebabName("  ")).toThrow(/kebab-case/);
    expect(() => kebabName("日本")).toThrow(/kebab-case/);
  });
  it("rejects invalid segments", () => {
    expect(() => versionDir("schemas", { ...id, domain: "Bad Domain" }, "1.0.0")).toThrow();
    expect(() => versionDir("schemas", id, "1.0")).toThrow();
    expect(() => versionDir("schemas", id, "../1.0.0")).toThrow();
  });
});
