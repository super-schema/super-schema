// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  updateProductAction: vi.fn(),
  updateEntityMetadataAction: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: h.toastSuccess } }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/product-actions", () => ({ updateProductAction: h.updateProductAction }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/actions", () => ({
  updateEntityMetadataAction: h.updateEntityMetadataAction,
}));

import { ProductCompatibility } from "@/app/(dashboard)/schemas/[domainSlug]/components/ProductCompatibility";
import { EntityCompatibility } from "@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/[entityId]/components/EntityCompatibility";

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => cleanup());

const select = (id: string) => screen.getByTestId(id) as HTMLSelectElement;
const saveButton = (id: string) => screen.getByTestId(`${id}-save`) as HTMLButtonElement;

describe("ProductCompatibility", () => {
  it("shows the stored mode, the inherit option and what applies now", () => {
    render(<ProductCompatibility productId="prd-1" value={null} effective="FULL (from the domain)" />);
    expect(select("product-compatibility").value).toBe("");
    expect(screen.getByRole("option", { name: "Inherit from the domain" })).toBeInTheDocument();
    expect(screen.getByTestId("product-compatibility-effective")).toHaveTextContent("In effect: FULL (from the domain)");
    expect(saveButton("product-compatibility")).toBeDisabled();
  });

  it("saves a chosen mode through updateProductAction and refreshes the page", async () => {
    h.updateProductAction.mockResolvedValue({ success: true, slug: "checkout" });
    render(<ProductCompatibility productId="prd-1" value={null} effective="None set (advisory: checked against BACKWARD, never refused)" />);
    fireEvent.change(select("product-compatibility"), { target: { value: "FULL" } });
    fireEvent.click(saveButton("product-compatibility"));
    await waitFor(() => expect(h.updateProductAction).toHaveBeenCalledWith("prd-1", { compatibilityMode: "FULL" }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
    expect(h.toastSuccess).toHaveBeenCalledWith("Schema compatibility saved");
  });

  it("saves inherit as null, so the product stores no mode of its own", async () => {
    h.updateProductAction.mockResolvedValue({ success: true, slug: "checkout" });
    render(<ProductCompatibility productId="prd-1" value="BACKWARD" effective="BACKWARD (from the product)" />);
    fireEvent.change(select("product-compatibility"), { target: { value: "" } });
    fireEvent.click(saveButton("product-compatibility"));
    await waitFor(() => expect(h.updateProductAction).toHaveBeenCalledWith("prd-1", { compatibilityMode: null }));
  });

  it("keeps the draft and shows the server's message when the save is refused", async () => {
    h.updateProductAction.mockResolvedValue({ error: "You do not have permission to do this" });
    render(<ProductCompatibility productId="prd-1" value={null} effective="None set (advisory: checked against BACKWARD, never refused)" />);
    fireEvent.change(select("product-compatibility"), { target: { value: "FULL" } });
    fireEvent.click(saveButton("product-compatibility"));
    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have permission to do this");
    expect(select("product-compatibility").value).toBe("FULL");
    expect(saveButton("product-compatibility")).not.toBeDisabled();
    expect(h.refresh).not.toHaveBeenCalled();
  });
});

describe("EntityCompatibility", () => {
  it("writes the entity's mode as its metadata and marks the draft changed", async () => {
    h.updateEntityMetadataAction.mockResolvedValue({ success: true });
    const onSaved = vi.fn();
    render(<EntityCompatibility entityId="ent-1" value={null} effective="FULL (from the domain)" onSaved={onSaved} />);
    expect(screen.getByTestId("entity-compatibility-effective")).toHaveTextContent("In effect: FULL (from the domain)");
    fireEvent.change(select("entity-compatibility"), { target: { value: "BACKWARD" } });
    fireEvent.click(saveButton("entity-compatibility"));
    await waitFor(() => expect(h.updateEntityMetadataAction).toHaveBeenCalledWith("ent-1", { compatibility: "BACKWARD" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  });

  it("removes the entity's own mode when inherit is chosen", async () => {
    h.updateEntityMetadataAction.mockResolvedValue({ success: true });
    render(<EntityCompatibility entityId="ent-1" value="FULL" effective="FULL (this entity)" />);
    fireEvent.change(select("entity-compatibility"), { target: { value: "" } });
    fireEvent.click(saveButton("entity-compatibility"));
    await waitFor(() => expect(h.updateEntityMetadataAction).toHaveBeenCalledWith("ent-1", { compatibility: null }));
  });

  it("reports a refused write and leaves the draft unmarked", async () => {
    h.updateEntityMetadataAction.mockResolvedValue({
      error: "This tenant stores content in Git. Open GitOps authoring to save a private draft and submit a pull request.",
      code: "GITOPS_AUTHORING_REQUIRED",
    });
    const onSaved = vi.fn();
    render(<EntityCompatibility entityId="ent-1" value={null} effective="None set (advisory: checked against BACKWARD, never refused)" onSaved={onSaved} />);
    fireEvent.change(select("entity-compatibility"), { target: { value: "FULL" } });
    fireEvent.click(saveButton("entity-compatibility"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/stores content in Git/);
    expect(onSaved).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });
});
