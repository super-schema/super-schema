import type { AiEngine } from "./types";

/** The server engine: no sessions, every run is one POST to /api/ai/complete, which builds the prompt from the task spec. */
export function createServerEngine(domainId: string, label: string): AiEngine {
  return {
    id: "server",
    label,
    async createTask(spec) {
      return {
        async run(input, schema, opts) {
          const response = await fetch("/api/ai/complete", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ domainId, system: spec.system, examples: spec.examples, input, schema }),
            signal: opts?.signal,
          });
          const body = (await response.json().catch(() => null)) as { text?: unknown; error?: unknown } | null;
          if (!response.ok || typeof body?.text !== "string") {
            throw new Error(typeof body?.error === "string" ? body.error : `AI server answered ${response.status}`);
          }
          return body.text;
        },
        dispose() {},
      };
    },
    dispose() {},
  };
}
