import { beforeAll, describe, expect, it } from "vitest";
import { loadEmbedderFromDisk } from "@/lib/ai/embed/load-node";
import { parseEnterpriseEval, scoreEnterpriseEval } from "@/lib/ai/bench/enterprise-eval";
import { buildEnterpriseTaxonomy, createEnterpriseIndex, retrieveFields, type EnterpriseIndex } from "@/lib/ai/taxonomy/enterprise";
import { DICTIONARY, LIBRARIES } from "../taxonomy/enterprise-fixture";

let index: EnterpriseIndex;
beforeAll(async () => { index = createEnterpriseIndex(buildEnterpriseTaxonomy(LIBRARIES, DICTIONARY), await loadEmbedderFromDisk()); });

describe("parseEnterpriseEval", () => {
  it("accepts cases and explains what is wrong", () => {
    expect(parseEnterpriseEval([{ entity: "Customer", said: "email", expect: ["Email Address"], type: "string" }])).toHaveLength(1);
    expect(() => parseEnterpriseEval({})).toThrow(/JSON array/);
    expect(() => parseEnterpriseEval([{ entity: "Customer", said: "email" }])).toThrow(/Case 1/);
  });
});

describe("scoreEnterpriseEval", () => {
  it("counts strong matches, correct nones and cases left to the model", () => {
    const [email] = retrieveFields(index, "email", "Customer Profile");
    const [color] = retrieveFields(index, "favorite color", "Customer Profile");
    expect(color.score).toBeLessThan(email.score);
    const thresholds = { strong: email.score - 0.001, low: color.score + 0.001, gap: 0 };
    const report = scoreEnterpriseEval(
      [
        { entity: "Customer Profile", said: "email", expect: ["Email Address Encrypt"], type: "string" },
        { entity: "Customer Profile", said: "favorite color", expect: [] },
      ],
      index,
      { thresholds },
    );
    expect(report.fieldRight).toBe(1);
    expect(report.noneRight).toBe(1);
    expect(report.typeRight).toBe(1);
    expect(report.perCase.map((c) => c.decision)).toEqual(["strong", "none"]);
    const unsure = scoreEnterpriseEval([{ entity: "Customer Profile", said: "email", expect: ["Email Address"] }], index, { thresholds: { strong: 9, low: 0 } });
    expect(unsure.llmRate).toBe(1);
    expect(unsure.fieldRight).toBe(0);
    expect(unsure.typeRight).toBeNull();
  });
});
