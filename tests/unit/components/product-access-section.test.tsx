// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ updateProductAction: vi.fn(), refresh: vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/[domainSlug]/product-actions", () => ({ updateProductAction: h.updateProductAction }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh, push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ProductAccessSection } from "@/app/(dashboard)/schemas/[domainSlug]/components/ProductAccessSection";

beforeEach(() => { vi.clearAllMocks(); h.updateProductAction.mockResolvedValue({ success: true, slug: "p" }); });
afterEach(cleanup);
const input = () => screen.getByTestId("product-access-input");
const add = (v: string) => { fireEvent.change(input(), { target: { value: v } }); fireEvent.click(screen.getByTestId("product-access-add")); };

describe("ProductAccessSection", () => {
  it("shows the no-restriction copy when empty", () => {
    render(<ProductAccessSection productId="p1" roles={[]} gitMode={false} />);
    expect(screen.getByTestId("product-access-empty").textContent).toBe("No restriction. Add IAM roles to require them on every pull request that changes this product. Your organization's PR check enforces them.");
  });

  it("saves an added role through updateProductAction", async () => {
    render(<ProductAccessSection productId="p1" roles={[]} gitMode={false} />);
    add("roles/a");
    fireEvent.click(screen.getByTestId("product-access-save"));
    await waitFor(() => expect(h.updateProductAction).toHaveBeenCalledWith("p1", { requiredRoles: ["roles/a"] }));
  });

  it("flags a duplicate", () => {
    render(<ProductAccessSection productId="p1" roles={["roles/a"]} gitMode={false} />);
    add("roles/a");
    expect(screen.getByTestId("product-access-problem").textContent).toBe("Already listed");
  });

  it("is read-only in a Git-mode tenant", () => {
    render(<ProductAccessSection productId="p1" roles={["roles/a"]} gitMode />);
    expect(screen.getByTestId("product-access-git-note").textContent).toBe("In a Git-mode tenant, edit .config/access.yaml in the repository by pull request. Super Schema does not show it here yet.");
    expect(screen.queryByTestId("product-access-save")).toBeNull();
    expect(screen.queryByTestId("product-access-input")).toBeNull();
  });
});
