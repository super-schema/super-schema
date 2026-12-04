// src/lib/events/document/bump.ts
// Event-level bump rules (spec 2026-10-15-events-self-contained-design §5). Pure — client-safe.
// Reuses the Message / Event Spec building blocks (`comparePin`, `compareTraitHeaders`, `decide`) from `../bump-rules`.
import { boxNames } from "./channel-protocols";
import { comparePin, compareTraitHeaders, decide, stableStringify, type BumpDecision, type BumpTraitHeadersPin } from "@/lib/events/bump-rules";
import type { JsonObject, PayloadFormat } from "@/lib/event-specs/types";
import { cloudEventsSegment } from "@/lib/event-specs/cloudevents";
import { describeHeaderSource, splitHeaderSources, type HeaderSource, type HeaderSources } from "@/lib/events/header-sources";
import type { EntityPin, ResolvedPin } from "@/lib/events/types";
/** A format change is a change of representation, whatever version each is generated in: named without the version. */
const FORMAT_NAMES: Record<PayloadFormat, string> = { avro: "Avro", "json-schema": "JSON Schema", protobuf: "Protobuf" };
import { isLibraryTrait, type DocComponents, type DocOperation, type DocTrait, type EventDocument } from "./types";

/** What a pinned entityVersionId identifies. */
export type EventBumpPinFact = Omit<ResolvedPin, "entityVersionId">; // { entityId, entityName, label, major }

export interface EventBumpSide {
  doc: EventDocument;
  /** facts per pinned entityVersionId (every pin in the doc must have one when it is non-null) */
  pins: Readonly<Record<string, EventBumpPinFact>>;
  /** per library trait id: its frozen headers pin (null = none) */
  libraryHeaders: Readonly<Record<string, BumpTraitHeadersPin | null>>;
  /** per external-ref eventVersionId: the referenced version's major number */
  externalMajors: Readonly<Record<string, number>>;
  /** per library trait id: its header value sources (from the frozen trait's `x-header-sources`); absent = none */
  librarySources?: Readonly<Record<string, HeaderSources>>;
  /**
   * The EFFECTIVE representation of each message, by message key (`effectiveRepresentationFormats`: the message's own choice, else
   * the channel's explicit format, else its entity's recorded format, else the protocol default). A message present on both sides
   * whose effective format differs is MAJOR. Absent = unknown: a changed `message.representation` then fails closed as MAJOR.
   */
  representations?: Readonly<Record<string, PayloadFormat>>;
}

interface Ctx {
  prev: EventBumpSide;
  next: EventBumpSide;
  major: string[];
  minor: string[];
  /** Documentation-only findings (spec 2026-11-02-gitops-storage-design §7: a documentation or example correction that preserves validity). */
  patch: string[];
}

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
/** Document keys are user input: never read a prototype member through a lookup record. */
const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined);
const byKey = <T extends { key: string }>(items: readonly T[]): Map<string, T> => new Map(items.map((item) => [item.key, item]));
const withoutOrigin = (item: object): object => Object.fromEntries(Object.entries(item).filter(([name]) => name !== "origin"));

/**
 * The AsyncAPI documentation members of an operation, channel, message or server: human-readable text and links that never change
 * what goes over the wire or how it is decoded. Edits confined to them are PATCH.
 */
const DOC_KEYS: readonly string[] = ["title", "summary", "description", "tags", "externalDocs"];
/** Splits an object's members into those named in `keys` (`docs`) and the rest. */
const partition = (item: object, keys: readonly string[]): { docs: object; rest: object } => {
  const entries = Object.entries(item);
  return { docs: Object.fromEntries(entries.filter(([name]) => keys.includes(name))), rest: Object.fromEntries(entries.filter(([name]) => !keys.includes(name))) };
};
const docsOf = (item: object): object => partition(item, DOC_KEYS).docs;
/** Members of `from` that `other` lacks, in `from`'s order. */
const missingFrom = (from: readonly string[], other: readonly string[]): string[] => {
  const present = new Set(other);
  return [...new Set(from)].filter((key) => !present.has(key));
};
const channelText = (key: string | undefined) => (key === undefined ? "(none)" : `"${key}"`);

/** Message lists compare as sets (order is not a change). `where` completes "removed from …" / "added to …". */
function compareKeyList(c: Ctx, where: string, prev: readonly string[], next: readonly string[]): void {
  for (const key of missingFrom(prev, next)) c.major.push(`Message "${key}" removed from ${where}`);
  for (const key of missingFrom(next, prev)) c.minor.push(`Message "${key}" added to ${where}`);
}

