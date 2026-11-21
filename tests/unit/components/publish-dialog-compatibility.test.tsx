// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { PublishEntityForm, type PublishPreview } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/PublishEntityDialog";
import { computeDiffResult } from "@/lib/diff/field-diff";
import type { CompatibilityReport } from "@/lib/compatibility/types";
import type { FieldSnapshot } from "@/services/version-history/version.types";

afterEach(cleanup);

const f = (name: string, nullable = true): FieldSnapshot => ({ id: name, name, type: "string", precision: null, scale: null, nullable, isKey: false, fieldNumber: 1, description: "", classification: null, aliases: [], decorators: {}, sortOrder: 0 });
const incompatible: CompatibilityReport = {
  mode: "BACKWARD", enforced: true, compatible: false, checkedAgainst: [3], group: 2, checkedAt: "now",
  findings: [{ path: "$.email", message: "Property email is declared by the new schema", severity: "breaking", against: 3, direction: "backward" }],
};
const preview = (over: Partial<PublishPreview> = {}): PublishPreview => ({
  isFirstPublish: false, latestLabel: "2.1.0", suggestedBump: "MAJOR", candidateLabels: { MAJOR: "3.0.0", MINOR: "2.2.0", PATCH: "2.1.1" },
  initialLabel: "1.0.0", reasons: ["json-schema: incompatible under BACKWARD"], blockers: [], warnings: [],
  diff: computeDiffResult([f("id", false)], [f("id", false), f("email")], 0, 0),
  policy: { mode: "BACKWARD", source: "domain" },
  formatCompatibility: { "json-schema": incompatible },
  ...over,
});
const mount = (p: PublishPreview) => render(<PublishEntityForm entityName="Account" preview={p} isPublishing={false} publishError={null} onCancel={vi.fn()} onConfirm={vi.fn()} />);

describe("publish dialog: changes and compatibility", () => {
  it("lists the field changes since the latest release", () => {
    mount(preview());
    const rows = within(screen.getByTestId("publish-diff")).getAllByTestId("field-diff-row");
    expect(rows.map((r) => [r.dataset.change, r.textContent])).toEqual([["added", "emailaddedstring, optional"]]);
  });

  it("shows the effective policy and each target's verdict with its findings", () => {
    mount(preview());
    expect(screen.getByTestId("compat-policy")).toHaveTextContent("BACKWARD (from the domain)");
    const row = screen.getByTestId("compat-row");
    expect(row.dataset.label).toBe("json-schema");
    expect(within(row).getByTestId("compat-badge")).toHaveTextContent("Incompatible (BACKWARD)");
    expect(within(row).getByTestId("compat-finding")).toHaveTextContent("$.email (backward, v3): Property email is declared by the new schema");
  });

  it("says when there is nothing to check, and offers PATCH only when PATCH is suggested", () => {
    mount(preview({ suggestedBump: "PATCH", formatCompatibility: {}, policy: { mode: null, source: null } }));
    expect(screen.getByTestId("compat-empty")).toHaveTextContent("No published Avro, Protobuf or JSON Schema version");
    expect(screen.getByTestId("compat-policy")).toHaveTextContent(/advisory/);
    expect(screen.getByTestId("bump-patch")).toBeEnabled();
    expect(screen.getByTestId("confirm-publish")).toHaveTextContent("Publish v2.1.1");
    cleanup();
    mount(preview({ suggestedBump: "MINOR" }));
    expect(screen.queryByTestId("bump-patch")).toBeNull();
  });
});
