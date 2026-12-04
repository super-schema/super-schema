"use client";

// src/features/events/builder/sections/MessagesSection.tsx
// Messages start with Info, Payload and Message traits. Optional sections are added on demand.
// Populated sections and sections with problems stay visible; pane selection survives message switches.
import { primaryProtocol } from "@/lib/events/document/channel-protocols";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { JsonObject, PayloadFormat } from "@/lib/event-specs/types";
import type { DocMessage, DocumentProblem, EventDocument } from "@/lib/events/document/types";
import { TEMPLATES, type ObjectTemplate } from "@/lib/events/templates";
import type { EntityPin } from "@/lib/events/types";
import type { EntityOption, PickerScope } from "@/features/events/shared/EntityPinPicker";
import { autoRenameKey, leftForm, newKey, takenKeys } from "../auto-key";
import { suggestKey } from "@/lib/events/templates/keys";
import { identifierStyleOf, toIdentifier } from "@/lib/events/identifier";
import { withDefaultMessageTraits } from "../traits";
import type { SectionProps } from "../EventBuilder";
import { AttributesSection } from "@/components/custom/metadata/AttributesSection";
import { extensionCount, hasAttributes, withExtensions } from "../attributes";
import { problemMessage, problemsByField, uniqueProblems } from "../problems";
import { buildReferenceContext } from "../references";
import { BindingsForm, TemplateForm, type TemplateFormContext } from "../template";
import type { DraftState } from "../use-event-draft";
import { usePinJsonSchemaState } from "../use-pin-json-schema";
import {
  allMessageKeys, blockedText, channelLabel, CheckboxGroup, messageLabel, Notice, plural, renameAndSelect, setMessageAllowed,
} from "./graph-parts";
import { ExternalRefsCard } from "./ExternalRefsCard";
import { bindingCount, cardsWithProblems, cardTemplate, mergeValue, pickValue, setFieldCount } from "./form-cards";
import { pruneMessageOverrides, traitsResolve } from "../header-source-rows";
import { MessageHeadersCard } from "./MessageHeadersCard";
import { MessagePropertiesCard } from "./MessagePropertiesCard";
import { ItemPicker } from "./ItemPicker";
import { duplicateMessage, removeMessageAt } from "./message-actions";
import { useAfterDelay } from "./use-after-delay";
import { useUndoToast } from "./use-undo-toast";
import { PayloadPreview } from "./PayloadPreview";
import { PaneRail, usePaneState, type PaneDef, type PaneState } from "./PaneRail";
import { representationAvailability, representationNote } from "./representation-note";
import { RepresentationSelect } from "./RepresentationSelect";
import { messageKeyGitAdvice } from "@/lib/events/name-rules";

// The picker pulls in a server-action module (versions are loaded through it). Loading it lazily keeps that chain out of every
// module graph that merely imports the builder, and out of the first paint of the other sections.
const EntityPinPicker = lazy(() => import("@/features/events/shared/EntityPinPicker").then((m) => ({ default: m.EntityPinPicker })));

const NO_PAYLOAD: EntityPin = { entityId: "", entityVersionId: null };

/**
 * The properties the template form draws, as the document stores them (the template's `traits` is the document's `traitKeys`, drawn by the
 * Message properties card). The entity pins (`payload`, `headers`, `keyPin`) and `bindings` are drawn by hand: the pins need the entity picker
 * and its version badges, the bindings have a form of their own. `representation` is not an AsyncAPI property: it has its own select.
 */
const FORM_KEYS = ["title", "name", "summary", "description", "contentType", "correlationId", "examples", "tags", "externalDocs", "deprecated"] as const;

/** The template fields each card draws (the cards that are not just a template form are not listed). */
const DETAILS_KEYS = ["title", "name", "summary", "description", "contentType"] as const;
const EXAMPLES_KEYS = ["examples"] as const;
const DOCS_KEYS = ["tags", "externalDocs"] as const;
const CORRELATION_KEYS = ["correlationId"] as const;
const MORE_KEYS = ["deprecated"] as const;