/** The facts behind a pin. `null` = no pin or an unpinned one; `undefined` = a pinned version nobody supplied facts for. */
function pinFacts(side: EventBumpSide, pin: EntityPin | undefined): ResolvedPin | null | undefined {
  if (!pin || pin.entityVersionId === null) return null;
  const facts = own(side.pins, pin.entityVersionId);
  return facts ? { ...facts, entityVersionId: pin.entityVersionId } : undefined;
}

function comparePinRole(c: Ctx, role: string, prev: EntityPin | undefined, next: EntityPin | undefined): void {
  if (prev?.entityId === next?.entityId && prev?.entityVersionId === next?.entityVersionId) return; // the very same pin
  const before = pinFacts(c.prev, prev);
  const after = pinFacts(c.next, next);
  if (before === undefined || after === undefined) {
    c.major.push(`${role}: entity version facts unavailable (treated as breaking)`); // fail closed: a moved pin we cannot read
    return;
  }
  // `comparePin` calls a newly added pin MINOR (D6, whole-Message rule); at event level spec §5 makes any added pin MAJOR.
  if (!before && after) {
    c.major.push(`${role} added: ${after.entityName} v${after.label}`);
    return;
  }
  comparePin(role, before, after, c.major, c.minor);
}

/** Everything about an operation that is neither its wire contract (action, channel, messages, reply routing), its trait list nor its documentation. */
const operationDetails = (o: DocOperation) => ({ security: o.security, bindings: o.bindings });

function compareOperations(c: Ctx): void {
  const nextOps = byKey(c.next.doc.operations);
  const prevOps = byKey(c.prev.doc.operations);
  for (const p of c.prev.doc.operations) {
    const n = nextOps.get(p.key);
    if (!n) {
      c.major.push(`Operation "${p.key}" removed`);
      continue;
    }
    if (p.action !== n.action) c.major.push(`Operation "${p.key}" action changed from ${p.action} to ${n.action}`);
    if (p.channelKey !== n.channelKey) c.major.push(`Operation "${p.key}" moved from channel "${p.channelKey}" to "${n.channelKey}"`);
    compareKeyList(c, `operation "${p.key}"`, p.messageKeys, n.messageKeys);
    if (p.reply && !n.reply) c.major.push(`Operation "${p.key}" reply removed`);
    else if (!p.reply && n.reply) c.minor.push(`Operation "${p.key}" reply added`);
    else if (p.reply && n.reply) {
      if (p.reply.channelKey !== n.reply.channelKey) {
        c.major.push(`Operation "${p.key}" reply moved from channel ${channelText(p.reply.channelKey)} to ${channelText(n.reply.channelKey)}`);
      }
      compareKeyList(c, `the reply of operation "${p.key}"`, p.reply.messageKeys ?? [], n.reply.messageKeys ?? []);
      if (!same(p.reply.address, n.reply.address)) c.minor.push(`Operation "${p.key}" reply address changed`);
    }
    for (const key of missingFrom(p.traitKeys, n.traitKeys)) c.minor.push(`Operation "${p.key}" trait "${key}" removed`);
    for (const key of missingFrom(n.traitKeys, p.traitKeys)) c.minor.push(`Operation "${p.key}" trait "${key}" added`);
    if (!same(operationDetails(p), operationDetails(n))) c.minor.push(`Operation "${p.key}" details changed`);
    if (!same(docsOf(p), docsOf(n))) c.patch.push(`Operation "${p.key}" documentation changed`);
    if (!same(p.extensions, n.extensions)) c.patch.push(`Operation "${p.key}" extensions changed`);
  }
  for (const n of c.next.doc.operations) if (!prevOps.has(n.key)) c.minor.push(`Operation "${n.key}" added`);
}

type ChannelDoc = EventDocument["channels"][number];
type BoxDoc = ChannelDoc["protocols"][number];
/** Everything about a box that is neither its wire contract (address, protocol) nor documentation. */
const boxDetails = (b: BoxDoc) => ({ serverKeys: [...b.serverKeys].sort(), bindings: b.bindings, parameters: b.parameters });

