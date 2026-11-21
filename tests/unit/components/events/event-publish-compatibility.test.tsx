// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { PublishEntityForm } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/PublishEntityDialog";
import type { EventPublishPreview } from "@/features/events/shared/event-publish-preview";

afterEach(cleanup);

// The event publish dialog shows each compared message artifact's verdict through the shared compatibility section.
describe("event publish dialog: payload compatibility", () => {
  it("lists every compared message artifact with its verdict and findings, and the event's policy", () => {
    const preview: EventPublishPreview = {
      isFirstPublish: false, latestLabel: "1.0.0", suggestedBump: "MINOR", candidateLabels: { MAJOR: "2.0.0", MINOR: "1.1.0", PATCH: "1.0.1" },
      initialLabel: "1.0.0", reasons: [], blockers: [], warnings: [],
      policy: { mode: "FULL", source: "event" },
      compatibility: [{ label: "OrderCreated payload (avro)", report: { mode: "FULL", enforced: true, compatible: false, checkedAgainst: [1], checkedAt: "now", findings: [{ path: "$", message: "Avro schema resolution fails", severity: "breaking", against: 1, direction: "forward" }] } }],
    };
    render(<PublishEntityForm entityName="OrderCreated" preview={preview} isPublishing={false} publishError={null} onCancel={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByTestId("compat-policy")).toHaveTextContent("FULL (from this event)");
    const row = screen.getByTestId("compat-row");
    expect(row).toHaveAttribute("data-label", "OrderCreated payload (avro)");
    expect(within(row).getByTestId("compat-finding")).toHaveTextContent("Avro schema resolution fails");
  });
});
