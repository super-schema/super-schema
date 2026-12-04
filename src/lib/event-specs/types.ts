/**
 * Events core — Phase 4a (pure layer). In-memory input/output shapes for the
 * AsyncAPI 3 document assembler (spec §6.1, §7). No Prisma, no IO: the DB-backed
 * resolver (Story 18.4) builds these from Channel / Message / Trait rows later.
 */

import type { CloudEventsAttribute, HeaderSources } from "@/lib/events/header-sources";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export type PayloadFormat = "avro" | "json-schema" | "protobuf";
export type JsonSchemaDialect = "draft-07" | "2020-12";

/** Spec §1 "Format profile": implementation format + dialect (JSON Schema only). */
export type FormatProfile = { format: PayloadFormat; dialect?: JsonSchemaDialect };

/**
 * One pre-rendered schema in one format profile. Later produced from an
 * `EntityVersionArtifact` (Story 14.5); supplied in memory today.
 * Avro and JSON Schema → object; Protobuf → `.proto` source text.
 */
export type SchemaArtifact = {
  format: PayloadFormat;
  dialect?: JsonSchemaDialect;
  schema: JsonObject | string;
};

// ── AsyncAPI building blocks shared by the event document and the assembler's input ──

/** AsyncAPI External Documentation Object. */
export type AsyncApiExternalDocs = { url: string; description?: string };
/** AsyncAPI Tag Object. */
export type AsyncApiTag = { name: string; description?: string; externalDocs?: AsyncApiExternalDocs };
/** AsyncAPI Contact Object. */
export type AsyncApiContact = { name?: string; url?: string; email?: string };
/** AsyncAPI License Object. */
export type AsyncApiLicense = { name: string; url?: string };
/** AsyncAPI Server Variable Object. */
export type AsyncApiServerVariable = { enum?: string[]; default?: string; description?: string; examples?: string[] };
/** AsyncAPI Operation Reply Address Object (`location` is a runtime expression such as `$message.header#/replyTo`). */
export type AsyncApiReplyAddress = { location: string; description?: string };

export type EventSpecInfo = {
  title: string;
  description?: string;
  termsOfService?: string;
  contact?: AsyncApiContact;
  license?: AsyncApiLicense;
  tags?: AsyncApiTag[];
  externalDocs?: AsyncApiExternalDocs;
};

export type EventSpecServer = {
  key: string;
  protocol: string;
  host: string;
  pathname?: string;
  protocolVersion?: string;
  description?: string;
  /** Shorthand kept from v1: emitted as `externalDocs: { url }` unless `externalDocs` is set. */
  externalRef?: string;
  title?: string;
  summary?: string;
  variables?: Record<string, AsyncApiServerVariable>;
  /** Keys of `components.securitySchemes`; emitted as `$ref`s. */
  security?: string[];
  tags?: AsyncApiTag[];
  externalDocs?: AsyncApiExternalDocs;
  bindings?: JsonObject;
};

export type OperationAction = "send" | "receive";

export type EventSpecLocalComponents = {
  correlationIds?: Record<string, JsonObject>;
  parameters?: Record<string, JsonObject>;
  securitySchemes?: Record<string, JsonObject>;
  operationBindings?: Record<string, JsonObject>;
};

// ── Resolved input model consumed by the assembler ──────────────────────────

export type ResolvedChannel = {
  /** Catalog Channel id. */
  id: string;
  name: string;
  /** Owning product slug — qualifies name clashes (`checkout.orders`). */
  productSlug: string;
  /** AsyncAPI allows `null` (address unknown / dynamic). May contain `{param}`. */
  address: string | null;
  protocol: string;
  profile: FormatProfile;
  /**
   * The key of the document channel this one was published from. A channel listing several protocols is published as one channel
   * per protocol box, all with the same `group`: one topic on several protocols. Absent on an external channel (its own topic).
   * Never emitted in the AsyncAPI.
   */
  group?: string;
  title?: string;
  summary?: string;
  description?: string;
  parameters?: Record<string, JsonObject>;
  bindings?: JsonObject;
  tags?: JsonObject[];
  externalDocs?: JsonObject;
  /** Keys of `servers` this channel is available on; emitted as `servers: [$ref…]` (see `ResolveDocumentInput.emitChannelServers`). */
  serverRefs?: string[];
  /**
   * The messages this channel allows (ResolvedMessage ids), emitted under `channels.<c>.messages` in addition to the messages
   * operations put on it. Set only when the spec is resolved with `emitAll` (see `ResolvedEventSpec.emitAll`).
   */
  messageRefs?: string[];
  /**
   * Per message id: the profile that message renders as on THIS channel, where it differs from what the assembler would pick
   * (`message.profile ?? channel.profile`). Only for the rare mix of an explicit channel format and an Auto message.
   */
  messageProfiles?: Record<string, FormatProfile>;
  /** Metadata attributes (`x-…` → JSON value), emitted after the native keys; `ResolvedEventSpec.internalKeys` are dropped. */
  extensions?: Record<string, JsonValue>;
};

