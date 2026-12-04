import type { AiEngine, AiTask, JsonSchema, NanoStatus, TaskSpec } from "./types";

export type { NanoStatus } from "./types";

/** Local view of the Chrome Prompt API; the only place that touches it. */
interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface NanoSession {
  clone(): Promise<NanoSession>;
  prompt(
    input: string,
    options: {
      responseConstraint?: JsonSchema;
      omitResponseConstraintInput?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<string>;
  destroy(): void;
}

interface NanoCreateOptions {
  initialPrompts?: PromptMessage[];
  expectedInputs: { type: "text"; languages: string[] }[];
  expectedOutputs: { type: "text"; languages: string[] }[];
  monitor?: (monitor: EventTarget) => void;
}

interface LanguageModelApi {
  availability(options: Omit<NanoCreateOptions, "initialPrompts" | "monitor">): Promise<string>;
  create(options: NanoCreateOptions): Promise<NanoSession>;
}

const LANGUAGES = {
  expectedInputs: [{ type: "text" as const, languages: ["en"] }],
  expectedOutputs: [{ type: "text" as const, languages: ["en"] }],
};

function getApi(): LanguageModelApi | null {
  const candidate = (globalThis as { LanguageModel?: unknown }).LanguageModel;
  if (
    candidate &&
    typeof (candidate as LanguageModelApi).availability === "function" &&
    typeof (candidate as LanguageModelApi).create === "function"
  ) {
    return candidate as LanguageModelApi;
  }
  return null;
}

export async function probeNano(): Promise<NanoStatus> {
  const api = getApi();
  if (!api) return { state: "unavailable", reason: "unsupported-browser" };
  try {
    const availability = await api.availability(LANGUAGES);
    switch (availability) {
      case "available":
        return { state: "available" };
      case "downloadable":
        return { state: "downloadable" };
      case "downloading":
        return { state: "downloading", progress: null };
      case "unavailable":
        return { state: "unavailable", reason: "device-ineligible" };
      default:
        return { state: "unavailable", reason: "error", detail: `unknown availability: ${String(availability)}` };
    }
  } catch (e) {
    return {
      state: "unavailable",
      reason: "error",
      detail: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Triggers and tracks the model download. Must be called from a user gesture. */
export async function startNanoDownload(onProgress: (fraction: number) => void): Promise<NanoStatus> {
  const api = getApi();
  if (!api) return { state: "unavailable", reason: "unsupported-browser" };
  try {
    const session = await api.create({
      ...LANGUAGES,
      monitor(m) {
        m.addEventListener("downloadprogress", (event) => {
          onProgress((event as Event & { loaded: number }).loaded);
        });
      },
    });
    session.destroy();
  } catch (e) {
    return {
      state: "unavailable",
      reason: "error",
      detail: e instanceof Error ? e.message : String(e),
    };
  }
  return probeNano();
}

function isQuotaExceeded(e: unknown): boolean {
  return (
    typeof e === "object" && e !== null && (e as { name?: unknown }).name === "QuotaExceededError"
  );
}

function contextOverflow(cause: unknown): Error {
  const err = new Error("Input exceeds the on-device model context window", { cause });
  err.name = "ContextOverflow";
  return err;
}

function buildInitialPrompts(spec: TaskSpec): PromptMessage[] {
  const prompts: PromptMessage[] = [{ role: "system", content: spec.system }];
  for (const ex of spec.examples) {
    prompts.push({ role: "user", content: ex.input }, { role: "assistant", content: ex.output });
  }
  return prompts;
}

export async function createNanoEngine(): Promise<AiEngine> {
  const status = await probeNano();
  const api = getApi();
  if (status.state !== "available" || !api) {
    throw new Error(`Gemini Nano is not available (${status.state})`);
  }
  const tasks = new Set<AiTask>();

  async function createTask(spec: TaskSpec): Promise<AiTask> {
    const open = () => api!.create({ ...LANGUAGES, initialPrompts: buildInitialPrompts(spec) });
    let base = await open();

    async function attempt(
      input: string,
      schema: JsonSchema,
      opts: { inlineSchema?: boolean; signal?: AbortSignal } | undefined,
    ): Promise<string> {
      const clone = await base.clone();
      try {
        return await clone.prompt(input, {
          responseConstraint: schema,
          omitResponseConstraintInput: opts?.inlineSchema === false,
          signal: opts?.signal,
        });
      } finally {
        clone.destroy();
      }
    }

    const task: AiTask = {
      async run(input, schema, opts) {
        try {
          return await attempt(input, schema, opts);
        } catch (e) {
          if (!isQuotaExceeded(e)) throw e;
        }
        const old = base;
        base = await open();
        old.destroy();
        try {
          return await attempt(input, schema, opts);
        } catch (e) {
          if (isQuotaExceeded(e)) throw contextOverflow(e);
          throw e;
        }
      },
      dispose() {
        base.destroy();
        tasks.delete(task);
      },
    };
    tasks.add(task);
    return task;
  }

  return {
    id: "nano",
    label: "On-device (Gemini Nano)",
    createTask,
    dispose() {
      for (const t of [...tasks]) t.dispose();
    },
  };
}
