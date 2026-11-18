import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { DeliveryError } from "@/lib/deployments/errors";
import { runBounded } from "@/lib/process/run-bounded";

/**
 * Installing the ZenWave generators from the app (Admin › Workflows › Code generation › Install). The Docker image ships them
 * preinstalled (CODEGEN_TOOLKIT=/opt/codegen); a source checkout installs them on demand into ./data/codegen with the same
 * pinned script (scripts/install-codegen-toolkit.sh --skip-node: the Node generators are not offered until verified).
 * Needs Maven at install time and a JRE 17+ to run.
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

/** Installing runs Maven with network access on this server: allowed outside production, or when an operator opts in. */
export function codegenInstallAllowed(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.CODEGEN_ALLOW_INSTALL === "true";
}

let running: Promise<void> | null = null;

/** Install the pinned ZenWave SDK classpath into the toolkit. Concurrent calls share one run. */
export function installZenwave(): Promise<void> {
  running ??= doInstall().finally(() => { running = null; });
  return running;
}

async function doInstall(): Promise<void> {
  if (!codegenInstallAllowed()) throw new DeliveryError("Installing code generators is turned off on this server. Ask an operator to set CODEGEN_ALLOW_INSTALL=true or use the Docker image, which ships them.");
  const script = path.resolve(process.cwd(), "scripts/install-codegen-toolkit.sh");
  if (!(await exists(script, constants.X_OK))) throw new DeliveryError("This server has no install script. Use the Docker image, which ships the code generator, or run scripts/install-codegen-toolkit.sh from a source checkout.");
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8", JAVA_HOME: process.env.JAVA_HOME, MAVEN_OPTS: process.env.MAVEN_OPTS, M2_HOME: process.env.M2_HOME };
  const mvn = await runBounded("mvn", ["-v"], { cwd: process.cwd(), env, deadline: Date.now() + 30_000 }).catch(() => ({ code: -1 }));
  if (mvn.code !== 0) throw new DeliveryError("Installing the code generator needs Maven (mvn) on this server's PATH. Install Maven, then try again.");
  const toolkit = codegenToolkitPath();
  if (!toolkit) throw new DeliveryError("CODEGEN_TOOLKIT is set but blank on this server, so code generators are off; unset it or point it at a toolkit");
  if (!path.isAbsolute(toolkit)) throw new DeliveryError("CODEGEN_TOOLKIT must be an absolute path");
  const result = await runBounded(script, [toolkit, "--skip-node"], { cwd: process.cwd(), env, deadline: Date.now() + INSTALL_TIMEOUT_MS });
  if (result.timedOut) throw new DeliveryError("Installing the code generator timed out");
  if (result.code !== 0) throw new DeliveryError(`Installing the code generator failed${result.stderrTail.trim() ? `: ${result.stderrTail.trim().slice(-1000)}` : ""}`);
}
