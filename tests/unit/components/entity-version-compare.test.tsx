// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { EntityVersionList } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/EntityVersionList";
import { computeDiffResult } from "@/lib/diff/field-diff";
import type { EntityVersionSummary } from "@/lib/entity-versioning/types";
import type { FieldSnapshot } from "@/services/version-history/version.types";

afterEach(cleanup);

const summary = (label: string, over: Partial<EntityVersionSummary> = {}): EntityVersionSummary => {
  const [major, minor, patch] = label.split(".").map(Number);
  return { id: `v-${label}`, entityId: "e1", major, minor, patch, stage: "RELEASED", label, sequence: major * 10 + minor, changeKind: "MINOR", changeSummary: null, publishedById: "u", publishedByName: "Ada", publishedAt: "2026-11-20T10:00:00.000Z", releasedAt: "2026-11-20T10:00:00.000Z", ...over };
};
const f = (name: string): FieldSnapshot => ({ id: name, name, type: "string", precision: null, scale: null, nullable: true, isKey: false, fieldNumber: 1, description: "", classification: null, aliases: [], decorators: {}, sortOrder: 0 });

describe("version history: compatibility and compare", () => {
  it("shows the verdict a version was saved with and its findings on demand", () => {
    const incompatible = { mode: "BACKWARD" as const, enforced: false, compatible: false, checkedAgainst: [2], checkedAt: "now", findings: [{ path: "$.a", message: "Property a is now required", severity: "breaking" as const, against: 2, direction: "backward" as const }] };
    render(<EntityVersionList versions={[summary("1.2.0", { compatibility: { formats: { "json-schema": incompatible }, policy: { mode: null, source: null } } }), summary("1.1.0")]} />);
    const item = screen.getAllByTestId("entity-version-item")[0];
    expect(within(item).getByTestId("compat-badge")).toHaveTextContent("Incompatible (advisory) (BACKWARD)");
    fireEvent.click(within(item).getByRole("button", { name: "Compatibility of v1.2.0" }));
    expect(within(item).getByTestId("compat-finding")).toHaveTextContent("Property a is now required");
    expect(within(screen.getAllByTestId("entity-version-item")[1]).queryByTestId("compat-badge")).toBeNull();
  });

  it("compares the latest two versions by default and shows the field diff and the bump", async () => {
    const onCompare = vi.fn(async (from: string, to: string) => ({ success: true as const, comparison: { from, to, diff: computeDiffResult([f("id")], [f("id"), f("email")], 0, 0), bump: "MINOR" as const, reasons: ['Added optional (nullable) field "email" — safe addition'] } }));
    render(<EntityVersionList versions={[summary("1.2.0"), summary("1.1.0"), summary("1.0.0")]} onCompare={onCompare} />);
    fireEvent.click(screen.getByTestId("version-compare-run"));
    await waitFor(() => expect(onCompare).toHaveBeenCalledWith("1.1.0", "1.2.0"));
    const result = await screen.findByTestId("version-compare-result");
    expect(result).toHaveTextContent("v1.1.0 → v1.2.0: a MINOR change");
    expect(within(result).getByTestId("field-diff-row")).toHaveAttribute("data-change", "added");
  });

  it("shows the refusal of a comparison and offers no compare for a single version", async () => {
    const onCompare = vi.fn(async () => ({ error: "Version not found" }));
    render(<EntityVersionList versions={[summary("1.1.0"), summary("1.0.0")]} onCompare={onCompare} />);
    fireEvent.click(screen.getByTestId("version-compare-run"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Version not found");
    cleanup();
    render(<EntityVersionList versions={[summary("1.0.0")]} onCompare={onCompare} />);
    expect(screen.queryByTestId("version-compare")).toBeNull();
  });
});

describe("version history: deprecating a released version", () => {
  it("deprecates with a sunset date and reason, shows the badge, and offers withdrawal", async () => {
    const onDeprecate = vi.fn(async () => ({ success: true as const }));
    render(<EntityVersionList versions={[summary("1.1.0"), summary("1.0.0", { deprecation: { deprecatedAt: "x", sunset: "2027-01-31", reason: "Use 1.1" } })]} onDeprecate={onDeprecate} />);
    const [latest, old] = screen.getAllByTestId("entity-version-item");
    expect(within(old).getByTestId("entity-version-deprecated")).toHaveTextContent("Deprecated · sunset 2027-01-31");
    fireEvent.click(within(old).getByTestId("version-undeprecate"));
    expect(onDeprecate).toHaveBeenCalledWith("1.0.0", null);

    fireEvent.click(within(latest).getByTestId("version-deprecate"));
    fireEvent.change(within(latest).getByTestId("version-sunset"), { target: { value: "2027-06-30" } });
    fireEvent.change(within(latest).getByTestId("version-deprecate-reason"), { target: { value: "Moving to 2.x" } });
    fireEvent.click(within(latest).getByTestId("version-deprecate-save"));
    await waitFor(() => expect(onDeprecate).toHaveBeenCalledWith("1.1.0", { sunset: "2027-06-30", reason: "Moving to 2.x" }));
    await waitFor(() => expect(within(latest).queryByTestId("version-deprecate-form")).toBeNull());
  });

  it("offers no deprecation control without the handler, and none on a snapshot", () => {
    render(<EntityVersionList versions={[summary("1.1.0", { stage: "SNAPSHOT", label: "1.1.0_snapshot" }), summary("1.0.0")]} onDeprecate={vi.fn()} />);
    expect(within(screen.getAllByTestId("entity-version-item")[0]).queryByTestId("version-deprecate")).toBeNull();
    cleanup();
    render(<EntityVersionList versions={[summary("1.0.0")]} />);
    expect(screen.queryByTestId("version-deprecate")).toBeNull();
  });
});
