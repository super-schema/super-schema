export type JsonSchema = Record<string, unknown>;

export interface TaskSpec {
  id: string;
  system: string;
  examples: { input: string; output: string }[];
}

export interface AiTask {
  run(
    input: string,
    schema: JsonSchema,
    opts?: { inlineSchema?: boolean; signal?: AbortSignal },
  ): Promise<string>;
  dispose(): void;
}

export interface AiEngine {
  id: "nano" | "server";
  label: string;
  createTask(spec: TaskSpec): Promise<AiTask>;
  dispose(): void;
}

export type NanoStatus =
  | { state: "available" }
  | { state: "downloadable" }
  | { state: "downloading"; progress: number | null }
  | {
      state: "unavailable";
      reason: "unsupported-browser" | "device-ineligible" | "error";
      detail?: string;
    };
