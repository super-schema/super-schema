import { payloadHash } from "@/lib/deployments/artifact";
import { DeliveryError } from "@/lib/deployments/errors";
import type { ArtifactBundle, ArtifactFile, DeploymentMethod, PreparedPlan } from "@/lib/deployments/contracts";
import { canonicalCodegenId, codegenEntry } from "./catalog";
import type { CodegenEntry } from "./catalog";
import { isCodegenEnabled, type CodeGeneratorSettings } from "./settings";
import type { GeneratorRunner, GeneratorRunOutput } from "./runner";
import { createSemaphore } from "./semaphore";
import { codegenOutputDirs } from "./output-dirs";

import { CODEGEN_DIR, CODEGEN_MANIFEST, type CodegenManifest } from "./plan-manifest";
export { CODEGEN_DIR, CODEGEN_MANIFEST, type CodegenManifest };
const MB = 1024 * 1024;
const DEFAULT_BUDGET_MS = 10 * 60 * 1000;

/** `asyncapiYaml`: a generator-specific prepared document (prepareCodegenDocument); otherwise the published YAML. */
type Selection = { entry: CodegenEntry; options: Record<string, string | boolean>; asyncapiYaml?: string }[];

export const codegenTotals = () => ({ maxFiles: Number(process.env.CODEGEN_MAX_FILES) || 3000, maxBytes: Number(process.env.CODEGEN_MAX_BYTES) || 40 * MB });

// Per process: bounds JVM/Node children on the app host across concurrent previews.
let limiter: { limit: number; run: ReturnType<typeof createSemaphore> } | null = null;
function limit() {
  const n = Math.max(1, Number(process.env.CODEGEN_CONCURRENCY) || 2);
  if (!limiter || limiter.limit !== n) limiter = { limit: n, run: createSemaphore(n) };
  return limiter.run;
}

/**
 * Run the selected generators on the frozen published AsyncAPI and return their files under `<root>/generated/<language>/`,
 * plus a codegen manifest. Each generator stands alone: one that fails (an error, its own limits, the shared budget, or the PR totals
 * it would exceed) is left out and named in `skipped` with why, and the others are kept. Only when every generator fails does it throw.
 */
export async function generateCodeFiles(input: { bundle: ArtifactBundle; root: string; selection: Selection; runner: GeneratorRunner; sourceDateEpoch: number; budgetMs?: number }): Promise<{ files: ArtifactFile[]; validation: string[]; skipped: string[] }> {
  const { bundle, root, selection, runner, sourceDateEpoch } = input;
  if (!selection.length) return { files: [], validation: [], skipped: [] };
  const asyncapiYaml = bundle.files.find((f) => f.path === "asyncapi.yaml")?.content;
  if (asyncapiYaml === undefined) throw new DeliveryError("The published AsyncAPI YAML is missing; code cannot be generated");
  // generated/<language>/; generators sharing a language are told apart by their role, else their id.
  const dirs = codegenOutputDirs(selection.map((s) => ({ id: s.entry.id, language: s.entry.language, options: s.options })));
  if (new Set(dirs).size !== dirs.length) throw new DeliveryError("Each code generator can be selected once");
  const deadline = Date.now() + (input.budgetMs ?? (Number(process.env.CODEGEN_PREVIEW_BUDGET_MS) || DEFAULT_BUDGET_MS));
  const run = limit();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeliveryError("did not finish within the code generation time budget")), Math.max(0, deadline - Date.now()));
  });
  budget.catch(() => undefined);
  type Outcome = { output: GeneratorRunOutput } | { reason: string };
  const reasonOf = (e: unknown, label: string) => {
    if (e instanceof DeliveryError) return e.message.startsWith(`${label} `) ? e.message.slice(label.length + 1) : e.message;
    console.error("[codegen] generator failed", label, e);
    return "an unexpected generator error";
  };
  let outcomes: Outcome[];
  try {
    outcomes = await Promise.all(selection.map(({ entry, options, asyncapiYaml: prepared }) => {
      const work = run(async (): Promise<GeneratorRunOutput> => {
        if (Date.now() >= deadline) throw new DeliveryError("did not finish within the code generation time budget");
        return runner.run({ entry, options, asyncapiYaml: prepared ?? asyncapiYaml, sourceDateEpoch, deadline });
      });
      work.catch(() => undefined); // A late failure after the budget fired must not surface as unhandled.
      return Promise.race([work, budget]).then((output): Outcome => ({ output }), (e: unknown): Outcome => ({ reason: reasonOf(e, entry.label) }));
    }));
  } finally { clearTimeout(timer); }

  const totals = codegenTotals();
  const files: ArtifactFile[] = [], validation: string[] = [], skipped: string[] = [], manifest: CodegenManifest = { generators: [] };
  let bytes = 0;
  selection.forEach(({ entry, options }, i) => {
    const outcome = outcomes[i], dir = dirs[i];
    const skip = (reason: string) => { skipped.push(`${entry.label} (${reason})`); validation.push(`Skipped ${entry.label}: ${reason}; its code is not in this PR`); };
    if ("reason" in outcome) { skip(outcome.reason); return; }
    const out = outcome.output;
    const size = out.files.reduce((n, f) => n + Buffer.byteLength(f.content), 0);
    // The PR totals: a generator that would push past them is left out; the ones before it stay.
    if (files.length + out.files.length > totals.maxFiles) { skip(`more than ${totals.maxFiles.toLocaleString("en-US")} generated files in this PR with it; select fewer generators`); return; }
    if (bytes + size > totals.maxBytes) { skip(`more than ${Math.round(totals.maxBytes / MB)} MB of generated code in this PR with it; select fewer generators`); return; }
    bytes += size;
    for (const file of out.files) files.push({ path: `${root}/${dir}/${file.path}`, content: file.content });
    manifest.generators.push({ id: entry.id, label: entry.label, version: entry.version, options, dir, files: out.files.map((f) => ({ path: f.path, hash: payloadHash(f.content) })) });
    validation.push(`Generated ${out.files.length} ${out.files.length === 1 ? "file" : "files"} with ${entry.label} ${entry.version}`);
    for (const note of out.notes ?? []) validation.push(note);
    if (out.skippedBinary.length) validation.push(`Skipped ${out.skippedBinary.length} binary ${out.skippedBinary.length === 1 ? "file" : "files"} from ${entry.label}: ${out.skippedBinary.join(", ")}`);
  });
  if (!manifest.generators.length) throw new DeliveryError(skipped.join("; "));
  files.push({ path: `${root}/${CODEGEN_MANIFEST}`, content: JSON.stringify(manifest, null, 2) + "\n" });
  return { files, validation, skipped };
}

/** Queue/execute guard: every generator a previewed event Git plan used must still be enabled in the platform settings. */
export function assertCodegenStillEnabled(plan: PreparedPlan, method: DeploymentMethod, settings: CodeGeneratorSettings): void {
  if (method !== "git" || plan.bundle.subjectKind !== "event" || !plan.settings.codegen?.length) return;
  for (const { generatorId: stored } of plan.settings.codegen) {
    // Plans previewed before generators were merged name the old ids.
    const generatorId = canonicalCodegenId(stored);
    if (!isCodegenEnabled(settings, generatorId)) throw new DeliveryError(`${codegenEntry(generatorId)?.label ?? generatorId} was disabled in code generation settings; create a new preview`);
  }
}
