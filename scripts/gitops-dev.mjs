import { execFileSync, spawn } from "node:child_process";
import { config as dotenv } from "dotenv";
import { applyGitOpsEnvironment, loadGitOpsConfig, requiredGitOpsSetupFields } from "../src/lib/gitops/config.mjs";

async function main() {
  const [command = "dev", ...args] = process.argv.slice(2);
  if (["help", "--help", "-h"].includes(command)) {
    console.log("gitops:dev [check|validate|apply|dev|worker]\nUses only the named GitHub.com CLI account. Credentials stay in the child process environment.");
    return;
  }
  if (!["check", "validate", "apply", "dev", "worker"].includes(command) || (args.length && command !== "dev"))
    throw new Error("Use check, validate, apply, dev, or worker");
  dotenv({ path: ".env.local", quiet: true });
  dotenv({ quiet: true });
  if (process.env.NODE_ENV && process.env.NODE_ENV !== "development")
    throw new Error("gitops:dev requires NODE_ENV=development");
  process.env.NODE_ENV = "development";
  const loaded = loadGitOpsConfig({ required: true });
  if (loaded.config.github.auth !== "development-token")
    throw new Error("Set github.auth: development-token in gitops.config.yaml");
  process.env.GITOPS_CONFIG_FILE = loaded.filePath;
  if (command !== "validate") {
    const missing = requiredGitOpsSetupFields(loaded.config);
    if (missing.length) throw new Error(`Complete configuration fields: ${missing.join(", ")}`);
    const env = { ...process.env };
    // Ambient tokens must never override selection of the named keyring account.
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST"])
      delete env[name];
    let token;
    try {
      token = execFileSync("gh", ["auth", "token", "--hostname", "github.com", "--user", loaded.config.github.development.login], {
        env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000,
      }).trim();
    } catch {
      throw new Error("Could not read the named GitHub.com CLI credential. Run gh auth login --hostname github.com first.");
    }
    if (!token) throw new Error("The named GitHub.com CLI account has no credential");
    process.env[loaded.config.github.development.tokenEnv] = token;
    applyGitOpsEnvironment(loaded);
    const response = await fetch("https://api.github.com/user", {
      headers: { Authorization: `Bearer ${token}`, "User-Agent": "SuperSchema-GitOps-Dev" },
      signal: AbortSignal.timeout(15000), redirect: "error",
    });
    if (!response.ok) throw new Error("GitHub rejected the named development credential");
    const actor = await response.json();
    if (actor.type !== "User" || actor.login?.toLowerCase() !== loaded.config.github.development.login.toLowerCase())
      throw new Error("The GitHub credential belongs to a different account");
    console.log(`Development GitOps uses GitHub.com @${actor.login} for ${loaded.config.repository.url}`);
    if (command === "check") return;
  }
  const commands = {
    validate: ["gitops:config", "--", "validate"],
    apply: ["gitops:config", "--", "apply"],
    worker: ["gitops:worker"],
    dev: ["dev", "--", "--hostname", "127.0.0.1", ...args],
  };
  const child = spawn("npm", ["run", ...commands[command]], { stdio: "inherit", env: process.env });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => child.kill(signal));
  child.on("error", () => { console.error("Could not start the GitOps development command"); process.exitCode = 1; });
  child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
