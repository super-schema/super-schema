import { spawn, type ChildProcess } from "node:child_process";

export type BoundedResult = { code: number | null; timedOut: boolean; stderrTail: string };

/**
 * Run an executable (argv, never a shell) in its own process group and SIGKILL the whole group when it exits, fails or
 * passes `deadline` (epoch ms), so grandchildren (Make, Python, a JVM) never outlive it. stdout is discarded; only the
 * last `stderrLimit` characters of stderr are kept.
 */
export function runBounded(executable: string, args: string[], opts: { cwd: string; env: Record<string, string | undefined>; deadline: number; stderrLimit?: number }): Promise<BoundedResult> {
  const limit = opts.stderrLimit ?? 2000;
  return new Promise((resolve) => {
    const child: ChildProcess = spawn(executable, args, { cwd: opts.cwd, env: opts.env as NodeJS.ProcessEnv, detached: process.platform !== "win32", stdio: ["ignore", "ignore", "pipe"] });
    let tail = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => { tail = (tail + chunk).slice(-limit); });
    let finished = false, exited = false;
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => finish(null, true), Math.max(0, opts.deadline - Date.now()));
    function killGroup() {
      if (child.pid && process.platform !== "win32") { try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ } }
      else child.kill("SIGKILL");
    }
    function finish(code: number | null, timedOut = false) {
      if (finished) return;
      finished = true; clearTimeout(timer); timer = undefined;
      killGroup();
      const done = () => resolve({ code, timedOut, stderrTail: tail });
      // On timeout, wait for the killed child to be reaped so no process outlives the call (bounded in case it never closes).
      if (!timedOut || exited) { done(); return; }
      const cap = setTimeout(done, 5000);
      child.once("exit", () => { clearTimeout(cap); done(); });
    }
    child.once("error", () => finish(null));
    child.once("exit", () => { exited = true; });
    child.once("close", (code: number | null) => finish(code));
  });
}