/**
 * The boxes of a channel, compared by box name (`kafka`, `pulsar`, `kafka-2`): each is a published channel. A removed box (or one
 * whose protocol changed, which renames it) is MAJOR; a changed address is MAJOR (R78: the consumer-visible contract); an added box
 * is MINOR; servers, bindings and parameters are MINOR.
 */
function compareBoxes(c: Ctx, key: string, prev: BoxDoc[], next: BoxDoc[]): void {
  const prevNames = boxNames(prev);
  const nextNames = boxNames(next);
  const nextByName = new Map(nextNames.map((name, i) => [name, next[i]]));
  prevNames.forEach((name, i) => {
    const p = prev[i];
    const n = nextByName.get(name);
    if (!n) { c.major.push(`Channel "${key}" no longer flows on ${name}`); return; }
    if (p.address !== n.address) c.major.push(`Channel "${key}" ${name} address changed from "${p.address ?? "(none)"}" to "${n.address ?? "(none)"}"`);
    if (!same(boxDetails(p), boxDetails(n))) c.minor.push(`Channel "${key}" ${name} details changed`);
  });
  for (const name of nextNames) if (!prevNames.includes(name)) c.minor.push(`Channel "${key}" now also flows on ${name}`);
}

function compareChannels(c: Ctx): void {
  const nextChannels = byKey(c.next.doc.channels);
  const prevChannels = byKey(c.prev.doc.channels);
  for (const p of c.prev.doc.channels) {
    const n = nextChannels.get(p.key);
    if (!n) {
      c.major.push(`Channel "${p.key}" removed`);
      continue;
    }
    compareKeyList(c, `channel "${p.key}"`, p.messageKeys, n.messageKeys);
    // R78: the channel's address and wire profile are the consumer-visible contract.
    compareBoxes(c, p.key, p.protocols, n.protocols);
    if (p.format !== n.format) {
      // An explicit format is optional (absent = Auto). Between two explicit formats it is the wire contract; switching to or from
      // Auto only matters through what each message ends up as, which the effective representations say — unless they are unknown.
      if (p.format !== undefined && n.format !== undefined) c.major.push(`Channel "${p.key}" format changed from ${p.format} to ${n.format}`);
      else if (!c.prev.representations || !c.next.representations) c.major.push(`Channel "${p.key}" format changed from ${p.format ?? "(auto)"} to ${n.format ?? "(auto)"}`);
    } else if (p.formatDialect !== n.formatDialect) {
      c.major.push(`Channel "${p.key}" formatDialect changed from ${p.formatDialect ?? "(none)"} to ${n.formatDialect ?? "(none)"}`);
    }
    if (!same(docsOf(p), docsOf(n))) c.patch.push(`Channel "${p.key}" documentation changed`);
    if (!same(p.extensions, n.extensions)) c.patch.push(`Channel "${p.key}" extensions changed`);
  }
  for (const n of c.next.doc.channels) if (!prevChannels.has(n.key)) c.minor.push(`Channel "${n.key}" added`);
}

type MessageDoc = EventDocument["messages"][number];

/**
 * A changed EFFECTIVE representation is MAJOR: consumers decode the payload with it. Compared only for a message present on both
 * sides, and only through the effective formats both sides supply; without them the message's own `representation` is all there is
 * to compare, and a change there fails closed.
 */
function compareRepresentation(c: Ctx, p: MessageDoc, n: MessageDoc): void {
  const before = c.prev.representations ? own(c.prev.representations, p.key) : undefined;
  const after = c.next.representations ? own(c.next.representations, n.key) : undefined;
  if (before !== undefined && after !== undefined) {
    if (before !== after) c.major.push(`Message "${p.key}": representation ${FORMAT_NAMES[before]} → ${FORMAT_NAMES[after]}`);
    return;
  }
  if (p.representation !== n.representation) c.major.push(`Message "${p.key}": representation changed (effective formats unavailable, treated as breaking)`);
}

const sourceText = (s: HeaderSource | undefined) => (s ? describeHeaderSource(s) : "caller");
/** One patch reason per header whose source differs; `label` completes e.g. `Trait "T"`. */
function compareSources(c: Ctx, label: string, prev: HeaderSources, next: HeaderSources): void {
  for (const name of [...new Set([...Object.keys(prev), ...Object.keys(next)])]) {
    const before = own(prev, name);
    const after = own(next, name);
    if (same(before, after)) continue;
    c.patch.push(`${label}: header "${name}" source ${sourceText(before)} → ${sourceText(after)}`);
  }
}

