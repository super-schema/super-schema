// @vitest-environment node
// The specification versions in spec-versions.ts are what every surface shows (Schemas tab, deployment, event builder, Git manifest) and
// what the AsyncAPI `schemaFormat` strings say. These checks tie each one to the generator or parser that makes it true, so a bump in one
// place that the generator does not follow fails here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { requireTargetSpec, targetSpec } from "@/lib/schema-targets/spec-versions";
import { SCHEMA_FORMATS } from "@/lib/event-specs/schema-format";
import { ENTITY_JSON_SCHEMA_DIALECT } from "@/lib/events/document/representation";
import { ASYNCAPI_VERSION } from "@/lib/event-specs/assemble";
import { buildEmitterOptions } from "@/lib/typespec-official/emitter.service";
import { getSchemaTargetCatalog } from "@/lib/schema-targets/catalog";
import { payloadFormatLabel } from "@/services/events/event-deployment-artifact";

const packageFiles = (pkg: string): string => {
  // node_modules path, not require.resolve: some packages do not export their package.json.
  const dir = path.join(process.cwd(), "node_modules", pkg);
  return [path.join(dir, "cjs"), path.join(dir, "dist")].map((d) => { try { return readDirText(d); } catch { return ""; } }).join("\n");
};
function readDirText(dir: string): string {
  return readdirSync(dir).map((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return readDirText(full);
    return /\.(c?js|mjs)$/.test(name) ? readFileSync(full, "utf8") : "";
  }).join("\n");
}

const require = createRequire(import.meta.url);

describe("target specification versions", () => {
  it("the entity JSON Schema dialect (payloads, the renderer) is the registry's JSON Schema version", () => {
    expect(ENTITY_JSON_SCHEMA_DIALECT).toBe(requireTargetSpec("json-schema").version);
  });

  it("every target the Schemas tab generates names its specification version", () => {
    for (const t of getSchemaTargetCatalog().filter((t) => t.enabledInSchemaTab)) {
      expect(targetSpec(t.key), t.key).toMatchObject({ name: expect.any(String), version: expect.any(String), label: expect.any(String), docsUrl: expect.stringMatching(/^https:\/\//), basis: expect.any(String) });
    }
  });

  it("AsyncAPI schemaFormat strings carry the same versions", () => {
    // Avro and Protobuf: AsyncAPI's own media type identifiers for the generated version
    expect(SCHEMA_FORMATS.avro).toBe(`application/vnd.apache.avro+json;version=${requireTargetSpec("avro").asyncapiVersion}`);
    expect(SCHEMA_FORMATS.protobuf).toBe(`application/vnd.google.protobuf;version=${requireTargetSpec("protobuf").asyncapiVersion}`);
    expect(requireTargetSpec("protobuf")).toMatchObject({ version: "proto3", asyncapiVersion: "3" });
    expect(SCHEMA_FORMATS.jsonSchema202012).toBe(`application/schema+json;version=${requireTargetSpec("json-schema").version}`);
    expect(ASYNCAPI_VERSION).toBe(requireTargetSpec("asyncapi").version);
  });

  it("Avro is the latest release, tagged in AsyncAPI with a media type AsyncAPI's Avro schema parser reads as Avro", () => {
    expect(requireTargetSpec("avro").version).toBe("1.12.2");
    const supported = [...new Set(packageFiles("@asyncapi/avro-schema-parser").match(/version=1\.\d+\.\d+/g) ?? [])].map((v) => v.slice("version=".length));
    expect(supported).toContain(requireTargetSpec("avro").asyncapiVersion);
  });

  it("AsyncAPI is a version @asyncapi/parser knows", () => {
    expect(Object.keys((require("@asyncapi/specs") as { schemas: Record<string, unknown> }).schemas)).toContain(requireTargetSpec("asyncapi").version);
  });

  it("the JSON Schema version is the dialect the JSON Schema emitter writes", () => {
    expect(packageFiles("@typespec/json-schema")).toContain(`https://json-schema.org/draft/${requireTargetSpec("json-schema").version}/schema`);
  });

  it("the OpenAPI version is the one the emitter is configured with", () => {
    expect(buildEmitterOptions("openapi3", "entity")["openapi-versions"]).toEqual([requireTargetSpec("openapi3").version]);
  });

  it("deployment labels a published payload with the version its own schemaFormat names", () => {
    expect(payloadFormatLabel(SCHEMA_FORMATS.avro)).toBe(requireTargetSpec("avro").label);
    expect(payloadFormatLabel(SCHEMA_FORMATS.protobuf)).toBe(requireTargetSpec("protobuf").label);
    expect(payloadFormatLabel(SCHEMA_FORMATS.jsonSchema202012)).toBe(requireTargetSpec("json-schema").label);
    expect(payloadFormatLabel(SCHEMA_FORMATS.jsonSchemaDraft07)).toBe("JSON Schema draft-07");
  });
});
