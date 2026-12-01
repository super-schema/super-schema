// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowSettingsSchema, type PreparedPlan } from "@/lib/deployments/contracts";
vi.mock("@/components/custom/SchemaWorkbench/DetailPanel", () => ({ DetailPanel: ({ value }: { value: string }) => <pre data-testid="readonly-file-content">{value}</pre> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { GitPrPreview } from "@/components/custom/deployments/GitPrPreview";
afterEach(cleanup);
const plan = { settings: WorkflowSettingsSchema.parse({ title: "Publish exact artifacts" }), connectionConfig: { url: "https://github.com/acme/contracts", baseBranch: "main", supportsIdempotency: false }, branch: "superschema/account", baseSha: "abcdef0123456789", validation: ["Pinned base validated"], files: [{ path: "schemas/account.avsc", content: '{"name":"Account"}\n' }, { path: "product-manifest.json", content: '{\n  "version": 2\n}\n' }], fileChanges: [{ path: "schemas/account.avsc", status: "added" }, { path: "product-manifest.json", status: "modified", before: '{\n  "version": 1\n}\n' }] } as PreparedPlan;
it("shows every prepared path and exact selected file content", async () => {
  render(<GitPrPreview plan={plan} />);
  const files = screen.getByRole("navigation", { name: "Files in Git PR" });
  expect(within(files).getByRole("button", { name: /schemas/ })).toHaveAttribute("aria-expanded", "true");
  expect(within(files).getByText("account.avsc")).toBeInTheDocument();
  expect(within(files).getByText("product-manifest.json")).toBeInTheDocument();
  expect(await screen.findByTestId("readonly-file-content")).toHaveTextContent('{"name":"Account"}');
  expect(screen.getByTestId("git-preview-title")).toHaveTextContent("Publish exact artifacts");
  fireEvent.click(within(files).getByText("product-manifest.json"));
  await waitFor(() => expect(screen.getByTestId("readonly-file-content").textContent).toBe(plan.files![1].content));
  fireEvent.click(screen.getByRole("tab", { name: "Changes" }));
  expect(screen.getByTestId("git-file-diff")).toHaveTextContent('"version": 1');
  expect(screen.getByTestId("git-file-diff")).toHaveTextContent('"version": 2');
});
it("copies the frozen file bytes including its final newline", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<GitPrPreview plan={plan} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(plan.files![0].content));
});

describe("grouped generated code", () => {
  const root = "identity/accounts/account-changed/1.2.0";
  const manifest = { generators: [
    { id: "code", label: "Java code generation", version: "2.2.0", options: { role: "provider" }, dir: "generated/code", files: [] },
    { id: "modelina-typescript", label: "TypeScript models · Modelina", version: "5.10.1", options: {}, dir: "generated/modelina-typescript", files: [] },
  ] };
  const java = Array.from({ length: 30 }, (_, i) => ({ path: `${root}/generated/code/src/C${i}.java`, content: `class C${i} {}` }));
  const tsFiles = Array.from({ length: 19 }, (_, i) => ({ path: `${root}/generated/modelina-typescript/M${i}.ts`, content: `export class M${i} {}` }));
  const schema = [{ path: `${root}/asyncapi.yaml`, content: "asyncapi: 3.0.0" }, { path: `${root}/.superschema/asyncapi.manifest.json`, content: "{}" }, { path: `${root}/.superschema/codegen.manifest.json`, content: JSON.stringify(manifest) }];
  const files = [...schema, ...java, ...tsFiles];
  const groupedPlan: PreparedPlan = { ...plan, files, fileChanges: files.map((f, i) => ({ path: f.path, status: i < 3 ? "unchanged" as const : "added" as const, ...(i < 3 ? { before: f.content } : {}) })) };

  it("summarises schema and generated counts", () => {
    render(<GitPrPreview plan={groupedPlan} />);
    expect(screen.getByText("52 files · 49 changed · schema 3 · generated 49 (2 generators)")).toBeInTheDocument();
  });
  it("shows files as a folder tree below the shared version folder, labelling generator folders", () => {
    render(<GitPrPreview plan={groupedPlan} />);
    const nav = screen.getByRole("navigation", { name: "Files in Git PR" });
    expect(within(nav).getByTestId("git-tree-root")).toHaveTextContent(`${root}/`);
    expect(within(nav).getByRole("button", { name: /^\.superschema/ })).toBeInTheDocument();
    const code = within(nav).getByRole("button", { name: /^code.*Java code generation \(provider\).*30$/ });
    expect(code).toHaveAttribute("aria-expanded", "true");
    // `src` is the only folder inside `code`, so it is shown alone (not merged into the labelled generator folder).
    expect(within(nav).getByRole("button", { name: /^src30$/ })).toBeInTheDocument();
    expect(within(nav).getByText("C0.java")).toHaveAttribute("class", expect.stringContaining("truncate"));
    expect(within(nav).getByText("C0.java").closest("button")).toHaveAttribute("title", `${root}/generated/code/src/C0.java`);
    fireEvent.click(code);
    expect(code).toHaveAttribute("aria-expanded", "false");
    expect(within(nav).queryByText("C0.java")).not.toBeInTheDocument();
  });
  it("collapses folders with more than 50 files by default", () => {
    const many = Array.from({ length: 51 }, (_, i) => ({ path: `${root}/generated/modelina-typescript/X${i}.ts`, content: "" }));
    render(<GitPrPreview plan={{ ...plan, files: [...schema, ...many], fileChanges: undefined }} />);
    expect(screen.getByRole("button", { name: /^generated\/modelina-typescript.*51$/ })).toHaveAttribute("aria-expanded", "false");
  });
  it("filters by path and shows changed files only", () => {
    render(<GitPrPreview plan={groupedPlan} />);
    const nav = screen.getByRole("navigation", { name: "Files in Git PR" });
    fireEvent.change(screen.getByLabelText("Filter paths"), { target: { value: "M1" } });
    expect(within(nav).getByText("M1.ts")).toBeInTheDocument();
    expect(within(nav).queryByText("C0.java")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter paths"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Changed only" }));
    expect(within(nav).queryByText("asyncapi.yaml")).not.toBeInTheDocument();
    expect(within(nav).getByText("M0.ts")).toBeInTheDocument();
  });
});
