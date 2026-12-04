import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { extractJsonFromResponse, normalizeType } from "@/lib/ai/vocabulary";

describe("AI vocabulary", () => {
  it("has no server imports", () => {
    const text = readFileSync(join(process.cwd(), "src/lib/ai/vocabulary.ts"), "utf8");
    expect(text).not.toContain("@/lib/db");
    expect(text).not.toContain("@/services/");
  });

  // ── extractJsonFromResponse ──────────────────────────────────────────

  describe("extractJsonFromResponse", () => {
    it("extracts JSON from raw response", () => {
      const raw = '{"entityName": "Customer"}';
      expect(extractJsonFromResponse(raw)).toBe('{"entityName": "Customer"}');
    });

    it("extracts JSON from markdown code blocks", () => {
      const raw = 'Here is the result:\n```json\n{"entityName": "Customer"}\n```\nDone.';
      expect(extractJsonFromResponse(raw)).toBe('{"entityName": "Customer"}');
    });

    it("extracts JSON from code block without language tag", () => {
      const raw = '```\n{"test": true}\n```';
      expect(extractJsonFromResponse(raw)).toBe('{"test": true}');
    });

    it("extracts JSON object from mixed text", () => {
      const raw = 'Sure! Here is the entity:\n{"entityName": "Test"}\nHope that helps!';
      const result = extractJsonFromResponse(raw);
      expect(result).toContain('"entityName"');
    });

    it("extracts JSON array from mixed text", () => {
      const raw = 'Fields:\n[{"name": "id"}]\nEnd.';
      const result = extractJsonFromResponse(raw);
      expect(result).toContain('"name"');
    });
  });

  // ── normalizeType ────────────────────────────────────────────────────

  describe("normalizeType", () => {
    it("returns supported types as-is", () => {
      expect(normalizeType("string")).toBe("string");
      expect(normalizeType("integer")).toBe("integer");
      expect(normalizeType("decimal")).toBe("decimal");
      expect(normalizeType("boolean")).toBe("boolean");
      expect(normalizeType("timestamp")).toBe("timestamp");
    });

    it("normalizes common aliases", () => {
      expect(normalizeType("int")).toBe("integer");
      expect(normalizeType("float")).toBe("decimal");
      expect(normalizeType("bool")).toBe("boolean");
      expect(normalizeType("datetime")).toBe("timestamp");
      expect(normalizeType("text")).toBe("string");
      expect(normalizeType("varchar")).toBe("string");
    });

    it("falls back to 'string' for unknown types", () => {
      expect(normalizeType("unknown_type")).toBe("string");
      expect(normalizeType("xyz")).toBe("string");
    });

    it("is case-insensitive", () => {
      expect(normalizeType("STRING")).toBe("string");
      expect(normalizeType("Integer")).toBe("integer");
      expect(normalizeType("BOOLEAN")).toBe("boolean");
    });
  });
});
