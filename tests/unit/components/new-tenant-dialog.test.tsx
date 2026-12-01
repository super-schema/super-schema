// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
const h = vi.hoisted(() => ({ create: vi.fn(), created: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), message: vi.fn() } }));
vi.mock("@/app/(dashboard)/admin/settings/storage/actions", () => ({ createTenantStorageAction: h.create }));
import { NewTenantDialog } from "@/components/custom/admin/NewTenantDialog";
import type { NewTenantOptions } from "@/services/tenant-storage.service";
import { storageFixture } from "../../fixtures/tenant-storage-preview/fixture";

const fixture = storageFixture();
const options = (overrides: Partial<NewTenantOptions> = {}): NewTenantOptions => ({ database: fixture.database, appConfigured: true, defaults: fixture.defaults, ...overrides });
const dialog_ = (overrides: Partial<NewTenantOptions> = {}) => render(<NewTenantDialog options={options(overrides)} open onOpenChange={vi.fn()} onCreated={h.created} />);
beforeEach(() => {
  vi.clearAllMocks();
  h.create.mockResolvedValue({ data: { tenantId: "new", mode: "database" } });
});
afterEach(cleanup);

it("onboards a private database tenant without requiring a GitHub App or repository", async () => {
  dialog_({ appConfigured: false });
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Tenant name"), {
    target: { value: "Private schemas" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Create tenant" }));
  await waitFor(() =>
    expect(h.create).toHaveBeenCalledWith({
      name: "Private schemas",
      description: "",
      storage: "database",
      domainName: "General",
      productName: "Workspace",
    }),
  );
});
it("onboards a Git tenant with the customized root and environment mappings", async () => {
  dialog_();
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Tenant name"), {
    target: { value: "Git schemas" },
  });
  fireEvent.click(dialog.getByRole("button", { name: /^GitHub/ }));
  expect(dialog.getByLabelText("Repository root")).toHaveValue(
    "superschema/git-schemas",
  );
  fireEvent.change(dialog.getByLabelText("Repository root"), {
    target: { value: "catalog" },
  });
  fireEvent.change(dialog.getByLabelText("Tenant name"), {
    target: { value: "Git schemas renamed" },
  });
  fireEvent.change(dialog.getByLabelText("Repository URL"), {
    target: { value: "https://github.com/example/catalog" },
  });
  fireEvent.change(dialog.getByLabelText("Installation ID"), {
    target: { value: "12" },
  });
  fireEvent.change(dialog.getByLabelText("Branch 2"), {
    target: { value: "release/staging" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Create tenant" }));
  await waitFor(() =>
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        storage: "git",
        git: expect.objectContaining({
          binding: expect.objectContaining({ basePath: "catalog" }),
          stages: expect.arrayContaining([
            expect.objectContaining({ branch: "release/staging" }),
          ]),
        }),
      }),
    ),
  );
});


it("hands the new tenant to the caller, and keeps a refusal in the dialog", async () => {
  dialog_();
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Tenant name"), { target: { value: "Acme" } });
  h.create.mockResolvedValueOnce({ error: "A tenant named Acme already exists" });
  fireEvent.click(dialog.getByRole("button", { name: "Create tenant" }));
  expect(await dialog.findByText("A tenant named Acme already exists")).toBeInTheDocument();
  expect(h.created).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Create tenant" }));
  await waitFor(() => expect(h.created).toHaveBeenCalledWith("new"));
});
it("cannot create a Git tenant before the shared GitHub App is configured", async () => {
  dialog_({ appConfigured: false });
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: /^GitHub/ }));
  expect(dialog.getByText(/Configure the shared GitHub App/)).toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Create tenant" })).toBeDisabled();
});
