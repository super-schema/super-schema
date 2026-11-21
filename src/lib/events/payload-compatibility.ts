// src/lib/events/payload-compatibility.ts
// Gap G4: the payload, key and headers of every message an event publish carries, checked against the same message in the previous
// RELEASED version with the format-native rules (src/lib/compatibility). Pure and client-safe: the publish service feeds it the two
// resolved specs and the effective mode; the publish preview and the dialog render what it returns.
//
// A message is compared only when both versions carry the same artifact (same format, same JSON Schema dialect). A message the new
// version drops is the bump classifier's business (a removed message is MAJOR there), not this check's.
import { checkCompatibility } from "@/lib/compatibility/check";
import { isCompatibilityFormat, type CompatibilityFormat, type CompatibilityMode, type CompatibilityReport, type SchemaBundle } from "@/lib/compatibility/types";
import type { ResolvedMessage, ResolvedTrait, SchemaArtifact } from "@/lib/event-specs/types";

export type PayloadSubject = "payload" | "key" | "headers" | "trait-headers";

export interface PayloadCompatibilityEntry {
  /** The message's key in the event document. */
  message: string;
  subject: PayloadSubject;
  /** The trait's name, for `trait-headers` only. */
  trait?: string;
  format: CompatibilityFormat;
  /** The previous RELEASED version the artifact was compared with ("2.1.0"). */
  previousLabel: string;
  report: CompatibilityReport;
}

/** The previous RELEASED version: its number, its label and its stored `resolvedSpec` (JSON, read defensively here). */
export interface PreviousReleaseSpec {
  sequence: number;
  label: string;
  resolvedSpec: unknown;
}

const FILE_NAMES: Record<CompatibilityFormat, string> = {
  avro: "message.avsc",
  "json-schema": "message.schema.json",
  protobuf: "message.proto",
};

