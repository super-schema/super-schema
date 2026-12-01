import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { DeliveryError } from "@/lib/deployments/errors";
import { runBounded } from "@/lib/process/run-bounded";
import { CODEGEN_TOOLKIT_PARTS, type CodegenToolkitPart } from "./catalog";

/**
 * Installing code generators from the app (Admin › Code Generation › Code generators › Toolkit). The Docker image ships every part
 * preinstalled (CODEGEN_TOOLKIT=/opt/codegen); a source checkout installs the parts an administrator picks into ./data/codegen with
 * the same pinned script (scripts/install-codegen-toolkit.sh, skipping the parts not picked). The Node part needs npm at install
 * time; the Java part needs Maven at install time and a JRE 17+ to run.
 */
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const exists = (p: string, mode = constants.F_OK) => access(p, mode).then(() => true, () => false);

/**
 * The toolkit the app runs generators from: CODEGEN_TOOLKIT, else ./data/codegen of a source checkout. Set but blank means
 * no toolkit at all (the browser suite blanks it so a developer's install never changes what it sees).
 */
export function codegenToolkitPath(): string {
  const configured = process.env.CODEGEN_TOOLKIT;
  return configured === undefined ? path.resolve(process.cwd(), "data/codegen") : configured.trim();
}

/** Installing runs npm and Maven with network access on this server: allowed outside production, or when an operator opts in. */
export function codegenInstallAllowed(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.CODEGEN_ALLOW_INSTALL === "true";
}

/** What each part needs on PATH to install, and how errors name it. */
const PARTS: Record<CodegenToolkitPart, { tool: string; name: string; missingTool: string; skipFlag: string }> = {
  node: { tool: "npm", name: "the Node generators", missingTool: "Installing the Node generators needs npm on this server's PATH. Install Node.js, then try again.", skipFlag: "--skip-node" },
  java: { tool: "mvn", name: "the code generator", missingTool: "Installing the code generator needs Maven (mvn) on this server's PATH. Install Maven, then try again.", skipFlag: "--skip-zenwave" },
};
// npm settings an operator may point at a private registry; the rest of the server's environment stays out of the install.
const NPM_ENV = ["NPM_CONFIG_USERCONFIG", "NPM_CONFIG_REGISTRY", "NPM_CONFIG_CACHE", "npm_config_userconfig", "npm_config_registry", "npm_config_cache"];

let running: { key: string; promise: Promise<void> } | null = null;

/**
 * Install the chosen toolkit parts. A second request for the same parts shares the running install; a request for other parts
 * while one runs is refused, because both write into one toolkit folder.
 */
export function installCodegenToolkit(parts: readonly CodegenToolkitPart[]): Promise<void> {
  const wanted = CODEGEN_TOOLKIT_PARTS.filter((part) => parts.includes(part));
  if (!wanted.length) return Promise.reject(new DeliveryError("Choose what to install"));
  const key = wanted.join(",");
  if (running) return running.key === key ? running.promise : Promise.reject(new DeliveryError("Another install is running on this server; try again when it finishes"));
  const promise = doInstall(wanted).finally(() => { running = null; });
  running = { key, promise };
  return promise;
}

async function doInstall(parts: CodegenToolkitPart[]): Promise<void> {
  const what = parts.map((part) => PARTS[part].name).join(" and ");
  if (!codegenInstallAllowed()) throw new DeliveryError("Installing code generators is turned off on this server. Ask an operator to set CODEGEN_ALLOW_INSTALL=true or use the Docker image, which ships them.");
  const script = path.resolve(process.cwd(), "scripts/install-codegen-toolkit.sh");
  if (!(await exists(script, constants.X_OK))) throw new DeliveryError("This server has no install script. Use the Docker image, which ships the code generators, or run scripts/install-codegen-toolkit.sh from a source checkout.");
  const env: Record<string, string | undefined> = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8", JAVA_HOME: process.env.JAVA_HOME, MAVEN_OPTS: process.env.MAVEN_OPTS, M2_HOME: process.env.M2_HOME };
  for (const key of NPM_ENV) if (process.env[key] !== undefined) env[key] = process.env[key];
  for (const part of parts) {
    const check = await runBounded(PARTS[part].tool, ["-v"], { cwd: process.cwd(), env, deadline: Date.now() + 30_000 }).catch(() => ({ code: -1 }));
    if (check.code !== 0) throw new DeliveryError(PARTS[part].missingTool);
  }
  const toolkit = codegenToolkitPath();
  if (!toolkit) throw new DeliveryError("CODEGEN_TOOLKIT is set but blank on this server, so code generators are off; unset it or point it at a toolkit");
  if (!path.isAbsolute(toolkit)) throw new DeliveryError("CODEGEN_TOOLKIT must be an absolute path");
  const skip = CODEGEN_TOOLKIT_PARTS.filter((part) => !parts.includes(part)).map((part) => PARTS[part].skipFlag);
  const result = await runBounded(script, [toolkit, ...skip], { cwd: process.cwd(), env, deadline: Date.now() + INSTALL_TIMEOUT_MS });
  if (result.timedOut) throw new DeliveryError(`Installing ${what} timed out`);
  if (result.code !== 0) throw new DeliveryError(`Installing ${what} failed${result.stderrTail.trim() ? `: ${result.stderrTail.trim().slice(-1000)}` : ""}`);
}