/** A trait's header sources: a library trait's from the side's facts, an inline trait's from its spec. */
function traitSources(side: EventBumpSide, trait: DocTrait): HeaderSources {
  if (isLibraryTrait(trait)) return (side.librarySources && own(side.librarySources, trait.libraryTraitId)) || {};
  return splitHeaderSources(trait.spec as JsonObject, "").sources;
}

/**
 * What the CloudEvents `type` value of a message is determined by, or undefined when no default sets it: the effective source of
 * the header `type` (message override, else the last trait in `traitKeys` order that sets one). Derived = the message name's slug.
 */
function typeSignature(side: EventBumpSide, m: MessageDoc): string | undefined {
  let source: HeaderSource | undefined = m.headerSources && own(m.headerSources, "type");
  if (!source) {
    const traits = byKey(side.doc.traits);
    for (const key of m.traitKeys) {
      const trait = traits.get(key);
      const set = trait && own(traitSources(side, trait), "type");
      if (set) source = set;
    }
  }
  if (source?.kind === "cloudevents" && source.attribute === "type") return `derived:${cloudEventsSegment(m.name?.trim() || m.key)}`;
  if (source?.kind === "constant") return `constant:${source.value}`;
  return undefined;
}

/** What a message's traits alone give `header` (the last trait that sets a source), ignoring the message's own overrides. */
function inheritedSource(side: EventBumpSide, m: MessageDoc, header: string): HeaderSource | undefined {
  const traits = byKey(side.doc.traits);
  let source: HeaderSource | undefined;
  for (const key of m.traitKeys) {
    const trait = traits.get(key);
    const set = trait && own(traitSources(side, trait), header);
    if (set) source = set;
  }
  return source;
}

function compareMessageSources(c: Ctx, p: MessageDoc, n: MessageDoc): void {
  // A message's `caller` override clears a trait's source: against no override it differs only where a trait sets one, and then the
  // reason names what the header was and becomes (`payload /x → caller`).
  const prevSources: HeaderSources = {};
  const nextSources: HeaderSources = {};
  const names = new Set([...Object.keys(p.headerSources ?? {}), ...Object.keys(n.headerSources ?? {})]);
  for (const name of names) {
    const before = p.headerSources && own(p.headerSources, name);
    const after = n.headerSources && own(n.headerSources, name);
    const effBefore = before?.kind === "caller" ? undefined : before ?? inheritedSource(c.prev, p, name);
    const effAfter = after?.kind === "caller" ? undefined : after ?? inheritedSource(c.next, n, name);
    if (before?.kind === "caller" || after?.kind === "caller") {
      if (!same(effBefore, effAfter)) c.patch.push(`Message "${p.key}": header "${name}" source ${sourceText(effBefore)} → ${sourceText(effAfter)}`);
      continue;
    }
    if (before) Object.defineProperty(prevSources, name, { value: before, enumerable: true, writable: true, configurable: true });
    if (after) Object.defineProperty(nextSources, name, { value: after, enumerable: true, writable: true, configurable: true });
  }
  compareSources(c, `Message "${p.key}"`, prevSources, nextSources);
  const before = typeSignature(c.prev, p);
  const after = typeSignature(c.next, n);
  if (before !== undefined && after !== undefined && before !== after) c.major.push(`Message "${p.key}": CloudEvents type changes`);
}

