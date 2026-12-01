import type { ArtifactFile } from "@/lib/deployments/contracts";
import type { CodegenEntry } from "./catalog";
import { codegenToolkitPath } from "./install";
import { LocalGeneratorRunner } from "./local-runner";

export type GeneratorRunInput = { entry: CodegenEntry; options: Record<string, string | boolean>; asyncapiYaml: string; sourceDateEpoch: number; deadline: number };
/** `notes`: what the run left out and why (e.g. a step a contract without operations does not need), shown in the preview. */
export type GeneratorRunOutput = { files: ArtifactFile[]; skippedBinary: string[]; notes?: string[] };
/** `installable`: missing, and Install (Admin › Code Generation › Code generators) can fetch its toolkit part on this server. */
export type GeneratorAvailability = Record<string, { available: boolean; reason?: string; installable?: boolean }>;

/** Runs pinned generators. Local today; a remote runner service can implement the same interface later. */
export interface GeneratorRunner {
  availability(ids: string[]): Promise<GeneratorAvailability>;
  run(input: GeneratorRunInput): Promise<GeneratorRunOutput>;
}

let override: GeneratorRunner | null = null;
let local: LocalGeneratorRunner | null = null;

export function getGeneratorRunner(): GeneratorRunner {
  if (override) return override;
  const toolkit = codegenToolkitPath() || undefined;
  if (!local || local.toolkit !== toolkit) local = new LocalGeneratorRunner(toolkit);
  return local;
}

/** Tests only: replace the runner (pass null to restore). */
export function setGeneratorRunnerForTests(runner: GeneratorRunner | null) { override = runner; }
