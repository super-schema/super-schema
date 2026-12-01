import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/process/run-bounded", () => ({ runBounded: h.run }));
import { installCodegenToolkit } from "@/lib/codegen/install";

const ok = { code: 0, timedOut: false, stderrTail: "" };
const scriptCall = () => h.run.mock.calls.find(([exe]) => String(exe).endsWith("install-codegen-toolkit.sh"));

describe("installCodegenToolkit", () => {
  beforeEach(() => {
    h.run.mockReset().mockResolvedValue(ok);
    vi.stubEnv("CODEGEN_TOOLKIT", "/opt/codegen-test");
    vi.stubEnv("NODE_ENV", "test");
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("installs only the Node part, checking npm and skipping ZenWave", async () => {
    await installCodegenToolkit(["node"]);
    expect(h.run.mock.calls.map(([exe]) => exe)).toContain("npm");
    expect(h.run.mock.calls.map(([exe]) => exe)).not.toContain("mvn");
    expect(scriptCall()![1]).toEqual(["/opt/codegen-test", "--skip-zenwave"]);
  });

  it("installs only the Java part, checking Maven and skipping Node", async () => {
    await installCodegenToolkit(["java"]);
    expect(h.run.mock.calls.map(([exe]) => exe)).toContain("mvn");
    expect(scriptCall()![1]).toEqual(["/opt/codegen-test", "--skip-node"]);
  });

  it("installs both parts in one run", async () => {
    await installCodegenToolkit(["java", "node"]);
    expect(scriptCall()![1]).toEqual(["/opt/codegen-test"]);
  });

  it("names the missing install tool", async () => {
    h.run.mockImplementation(async (exe: string) => (exe === "npm" ? { code: 127, timedOut: false, stderrTail: "" } : ok));
    await expect(installCodegenToolkit(["node"])).rejects.toThrow("Installing the Node generators needs npm on this server's PATH");
    expect(scriptCall()).toBeUndefined();
  });

  it("reports a failed install with the script's error", async () => {
    h.run.mockImplementation(async (exe: string) => (String(exe).endsWith(".sh") ? { code: 1, timedOut: false, stderrTail: "npm error 403 Forbidden" } : ok));
    await expect(installCodegenToolkit(["node"])).rejects.toThrow("Installing the Node generators failed: npm error 403 Forbidden");
  });

  it("shares a running install of the same parts and refuses a different one", async () => {
    let finish!: () => void;
    h.run.mockImplementation((exe: string) => (String(exe).endsWith(".sh") ? new Promise((resolve) => { finish = () => resolve(ok); }) : Promise.resolve(ok)));
    const first = installCodegenToolkit(["node"]);
    expect(installCodegenToolkit(["node"])).toBe(first);
    await expect(installCodegenToolkit(["java"])).rejects.toThrow("Another install is running");
    await vi.waitFor(() => expect(scriptCall()).toBeDefined());
    finish();
    await first;
  });

  it("refuses an empty choice and a production server without opt-in", async () => {
    await expect(installCodegenToolkit([])).rejects.toThrow("Choose what to install");
    vi.stubEnv("NODE_ENV", "production");
    await expect(installCodegenToolkit(["node"])).rejects.toThrow("turned off on this server");
  });
});