/** Which part of the message each pane draws, for showing the pane that holds a problem. */
const CARD_POINTERS: Record<string, readonly string[]> = {
  payload: ["payload", "representation"],
  headers: ["headers", "headerSources"],
  key: ["keyPin"],
  properties: ["traitKeys"],
  details: DETAILS_KEYS,
  examples: EXAMPLES_KEYS,
  bindings: ["bindings"],
  docs: DOCS_KEYS,
  correlation: CORRELATION_KEYS,
  more: MORE_KEYS,
};

/** How long a message has to stay on screen before its payload preview is requested, in milliseconds. */
const PREVIEW_DELAY_MS = 300;

/** The pane that shows on first sight, and the panes built up front (the others are built the first time they show). */
const DEFAULT_PANE = "details";
const CORE_PANES = ["details", "payload", "properties"] as const;
const KEEP_MOUNTED = CORE_PANES;

function toFormValue(m: DocMessage): Record<string, unknown> {
  const source = m as unknown as Record<string, unknown>;
  const value: Record<string, unknown> = {};
  for (const k of FORM_KEYS) if (k in source) value[k] = source[k];
  if (m.traitKeys.length > 0) value.traits = m.traitKeys;
  return value;
}

/**
 * A message's identifier (`name`) follows its title while it is empty or still the one the old title generated: a title edit then
 * rewrites it in the same style. Once the user types an identifier of their own it is left alone.
 */
export function followTitle(before: DocMessage, after: DocMessage): DocMessage {
  if (after.title === before.title || after.name !== before.name) return after;
  const style = identifierStyleOf(before.name ?? "");
  const following = !before.name || before.name === toIdentifier(before.title ?? "", style);
  if (!following) return after;
  const name = toIdentifier(after.title ?? "", style);
  const out = { ...after } as Record<string, unknown>;
  if (name) out.name = name;
  else delete out.name;
  return out as unknown as DocMessage;
}

function applyFormValue(m: DocMessage, next: Record<string, unknown>): DocMessage {
  const out: Record<string, unknown> = { ...m };
  for (const k of FORM_KEYS) delete out[k];
  for (const k of FORM_KEYS) if (k in next) out[k] = next[k];
  out.traitKeys = Array.isArray(next.traits) ? next.traits.filter((k): k is string => typeof k === "string") : [];
  return out as unknown as DocMessage;
}

/** The message template, with the document's default content type shown as the placeholder of the message's own. */
function templateFor(defaultContentType: string | undefined): ObjectTemplate {
  if (!defaultContentType) return TEMPLATES.message;
  return {
    ...TEMPLATES.message,
    fields: TEMPLATES.message.fields.map((f) => (f.key === "contentType" ? { ...f, placeholder: `${defaultContentType} (the document's default)` } : f)),
  };
}

/** An entity + version picker with its error underneath, linked to it with `aria-describedby` on the wrapping group. */
function PinField({ id, label, hint, optional, entities, scope, value, onChange, error, autoFocus }: {
  id: string; label: string; hint?: string; optional?: boolean; entities: EntityOption[]; scope?: PickerScope; value: EntityPin | null;
  onChange: (pin: EntityPin | null) => void; error?: string; autoFocus?: boolean;
}) {
  const errorId = `${id}-error`;
  return (
    <div role="group" data-testid={`${id}-group`} aria-describedby={error ? errorId : undefined} className="space-y-space-1">
      <Suspense fallback={<p data-testid={`${id}-loading`} className="text-caption text-muted-foreground">{label}: loading…</p>}>
        <EntityPinPicker id={id} label={label} hint={hint} optional={optional} entities={entities} scope={scope} value={value} onChange={onChange} autoFocus={autoFocus} />
      </Suspense>
      {error && <p id={errorId} data-testid={errorId} className="text-body-small text-destructive">{error}</p>}
    </div>
  );
}

