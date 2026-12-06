import { describe, expect, it } from "vitest";
import { parseProposalEval, scoreProposals } from "@/lib/ai/bench/proposal-eval";
import type { DraftField, EntityDraft } from "@/lib/ai/edit/entity-ops";

const field = (name: string, extra: Partial<DraftField> = {}): DraftField => ({ name, type: "string", required: false, ...extra });
const draft = (...fields: DraftField[]): EntityDraft => ({ name: "X", description: null, fields });

describe("parseProposalEval", () => {
  it("reads cases and rejects a malformed set with a message a person can act on", () => {
    expect(parseProposalEval([{ describe: "a customer", expect: ["Given Name"] }, { describe: "x", entity: "Shipment", expect: [] }])).toEqual([
      { describe: "a customer", expect: ["Given Name"] },
      { describe: "x", entity: "Shipment", expect: [] },
    ]);
    expect(() => parseProposalEval({})).toThrow(/JSON array/);
    expect(() => parseProposalEval([{ describe: 3, expect: [] }])).toThrow(/Case 1/);
    expect(() => parseProposalEval([{ describe: "a", expect: [1] }])).toThrow(/Case 1/);
  });
});

describe("scoreProposals", () => {
  it("scores precision, recall and link correctness by enterprise name, folding storage variants", async () => {
    const report = await scoreProposals([{ describe: "a customer", expect: ["Given Name", "Email Address Encrypt"] }], async () =>
      draft(
        field("emailAddress", { dictionaryEntryName: "Email Address", origin: { source: "enterprise", enterprise: { name: "Email Address", usageCount: 1, entities: [] } } }),
        field("nickname", { origin: { source: "ai" } }),
      ),
    );
    expect(report.precision).toBe(0.5);
    expect(report.recall).toBe(0.5);
    expect(report.linkRight).toBe(1);
    expect(report.perCase[0]).toEqual({ describe: "a customer", proposed: ["Email Address", "nickname"], missing: ["Given Name"], extra: ["nickname"] });
  });

  it("is zero, not NaN, with nothing proposed or expected", async () => {
    const report = await scoreProposals([{ describe: "a", expect: [] }], async () => draft());
    expect(report).toMatchObject({ precision: 0, recall: 0, linkRight: 0 });
  });
});
