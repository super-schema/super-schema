import { describe, it, expect } from "vitest";
import { configPath, isConfigPath, parseConfigFile, serializeConfigFile } from "@/lib/gitops/config-files";
import { isSourcePath, readSourceFiles } from "@/lib/gitops/source-files";

const connections = {
  connections: { "kafka-prod": { method: "kafka", config: { brokers: ["b1:9092"], nested: { a: 1 } }, credentialRef: "kafka-prod" } },
};
const TENANT_CONNECTIONS = "schemas/acme/.config/connections.yaml";
const text = (kind: string, body: object) => serializeConfigFile({ kind, body } as never);
const fails = (path: string, content: string, message: string) =>
  expect(() => parseConfigFile("schemas", path, content)).toThrow(message);

describe("config files", () => {
  it("round-trips connections", () => {
    const out = serializeConfigFile({ kind: "Connections", body: connections });
    const lines = out.trimEnd().split("\n");
    expect(lines[0]).toBe("apiVersion: superschema.io/v1");
    expect(lines.at(-1)).toBe("kind: Connections");
    const file = parseConfigFile("schemas", TENANT_CONNECTIONS, out);
    expect(file).toEqual({ kind: "Connections", owner: { tenant: "acme" }, path: TENANT_CONNECTIONS, body: connections });
  });

  it("accepts a connection without credentialRef and a webhook without secretRef", () => {
    const bare = { connections: { bare: { method: "kafka", config: {} } } };
    expect(parseConfigFile("schemas", TENANT_CONNECTIONS, serializeConfigFile({ kind: "Connections", body: bare })).body).toEqual(bare);
    const hooks = { webhooks: { plain: { url: "https://example.test/h", events: [], active: true } } };
    const path = "schemas/acme/.config/webhooks.yaml";
    expect(parseConfigFile("schemas", path, serializeConfigFile({ kind: "Webhooks", body: hooks })).body).toEqual(hooks);
  });
  it("rejects a webhook or product repository URL that carries credentials", () => {
    const hooks = { webhooks: { leaky: { url: "https://user:pass@example.test/h", events: [], active: true } } };
    fails("schemas/acme/.config/webhooks.yaml", text("Webhooks", hooks), "URL must not contain credentials");
    const product = { stages: [], targets: [], repository: { url: "https://token@github.com/o/r", installationId: "1", branch: "main", basePath: "x" } };
    fails("schemas/acme/payments/cards/.config/workflow.yaml", text("ProductWorkflow", product), "URL must not contain credentials");
  });

  it("builds and recognises config paths", () => {
    expect(configPath("schemas", { tenant: "acme" }, "Connections")).toBe(TENANT_CONNECTIONS);
    expect(configPath("", { tenant: "acme", domain: "payments", product: "cards" }, "ProductWorkflow")).toBe("acme/payments/cards/.config/workflow.yaml");
    expect(isConfigPath("schemas", TENANT_CONNECTIONS)).toBe(true);
    expect(isConfigPath("schemas", "schemas/acme/payments/.config/x.yaml")).toBe(true);
    expect(isConfigPath("schemas", "schemas/acme/.config/x.json")).toBe(false);
    expect(isConfigPath("schemas", "schemas/acme/payments/cards/orders/.config/x.yaml")).toBe(false);
    expect(isSourcePath("schemas", TENANT_CONNECTIONS)).toBe(true);
  });

  it("rejects a kind not allowed at its level", () => {
    fails("schemas/acme/payments/cards/.config/connections.yaml", text("Connections", connections), "connections.yaml is not allowed at product level");
  });
  it("rejects a domain .config file", () => {
    fails("schemas/acme/payments/.config/workflow.yaml", "apiVersion: superschema.io/v1\nkind: ProductWorkflow\n", "Domains have no .config files");
  });
  it("rejects an unknown file", () => {
    fails("schemas/acme/.config/conections.yaml", "", "Unknown configuration file conections.yaml");
  });
  it("rejects a kind that does not match the file name", () => {
    fails(TENANT_CONNECTIONS, "apiVersion: superschema.io/v1\nkind: Webhooks\nwebhooks: {}\n", "File connections.yaml must have kind Connections");
  });
  it.each(["password", "token", "secret", "privateKey", "clientSecret", "apiKey", "APIKEY"])("rejects secret value key %s", (key) => {
    const body = { connections: { "kafka-prod": { method: "kafka", config: { [key]: "x" }, credentialRef: "k" } } };
    fails(TENANT_CONNECTIONS, text("Connections", body), `Config files must not contain secret values (connections.kafka-prod.config.${key}); use credentialRef`);
  });
  it("finds secrets at any depth but allows refs", () => {
    const body = { connections: { c: { method: "kafka", config: { a: { b: [{ token: "x" }] } }, credentialRef: "c" } } };
    fails(TENANT_CONNECTIONS, text("Connections", body), "connections.c.config.a.b.0.token");
    expect(() => parseConfigFile("schemas", TENANT_CONNECTIONS, text("Connections", connections))).not.toThrow();
  });
  it.each(["private_key", "api_key", "api-key", "client_secret", "Pass Phrase", "credentials", "passphrase"])("rejects separator variant %s", (key) => {
    const body = { connections: { c: { method: "kafka", config: { [key]: "x" }, credentialRef: "c" } } };
    fails(TENANT_CONNECTIONS, text("Connections", body), `connections.c.config.${key})`);
  });
  it("rejects a secret-named key holding an array or object of strings", () => {
    const arr = { connections: { c: { method: "kafka", config: { tokens: ["abc"] }, credentialRef: "c" } } };
    fails(TENANT_CONNECTIONS, text("Connections", arr), "connections.c.config.tokens)");
    const obj = { connections: { c: { method: "kafka", config: { secrets: { a: { b: "x" } } }, credentialRef: "c" } } };
    fails(TENANT_CONNECTIONS, text("Connections", obj), "connections.c.config.secrets)");
  });
  it("rejects a PEM private key under a neutral key, without echoing it", () => {
    const body = { connections: { c: { method: "kafka", config: { cert: "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----" }, credentialRef: "c" } } };
    fails(TENANT_CONNECTIONS, text("Connections", body), "connections.c.config.cert)");
    expect(() => parseConfigFile("schemas", TENANT_CONNECTIONS, text("Connections", body))).not.toThrow(/abc/);
    const ssh = { connections: { c: { method: "kafka", config: { k: "-----BEGIN OPENSSH PRIVATE KEY-----" }, credentialRef: "c" } } };
    fails(TENANT_CONNECTIONS, text("Connections", ssh), "connections.c.config.k)");
  });
  it("allows boolean, number and null flags under secret-named keys", () => {
    const body = { connections: { c: { method: "kafka", config: { "x-secret": true, tokenTtl: 30, token_cache: null }, credentialRef: "c" } } };
    expect(() => parseConfigFile("schemas", TENANT_CONNECTIONS, text("Connections", body))).not.toThrow();
  });
  it("accepts user-chosen entry names that look like secret keys, and still rejects PEM under governance", () => {
    const colors = { displayColor: "#111", bgColor: "#eee", textColor: "#000" };
    const gov = { classifications: { SECRET: { ...colors, classNumber: 1 } } };
    expect(() => parseConfigFile("schemas", "schemas/acme/.config/governance.yaml", text("Governance", gov))).not.toThrow();
    const dict = { entries: { accessToken: { type: "string", description: "a token field", classification: "SECRET" } } };
    expect(() => parseConfigFile("schemas", "schemas/acme/.config/dictionary.yaml", text("Dictionary", dict))).not.toThrow();
    const pem = { tiers: { GOLD: { ...colors, description: "-----BEGIN RSA PRIVATE KEY-----\nabc" } } };
    fails("schemas/acme/.config/governance.yaml", text("Governance", pem), "tiers.GOLD.description)");
  });
  it("checks secret key names in free-form workflow, webhook and environment JSON", () => {
    const wf = { workflows: { w: { connection: "c", environment: "e", targets: [], settings: { api_key: "x" } } } };
    fails("schemas/acme/.config/workflows.yaml", text("Workflows", wf), "workflows.w.settings.api_key)");
    fails("schemas/acme/.config/workflows.yaml", text("Workflows", { workflows: {}, gitDefaults: { token: "x" } }), "gitDefaults.token)");
    fails("schemas/acme/.config/environments.yaml", text("Environments", { environments: [{ name: "dev", details: { password: "x" } }] }), "environments.0.details.password)");
  });
  it("does not echo source text of a YAML syntax error", () => {
    let message = "";
    try { parseConfigFile("schemas", TENANT_CONNECTIONS, "apiVersion: superschema.io/v1\nkind: Connections\npassword: hunter2: x\n"); } catch (e) { message = (e as Error).message; }
    expect(message).toMatch(/Invalid YAML at line 3, column \d+/);
    expect(message).not.toContain("hunter2");
  });
  it("rejects unknown top-level keys", () => {
    fails(TENANT_CONNECTIONS, "apiVersion: superschema.io/v1\nkind: Connections\nconnections: {}\nextra: 1\n", "extra");
  });

  it("reads config files through readSourceFiles and reports bad ones", () => {
    const good = { path: TENANT_CONNECTIONS, content: serializeConfigFile({ kind: "Connections", body: connections }) };
    const bad = { path: "schemas/acme/.config/nope.yaml", content: "" };
    const { configs, errors } = readSourceFiles("schemas", [good, bad]);
    expect(configs.map((c) => c.kind)).toEqual(["Connections"]);
    expect(errors).toEqual([{ path: bad.path, message: "Unknown configuration file nope.yaml" }]);
  });
});
