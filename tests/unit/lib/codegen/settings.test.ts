import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyDerivedPackages, CodegenSelectionSchema, isCodegenEnabled, optionProvenance, parseCodegenSettings, resolveCodegenSelection } from "@/lib/codegen/settings";
import { codegenEntry } from "@/lib/codegen/catalog";
import { WorkflowSettingsSchema, WorkflowVariablesSchema } from "@/lib/deployments/contracts";

describe("tenant code generator settings", () => {
  beforeEach(() => { vi.stubEnv("CODEGEN_ALLOW_UNVERIFIED", "true"); });
  afterEach(() => { vi.unstubAllEnvs(); });
  it("drops unknown ids and treats absent ids as disabled", () => {
    const settings = parseCodegenSettings({ enabled: { "asyncapi-nodejs": true, gone: true } });
    expect(settings.enabled).toEqual({ "asyncapi-nodejs": true });
    expect(isCodegenEnabled(settings, "asyncapi-nodejs")).toBe(true);
    expect(isCodegenEnabled(settings, "asyncapi-html")).toBe(false);
    expect(parseCodegenSettings(null)).toEqual({ enabled: {}, defaults: {}, locked: {}, });
  });

  it("resolves enabled selections with defaults applied", () => {
    const settings = parseCodegenSettings({ enabled: { "code": true } });
    const [resolved] = resolveCodegenSelection([{ generatorId: "code", options: { role: "client" } }], settings);
    expect(resolved.entry.id).toBe("code");
    expect(resolved.options.role).toBe("client");
    expect(typeof resolved.options.apiPackage).toBe("string");
  });

  it("refuses disabled, unknown and invalid selections", () => {
    const settings = parseCodegenSettings({ enabled: { "code": true } });
    expect(() => resolveCodegenSelection([{ generatorId: "asyncapi-nodejs", options: {} }], settings)).toThrow(/not enabled in code generation settings/);
    expect(() => resolveCodegenSelection([{ generatorId: "gone", options: {} }], settings)).toThrow(/Unknown code generator gone/);
    expect(() => resolveCodegenSelection([{ generatorId: "code", options: { apiPackage: "-x" } }], settings)).toThrow(/Code generator/);
  });

  it("refuses duplicate generator ids", () => {
    expect(CodegenSelectionSchema.safeParse([{ generatorId: "a", options: {} }, { generatorId: "a", options: {} }]).success).toBe(false);
  });

  it("workflow settings default to no generators and variables accept codegen", () => {
    expect(WorkflowSettingsSchema.parse({}).codegen).toEqual([]);
    expect(WorkflowVariablesSchema.parse({ codegen: [{ generatorId: "asyncapi-nodejs", options: {} }] }).codegen).toHaveLength(1);
  });
});

describe("unverified generators", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("count as disabled and are refused in a preview unless the operator opts in", () => {
    const settings = parseCodegenSettings({ enabled: { "asyncapi-nodejs": true } });
    expect(isCodegenEnabled(settings, "asyncapi-nodejs")).toBe(false);
    expect(() => resolveCodegenSelection([{ generatorId: "asyncapi-nodejs", options: {} }], settings)).toThrow("Node.js is not available: it has not passed the AsyncAPI 3 smoke test on this server");
  });
});

