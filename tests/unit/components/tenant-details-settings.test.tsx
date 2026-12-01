// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { answerConfirm, expectNoConfirm, findConfirm } from "../../helpers/confirm-dialog";
const h = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: h.toast } }));
vi.mock("@/app/(dashboard)/admin/tenant/details/actions", () => ({ saveTenantDetailsAction: h.save }));
import { TenantDetailsSettings } from "@/components/custom/admin/TenantDetailsSettings";
afterEach(cleanup);
beforeEach(() => vi.resetAllMocks());

const initial = { id: "tenant_default", name: "Default Tenant", slug: "default", description: "", isSystem: true, canChangeSlug: true, slugLock: null };
const save = () => fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

describe("TenantDetailsSettings", () => {
  it("renames the tenant without asking when the slug is unchanged", async () => {
    h.save.mockImplementation(async (input) => ({ success: true, data: input }));
    render(<TenantDetailsSettings initial={initial} />);
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Acme" } });
    save();
    await waitFor(() => expect(h.save).toHaveBeenCalledWith({ name: "Acme", description: "", expectedSlug: "default", slug: "default" }));
    expectNoConfirm();
    await waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
    expect(h.toast).toHaveBeenCalledWith("Tenant details saved");
  });
  it("tells the rest of the page the tenant was renamed (the top-bar switcher and the tenant tabs show its name)", async () => {
    const { TENANTS_CHANGED_EVENT } = await import("@/lib/tenant-events");
    const heard = vi.fn();
    window.addEventListener(TENANTS_CHANGED_EVENT, heard);
    h.save.mockImplementation(async (input) => ({ success: true, data: input }));
    render(<TenantDetailsSettings initial={initial} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Acme" } });
    save();
    await waitFor(() => expect(heard).toHaveBeenCalledOnce());
    window.removeEventListener(TENANTS_CHANGED_EVENT, heard);
  });
  it("asks before changing the slug and shows where Git files will go", async () => {
    h.save.mockResolvedValue({ success: true, data: { name: "Acme", description: "", slug: "acme", notice: "1 earlier Git deployment wrote files under \"default/\"." } });
    render(<TenantDetailsSettings initial={initial} />);
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "acme" } });
    expect(screen.getByText(/<root>\/acme\/<domain>/)).toBeInTheDocument();
    save();
    expect((await findConfirm()).title).toMatch(/Change the tenant slug/);
    await answerConfirm(true);
    await waitFor(() => expect(h.save).toHaveBeenCalledWith({ name: "Default Tenant", description: "", expectedSlug: "default", slug: "acme" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/earlier Git deployment/);
  });
  it("does not save when the slug change is cancelled", async () => {
    render(<TenantDetailsSettings initial={initial} />);
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "acme" } });
    save();
    await findConfirm();
    await answerConfirm(false);
    expect(h.save).not.toHaveBeenCalled();
  });
  it("shows the slug read-only to tenant administrators", () => {
    render(<TenantDetailsSettings initial={{ ...initial, canChangeSlug: false }} />);
    expect(screen.getByLabelText("Slug")).toHaveAttribute("readonly");
    expect(screen.getByText(/Only a platform administrator/)).toBeInTheDocument();
  });
  it("explains why the slug is locked", () => {
    render(<TenantDetailsSettings initial={{ ...initial, slugLock: "This tenant stores content in Git." }} />);
    expect(screen.getByLabelText("Slug")).toHaveAttribute("readonly");
    expect(screen.getByText("This tenant stores content in Git.")).toBeInTheDocument();
  });
  it("flags an invalid slug before saving", () => {
    render(<TenantDetailsSettings initial={initial} />);
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "Pay Pal" } });
    expect(screen.getByText(/lowercase letters, digits and hyphens/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save/ })).toBeDisabled();
  });
  it("keeps the edits when saving fails", async () => {
    h.save.mockResolvedValue({ error: "Another tenant is already named \"Acme\"." });
    render(<TenantDetailsSettings initial={initial} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Acme" } });
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent("already named");
    expect(screen.getByLabelText("Name")).toHaveValue("Acme");
    expect(h.refresh).not.toHaveBeenCalled();
  });
});