function compareMessages(c: Ctx): void {
  const nextMessages = byKey(c.next.doc.messages);
  const prevMessages = byKey(c.prev.doc.messages);
  for (const p of c.prev.doc.messages) {
    const n = nextMessages.get(p.key);
    if (!n) {
      c.major.push(`Message "${p.key}" removed`);
      continue;
    }
    compareRepresentation(c, p, n);
    comparePinRole(c, `Message "${p.key}" payload`, p.payload, n.payload);
    comparePinRole(c, `Message "${p.key}" headers`, p.headers, n.headers);
    comparePinRole(c, `Message "${p.key}" key`, p.keyPin, n.keyPin);
    // Traits compare as sets: reordering `traitKeys` is not a change.
    for (const key of missingFrom(p.traitKeys, n.traitKeys)) c.major.push(`Message "${p.key}" trait "${key}" removed`);
    for (const key of missingFrom(n.traitKeys, p.traitKeys)) c.minor.push(`Message "${p.key}" trait "${key}" added`);
    if ((p.contentType ?? "") !== (n.contentType ?? "")) {
      c.major.push(`Message "${p.key}" contentType changed from "${p.contentType ?? "(default)"}" to "${n.contentType ?? "(default)"}"`);
    }
    if (!same(p.correlationId, n.correlationId)) c.major.push(`Message "${p.key}" correlationId changed`);
    if (!same(docsOf(p), docsOf(n))) c.patch.push(`Message "${p.key}" documentation changed`);
    if (!same(p.extensions, n.extensions)) c.patch.push(`Message "${p.key}" extensions changed`);
    if (!same(p.name, n.name)) c.minor.push(`Message "${p.key}" name changed`);
    if (!same(p.deprecated, n.deprecated)) c.minor.push(`Message "${p.key}" deprecation changed`);
    if (!same(p.examples, n.examples)) c.patch.push(`Message "${p.key}" examples changed`);
    if (!same(p.bindings, n.bindings)) c.minor.push(`Message "${p.key}" bindings changed`);
    compareMessageSources(c, p, n);
  }
  for (const n of c.next.doc.messages) if (!prevMessages.has(n.key)) c.minor.push(`Message "${n.key}" added`);
}

/** A trait's headers pin as the bump rules read it. `undefined` = unknown (the facts for it were not supplied). */
function traitHeaders(side: EventBumpSide, trait: DocTrait): BumpTraitHeadersPin | null | undefined {
  if (isLibraryTrait(trait)) return own(side.libraryHeaders, trait.libraryTraitId);
  if (!trait.headers || trait.headers.entityVersionId === null) return null;
  const facts = own(side.pins, trait.headers.entityVersionId);
  return facts
    ? { entityId: facts.entityId, entityName: facts.entityName, entityVersionId: trait.headers.entityVersionId, major: facts.major, label: facts.label }
    : undefined;
}
/** Identity of what a trait's headers come from, to tell "unchanged" from "changed, facts missing". */
const traitHeadersRef = (t: DocTrait): string =>
  isLibraryTrait(t) ? `library:${t.libraryTraitId}` : t.headers ? `${t.headers.entityId}@${t.headers.entityVersionId}` : "none";
const traitContent = (t: DocTrait) => (isLibraryTrait(t) ? { kind: t.kind, libraryTraitId: t.libraryTraitId } : { kind: t.kind, spec: splitHeaderSources(t.spec as JsonObject, "").spec });

function compareTraits(c: Ctx): void {
  const nextTraits = byKey(c.next.doc.traits);
  const prevTraits = byKey(c.prev.doc.traits);
  for (const p of c.prev.doc.traits) {
    const n = nextTraits.get(p.key);
    if (!n) {
      c.minor.push(`Trait "${p.key}" removed`); // a message that used it already carries the MAJOR "trait removed"
      continue;
    }
    const before = traitHeaders(c.prev, p);
    const after = traitHeaders(c.next, n);
    if (before !== undefined && after !== undefined) compareTraitHeaders(`"${p.key}"`, before, after, c.major, c.minor);
    else if (traitHeadersRef(p) !== traitHeadersRef(n)) c.major.push(`Trait "${p.key}": headers entity version facts unavailable (treated as breaking)`);
    if (!same(traitContent(p), traitContent(n))) c.minor.push(`Trait "${p.key}" changed`);
    compareSources(c, `Trait "${p.key}"`, traitSources(c.prev, p), traitSources(c.next, n));
  }
  for (const n of c.next.doc.traits) if (!prevTraits.has(n.key)) c.minor.push(`Trait "${n.key}" added`);
}

function compareExternalRefs(c: Ctx): void {
  const nextRefs = byKey(c.next.doc.externalRefs);
  const prevRefs = byKey(c.prev.doc.externalRefs);
  for (const p of c.prev.doc.externalRefs) {
    const n = nextRefs.get(p.key);
    if (!n) {
      c.major.push(`External reference "${p.key}" removed`);
      continue;
    }
    if (p.kind !== n.kind || p.itemKey !== n.itemKey) {
      c.major.push(`External reference "${p.key}" now points at ${n.kind} "${n.itemKey}" instead of ${p.kind} "${p.itemKey}"`);
    }
    if (p.eventVersionId === n.eventVersionId) continue;
    const before = own(c.prev.externalMajors, p.eventVersionId);
    const after = own(c.next.externalMajors, n.eventVersionId);
    if (before === undefined || after === undefined) c.major.push(`External reference "${p.key}": referenced version major unavailable (treated as breaking)`);
    else if (after > before) c.major.push(`External reference "${p.key}" moved to a new major (v${before} to v${after})`);
    else if (after < before) c.major.push(`External reference "${p.key}" moved to an older major (v${before} to v${after})`);
    else c.minor.push(`External reference "${p.key}" moved to another version of the same major (v${after})`);
  }
  for (const n of c.next.doc.externalRefs) if (!prevRefs.has(n.key)) c.minor.push(`External reference "${n.key}" added`);
}

