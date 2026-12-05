/**
 * Unit tests for AI Service — Stories 11.1 and 11.3
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The configuration is stored in the `ai_config` row and read through prisma: no row here, so the environment decides.
const h = vi.hoisted(() => ({ findUnique: vi.fn<(args?: unknown) => Promise<unknown>>(async () => null) }));
vi.mock("@/lib/db", () => ({ prisma: { aiConfig: { findUnique: h.findUnique } } }));

import {
  buildEntityPrompt,
  buildFieldSuggestionsPrompt,
  parseEntitySuggestion,
  parseFieldSuggestions,
  clampConfidence,
  isAiConfigured,
  createAiClient,
  generateEntityFromDescription,
  OllamaClient,
  VllmClient,
} from "@/services/ai.service";
import { SUPPORTED_TYPES, CLASSIFICATION_OPTIONS } from "@/lib/ai/vocabulary";
import { SUPER_SCHEMA_MODELING_CONTEXT } from "@/lib/ai/super-schema-context";

describe("AI Service", () => {
  // ── isAiConfigured ───────────────────────────────────────────────────

  describe("isAiConfigured", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
      for (const key of ["AI_PROVIDER", "AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "OLLAMA_HOST", "OPENAI_BASE_URL"]) delete process.env[key];
      h.findUnique.mockResolvedValue(null);
    });

    afterEach(() => {
      process.env = { ...originalEnv };
    });

    it("resolves to false when nothing is configured", async () => {
      expect(await isAiConfigured()).toBe(false);
    });

    it("resolves to false when only AI_PROVIDER is set", async () => {
      process.env.AI_PROVIDER = "ollama";
      expect(await isAiConfigured()).toBe(false);
    });

    it("resolves to false when only AI_BASE_URL is set", async () => {
      process.env.AI_BASE_URL = "http://localhost:11434";
      expect(await isAiConfigured()).toBe(false);
    });

    it("resolves to true when AI_PROVIDER and AI_BASE_URL are set", async () => {
      process.env.AI_PROVIDER = "ollama";
      process.env.AI_BASE_URL = "http://localhost:11434";
      expect(await isAiConfigured()).toBe(true);
    });

    it("resolves to true when only the stored override (Admin > AI) configures a provider", async () => {
      h.findUnique.mockResolvedValue({ id: "default", provider: "vllm", baseUrl: "http://gpu:8000", model: null, updatedBy: null, updatedAt: new Date() });
      expect(await isAiConfigured()).toBe(true);
    });

    it("resolves to true from the standard OLLAMA_HOST name", async () => {
      process.env.AI_PROVIDER = "ollama";
      process.env.OLLAMA_HOST = "localhost:11434";
      expect(await isAiConfigured()).toBe(true);
    });
  });

  // ── createAiClient ───────────────────────────────────────────────────

  describe("createAiClient", () => {
    const config = (provider: "ollama" | "vllm", apiKey: string | null = null) => ({
      provider,
      baseUrl: provider === "ollama" ? "http://localhost:11434" : "http://localhost:8000",
      model: "llama3",
      apiKey,
      source: "env" as const,
    });

    it("returns null when there is no configuration", () => {
      expect(createAiClient(null)).toBeNull();
    });

    it("returns OllamaClient for provider 'ollama'", () => {
      const client = createAiClient(config("ollama"));
      expect(client).toBeInstanceOf(OllamaClient);
    });

    it("returns VllmClient for provider 'vllm'", () => {
      const client = createAiClient(config("vllm"));
      expect(client).toBeInstanceOf(VllmClient);
    });

    it("returns null for a provider it does not know", () => {
      const unknown = { ...config("ollama"), provider: "unknown-provider" as "ollama" };
      expect(createAiClient(unknown)).toBeNull();
    });

    it("reads nothing from the environment: the same config gives the same client whatever AI_* holds", () => {
      const original = process.env.AI_PROVIDER;
      process.env.AI_PROVIDER = "vllm";
      try {
        expect(createAiClient(config("ollama"))).toBeInstanceOf(OllamaClient);
      } finally {
        if (original === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = original;
      }
    });
  });

  // ── Bearer key on the wire ───────────────────────────────────────────

  describe("the API key (AI_API_KEY) on completion requests", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("sends 'Authorization: Bearer <key>' when a key is configured", async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ response: "ok" }), { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);

      await new OllamaClient("http://localhost:11434", "llama3", "sk-abc").complete("hi");

      const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-abc");
    });

    it("sends no Authorization header when no key is configured", async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ text: "ok" }] }), { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);

      await new VllmClient("http://localhost:8000", "qwen", null).complete("hi");

      const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
      expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    });
  });

  // ── buildEntityPrompt ────────────────────────────────────────────────

  describe("buildEntityPrompt", () => {
    it("includes the user description", () => {
      const prompt = buildEntityPrompt("A customer entity with PII fields", {
        domainName: "fintech",
        existingEntityNames: [],
      });
      expect(prompt).toContain("A customer entity with PII fields");
    });

    it("includes domain context", () => {
      const prompt = buildEntityPrompt("An order entity", {
        domainName: "e-commerce",
        existingEntityNames: ["Product", "Customer"],
      });
      expect(prompt).toContain("e-commerce");
      expect(prompt).toContain("Product");
      expect(prompt).toContain("Customer");
    });

    it("includes the type system reference", () => {
      const prompt = buildEntityPrompt("test", {
        domainName: "test",
        existingEntityNames: [],
      });
      for (const type of SUPPORTED_TYPES) {
        expect(prompt).toContain(type);
      }
    });

    it("includes classification options", () => {
      const prompt = buildEntityPrompt("test", {
        domainName: "test",
        existingEntityNames: [],
      });
      for (const cls of CLASSIFICATION_OPTIONS) {
        expect(prompt).toContain(cls);
      }
    });

    it("includes the shared modeling context and its own operation contract", () => {
      const prompt = buildEntityPrompt("test", {
        domainName: "test",
        existingEntityNames: [],
      });
      expect(prompt).toContain(SUPER_SCHEMA_MODELING_CONTEXT);
      expect(prompt).toContain("Suggest one business entity for human review.");
      expect(prompt).toContain("do not return an AsyncAPI document");
    });

    it("handles empty existing entities", () => {
      const prompt = buildEntityPrompt("test", {
        domainName: "test",
        existingEntityNames: [],
      });
      expect(prompt).toContain("none");
    });
  });

  // ── buildFieldSuggestionsPrompt (Story 11.3) ────────────────────────

  describe("buildFieldSuggestionsPrompt", () => {
    it("includes the shared modeling context and its own operation contract", () => {
      const prompt = buildFieldSuggestionsPrompt("Customer", {
        domainName: "test",
        existingEntityNames: [],
      });
      expect(prompt).toContain(SUPER_SCHEMA_MODELING_CONTEXT);
      expect(prompt).toContain("Suggest business fields for the named entity only.");
    });

    it("includes entity name and domain context", () => {
      const prompt = buildFieldSuggestionsPrompt("Customer", {
        domainName: "fintech",
        existingEntityNames: ["Account"],
      });
      expect(prompt).toContain("Customer");
      expect(prompt).toContain("fintech");
      expect(prompt).toContain("Account");
    });

    it("includes description when provided", () => {
      const prompt = buildFieldSuggestionsPrompt(
        "Customer",
        { domainName: "test", existingEntityNames: [] },
        "A fintech customer"
      );
      expect(prompt).toContain("A fintech customer");
    });

    it("works without description", () => {
      const prompt = buildFieldSuggestionsPrompt("Order", {
        domainName: "test",
        existingEntityNames: [],
      });
      expect(prompt).toContain("Order");
      expect(prompt).not.toContain("described as");
    });
  });

  // ── clampConfidence ──────────────────────────────────────────────────

  describe("clampConfidence", () => {
    it("returns the value if within range", () => {
      expect(clampConfidence(0.5)).toBe(0.5);
      expect(clampConfidence(0.0)).toBe(0.0);
      expect(clampConfidence(1.0)).toBe(1.0);
    });

    it("clamps values above 1.0 to 1.0", () => {
      expect(clampConfidence(1.5)).toBe(1.0);
      expect(clampConfidence(100)).toBe(1.0);
    });

    it("clamps values below 0.0 to 0.0", () => {
      expect(clampConfidence(-0.5)).toBe(0.0);
      expect(clampConfidence(-1)).toBe(0.0);
    });

    it("returns 0.5 for non-numeric values", () => {
      expect(clampConfidence("high")).toBe(0.5);
      expect(clampConfidence(undefined)).toBe(0.5);
      expect(clampConfidence(null)).toBe(0.5);
      expect(clampConfidence(NaN)).toBe(0.5);
    });
  });

  // ── parseEntitySuggestion ────────────────────────────────────────────

  describe("parseEntitySuggestion", () => {
    it("parses well-formed JSON response", () => {
      const json = JSON.stringify({
        entityName: "Customer",
        description: "A customer record",
        fields: [
          {
            name: "email",
            type: "string",
            classification: "PII",
            description: "Email address",
            confidence: 0.9,
          },
          {
            name: "age",
            type: "integer",
            confidence: 0.8,
          },
        ],
      });

      const result = parseEntitySuggestion(json);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.entityName).toBe("Customer");
        expect(result.data.fields).toHaveLength(2);
        expect(result.data.fields[0].name).toBe("email");
        expect(result.data.fields[0].classification).toBe("PII");
      }
    });

    it("handles response wrapped in markdown code blocks", () => {
      const raw = `\`\`\`json
{
  "entityName": "Order",
  "fields": [
    { "name": "amount", "type": "decimal", "confidence": 0.95 }
  ]
}
\`\`\``;

      const result = parseEntitySuggestion(raw);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.entityName).toBe("Order");
      }
    });

    it("normalizes unknown types to string fallback", () => {
      const json = JSON.stringify({
        entityName: "Test",
        fields: [
          { name: "field1", type: "varchar(255)", confidence: 0.8 },
          { name: "field2", type: "bigint", confidence: 0.7 },
        ],
      });

      const result = parseEntitySuggestion(json);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.fields[0].type).toBe("string");
        expect(result.data.fields[1].type).toBe("integer");
      }
    });

    it("clamps confidence scores to 0.0-1.0", () => {
      const json = JSON.stringify({
        entityName: "Test",
        fields: [
          { name: "f1", type: "string", confidence: 1.5 },
          { name: "f2", type: "string", confidence: -0.3 },
          { name: "f3", type: "string", confidence: 0.7 },
        ],
      });

      const result = parseEntitySuggestion(json);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.fields[0].confidence).toBe(1.0);
        expect(result.data.fields[1].confidence).toBe(0.0);
        expect(result.data.fields[2].confidence).toBe(0.7);
      }
    });

    it("returns error for malformed JSON", () => {
      const result = parseEntitySuggestion("this is not json at all");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.code).toBe("PARSE_ERROR");
      }
    });

    it("returns error for JSON missing required fields", () => {
      const json = JSON.stringify({ fields: [] }); // missing entityName
      const result = parseEntitySuggestion(json);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.code).toBe("PARSE_ERROR");
      }
    });
  });

  // ── parseFieldSuggestions (Story 11.3) ───────────────────────────────

  describe("parseFieldSuggestions", () => {
    it("parses a JSON array of field suggestions", () => {
      const json = JSON.stringify([
        { name: "email", type: "string", confidence: 0.9 },
        { name: "age", type: "integer", confidence: 0.8 },
      ]);

      const result = parseFieldSuggestions(json);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toHaveLength(2);
        expect(result.data[0].name).toBe("email");
      }
    });

    it("handles response with fields property", () => {
      const json = JSON.stringify({
        fields: [{ name: "id", type: "string", confidence: 1.0 }],
      });

      const result = parseFieldSuggestions(json);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toHaveLength(1);
      }
    });

    it("normalizes types and clamps confidence", () => {
      const json = JSON.stringify([
        { name: "f1", type: "varchar", confidence: 2.0 },
      ]);

      const result = parseFieldSuggestions(json);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data[0].type).toBe("string");
        expect(result.data[0].confidence).toBe(1.0);
      }
    });

    it("returns error for malformed JSON", () => {
      const result = parseFieldSuggestions("not json");
      expect(result.success).toBe(false);
    });
  });

  // ── generateEntityFromDescription ────────────────────────────────────

  describe("enterprise grounding", () => {
    const ctx = { domainName: "Profiles", existingEntityNames: [] };
    it("adds the enterprise section only when there is one", () => {
      const prompt = buildEntityPrompt("a customer", ctx, { entityName: "Customer Profile", fields: [{ name: "Email Address", type: "string" }, { name: "Time Profile Created MS", type: "timestamp" }] });
      expect(prompt).toContain("## Enterprise standard fields\nEntity: Customer Profile\nReuse these names and types when the person's field means the same: Email Address string; Time Profile Created MS timestamp");
      expect(buildEntityPrompt("a customer", ctx)).not.toContain("Enterprise standard fields");
    });

    it("matches the provider's fields to the enterprise model", async () => {
      const { loadEmbedderFromDisk } = await import("@/lib/ai/embed/load-node");
      const { buildEnterpriseTaxonomy, createEnterpriseIndex } = await import("@/lib/ai/taxonomy/enterprise");
      const { DICTIONARY, LIBRARIES } = await import("../lib/ai/taxonomy/enterprise-fixture");
      const index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk());
      for (const key of ["AI_PROVIDER", "AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "OLLAMA_HOST", "OPENAI_BASE_URL"]) delete process.env[key];
      h.findUnique.mockResolvedValue({ id: "default", provider: "custom", baseUrl: "https://gateway.test/chat", model: "m", credentials: null });
      const entity = { entityName: "Customer Profile", fields: [{ name: "emailAddress", type: "boolean", confidence: 0.9 }] };
      let prompt = "";
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
        prompt = JSON.parse(init?.body as string).messages.at(-1).content;
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(entity) } }] }));
      }));
      const result = await generateEntityFromDescription("a customer profile with an email", ctx, index);
      vi.unstubAllGlobals();
      expect(prompt).toContain("Entity: Customer Profile");
      expect(result).toMatchObject({ success: true, data: { fields: [{ name: "emailAddress", type: "string", classification: "PII", dictionaryEntryName: "Email Address" }] } });
    });
  });

  describe("enterprise pick for unsure fields", () => {
    async function run(second: (prompt: string) => Response) {
      const { loadEmbedderFromDisk } = await import("@/lib/ai/embed/load-node");
      const { buildEnterpriseTaxonomy, createEnterpriseIndex } = await import("@/lib/ai/taxonomy/enterprise");
      const { DICTIONARY, LIBRARIES } = await import("../lib/ai/taxonomy/enterprise-fixture");
      const index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk());
      for (const key of ["AI_PROVIDER", "AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "OLLAMA_HOST", "OPENAI_BASE_URL"]) delete process.env[key];
      h.findUnique.mockResolvedValue({ id: "default", provider: "custom", baseUrl: "https://gateway.test/chat", model: "m", credentials: null });
      // "mail" is close to Email Address but not strong: it goes to the pick.
      const entity = { entityName: "Customer Profile", fields: [{ name: "mail", type: "string", confidence: 0.9 }] };
      const prompts: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
        const prompt = JSON.parse(init?.body as string).messages.at(-1).content as string;
        prompts.push(prompt);
        return prompts.length === 1 ? new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(entity) } }] })) : second(prompt);
      }));
      const result = await generateEntityFromDescription("a customer profile with a mail", { domainName: "Profiles", existingEntityNames: [] }, index);
      vi.unstubAllGlobals();
      return { result, prompts };
    }

    it("asks the provider once to pick and applies the pick", async () => {
      const { result, prompts } = await run(() => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ picks: [{ field: "mail", match: "Email Address" }] }) } }] })));
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain("- mail (string): ");
      expect(result).toMatchObject({ success: true, data: { fields: [{ name: "mail", classification: "PII", dictionaryEntryName: "Email Address" }] } });
    });

    it("keeps the suggestion when the pick call fails", async () => {
      const { result, prompts } = await run(() => new Response("down", { status: 500 }));
      expect(prompts).toHaveLength(2);
      expect(result).toMatchObject({ success: true, data: { fields: [{ name: "mail", type: "string" }] } });
      expect(result.success && result.data.fields[0].dictionaryEntryName).toBeFalsy();
    });
  });

  describe("generateEntityFromDescription", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
      for (const key of ["AI_PROVIDER", "AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "OLLAMA_HOST", "OPENAI_BASE_URL"]) delete process.env[key];
      h.findUnique.mockResolvedValue(null);
    });

    afterEach(() => {
      process.env = { ...originalEnv };
      vi.unstubAllGlobals();
    });

    it("returns error when AI is not configured", async () => {
      delete process.env.AI_PROVIDER;
      delete process.env.AI_BASE_URL;

      const result = await generateEntityFromDescription(
        "A customer entity",
        { domainName: "test", existingEntityNames: [] }
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.code).toBe("AI_NOT_CONFIGURED");
        expect(result.error.suggestedFix).toContain("Admin > AI");
      }
    });

    it("generates entities with models that reject the temperature parameter", async () => {
      h.findUnique.mockResolvedValue({ id: "default", provider: "custom", baseUrl: "https://gateway.test/chat", model: "model-without-sampling", credentials: null });
      const entity = { entityName: "Customer", fields: [{ name: "id", type: "string", confidence: 0.9 }] };
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string);
        if (Object.hasOwn(body, "temperature")) {
          return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "`temperature` is deprecated for this model." } }), { status: 400 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(entity) } }] }));
      });
      vi.stubGlobal("fetch", fetchMock);

      const result = await generateEntityFromDescription("A customer entity", { domainName: "test", existingEntityNames: [] });

      expect(result).toMatchObject({ success: true, data: { entityName: "Customer" } });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("calls the provider the stored override names, with the environment's key", async () => {
      h.findUnique.mockResolvedValue({ id: "default", provider: "vllm", baseUrl: "http://gpu:8000/v1", model: "qwen", updatedBy: null, updatedAt: new Date() });
      process.env.AI_API_KEY = "sk-wire";
      const entity = { entityName: "Customer", fields: [{ name: "id", type: "string", confidence: 0.9 }] };
      const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ choices: [{ text: JSON.stringify(entity) }] }), { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);

      const result = await generateEntityFromDescription("A customer entity", { domainName: "test", existingEntityNames: [] });

      expect(fetchMock.mock.calls[0][0]).toBe("http://gpu:8000/v1/completions");
      expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ Authorization: "Bearer sk-wire" });
      expect(result).toMatchObject({ success: true, data: { entityName: "Customer" } });
    });
  });
});

describe("custom AI client", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("sends a chat request to the exact endpoint with the model and credentials", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "suggestion" } }] })));
    vi.stubGlobal("fetch", fetchMock);
    const client = createAiClient({ provider: "custom", baseUrl: "https://gateway.test/chat", model: "model-a", apiKey: "key", headers: { "api-key": "customer-key" }, source: "db" });
    expect(await client?.complete("Suggest a field", { maxTokens: 100, temperature: 0 })).toEqual({ success: true, data: "suggestion" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gateway.test/chat");
    expect(init.redirect).toBe("manual");
    expect(new Headers(init.headers).get("api-key")).toBe("customer-key");
    expect(JSON.parse(init.body as string)).toMatchObject({ model: "model-a", messages: [{ role: "user", content: "Suggest a field" }], max_tokens: 100, temperature: 0 });
  });
  it("reports malformed responses and HTTP failures without echoing provider secrets", async () => {
    for (const response of [new Response(JSON.stringify({ private: "provider-secret" })), new Response("provider-secret", { status: 401 }), new Response(null, { status: 302 })]) {
      vi.stubGlobal("fetch", vi.fn(async () => response));
      const client = createAiClient({ provider: "custom", baseUrl: "https://gateway.test/chat", model: "model-a", apiKey: null, source: "db" });
      const result = await client?.complete("hi");
      expect(result?.success).toBe(false);
      expect(JSON.stringify(result)).not.toContain("provider-secret");
    }
  });
});