export type ResolvedMessage = {
  /** MessageVersion id (or the Message id for an unpublished draft preview). */
  id: string;
  name: string;
  productSlug: string;
  /** The AsyncAPI `name` property (a machine-friendly name); wins over the one the assembler derives when it disambiguates. */
  messageName?: string;
  title?: string;
  summary?: string;
  description?: string;
  contentType?: string;
  correlationId?: JsonObject;
  tags?: JsonObject[];
  externalDocs?: JsonObject;
  deprecated?: boolean;
  bindings?: JsonObject;
  examples?: JsonObject[];
  /** ResolvedTrait ids (kind MESSAGE), authored order. */
  traitRefs: string[];
  /** Payload rendered in every format profile the message may be emitted in. */
  payloads: SchemaArtifact[];
  /** Headers — must be a JSON Schema object schema (spec §7.2 step 3). */
  headers?: SchemaArtifact;
  /** The message's own header-source overrides; the traits' sources are on each `ResolvedTrait`. */
  headerSources?: HeaderSources;
  /** What each CloudEvents attribute defaults to for this message (`cloudEventsDefaults`); set when the resolve knew where the event lives. */
  cloudEventsDefaults?: Partial<Record<CloudEventsAttribute, string>>;
  /** Kafka key renderings (Avro and/or JSON Schema); an Avro key is emitted as a `{ schemaFormat, schema }` Multi Format Schema Object. */
  keys?: SchemaArtifact[];
  /** Draft preview of an unpublished Message (spec §7.2 step 2). */
  unpublished?: boolean;
  /** Metadata attributes (`x-…` → JSON value), emitted after the native keys; `ResolvedEventSpec.internalKeys` are dropped. */
  extensions?: Record<string, JsonValue>;
  /**
   * The profile this message is emitted in, on every channel that has no more specific one (`ResolvedChannel.messageProfiles`):
   * it picks the payload and Kafka-key artifacts instead of the channel's profile. Set when the message chose a representation or
   * follows Auto (its entity's format, the protocol default); absent = the channel's profile decides, as before.
   */
  profile?: FormatProfile;
};

export type TraitKind = "MESSAGE" | "OPERATION";

export type ResolvedTrait = {
  id: string;
  name: string;
  kind: TraitKind;
  /** Slug of the owning level (tenant, domain or product). */
  ownerSlug: string;
  /** AsyncAPI Message Trait / Operation Trait object. */
  spec: JsonObject;
  /** Message-trait headers artifact (e.g. `CloudEventsHeaders@1.0`); wins over `spec.headers`. */
  headers?: SchemaArtifact;
  /** Where each header's value comes from (the trait's `x-header-sources`, lifted out of `spec`). */
  headerSources?: HeaderSources;
};

export type ResolvedOperation = {
  key: string;
  action: OperationAction;
  /** ResolvedChannel id. */
  channelRef: string;
  /** ResolvedMessage ids, authored order. */
  messageRefs: string[];
  /** ResolvedTrait ids (kind OPERATION), authored order. */
  traitRefs: string[];
  title?: string;
  summary?: string;
  description?: string;
  /** Keys of `components.securitySchemes`; emitted as `$ref`s. */
  security?: string[];
  tags?: AsyncApiTag[];
  externalDocs?: AsyncApiExternalDocs;
  bindings?: JsonObject;
  reply?: { address?: AsyncApiReplyAddress; channelRef?: string; messageRefs?: string[] };
  /** Metadata attributes (`x-…` → JSON value), emitted after the native keys; `ResolvedEventSpec.internalKeys` are dropped. */
  extensions?: Record<string, JsonValue>;
};

export type ResolvedEventSpec = {
  /** Slug of the product that owns the Event Spec; its items keep unqualified names. */
  productSlug: string;
  /** `version` is `MAJOR.MINOR` for a published version (spec §6.1). */
  info: EventSpecInfo & { version: string };
  defaultContentType?: string;
  /** Emitted as `info.x-cloudevents-source`. */
  cloudEventsSource?: string;
  servers: EventSpecServer[];
  operations: ResolvedOperation[];
  channels: ResolvedChannel[];
  messages: ResolvedMessage[];
  traits: ResolvedTrait[];
  components: EventSpecLocalComponents;
  /**
   * Emit every channel, message and trait this spec carries, not only those operations reach: channels without an operation,
   * the messages a channel allows (`ResolvedChannel.messageRefs`), messages no channel carries, and unused traits.
   * Absent = emit what operations use (what published versions have always done).
   */
  emitAll?: boolean;
  /**
   * Keys of the tenant's `internal`-scope metadata attributes: the assembler drops them from every channel, message and operation it
   * emits. Never part of a stored spec (a Set does not serialize): the caller of an emission passes it. Absent = nothing is dropped.
   */
  internalKeys?: ReadonlySet<string>;
  /** Skip the payload checks of header value sources (POINTER_MISSING/ARRAY, OPTIONAL_FIELD, TYPE_MISMATCH); the draft preview renders placeholder payload schemas. */
  skipHeaderSourceChecks?: boolean;
};

// ── Diagnostics and adapter results ─────────────────────────────────────────

export type DiagnosticSeverity = "error" | "warning" | "info";

export type Diagnostic = {
  severity: DiagnosticSeverity;
  code: string;
  message: string;
  /** RFC 6901 JSON pointer into the emitted document ("" = document root). */
  pointer: string;
};

/** Spec §7.1 emit result, plus the diagnostics gathered while assembling + validating. */
export type EmitOutput = {
  document: JsonObject;
  json: string;
  yaml: string;
  diagnostics: Diagnostic[];
};

/** Placeholder result of `EventSpecAdapter.import()`; Epic 19 (splitter) extends it. */
export type ImportedEventSpec = {
  document: JsonObject;
  sourceVersion?: string;
  diagnostics: Diagnostic[];
};