const componentsOf = (components: DocComponents | undefined) =>
  components && {
    ...components,
    securitySchemes: components.securitySchemes && Object.fromEntries(Object.entries(components.securitySchemes).map(([name, scheme]) => [name, withoutOrigin(scheme)])),
  };

/**
 * The documentation members of `info`. Everything else in `info` (today only `title`) stays MINOR: the title is the spec's display
 * name, which catalogs and generated code take identifiers from, so renaming it is more than a documentation correction.
 * (`info.version` is not in the document; it is derived from the version label.)
 */
const INFO_DOC_KEYS: readonly string[] = ["description", "termsOfService", "contact", "license", "externalDocs", "tags"];
/** A server's documentation members, including `externalRef` (the v1 shorthand for `externalDocs.url`). */
const SERVER_DOC_KEYS: readonly string[] = [...DOC_KEYS, "externalRef"];

/** The document shell: `info`, `servers` and `components` are MINOR, except documentation-only edits, which are PATCH. `origin` is ignored (§5). */
function compareShell(c: Ctx): void {
  const prevInfo = partition(c.prev.doc.info, INFO_DOC_KEYS);
  const nextInfo = partition(c.next.doc.info, INFO_DOC_KEYS);
  if (!same(prevInfo.rest, nextInfo.rest)) c.minor.push("Info changed");
  if (!same(prevInfo.docs, nextInfo.docs)) c.patch.push("Info documentation changed");
  const nextServers = byKey(c.next.doc.servers);
  const prevServers = byKey(c.prev.doc.servers);
  for (const p of c.prev.doc.servers) {
    const n = nextServers.get(p.key);
    if (!n) {
      c.minor.push(`Server "${p.key}" removed`);
      continue;
    }
    const before = partition(withoutOrigin(p), SERVER_DOC_KEYS);
    const after = partition(withoutOrigin(n), SERVER_DOC_KEYS);
    if (!same(before.rest, after.rest)) c.minor.push(`Server "${p.key}" changed`);
    if (!same(before.docs, after.docs)) c.patch.push(`Server "${p.key}" documentation changed`);
  }
  for (const n of c.next.doc.servers) if (!prevServers.has(n.key)) c.minor.push(`Server "${n.key}" added`);
  if (!same(componentsOf(c.prev.doc.components), componentsOf(c.next.doc.components))) c.minor.push("Components changed");
}

/**
 * Event-level bump rules (spec §5). Operations, channels, messages, traits, external references and the document shell
 * are diffed by key, so a key rename is a removal plus an addition. Facts the rules cannot read for a changed pin (a version
 * id without `pins` / `externalMajors` facts) fail closed as MAJOR; an unchanged pin never does.
 */
export function classifyEventBump(prev: EventBumpSide, next: EventBumpSide): BumpDecision {
  const c: Ctx = { prev, next, major: [], minor: [], patch: [] };
  compareOperations(c);
  compareChannels(c);
  compareMessages(c);
  compareTraits(c);
  compareExternalRefs(c);
  // Like a message's contentType, the document default decides how every message without its own is decoded (R78).
  if ((prev.doc.defaultContentType ?? "") !== (next.doc.defaultContentType ?? "")) {
    c.major.push(`defaultContentType changed from "${prev.doc.defaultContentType ?? "(none)"}" to "${next.doc.defaultContentType ?? "(none)"}"`);
  }
  // Consumers may route or filter on `source`: a different producer identity is a minor change.
  if ((prev.doc.cloudEventsSource ?? "") !== (next.doc.cloudEventsSource ?? "")) {
    c.minor.push(`CloudEvents source changed from "${prev.doc.cloudEventsSource ?? "(derived)"}" to "${next.doc.cloudEventsSource ?? "(derived)"}"`);
  }
  compareShell(c);
  return decide(c.major, c.minor, c.patch);
}