export function MessagesSection({ draft, options, selectedItem, onSelectItem, onSectionChange }: SectionProps) {
  const { doc, update } = draft;
  const messages = doc.messages;
  // The client parse and a failed save usually report the same problems: show each once.
  const problems = useMemo(() => uniqueProblems(draft.problems.concat(draft.serverProblems)), [draft.problems, draft.serverProblems]);
  const context = useMemo(() => buildReferenceContext(doc, { entityOptions: options.entityOptions }), [doc, options.entityOptions]);

  const selected = selectedItem === null ? -1 : messages.findIndex((m) => m.key === selectedItem);
  const activeIndex = selected >= 0 ? selected : messages.length > 0 ? 0 : -1;
  const active = activeIndex >= 0 ? messages[activeIndex] : null;
  // Which pane shows lives here, not in the form: the form is rebuilt for every message, the choice must survive.
  const errored = useMemo(() => cardsWithProblems(problems, `/messages/${activeIndex}`, CARD_POINTERS), [problems, activeIndex]);
  const pane = usePaneState(DEFAULT_PANE, errored);

  // The message just added starts with the cursor in its payload picker, on the Payload pane; moving to another message ends that.
  const [addedKey, setAddedKey] = useState<string | null>(null);
  const offerUndo = useUndoToast(doc);
  // Raised when a message is removed: the cursor goes to the strip, since the form it was in is gone.
  const [stripFocus, setStripFocus] = useState(0);
  function addMessage() {
    // A placeholder key, named from the name or title once the user leaves the form.
    // The event's first message mirrors the event: its title and identifier, and a key named after them. Later ones start blank.
    const identity = doc.messages.length === 0 ? options.eventIdentity : undefined;
    const named = identity ? { title: identity.title, name: identity.identifier } : {};
    const key = identity ? suggestKey("message", named, takenKeys(doc, "message")) : newKey(doc, "message");
    // Every new message carries the CloudEvents envelope by default (removable like any other set).
    update((d) => withDefaultMessageTraits({ ...d, messages: [...d.messages, { key, ...named, payload: NO_PAYLOAD, traitKeys: [] }] }, key, options.libraryTraits));
    setAddedKey(key);
    pane.select("payload");
    onSelectItem(key);
  }
  const selectMessage = (key: string) => {
    setAddedKey(null);
    onSelectItem(key);
  };

  const entityName = (pin: EntityPin) => options.entityOptions.find((e) => e.id === pin.entityId)?.name;

  return (
    <section aria-label="Messages" data-testid="section-messages" className="flex min-w-0 flex-col gap-space-4">
      {!active ? (
        <div data-testid="message-empty" className="space-y-space-3 rounded-lg border border-dashed border-border p-space-6 text-center">
          <p className="text-heading-3 text-foreground">No messages yet</p>
          <p className="text-body-small text-muted-foreground">A message pairs a name with the entity that describes its payload.</p>
          <Button type="button" onClick={addMessage} data-testid="message-empty-add" className="gap-space-2"><Plus className="size-4" /> Add message</Button>
        </div>
      ) : (
        <div className="space-y-space-4">
          <ItemPicker
            label="Messages" prefix="message" activeIndex={activeIndex} onSelect={selectMessage}
            onAdd={addMessage} addLabel="Add message" addTestId="message-add" focusSignal={stripFocus}
            rename={{
              id: "message-key", label: "Message identifier", actionLabel: "Rename message",
              taken: allMessageKeys({ ...doc, messages: messages.filter((_, index) => index !== activeIndex) }),
              error: problemMessage(problemsByField(problems, `/messages/${activeIndex}/key`)),
              warning: (text) => messageKeyGitAdvice(text, messages.filter((_, index) => index !== activeIndex).map((m) => m.key)),
              onCommit: (to) => renameAndSelect(draft, "message", active.key, to, onSelectItem),
            }}
            items={messages.map((m, i) => ({
              key: m.key, label: m.key, subtitle: `${messageLabel(m)} · ${(m.payload.entityId && entityName(m.payload)) || "No payload"}`,
              broken: problemsByField(problems, `/messages/${i}`).length > 0,
            }))}
          />
          <MessageForm
            key={activeIndex} draft={draft} options={options} index={activeIndex} message={active} problems={problems} context={context}
            pane={pane} errored={errored} autoFocusPayload={active.key === addedKey} offerUndo={offerUndo} onRemoved={() => setStripFocus((n) => n + 1)} onSelectItem={onSelectItem} onSectionChange={onSectionChange}
          />
        </div>
      )}
      <ExternalRefsCard kind="message" draft={draft} problems={problems} />
    </section>
  );
}

