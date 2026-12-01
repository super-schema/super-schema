// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ pathname: "/admin/tenant/workflows/environments" }));
vi.mock("next/navigation", () => ({ usePathname: () => h.pathname }));
import { WorkflowsNav } from "@/components/custom/admin/WorkflowsNav";

afterEach(cleanup);
it("links every workflow section and marks the current one", () => {
  h.pathname = "/admin/tenant/workflows/gitops";
  render(<WorkflowsNav />);
  const nav = screen.getByRole("navigation", { name: "Workflow settings" });
  expect(nav.querySelectorAll("a")).toHaveLength(5);
  expect(screen.getByRole("link", { name: /Default workflow/ })).toHaveAttribute("href", "/admin/tenant/workflows/default");
  expect(screen.queryByRole("link", { name: /Code generation/ })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Environments/ })).toHaveAttribute("href", "/admin/tenant/workflows/environments");
  expect(screen.getByRole("link", { name: /Connections/ })).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("link", { name: /GitOps/ })).toHaveAttribute("aria-current", "page");
});
