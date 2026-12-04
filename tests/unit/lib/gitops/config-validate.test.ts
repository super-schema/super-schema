import { describe, it, expect } from "vitest";
import { configPath, serializeConfigFile, type ConfigFile, type ConfigKind, type ConfigOwner } from "@/lib/gitops/config-files";
import { DEFAULT_ENVIRONMENTS, validateConfiguration } from "@/lib/gitops/config-validate";
import { readSourceFiles } from "@/lib/gitops/source-files";
import type { CanonicalDocument } from "@/lib/gitops/contracts";

const cfg = (kind: ConfigKind, body: object, owner: ConfigOwner = { tenant: "acme" }): ConfigFile =>
  ({ kind, owner, path: configPath("", owner, kind), body }) as ConfigFile;
const product = (tierName?: string): CanonicalDocument =>
  ({
    apiVersion: "superschema.io/v1",
    kind: "Product",
    id: "p1",
    scope: { tenantId: "t1", tenantSlug: "acme", domainId: "d1", domainSlug: "payments", productId: "p1", productSlug: "cards" },
    owners: [],
    spec: { record: { id: "p1", name: "Cards", slug: "cards", ...(tierName ? { tierName } : {}) }, children: {} },
    references: [],
  }) as CanonicalDocument;

const PRODUCT_OWNER = { tenant: "acme", domain: "payments", product: "cards" };
const wf = { connection: "kafka-prod", environment: "production", targets: [], settings: {} };
const connections = cfg("Connections", { connections: { "kafka-prod": { method: "kafka", config: {}, credentialRef: "k" } } });
const workflows = cfg("Workflows", { workflows: { main: wf }, default: "main" });
const attrs = (attributes: Record<string, number | undefined>, reserved: number[] = []) =>
  cfg("Attributes", {
    attributes: Object.fromEntries(Object.entries(attributes).map(([k, n]) => [k, { label: k, valueSchema: {}, targets: [], protobufOptionNumber: n }])),
    reserved,
  });
const check = (...args: Parameters<typeof validateConfiguration>) => validateConfiguration(...args).map((e) => e.message);