function MessageForm({ draft, options, index, message, problems, context, pane, errored, autoFocusPayload, offerUndo, onRemoved, onSelectItem, onSectionChange }: {
  draft: DraftState; options: SectionProps["options"]; index: number; message: DocMessage; problems: DocumentProblem[];
  context: TemplateFormContext; pane: PaneState; errored: ReadonlySet<string>; autoFocusPayload: boolean; offerUndo: ReturnType<typeof useUndoToast>; onRemoved: () => void; onSelectItem: (key: string | null) => void; onSectionChange?: SectionProps["onSectionChange"];
}) {
  const { doc, update } = draft;
  const [blocked, setBlocked] = useState<string | null>(null);
  const prefix = `/messages/${index}`;
  const errorAt = (suffix: string) => problemMessage(problemsByField(problems, `${prefix}${suffix}`));
  const template = useMemo(() => templateFor(doc.defaultContentType), [doc.defaultContentType]);
  const note = useMemo(() => representationNote(doc, message.key, options.entityOptions), [doc, message.key, options.entityOptions]);
  const availability = useMemo(() => representationAvailability(doc, message.key, options.entityOptions), [doc, message.key, options.entityOptions]);
  // The examples are checked against the schema of the message's own payload / headers entity. The schemas are rendered by the server
  // (the TypeSpec compiler), so they are asked for only while an example is on screen. A pin without a schema is `null`.
  // The payload's schema is also what the Payload pane previews: one request serves both panes.
  // The preview waits until the user has stopped on the message for a moment: the schema costs the server a compiler run, and a user
  // arrowing through the strip would otherwise queue one per tab. The examples were asked for by opening them: no wait there.
  const examplesShown = pane.active === "examples" && (message.examples?.length ?? 0) > 0;
  const previewDue = useAfterDelay(pane.active === "payload", PREVIEW_DELAY_MS);
  // The Headers pane lists the effective headers and offers the payload's fields as value sources: it needs both schemas too.
  const headersShown = pane.active === "headers";
  const payloadSchema = usePinJsonSchemaState(draft.productId, message.payload, examplesShown || previewDue || headersShown);
  const headersSchema = usePinJsonSchemaState(draft.productId, message.headers, examplesShown || headersShown);
  const exampleContext = useMemo<TemplateFormContext>(
    () => ({
      ...context,
      pinSchemas: { payload: payloadSchema.schema, headers: headersSchema.schema },
      pinSchemasLoading: { payload: payloadSchema.loading, headers: headersSchema.loading },
    }),
    [context, payloadSchema.schema, payloadSchema.loading, headersSchema.schema, headersSchema.loading],
  );

  function patch(change: (m: DocMessage) => DocMessage) {
    update((d) => ({ ...d, messages: d.messages.map((m, i) => (i === index ? change(m) : m)) }));
  }

  /** Once the user leaves the form: a placeholder key becomes a name from the name or title. Later edits never rename it again. */
  function nameKeyFromContent() {
    const from = message.key;
    const values = (d: EventDocument) => {
      const m = d.messages.find((x) => x.key === from);
      return { name: m?.name, title: m?.title };
    };
    const preview = autoRenameKey(doc, "message", from, values(doc));
    if (preview === doc) return;
    update((d) => autoRenameKey(d, "message", from, values(d)));
    onSelectItem(preview.messages[index].key);
  }

  // Overrides of headers the message no longer has (a trait was taken off, or the headers pin changed) go with them: they would fail at
  // assembly. Only on such a change, never on load (`update` dirties the draft). A change made while a trait or the pinned headers
  // schema is unresolved stays pending until it resolves (`pruneMessageOverrides` never guesses). The Headers pane lists any left.
  const seen = useRef({ traitKeys: message.traitKeys, headers: message.headers, pending: false });
  const headersKnown = headersSchema.schema as JsonObject | null;
  useEffect(() => {
    const was = seen.current;
    if (was.traitKeys.join("\n") !== message.traitKeys.join("\n") || JSON.stringify(was.headers ?? null) !== JSON.stringify(message.headers ?? null)) {
      seen.current = { traitKeys: message.traitKeys, headers: message.headers, pending: true };
    }
    if (!seen.current.pending) return;
    if (!traitsResolve(doc, message, options.libraryTraits) || (message.headers && !headersKnown)) return;
    seen.current.pending = false;
    if (pruneMessageOverrides(doc, message, options.libraryTraits, headersKnown) === message) return;
    update((d) => ({
      ...d,
      messages: d.messages.map((m) => (m.key === message.key ? pruneMessageOverrides(d, m, options.libraryTraits, headersKnown) : m)),
    }));
  }, [doc, message, options.libraryTraits, headersKnown, update]);

  function setOptionalPin(field: "headers" | "keyPin", pin: EntityPin | null) {
    patch((m) => {
      const next = { ...m };
      if (pin) next[field] = pin;
      else delete next[field];
      return next;
    });
  }

  function setHeaderSources(sources: DocMessage["headerSources"]) {
    patch((m) => {
      const next = { ...m };
      if (sources) next.headerSources = sources;
      else delete next.headerSources;
      return next;
    });
  }

  function setRepresentation(value: "" | PayloadFormat) {
    patch((m) => {
      const next = { ...m };
      if (value === "") delete next.representation;
      else next.representation = value;
      return next;
    });
  }

  function setBindings(next: Record<string, unknown>) {
    patch((m) => {
      if (Object.keys(next).length === 0) {
        const copy = { ...m };
        delete copy.bindings;
        return copy;
      }
      return { ...m, bindings: next as JsonObject };
    });
  }

  function toggleChannel(channelKey: string, on: boolean) {
    const result = setMessageAllowed(doc, channelKey, message.key, on);
    if ("blockedBy" in result) {
      setBlocked(blockedText(message.key, channelKey, result.blockedBy));
      return;
    }
    setBlocked(null);
    update((d) => {
      const next = setMessageAllowed(d, channelKey, message.key, on);
      return "doc" in next ? next.doc : d;
    });
  }

  function remove() {
    const key = message.key;
    const channelsUsing = doc.channels.filter((c) => c.messageKeys.includes(key));
    const operationsUsing = doc.operations.filter((o) => o.messageKeys.includes(key) || (o.reply?.messageKeys ?? []).includes(key));
    const where = [
      channelsUsing.length > 0 ? `${plural(channelsUsing.length, "channel")} (${channelsUsing.map((c) => c.key).join(", ")})` : null,
      operationsUsing.length > 0 ? `${plural(operationsUsing.length, "operation")} (${operationsUsing.map((o) => o.key).join(", ")})` : null,
    ].filter(Boolean).join(" and ");
    // No confirmation: the removal is undone from the toast, which restores the document exactly as it was.
    const before = doc;
    const after = removeMessageAt(before, index);
    update(() => after);
    onSelectItem(null);
    onRemoved();
    // Undo brings the document back and selects the message again (it may be far down a long strip).
    offerUndo(where === "" ? `Removed "${key}"` : `Removed "${key}" and took it out of ${where}`, after, () => {
      update((d) => (d === after ? before : d));
      onSelectItem(key);
    });
  }

  function duplicate() {
    const copy = duplicateMessage(doc, message.key);
    if (!copy) return;
    update(() => copy.doc);
    onSelectItem(copy.key);
  }

  const entityOf = (pin: EntityPin) => options.entityOptions.find((e) => e.id === pin.entityId);
  const sentOnChannels = doc.channels.filter((c) => c.messageKeys.includes(message.key));
  const sentOn = sentOnChannels.map((c) => c.key);
  const carrier = sentOnChannels[0];
  const formValue = toFormValue(message);
  // Git delivery names the message's files after its key as written: shown on the message while it would be refused.
  const keyAdvice = messageKeyGitAdvice(message.key, doc.messages.filter((_, i) => i !== index).map((m) => m.key));

  /** A template form for the fields of one pane: it sees only its own keys and its edits are merged back into the message. */
  const cardForm = (keys: readonly string[], formContext: TemplateFormContext = context) => (
    <TemplateForm
      template={cardTemplate(template, keys)} value={pickValue(formValue, keys)} idPrefix="message" errors={problems} errorPrefix={prefix}
      context={formContext} compactHelp
      onChange={(next) => patch((m) => followTitle(m, applyFormValue(m, mergeValue(toFormValue(m), keys, next))))}
    />
  );

  const payloadBody = (
    <>
      <div data-testid="payload-row" className="grid min-w-0 grid-cols-1 gap-space-4 @3xl:grid-cols-[minmax(0,1fr)_minmax(12rem,0.65fr)]">
        <div className="min-w-0">
          <PinField
            id="payload" label="Payload" entities={options.entityOptions} scope={options.scope} error={errorAt("/payload")} autoFocus={autoFocusPayload && pane.active === "payload"}
            hint="Required. The entity this message carries."
            value={message.payload.entityId ? message.payload : null}
            onChange={(pin) => patch((m) => ({ ...m, payload: pin ?? NO_PAYLOAD }))}
          />
        </div>
        <div className="min-w-0">
          <RepresentationSelect
            id="message-representation" value={message.representation ?? ""} note={note} error={errorAt("/representation")} availability={availability}
            onChange={setRepresentation}
          />
        </div>
      </div>
      <PayloadPreview
        schema={payloadSchema.schema} loading={payloadSchema.loading} entity={entityOf(message.payload)} hasPayload={message.payload.entityId !== ""}
      />
    </>
  );

  const channelsBody = (
    <>
      <CheckboxGroup
        id="message-channels" label="Sent on channels" checked={sentOn} onToggle={toggleChannel}
        options={doc.channels.map((c) => ({ value: c.key, label: channelLabel(c) }))}
        empty="No channels yet. Open Channels in the event outline, add a channel, then return to Messages to select it here."
        hint="Channels are configured in the event's Channels section. Operations can use a message only on channels that allow it."
      />
      {onSectionChange && (
        <Button type="button" variant="outline" size="sm" data-testid="message-configure-channels" onClick={() => onSectionChange("channels")}>
          Configure channels
        </Button>
      )}
      {blocked && <Notice id="message-channels-blocked">{blocked}</Notice>}
    </>
  );

  const panes: PaneDef[] = [
    { id: "details", title: "Info", count: setFieldCount(template, DETAILS_KEYS, formValue), body: cardForm(DETAILS_KEYS) },
    { id: "payload", title: "Payload", body: payloadBody },
    {
      id: "properties", title: "Message traits", count: message.traitKeys.length,
      body: (
        <MessagePropertiesCard
          draft={draft} options={options} message={message} index={index} problems={problems}
          onSectionChange={onSectionChange} onSelectItem={onSelectItem}
        />
      ),
    },
    {
      id: "headers", title: "Headers", count: (message.headers ? 1 : 0) + Object.keys(message.headerSources ?? {}).length,
      body: (
        <>
          <PinField id="headers" label="Headers" optional entities={options.entityOptions} scope={options.scope}
            error={errorAt("/headers")} value={message.headers ?? null} onChange={(pin) => setOptionalPin("headers", pin)} />
          <MessageHeadersCard
            doc={doc} message={message} library={options.libraryTraits} payloadSchema={payloadSchema.schema as JsonObject | null}
            headersSchema={headersSchema.schema as JsonObject | null} protocol={carrier ? primaryProtocol(carrier) : ""} onChange={setHeaderSources}
          />
        </>
      ),
    },
    {
      id: "key", title: "Message key", count: message.keyPin ? 1 : 0,
      body: <PinField id="key-pin" label="Message key" optional entities={options.entityOptions} scope={options.scope}
        hint="Optional. A protocol binding's record key, for example a Kafka key."
        error={errorAt("/keyPin")} value={message.keyPin ?? null} onChange={(pin) => setOptionalPin("keyPin", pin)} />,
    },
    { id: "channels", title: "Sent on channels", count: sentOn.length, body: channelsBody },
    { id: "examples", title: "Examples", count: message.examples?.length ?? 0, body: cardForm(EXAMPLES_KEYS, exampleContext) },
    {
      id: "bindings", title: "Bindings", count: bindingCount(message.bindings),
      body: (
        <BindingsForm
          target="message" suggestedProtocol={carrier ? primaryProtocol(carrier) : undefined} value={message.bindings ?? {}} idPrefix="message-bindings"
          errors={problems} errorPrefix={`${prefix}/bindings`} onChange={setBindings}
        />
      ),
    },
    { id: "docs", title: "Docs & tags", count: (message.tags?.length ?? 0) + (message.externalDocs ? 1 : 0), body: cardForm(DOCS_KEYS) },
    { id: "correlation", title: "Correlation id", count: message.correlationId ? 1 : 0, body: cardForm(CORRELATION_KEYS) },
    { id: "more", title: "More", count: setFieldCount(template, MORE_KEYS, formValue), body: cardForm(MORE_KEYS) },
    ...(hasAttributes(options.metadataAttributes, "message", message)
      ? [{
        id: "attributes", title: "Metadata", count: extensionCount(message),
        body: (
          <AttributesSection
            target="message" definitions={options.metadataAttributes ?? []} extensions={message.extensions}
            onChange={(next) => patch((m) => withExtensions(m, next))}
          />
        ),
      }]
      : []),
  ].map((p) => ({ ...p, broken: errored.has(p.id) }));

  return (
    <div className="min-w-0 space-y-space-4" data-testid="message-form">
      {keyAdvice && <p data-testid="message-key-git-warning" className="text-caption text-warning">{keyAdvice} Rename it from the message tab (F2).</p>}
      <div data-testid="message-sent-on" className="flex flex-wrap items-center gap-space-2 text-body-small">
        {sentOnChannels.length > 0 ? (
          <>
            <span className="text-muted-foreground">Sent on</span>
            {sentOnChannels.map((c) => (
              <button
                key={c.key} type="button" data-testid={`message-sent-on-chip-${c.key}`} onClick={() => pane.select("channels")}
                title="Change the channels this message is sent on"
                className="rounded-full border border-border bg-muted/40 px-space-2 py-0.5 text-caption text-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {channelLabel(c)}
              </button>
            ))}
          </>
        ) : (
          <>
            <span className="text-muted-foreground">Not sent on any channel</span>
            <Button type="button" variant="link" size="sm" data-testid="message-sent-on-choose" onClick={() => pane.select("channels")} className="h-auto p-0">
              Choose channels
            </Button>
          </>
        )}
      </div>

      <div onBlur={(e) => { if (leftForm(e)) nameKeyFromContent(); }}>
        <PaneRail idPrefix="message-card" label="Message parts" panes={panes} active={pane.active} onSelect={pane.select} keepMounted={KEEP_MOUNTED} corePanes={CORE_PANES} />
      </div>

      <div className="flex justify-end gap-space-2">
        <Button type="button" variant="outline" onClick={duplicate} data-testid="message-duplicate" aria-label="Duplicate message" className="gap-space-2 text-muted-foreground">
          <Copy className="size-4" /> Duplicate
        </Button>
        <Button type="button" variant="outline" onClick={remove} data-testid="message-remove" className="gap-space-2 text-muted-foreground hover:text-destructive">
          <Trash2 className="size-4" /> Remove message
        </Button>
      </div>
    </div>
  );
}
