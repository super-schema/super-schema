import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGitOpsDevelopmentAuth, GitOpsConfigSchema, requiredGitOpsSetupFields, applyGitOpsEnvironment } from "@/lib/gitops/config.mjs";
const h = vi.hoisted(() => ({ user: vi.fn(), app: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { user: { findUnique: h.user }, gitProviderApp: { findUnique: h.app } } }));
import { GitHubProvider } from "@/lib/gitops/provider";
import { developmentGitHubIdentity, installationProvider, userProvider } from "@/services/gitops/settings";

const env = () => ({
  NODE_ENV: "development", AUTH_URL: "http://localhost:3000", GITOPS_AUTH_MODE: "development-token",
  GITOPS_DEV_TOKEN: "never-echo-this-token", GITOPS_DEV_LOGIN: "test_author",
  GITOPS_DEV_OPERATOR_EMAIL: "author@example.test", GITOPS_DEV_TENANT_ID: "tenant",
  GITOPS_DEV_REPOSITORY: "https://github.com/owner/repo",
});
const binding = { tenantId: "tenant", repositoryUrl: "https://github.com/owner/repo", installationId: "0" };
beforeEach(() => {
  vi.clearAllMocks();
  for (const [key, value] of Object.entries(env())) vi.stubEnv(key, value);
  h.user.mockResolvedValue({ email: "author@example.test", disabledAt: null });
  h.app.mockResolvedValue(null);
  vi.spyOn(GitHubProvider.prototype, "actor").mockResolvedValue({ id: 123, login: "test_author", type: "User" });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("explicit development GitHub credentials", () => {
  it("is off by default even when a token is present", () => {
    expect(getGitOpsDevelopmentAuth({ GITOPS_DEV_TOKEN: "secret" })).toBeNull();
  });
  it.each(["production", "test", ""])("rejects %s before creating a provider", async (mode) => {
    vi.stubEnv("NODE_ENV", mode);
    await expect(installationProvider(binding)).rejects.toThrow("NODE_ENV=development");
    expect(GitHubProvider.prototype.actor).not.toHaveBeenCalled();
    expect(h.app).not.toHaveBeenCalled();
  });
  it.each(["https://app.example.com", "http://localhost.evil.example"])("rejects a nonlocal application %s", (AUTH_URL) => {
    expect(() => getGitOpsDevelopmentAuth({ ...env(), AUTH_URL })).toThrow("loopback");
  });
  it.each(["https://git.example.com/owner/repo", "https://github.com.evil.example/owner/repo", "https://user:pass@github.com/owner/repo", "https://github.com/owner/repo?token=secret"])("rejects an unapproved repository URL %s", (GITOPS_DEV_REPOSITORY) => {
    expect(() => getGitOpsDevelopmentAuth({ ...env(), GITOPS_DEV_REPOSITORY })).toThrow("one GitHub.com repository");
  });
  it("does not require a fictional installation in development configuration", () => {
    const config = GitOpsConfigSchema.parse({ github: { auth: "development-token", development: { login: "test_author" } }, repository: { url: binding.repositoryUrl }, scope: { tenantId: "tenant", operatorEmail: "author@example.test" } });
    expect(requiredGitOpsSetupFields(config)).toEqual([]);
    const environment: Record<string, string | undefined> = { NODE_ENV: "development", GITOPS_DEV_TOKEN: "secret" };
    applyGitOpsEnvironment({ config, directory: process.cwd(), filePath: "fixture.yaml" }, environment);
    expect(getGitOpsDevelopmentAuth(environment)).toMatchObject({ login: "test_author", tenantId: "tenant", repositoryUrl: binding.repositoryUrl });
  });
  it("uses the same real provider for synchronization and the authorized author's PRs", async () => {
    expect(await installationProvider(binding)).toBeInstanceOf(GitHubProvider);
    expect(await userProvider(binding, "author")).toBeInstanceOf(GitHubProvider);
    expect(h.app).not.toHaveBeenCalled();
  });
  it.each([
    { ...binding, tenantId: "other" },
    { ...binding, repositoryUrl: "https://github.com/owner/other" },
    { repositoryUrl: binding.repositoryUrl, installationId: "0" },
  ])("rejects bindings outside the configured scope", async (candidate) => {
    await expect(installationProvider(candidate)).rejects.toThrow("restricted");
    expect(GitHubProvider.prototype.actor).not.toHaveBeenCalled();
  });
  it("rejects a different application user before sending credentials to GitHub", async () => {
    h.user.mockResolvedValue({ email: "other@example.test", disabledAt: null });
    await expect(userProvider(binding, "other")).rejects.toThrow("configured development operator");
    expect(GitHubProvider.prototype.actor).not.toHaveBeenCalled();
  });
  it("does not link a disabled operator or another tenant", async () => {
    h.user.mockResolvedValue({ email: "author@example.test", disabledAt: new Date() });
    expect(await developmentGitHubIdentity("author", "tenant")).toBeNull();
    expect(await developmentGitHubIdentity("author", "other")).toBeNull();
  });
  it("rejects a token belonging to a different GitHub account without echoing it", async () => {
    vi.mocked(GitHubProvider.prototype.actor).mockResolvedValue({ id: 999, login: "different", type: "User" });
    await expect(userProvider(binding, "author")).rejects.toThrow("different account");
    await expect(userProvider(binding, "author")).rejects.not.toThrow("never-echo-this-token");
  });
  it("retains the App requirement when development authentication is off", async () => {
    vi.stubEnv("GITOPS_AUTH_MODE", "github-app");
    await expect(installationProvider(binding)).rejects.toThrow("Configure the GitHub App");
  });
});
