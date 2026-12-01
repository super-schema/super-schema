// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEffect } from "react";

const h = vi.hoisted(() => ({ pathname: "/admin/tenant/details", replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), setActive: vi.fn(), invalidate: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => h.pathname, useRouter: () => ({ replace: h.replace, push: h.push, refresh: h.refresh }) }));
vi.mock("@/app/(dashboard)/schemas/tenant-actions", () => ({ setActiveTenantAction: h.setActive }));
vi.mock("@/app/(dashboard)/admin/settings/storage/actions", () => ({ createTenantStorageAction: vi.fn() }));
vi.mock("@/hooks/useDomainsTree", () => ({ useInvalidateDomainsTree: () => h.invalidate }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
import { TenantShell } from "@/components/custom/admin/TenantShell";
import { TENANTS_CHANGED_EVENT } from "@/lib/tenant-events";

const acme = { id: "acme", name: "Acme", slug: "acme", description: "Payments and identity events." };
const globex = { id: "globex", name: "Globex", slug: "globex", description: "" };
const newTenant = { database: "Embedded PostgreSQL", appConfigured: false, defaults: { branch: "gitops/development", basePath: "schemas", stages: [{ name: "development", branch: "gitops/development", path: "environments" }] } };
const shell = (props: Partial<Parameters<typeof TenantShell>[0]> = {}) => render(<TenantShell tenants={[acme, globex]} active={acme} newTenant={newTenant} {...props}><p>section</p></TenantShell>);

beforeEach(() => { vi.clearAllMocks(); h.pathname = "/admin/tenant/details"; h.setActive.mockResolvedValue({ success: true }); });
afterEach(cleanup);

it("shows one tab per tenant and the active tenant's name, slug and description", () => {
  shell();
  const tabs = within(screen.getByRole("navigation", { name: "Tenants" }));
  expect(tabs.getAllByTestId("tenant-tab").map((t) => t.textContent)).toEqual(["Acme", "Globex"]);
  expect(tabs.getByRole("button", { name: "Acme" })).toHaveAttribute("aria-current", "true");
  expect(tabs.getByRole("button", { name: "Globex" })).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("heading", { level: 2, name: "Acme" })).toBeInTheDocument();
  expect(screen.getByText("acme")).toBeInTheDocument();
  expect(screen.getByText("Payments and identity events.")).toBeInTheDocument();
});

it("says how to add a description when the tenant has none", () => {
  shell({ active: globex });
  expect(screen.getByText("No description yet. Add one in Details.")).toBeInTheDocument();
});

it("switching a tenant tab sets the active tenant, announces it and reloads the section without its query", async () => {
  h.pathname = "/admin/tenant/workflows/gitops";
  const heard = vi.fn();
  window.addEventListener(TENANTS_CHANGED_EVENT, heard);
  shell();
  fireEvent.click(screen.getByRole("button", { name: "Globex" }));
  await waitFor(() => expect(h.refresh).toHaveBeenCalled());
  expect(h.setActive).toHaveBeenCalledWith("globex");
  expect(h.replace).toHaveBeenCalledWith("/admin/tenant/workflows/gitops");
  expect(h.invalidate).toHaveBeenCalled();
  expect(heard).toHaveBeenCalledTimes(1);
  window.removeEventListener(TENANTS_CHANGED_EVENT, heard);
});

it("does nothing when the active tenant's tab is clicked, and reports a refused switch", async () => {
  shell();
  fireEvent.click(screen.getByRole("button", { name: "Acme" }));
  expect(h.setActive).not.toHaveBeenCalled();
  h.setActive.mockResolvedValue({ error: "Tenant not found" });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Globex" })); });
  expect(h.refresh).not.toHaveBeenCalled();
  expect((await import("sonner")).toast.error).toHaveBeenCalledWith("Tenant not found");
});

it("offers New tenant only when allowed, and opens the dialog", async () => {
  shell({ newTenant: null });
  expect(screen.queryByTestId("tenant-tab-new")).not.toBeInTheDocument();
  cleanup();
  shell();
  fireEvent.click(screen.getByTestId("tenant-tab-new"));
  expect(await screen.findByRole("dialog", { name: "New tenant" })).toBeInTheDocument();
});

it("links every tenant section, Workflows included, and marks Workflows on a workflow page", () => {
  h.pathname = "/admin/tenant/workflows/targets";
  shell();
  const sections = within(screen.getByRole("navigation", { name: "Tenant configuration" }));
  expect(sections.getAllByRole("link").map((l) => l.textContent)).toEqual(["Details", "Domains", "Storage & onboarding", "Dictionaries", "Custom attributes", "Authoring", "Workflows"]);
  expect(sections.getByRole("link", { name: "Workflows" })).toHaveAttribute("href", "/admin/tenant/workflows");
  expect(sections.getByRole("link", { name: "Workflows" })).toHaveAttribute("aria-current", "page");
  expect(sections.getByRole("link", { name: "Details" })).not.toHaveAttribute("aria-current");
});

it("remounts the section when the active tenant changes, so sections that load on mount show the new tenant", () => {
  const mounted = vi.fn();
  function Section() { useEffect(() => { mounted(); }, []); return <p>section</p>; }
  const { rerender } = render(<TenantShell tenants={[acme, globex]} active={acme} newTenant={null}><Section /></TenantShell>);
  rerender(<TenantShell tenants={[acme, globex]} active={acme} newTenant={null}><Section /></TenantShell>);
  expect(mounted).toHaveBeenCalledTimes(1);
  rerender(<TenantShell tenants={[acme, globex]} active={globex} newTenant={null}><Section /></TenantShell>);
  expect(mounted).toHaveBeenCalledTimes(2);
});