describe("merged code generator", () => {
  it("reads settings stored under the two former ZenWave ids as the one code generator", () => {
    const tenant = parseCodegenSettings({
      enabled: { "zenwave-spring-cloud-streams": false, "zenwave-jsonschema-pojo": true },
      defaults: { "zenwave-spring-cloud-streams": { role: "client" }, "zenwave-jsonschema-pojo": { "jsonschema2pojo.includeToString": false } },
      locked: { "zenwave-spring-cloud-streams": ["role"], "zenwave-jsonschema-pojo": ["jsonschema2pojo.includeToString"] },
    });
    expect(tenant.enabled).toEqual({ code: true });
    expect(tenant.defaults).toEqual({ code: { role: "client", "jsonschema2pojo.includeToString": false } });
    expect(tenant.locked).toEqual({ code: ["role", "jsonschema2pojo.includeToString"] });
  });

  it("merges a saved selection of both former ids into one code generator selection", () => {
    expect(CodegenSelectionSchema.parse([
      { generatorId: "zenwave-spring-cloud-streams", options: { role: "client" } },
      { generatorId: "modelina-typescript", options: {} },
      { generatorId: "zenwave-jsonschema-pojo", options: { "jsonschema2pojo.useLongIntegers": true } },
    ])).toEqual([{ generatorId: "code", options: { role: "client", "jsonschema2pojo.useLongIntegers": true } }, { generatorId: "modelina-typescript", options: {} }]);
    expect(() => CodegenSelectionSchema.parse([{ generatorId: "code", options: {} }, { generatorId: "code", options: {} }])).toThrow(/selected once/);
  });
});

describe("layered generator options", () => {
  const pojo = "code";
  const tenant = parseCodegenSettings({
    enabled: { [pojo]: true },
    defaults: { [pojo]: { "jsonschema2pojo.useLongIntegers": true, "jsonschema2pojo.includeToString": false }, gone: { a: 1 } },
    locked: { [pojo]: ["jsonschema2pojo.includeToString"], gone: ["a"] },
    packagePattern: "org.{product}.{schema}",
  });

  it("keeps known generators' defaults and locks, and a valid package pattern", () => {
    expect(tenant.defaults).toEqual({ [pojo]: { "jsonschema2pojo.useLongIntegers": true, "jsonschema2pojo.includeToString": false } });
    expect(tenant.locked).toEqual({ [pojo]: ["jsonschema2pojo.includeToString"] });
    expect(tenant.packagePattern).toBe("org.{product}.{schema}");
    expect(parseCodegenSettings({ packagePattern: "org.{team}" }).packagePattern).toBeUndefined();
    expect(parseCodegenSettings({ packagePatterns: { go: "{schema}", java: "org.legacy.{schema}" } }).packagePattern).toBe("org.legacy.{schema}");
  });

  it("merges catalog defaults, tenant defaults and the selection, with enforced options winning", () => {
    const [resolved] = resolveCodegenSelection([{ generatorId: pojo, options: { "jsonschema2pojo.includeToString": true, "jsonschema2pojo.includeHashcodeAndEquals": false } }], tenant);
    expect(resolved.options).toMatchObject({
      "jsonschema2pojo.includeToString": false, // enforced by the tenant
      "jsonschema2pojo.useLongIntegers": true, // tenant default
      "jsonschema2pojo.includeHashcodeAndEquals": false, // chosen for this workflow/delivery
      "jsonschema2pojo.useJakartaValidation": true, // catalog default
      modelPackage: "", // derived later
    });
  });

  it("explains where each option value comes from", () => {
    expect(optionProvenance(codegenEntry(pojo)!, tenant, { "jsonschema2pojo.includeHashcodeAndEquals": false })).toMatchObject({
      "jsonschema2pojo.includeToString": "enforced",
      "jsonschema2pojo.useLongIntegers": "tenant",
      "jsonschema2pojo.includeHashcodeAndEquals": "custom",
      "jsonschema2pojo.useJakartaValidation": "default",
      modelPackage: "derived",
    });
  });

  it("fills derived package options from the event and payload owner packages", () => {
    const [resolved] = resolveCodegenSelection([{ generatorId: pojo, options: { role: "client" } }], tenant);
    const applied = applyDerivedPackages(resolved, { event: { java: "org.accounts.accountchanged" }, payload: { java: "org.billing.money" } });
    expect(applied.options).toMatchObject({ apiPackage: "org.accounts.accountchanged", modelPackage: "org.billing.money", role: "client" });
    const explicit = applyDerivedPackages({ ...resolved, options: { ...resolved.options, apiPackage: "com.custom" } }, { event: { java: "x" }, payload: { java: "y" } });
    expect(explicit.options.apiPackage).toBe("com.custom");
  });
});
