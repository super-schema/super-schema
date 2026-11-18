import { payloadHash } from "@/lib/deployments/artifact";
import { DeliveryError } from "@/lib/deployments/errors";
import type { ArtifactBundle, ArtifactFile, DeploymentMethod, PreparedPlan } from "@/lib/deployments/contracts";
import { canonicalCodegenId, codegenEntry } from "./catalog";
import type { CodegenEntry } from "./catalog";
import { isCodegenEnabled, parseTenantCodegen } from "./settings";
import type { GeneratorRunner, GeneratorRunOutput } from "./runner";
import { createSemaphore } from "./semaphore";
import { generatedLanguageDir } from "@/lib/repository-layout/paths";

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
 * plus a codegen manifest. All or nothing: any failure, cap or the shared budget fails the whole step.
 */
export async function generateCodeFiles(input: { bundle: ArtifactBundle; root: string; selection: Selection; runner: GeneratorRunner; sourceDateEpoch: number; budgetMs?: number }): Promise<{ files: ArtifactFile[]; validation: string[] }> {
  const { bundle, root, selection, runner, sourceDateEpoch } = input;
  if (!selection.length) return { files: [], validation: [] };
  const asyncapiYaml = bundle.files.find((f) => f.path === "asyncapi.yaml")?.content;
  if (asyncapiYaml === undefined) throw new DeliveryError("The published AsyncAPI YAML is missing; code cannot be generated");
  // generated/<language>/; generators sharing a language are told apart by their role, else their id.
  const languageCount = new Map<string, number>();
  for (const s of selection) languageCount.set(s.entry.language.toLowerCase(), (languageCount.get(s.entry.language.toLowerCase()) ?? 0) + 1);
  const dirs = selection.map((s) => (languageCount.get(s.entry.language.toLowerCase())! > 1
    ? generatedLanguageDir(s.entry.language, typeof s.options.role === "string" && s.options.role ? s.options.role : s.entry.id)
    : generatedLanguageDir(s.entry.language)));
  if (new Set(dirs).size !== dirs.length) throw new DeliveryError("Each code generator can be selected once");
  const deadline = Date.now() + (input.budgetMs ?? (Number(process.env.CODEGEN_PREVIEW_BUDGET_MS) || DEFAULT_BUDGET_MS));
  const finished = new Set<string>();
  const run = limit();
  const work = Promise.all(selection.map(({ entry, options, asyncapiYaml: prepared }) => run(async (): Promise<GeneratorRunOutput> => {
    if (Date.now() >= deadline) throw new DeliveryError(`${entry.label} timed out`);
    const output = await runner.run({ entry, options, asyncapiYaml: prepared ?? asyncapiYaml, sourceDateEpoch, deadline });
    finished.add(entry.id);
    return output;
  })));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeliveryError(`Code generation did not finish: ${selection.filter((s) => !finished.has(s.entry.id)).map((s) => s.entry.label).join(", ")}`)), Math.max(0, deadline - Date.now()));
  });
  work.catch(() => undefined); // A late failure after the budget fired must not surface as unhandled.
  let outputs: GeneratorRunOutput[];
  try { outputs = await Promise.race([work, budget]); } finally { clearTimeout(timer); }

  const totals = codegenTotals();
  const files: ArtifactFile[] = [], validation: string[] = [], manifest: CodegenManifest = { generators: [] };
  let bytes = 0;
  selection.forEach(({ entry, options }, i) => {
    const out = outputs[i], dir = dirs[i];
    for (const file of out.files) {
      bytes += Buffer.byteLength(file.content);
      files.push({ path: `${root}/${dir}/${file.path}`, content: file.content });
    }
    if (files.length > totals.maxFiles) throw new DeliveryError(`Generated code has more than ${totals.maxFiles.toLocaleString("en-US")} files; select fewer generators`);
    if (bytes > totals.maxBytes) throw new DeliveryError(`Generated code is more than ${Math.round(totals.maxBytes / MB)} MB; select fewer generators`);
    manifest.generators.push({ id: entry.id, label: entry.label, version: entry.version, options, dir, files: out.files.map((f) => ({ path: f.path, hash: payloadHash(f.content) })) });
    validation.push(`Generated ${out.files.length} ${out.files.length === 1 ? "file" : "files"} with ${entry.label} ${entry.version}`);
    for (const note of out.notes ?? []) validation.push(note);
    if (out.skippedBinary.length) validation.push(`Skipped ${out.skippedBinary.length} binary ${out.skippedBinary.length === 1 ? "file" : "files"} from ${entry.label}: ${out.skippedBinary.join(", ")}`);
  });
  files.push({ path: `${root}/${CODEGEN_MANIFEST}`, content: JSON.stringify(manifest, null, 2) + "\n" });
  return { files, validation };
}

/** Queue/execute guard: every generator a previewed event Git plan used must still be enabled for the tenant. */
export function assertCodegenStillEnabled(plan: PreparedPlan, method: DeploymentMethod, tenantRaw: unknown): void {
  if (method !== "git" || plan.bundle.subjectKind !== "event" || !plan.settings.codegen?.length) return;
  const settings = parseTenantCodegen(tenantRaw);
  for (const { generatorId: stored } of plan.settings.codegen) {
    // Plans previewed before generators were merged name the old ids.
    const generatorId = canonicalCodegenId(stored);
    if (!isCodegenEnabled(settings, generatorId)) throw new DeliveryError(`${codegenEntry(generatorId)?.label ?? generatorId} was disabled in tenant settings; create a new preview`);
  }
}
