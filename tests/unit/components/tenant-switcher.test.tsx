// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/hooks/useDomainsTree", () => ({ useInvalidateDomainsTree: () => vi.fn() }));
vi.mock("@/app/(dashboard)/schemas/tenant-actions", () => ({ setActiveTenantAction: vi.fn() }));
import { TenantSwitcher } from "@/components/layout/TenantSwitcher";
import { announceTenantsChanged } from "@/lib/tenant-events";

const tenant = (id: string, name: string) => ({ id, name, slug: id, description: "", isSystem: false, domainCount: 0 });
const answer = (activeTenantId: string, tenants: ReturnType<typeof tenant>[]) => ({ ok: true, json: async () => ({ activeTenantId, tenants }) });
const fetchMock = vi.fn();

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("follows a tenant switched, created or renamed elsewhere in the page", async () => {
  fetchMock.mockResolvedValueOnce(answer("acme", [tenant("acme", "Acme"), tenant("globex", "Globex")]));
  render(<TenantSwitcher />);
  expect(await screen.findByText("Acme")).toBeInTheDocument();
  fetchMock.mockResolvedValueOnce(answer("initech", [tenant("acme", "Acme"), tenant("globex", "Globex"), tenant("initech", "Initech")]));
  act(() => announceTenantsChanged());
  await waitFor(() => expect(screen.getByTestId("tenant-switcher")).toHaveTextContent("Initech"));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