/** One artifact as the single-file bundle the checkers read. Avro and JSON Schema are JSON objects; Protobuf is its source text. */
export function artifactBundle(artifact: SchemaArtifact): SchemaBundle | null {
  if (!isCompatibilityFormat(artifact.format)) return null;
  const content = typeof artifact.schema === "string" ? artifact.schema : JSON.stringify(artifact.schema);
  const path = FILE_NAMES[artifact.format];
  return { files: [{ path, content }], primaryFile: path };
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** The messages of a stored resolved spec, or none when it is not one (a legacy version has no `resolvedSpec`). */
function messagesOf(spec: unknown): ResolvedMessage[] {
  if (!isRecord(spec) || !Array.isArray(spec.messages)) return [];
  return spec.messages.filter(isRecord) as unknown as ResolvedMessage[];
}

/** The MESSAGE traits of a stored resolved spec, by id. */
function traitsOf(spec: unknown): Map<string, ResolvedTrait> {
  if (!isRecord(spec) || !Array.isArray(spec.traits)) return new Map();
  return new Map((spec.traits.filter(isRecord) as unknown as ResolvedTrait[]).map((t) => [t.id, t]));
}

const sameArtifact = (a: SchemaArtifact, b: SchemaArtifact) => a.format === b.format && (a.dialect ?? null) === (b.dialect ?? null);
const artifactsOf = (list: readonly SchemaArtifact[] | undefined) => (Array.isArray(list) ? list : []);

interface Pair {
  subject: PayloadSubject;
  trait?: string;
  candidate: SchemaArtifact;
  prior: SchemaArtifact;
}

/** The artifacts of one message the two versions share, paired by format and dialect. */
function pairsFor(current: ResolvedMessage, prior: ResolvedMessage, currentTraits: Map<string, ResolvedTrait>, priorTraits: Map<string, ResolvedTrait>): Pair[] {
  const pairs: Pair[] = [];
  const pairAll = (subject: PayloadSubject, candidates: readonly SchemaArtifact[], priors: readonly SchemaArtifact[], trait?: string) => {
    for (const candidate of candidates) {
      const match = priors.find((p) => sameArtifact(p, candidate));
      if (match) pairs.push({ subject, ...(trait !== undefined ? { trait } : {}), candidate, prior: match });
    }
  };
  pairAll("payload", artifactsOf(current.payloads), artifactsOf(prior.payloads));
  pairAll("key", artifactsOf(current.keys), artifactsOf(prior.keys));
  if (current.headers && prior.headers) pairAll("headers", [current.headers], [prior.headers]);
  // A message's trait headers (message traits set the headers of every message that uses them, CloudEvents for one).
  for (const ref of Array.isArray(current.traitRefs) ? current.traitRefs : []) {
    const t = currentTraits.get(ref);
    const before = priorTraits.get(ref);
    if (!t || !before || t.kind !== "MESSAGE" || !t.headers || !before.headers) continue;
    pairAll("trait-headers", [t.headers], [before.headers], t.name);
  }
  return pairs;
}

/**
 * The compatibility of every artifact a message shares with the previous release. `mode` is the effective policy mode: null means no
 * level sets one, which is advisory (checked against BACKWARD, never enforced). Entries come in the document's message order.
 */
export function payloadCompatibility(input: {
  current: unknown;
  previous: PreviousReleaseSpec | null;
  mode: CompatibilityMode | null;
}): PayloadCompatibilityEntry[] {
  const { previous } = input;
  if (!previous) return [];
  const enforced = input.mode !== null;
  const mode: CompatibilityMode = input.mode ?? "BACKWARD";
  const priorMessages = new Map(messagesOf(previous.resolvedSpec).map((m) => [m.id, m]));
  const priorTraits = traitsOf(previous.resolvedSpec);
  const currentTraits = traitsOf(input.current);
  const entries: PayloadCompatibilityEntry[] = [];
  for (const message of messagesOf(input.current)) {
    const prior = priorMessages.get(message.id);
    if (!prior) continue;
    for (const pair of pairsFor(message, prior, currentTraits, priorTraits)) {
      const candidate = artifactBundle(pair.candidate);
      const older = artifactBundle(pair.prior);
      if (!candidate || !older) continue;
      const report = checkCompatibility({
        format: pair.candidate.format as CompatibilityFormat,
        mode,
        enforced,
        candidate,
        previous: [{ version: previous.sequence, bundle: older }],
      });
      entries.push({
        message: message.id,
        subject: pair.subject,
        ...(pair.trait !== undefined ? { trait: pair.trait } : {}),
        format: pair.candidate.format as CompatibilityFormat,
        previousLabel: previous.label,
        report,
      });
    }
  }
  return entries;
}

/** The enforced entries that are incompatible: each one refuses a publish that does not bump MAJOR. */
export function blockingPayloadEntries(entries: readonly PayloadCompatibilityEntry[]): PayloadCompatibilityEntry[] {
  return entries.filter((e) => e.report.enforced && !e.report.compatible);
}

/** The advisory entries that are incompatible: a warning in the preview, never a refusal and never a bump change. */
export function advisoryPayloadEntries(entries: readonly PayloadCompatibilityEntry[]): PayloadCompatibilityEntry[] {
  return entries.filter((e) => !e.report.enforced && !e.report.compatible);
}

/** "payload", "key", "headers", or `headers of trait "CloudEvents"`. */
export function subjectText(entry: Pick<PayloadCompatibilityEntry, "subject" | "trait">): string {
  return entry.subject === "trait-headers" ? `headers of trait "${entry.trait ?? ""}"` : entry.subject;
}

const LISTED_FINDINGS = 3;

/** The breaking findings of one entry as "path: message" pairs, the first few and a count of the rest. */
export function describeFindings(entry: PayloadCompatibilityEntry): string {
  const breaking = entry.report.findings.filter((f) => f.severity === "breaking");
  const listed = breaking.slice(0, LISTED_FINDINGS).map((f) => `${f.path}: ${f.message}`);
  const more = breaking.length > LISTED_FINDINGS ? ` (+${breaking.length - LISTED_FINDINGS} more)` : "";
  return `${listed.join("; ")}${more}`;
}

/** The refusal of an enforced incompatible entry: names the message, the format and the findings, and suggests a MAJOR bump. */
export function payloadRefusalMessage(entry: PayloadCompatibilityEntry): string {
  return `Message "${entry.message}" ${subjectText(entry)} (${entry.format}) breaks the ${entry.report.mode} compatibility policy against v${entry.previousLabel}: ${describeFindings(entry)}. Publish as a MAJOR version to start a new compatibility group, or make the change compatible.`;
}

/** The advisory warning text of an incompatible entry that the policy does not enforce. */
export function payloadAdvisoryMessage(entry: PayloadCompatibilityEntry): string {
  return `Message "${entry.message}" ${subjectText(entry)} (${entry.format}) is not backward compatible with v${entry.previousLabel}: ${describeFindings(entry)}. Advisory only: publishing is not blocked.`;
}