describe("validateConfiguration", () => {
  it("passes a consistent tenant", () => {
    const files = [
      cfg("Environments", { environments: [{ name: "production" }, { name: "staging" }] }),
      connections,
      workflows,
      cfg("Governance", {
        tiers: { gold: { displayColor: "a", bgColor: "b", textColor: "c" } },
        classifications: { pii: { displayColor: "a", bgColor: "b", textColor: "c", classNumber: 3 } },
      }),
      attrs({ "x-a": 50000 }, [50001]),
      cfg("Dictionary", { entries: { email: { type: "string", classification: "pii" } } }),
      cfg("Webhooks", { webhooks: {} }),
      cfg("ProductWorkflow", { stages: [{ name: "production", branch: "main" }], targets: [], workflow: "main" }, PRODUCT_OWNER),
    ];
    expect(validateConfiguration(files, [product("gold")], files)).toEqual([]);
  });

  it("reports an unknown workflow connection", () => {
    const r = validateConfiguration([cfg("Workflows", { workflows: { main: wf } })], []);
    expect(r).toEqual([{ path: configPath("", { tenant: "acme" }, "Workflows"), message: "Workflow main uses unknown connection kafka-prod" }]);
  });

  it("reports an unknown workflow environment, using the default list without environments.yaml", () => {
    expect(DEFAULT_ENVIRONMENTS).toEqual(["development", "staging", "production"]);
    expect(check([connections, cfg("Workflows", { workflows: { main: { ...wf, environment: "qa" } } })], [])).toEqual(["Unknown environment qa"]);
    expect(check([connections, cfg("Workflows", { workflows: { main: wf } })], [])).toEqual([]);
    expect(check([connections, workflows, cfg("Environments", { environments: [{ name: "qa" }] })], [])).toEqual(["Unknown environment production"]);
  });

  it("reports an unknown product stage", () => {
    const file = cfg("ProductWorkflow", { stages: [{ name: "qa", branch: "qa" }], targets: [] }, PRODUCT_OWNER);
    expect(validateConfiguration([file], [])).toEqual([{ path: file.path, message: "Unknown environment qa" }]);
  });

  it("reports an unknown default or product workflow", () => {
    expect(check([connections, cfg("Workflows", { workflows: { main: wf }, default: "other" })], [])).toEqual(["Unknown workflow other"]);
    const pw = cfg("ProductWorkflow", { stages: [], targets: [], workflow: "ghost" }, PRODUCT_OWNER);
    expect(check([connections, workflows, pw], [])).toEqual(["Unknown workflow ghost"]);
  });

  it("reports an unknown dictionary classification (only when the known names are given)", () => {
    const dict = cfg("Dictionary", { entries: { email: { type: "string", classification: "pii" } } });
    const gov = cfg("Governance", { classifications: { secret: { displayColor: "a", bgColor: "b", textColor: "c", classNumber: 4 } } });
    // Offline there is no list of built-ins, so a governance.yaml that defines others must not reject them.
    expect(check([dict, gov], [])).toEqual([]);
    expect(check([dict], [])).toEqual([]);
    expect(check([dict], [], [], { tiers: [], classifications: ["pii"] })).toEqual([]);
    expect(check([dict], [], [], { tiers: [], classifications: ["other"] })).toEqual(["Unknown classification pii"]);
    expect(check([dict, gov], [], [], { tiers: [], classifications: ["pii"] })).toEqual([]);
  });

  it("reports an unknown product tier on the level file path", () => {
    const gov = cfg("Governance", { tiers: { gold: { displayColor: "a", bgColor: "b", textColor: "c" } } });
    expect(validateConfiguration([gov], [product("bronze")])).toEqual([]);
    expect(validateConfiguration([gov], [product("bronze")], [], { tiers: [], classifications: [] })).toEqual([{ path: "acme/payments/cards/cards.product.yaml", message: "Unknown tier bronze" }]);
    expect(check([], [product("bronze")])).toEqual([]);
    expect(check([], [product("bronze")], [], { tiers: ["gold"], classifications: [] })).toEqual(["Unknown tier bronze"]);
    expect(check([gov], [product("gold")], [], { tiers: [], classifications: [] })).toEqual([]);
    expect(validateConfiguration([], [product("bronze")], [], { tiers: [], classifications: [] }, "schemas")[0].path).toBe("schemas/acme/payments/cards/cards.product.yaml");
  });

  it("validates protobuf option numbers", () => {
    expect(check([attrs({ "x-a": 49999 })], [])).toEqual(["Protobuf option number 49999 must be within 50000-99999"]);
    expect(check([attrs({ "x-a": 100000 })], [])).toEqual(["Protobuf option number 100000 must be within 50000-99999"]);
    expect(check([attrs({ "x-a": 50000, "x-b": 50000 })], [])).toEqual(["Protobuf option number 50000 is used twice"]);
    expect(check([attrs({ "x-a": 50000 }, [50000])], [])).toEqual(["Protobuf option number 50000 is used twice"]);
    expect(check([attrs({ "x-a": undefined })], [])).toEqual([]);
  });

  it("requires numbers from the base branch to stay assigned or reserved", () => {
    const base = [attrs({ "x-a": 50000 }, [50001])];
    expect(check([attrs({ "x-a": 50000 }, [50001])], [], base)).toEqual([]);
    expect(check([attrs({}, [50001, 50000])], [], base)).toEqual([]);
    expect(check([attrs({ "x-a": 50000 })], [], base)).toEqual(["Protobuf option number 50001 was released; move it to reserved"]);
    expect(check([], [], base).sort()).toEqual([
      "Protobuf option number 50000 was released; move it to reserved",
      "Protobuf option number 50001 was released; move it to reserved",
    ]);
  });

  it("validates tenants independently", () => {
    const other = { tenant: "globex" };
    const base = [attrs({ "x-a": 50000 }), cfg("Attributes", { attributes: {}, reserved: [] }, other)];
    expect(check([cfg("Attributes", { attributes: {}, reserved: [] }, other), attrs({ "x-a": 50000 })], [], base)).toEqual([]);
    const bad = cfg("Workflows", { workflows: { main: wf } }, other);
    expect(check([attrs({ "x-a": 50000 }), bad], [])).toEqual(["Workflow main uses unknown connection kafka-prod"]);
  });
});

describe("readSourceFiles runs configuration validation", () => {
  const file = (kind: ConfigKind, body: object) => ({ path: configPath("schemas", { tenant: "acme" }, kind), content: serializeConfigFile({ kind, body } as never) });
  it("reports cross-file errors and uses previous as base", () => {
    const wfFile = file("Workflows", { workflows: { main: wf } });
    expect(readSourceFiles("schemas", [wfFile]).errors).toEqual([{ path: wfFile.path, message: "Workflow main uses unknown connection kafka-prod" }]);
    const before = file("Attributes", { attributes: {}, reserved: [50000] });
    const after = file("Attributes", { attributes: {}, reserved: [] });
    expect(readSourceFiles("schemas", [after], [before]).errors).toEqual([{ path: after.path, message: "Protobuf option number 50000 was released; move it to reserved" }]);
    expect(readSourceFiles("schemas", [after]).errors).toEqual([]);
  });
});
