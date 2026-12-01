// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ pathname: "/admin/emitters" }));
vi.mock("next/navigation", () => ({ usePathname: () => h.pathname }));
import { EmittersNav } from "@/components/custom/admin/EmittersNav";

afterEach(cleanup);
it("links both emitter sections and marks the current one", () => {
  h.pathname = "/admin/emitters/codegen";
  render(<EmittersNav />);
  const nav = screen.getByRole("navigation", { name: "Emitter settings" });
  expect(nav.querySelectorAll("a")).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Emitters" })).toHaveAttribute("href", "/admin/emitters");
  expect(screen.getByRole("link", { name: "Emitters" })).not.toHaveAttribute("aria-current");
  expect(screen.getByRole("link", { name: "Code generation" })).toHaveAttribute("href", "/admin/emitters/codegen");
  expect(screen.getByRole("link", { name: "Code generation" })).toHaveAttribute("aria-current", "page");
});
it("marks Emitters on the emitter list", () => {
  h.pathname = "/admin/emitters";
  render(<EmittersNav />);
  expect(screen.getByRole("link", { name: "Emitters" })).toHaveAttribute("aria-current", "page");
});
