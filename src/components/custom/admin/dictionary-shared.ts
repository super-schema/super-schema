import { CLASS_SCALE } from "@/lib/classification-scale";

/** The result of a dictionary action as the page reads it: the data, or the message to show. */
export type Answer = { data: unknown } | { error: string };

/** Runs a dictionary write, shows its error and reloads the page on success. Resolves to whether it succeeded. */
export type Run = (c: () => Promise<Answer>) => Promise<boolean>;

/** A tenant-wide removal waiting for the admin's confirmation. */
export interface PendingConfirm {
  title: string;
  description: string;
  confirmLabel: string;
  action: () => Promise<Answer>;
}

export function parseJson(text: string): { value?: unknown; error?: string } {
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Invalid JSON" };
  }
}

/** "Class 2 — PII" for a standard level; "FINANCIAL (Class 2)" for a custom one. */
export function levelOptionLabel(level: { name: string; classNumber: number }): string {
  const standard = CLASS_SCALE.find((c) => c.level === level.name.toUpperCase());
  return standard ? `Class ${standard.classNumber} — ${standard.label}` : `${level.name} (Class ${level.classNumber})`;
}

/** The classification levels the Fields form offers when the page did not load its own. */
export const STANDARD_LEVELS = CLASS_SCALE.map((c) => ({ name: c.level as string, classNumber: c.classNumber as number }));
