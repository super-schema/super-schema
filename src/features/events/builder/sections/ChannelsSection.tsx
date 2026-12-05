"use client";

// src/features/events/builder/sections/ChannelsSection.tsx
// The event's one channel (its topic). At the top, the protocols the topic flows on, as removable chips and a "+ Add protocol"
// picker; below, one box per protocol ("Kafka", "Pulsar", "Kafka 2") with its address, convention hint, address parameters and any
// binding fields the user adds as key/value rows. Then the allowed messages, the shared optional fields (title, summary, description,
// tags, external docs, payload format override) added the same way, metadata, and Remove. Each box is published as its own AsyncAPI
// channel keyed by its box name (`channel-protocols.ts`). Every edit goes through `draft.update(fn)`.
//
// The pieces the Messages and Operations sections share live in ./graph-parts; the ones Operations imports from here are re-exported.
import { useMemo, useRef, useState } from "react";
import { Check, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import type { JsonObject, JsonSchemaDialect } from "@/lib/event-specs/types";
import { boxLabel, boxNames } from "@/lib/events/document/channel-protocols";
import type { DocChannel, DocChannelParameter, DocChannelProtocol, DocumentProblem, EventDocument } from "@/lib/events/document/types";
import { JSON_SCHEMA_DIALECTS } from "@/lib/events/inputs";
import { ENTITY_JSON_SCHEMA_DIALECT } from "@/lib/events/document/representation";
import { BINDING_PROTOCOLS, bindingProtocolLabel, bindingTemplate, TEMPLATES, type FieldTemplate } from "@/lib/events/templates";
import { addSuggestedChannel, conventionState, suggestedBox } from "../channel-suggestion";
import { isEventSectionEnabled, lockedChannelBindingKeys, type EventAuthoringConfiguration } from "@/lib/events/authoring";
import type { ChannelNamingContext } from "@/lib/events/channel-naming";
import type { SectionProps } from "../EventBuilder";
import { AttributesSection } from "@/components/custom/metadata/AttributesSection";
import type { MetadataAttributeDefinition } from "@/types/schemas/metadata-attribute";
import { withExtensions } from "../attributes";
import { externalItemLabel } from "../labels";
import { problemMessage, problemsByField, uniqueProblems } from "../problems";
import { buildReferenceContext } from "../references";
import { TemplateForm, type TemplateFormContext } from "../template";
import type { DraftState } from "../use-event-draft";
import { ExternalRefsCard } from "./ExternalRefsCard";
import { useFocusOnAdd } from "./focus-on-add";
import { AddPicker } from "./AddPicker";
import { OptionalFields } from "./OptionalFields";
import { SectionHeading } from "./SectionHeading";
import {
  blockedText, channelLabel, CheckboxGroup, messageLabel, Notice, plural, pointerSegment, setMessageAllowed, withoutChannel,
} from "./graph-parts";

export {
  allChannelKeys, allMessageKeys, blockedText, CheckboxGroup, Notice, operationsUsingMessage, plural, renameAndSelect, setMessageAllowed,
} from "./graph-parts";
export type { CheckOption } from "./graph-parts";

/** A channel set to JSON Schema starts on the dialect entities render in, so its payloads are not down-converted. */
const DEFAULT_DIALECT: JsonSchemaDialect = ENTITY_JSON_SCHEMA_DIALECT;
const PROTOCOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NAME_PROBLEM = "Use letters, digits, dots, dashes and underscores, starting with a letter or digit.";
/** `kafka-2` is how a second Kafka box is named: a protocol name may not end like that. */
const NUMBERED = /-\d+$/;
const NUMBERED_PROBLEM = "A protocol name cannot end in a dash and a number: that is how repeated protocols are named.";

// ── address parameters ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The distinct `{name}` expressions of an address, in order. Names are kept as typed: the parser looks them up as typed. */
export function addressParameterNames(address: string | null): string[] {
  const names: string[] = [];
  for (const m of (address ?? "").trim().matchAll(/\{([^{}]*)\}/g)) {
    if (m[1].trim() !== "" && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

/**
 * `parameters` after the address changed from `before` to `after`: every name in the new address has a definition (existing ones
 * are kept, new ones start empty), definitions of names that just left the address are dropped, and definitions the address never
 * mentioned are left alone. `undefined` when nothing is left, so the document never stores an empty `parameters`.
 */
export function syncParameters(
  parameters: Record<string, JsonObject> | undefined, before: string | null, after: string | null,
): Record<string, JsonObject> | undefined {
  const was = new Set(addressParameterNames(before));
  const now = addressParameterNames(after);
  const kept = Object.entries(parameters ?? {}).filter(([name]) => now.includes(name) || !was.has(name));
  const have = new Set(kept.map(([name]) => name));
  const added = now.filter((name) => !have.has(name)).map((name): [string, JsonObject] => [name, {}]);
  const next = [...kept, ...added];
  return next.length > 0 ? Object.fromEntries(next) : undefined;
}

/** The box with a new address; its parameters follow the `{name}` expressions. */
export function withAddress(box: DocChannelProtocol, address: string | null): DocChannelProtocol {
  const next: DocChannelProtocol = { ...box, address };
  const parameters = syncParameters(box.parameters as Record<string, JsonObject> | undefined, box.address, address);
  if (parameters) next.parameters = parameters as Record<string, DocChannelParameter>;
  else delete next.parameters;
  return next;
}

// ── the shared optional fields ──────────────────────────────────────────────────────────────────────────────────────────

const SHARED_TEMPLATE_KEYS = ["title", "summary", "description", "tags", "externalDocs"] as const;
const FORMAT_FIELDS: FieldTemplate[] = [
  {
    key: "format", label: "Payload format override", kind: "enum", group: "more",
    help: "Forces every message on this channel into one format. Leave it out: each message then uses its own representation.",
    options: [{ value: "avro", label: "Avro" }, { value: "json-schema", label: "JSON Schema" }, { value: "protobuf", label: "Protobuf" }],
  },
  {
    key: "formatDialect", label: "JSON Schema dialect", kind: "enum", group: "more", when: { field: "format", oneOf: ["json-schema"] },
    options: JSON_SCHEMA_DIALECTS.map((d) => ({ value: d, label: d })),
  },
];
const SHARED_FIELDS: FieldTemplate[] = [
  ...TEMPLATES.channel.fields.filter((f) => (SHARED_TEMPLATE_KEYS as readonly string[]).includes(f.key)),
  ...FORMAT_FIELDS,
];
const SHARED_KEYS = SHARED_FIELDS.map((f) => f.key);

/** The channel's shared optional fields, as the OptionalFields form sees them. */
function sharedValue(c: DocChannel): Record<string, unknown> {
  const source = c as unknown as Record<string, unknown>;
  return Object.fromEntries(SHARED_KEYS.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));
}

/** The channel with the shared fields replaced by `next`. JSON Schema always carries a dialect; other formats carry none. */
function applyShared(c: DocChannel, next: Record<string, unknown>): DocChannel {
  const out: Record<string, unknown> = { ...c };
  for (const k of SHARED_KEYS) delete out[k];
  for (const k of SHARED_KEYS) if (next[k] !== undefined) out[k] = next[k];
  if (out.format === "json-schema") out.formatDialect ??= DEFAULT_DIALECT;
  else delete out.formatDialect;
  return out as unknown as DocChannel;
}

/** For a protocol without a binding template, the whole binding is one JSON row (its problems are reported at `…/bindings`). */
const JSON_BINDING_KEY = "bindings";
/**
 * A box's binding fields: the protocol's channel binding template plus a JSON row for every stored field the template does not know
 * (an imported value), so it can be seen and removed. `null` for a protocol without a template.
 */
function bindingFields(protocol: string, bindings: Record<string, unknown>): FieldTemplate[] | null {
  const fields = bindingTemplate(protocol.trim().toLowerCase(), "channel")?.fields;
  if (!fields) return null;
  const known = new Set(fields.map((f) => f.key));
  const unknown = Object.keys(bindings).filter((k) => !known.has(k)).map((k): FieldTemplate => ({ key: k, label: k, kind: "json", group: "more" }));
  return [...fields, ...unknown];
}

// ── section ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function ChannelsSection({ draft, options, onSelectItem }: SectionProps) {
  const { doc, update } = draft;
  const channel = doc.channels[0] ?? null;
  // The client parse and a failed save usually report the same problems: show each once.
  const problems = useMemo(() => uniqueProblems(draft.problems.concat(draft.serverProblems)), [draft.problems, draft.serverProblems]);
  const context = useMemo(() => buildReferenceContext(doc, { entityOptions: options.entityOptions }), [doc, options.entityOptions]);
  const [addedKey, setAddedKey] = useState<string | null>(null);
  useFocusOnAdd(addedKey, channel?.key ?? null, "channel-box-0-address");
  const naming = options.channelNaming;
  const serversEditable = isEventSectionEnabled("servers", options.eventAuthoring);

  function addChannel() {
    // Starts on the domain's platform (else the first server's protocol) with the convention's address and bindings.
    const { key } = addSuggestedChannel(doc, naming, { serversEditable });
    update((d) => addSuggestedChannel(d, naming, { serversEditable }).doc);
    setAddedKey(key);
    onSelectItem(key);
  }

  return (
    <section aria-labelledby="channels-heading" data-testid="section-channels" className="space-y-space-6">
      <SectionHeading section="channels" title="Channel">
        The topic this event flows on, and the protocols it flows on.
      </SectionHeading>

      {!channel ? (
        <div data-testid="channel-empty" className="space-y-space-3 rounded-lg border border-dashed border-border p-space-6 text-center">
          <p className="text-heading-3 text-foreground">No channel yet</p>
          <p className="text-body-small text-muted-foreground">A channel is the topic or queue the event travels on. Operations send and receive on it.</p>
          <Button type="button" onClick={addChannel} data-testid="channel-empty-add" className="gap-space-2"><Plus className="size-4" /> Add channel</Button>
        </div>
      ) : (
        <div className="space-y-space-4">
          <ExtraChannels draft={draft} onSelectItem={onSelectItem} />
          <ChannelForm
            key={channel.key} draft={draft} channel={channel} problems={problems} context={context} definitions={options.metadataAttributes ?? []}
            onSelectItem={onSelectItem} naming={naming} justAdded={addedKey === channel.key} authoring={options.eventAuthoring}
          />
        </div>
      )}
      <ExternalRefsCard kind="channel" draft={draft} problems={problems} />
    </section>
  );
}

/** Channels after the first (an event has one; older or imported events may have more): listed with a Remove button each. */
function ExtraChannels({ draft, onSelectItem }: { draft: DraftState; onSelectItem: (key: string | null) => void }) {
  const { doc } = draft;
  const { confirm, confirmDialog } = useConfirm();
  const extra = doc.channels.slice(1);
  if (extra.length === 0) return null;
  return (
    <div data-testid="channel-extra" className="space-y-space-2 rounded-md border border-warning/40 bg-warning/10 p-space-3 text-body-small">
      {confirmDialog}
      <p className="text-foreground">An event has one channel; this one has more. They are still published (as <code className="font-mono">&lt;channel&gt;-&lt;protocol&gt;</code>), but only the channel below can be edited here. Remove the others when you can.</p>
      <ul className="space-y-space-1">
        {extra.map((c, i) => (
          <li key={`${c.key}-${i}`} className="flex items-center justify-between gap-space-2">
            <span className="min-w-0 truncate"><code className="font-mono">{c.key}</code> <span className="text-muted-foreground">{channelLabel(c)}</span></span>
            <Button
              type="button" variant="outline" size="sm" data-testid={`channel-extra-remove-${i + 1}`}
              onClick={() => { void removeChannel(draft, i + 1, confirm, onSelectItem); }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Confirm = ReturnType<typeof useConfirm>["confirm"];

/** Removes the channel at `index`, after confirming when operations use it (they are deleted, or lose their reply). */
async function removeChannel(draft: DraftState, index: number, confirm: Confirm, onSelectItem: (key: string | null) => void) {
  const { doc, update } = draft;
  const key = doc.channels[index].key;
  const onIt = doc.operations.filter((o) => o.channelKey === key);
  const replyingOnIt = doc.operations.filter((o) => o.channelKey !== key && o.reply?.channelKey === key);
  if (onIt.length + replyingOnIt.length > 0) {
    const consequences = [
      onIt.length > 0 ? `delete ${plural(onIt.length, "operation")} (${onIt.map((o) => o.key).join(", ")})` : null,
      replyingOnIt.length > 0 ? `remove the reply of ${plural(replyingOnIt.length, "operation")} (${replyingOnIt.map((o) => o.key).join(", ")})` : null,
    ].filter(Boolean).join(" and ");
    const ok = await confirm({
      title: `Remove channel "${key}"?`,
      description: `Channel "${key}" is used by operations. Removing it will ${consequences}.`,
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
  }
  update((d) => {
    const channelsLeft = d.channels.filter((_, i) => i !== index);
    const stillDefined = channelsLeft.some((c) => c.key === key) || d.externalRefs.some((r) => r.kind === "channel" && r.key === key);
    return stillDefined ? { ...d, channels: channelsLeft } : withoutChannel({ ...d, channels: channelsLeft }, key);
  });
  onSelectItem(null);
}

function ChannelForm({ draft, channel, problems, context, definitions, onSelectItem, naming, justAdded, authoring }: {
  draft: DraftState; channel: DocChannel; problems: DocumentProblem[];
  context: TemplateFormContext; definitions: readonly MetadataAttributeDefinition[]; onSelectItem: (key: string | null) => void;
  naming?: ChannelNamingContext;
  /** The channel was just added: its first box opens with the address in edit mode, so the user can type at once. */
  justAdded?: boolean;
  authoring?: EventAuthoringConfiguration;
}) {
  const { doc, update } = draft;
  const { confirm, confirmDialog } = useConfirm();
  const [blocked, setBlocked] = useState<string | null>(null);
  const prefix = "/channels/0";
  const errorAt = (suffix: string) => problemMessage(problemsByField(problems, `${prefix}${suffix}`));

  function patch(change: (c: DocChannel, d: EventDocument) => DocChannel) {
    update((d) => ({ ...d, channels: d.channels.map((c, i) => (i === 0 ? change(c, d) : c)) }));
  }
  function patchBox(index: number, change: (box: DocChannelProtocol) => DocChannelProtocol) {
    patch((c) => ({ ...c, protocols: c.protocols.map((b, j) => (j === index ? change(b) : b)) }));
  }

  function addProtocol(protocol: string) {
    patch((c) => ({ ...c, protocols: [...c.protocols, suggestedBox(protocol, naming)] }));
  }
  async function removeProtocol(index: number) {
    const box = channel.protocols[index];
    const hasContent = Boolean(box.address) || Boolean(box.bindings && Object.keys(box.bindings).length > 0) || box.serverKeys.length > 0;
    if (hasContent) {
      const label = boxLabel(channel.protocols, index);
      const ok = await confirm({
        title: `Remove ${label}?`,
        description: `The event will no longer flow on ${label}: its address and settings are removed.`,
        confirmLabel: "Remove",
        destructive: true,
      });
      if (!ok) return;
    }
    patch((c) => ({ ...c, protocols: c.protocols.filter((_, j) => j !== index) }));
  }

  function toggleMessage(messageKey: string, on: boolean) {
    const result = setMessageAllowed(doc, channel.key, messageKey, on);
    if ("blockedBy" in result) {
      setBlocked(blockedText(messageKey, channel.key, result.blockedBy));
      return;
    }
    setBlocked(null);
    update((d) => {
      const next = setMessageAllowed(d, channel.key, messageKey, on);
      return "doc" in next ? next.doc : d;
    });
  }

  const protocolsError = problemMessage(problems.filter((p) => p.pointer === `${prefix}/protocols`));
  // React keys: the box name, made unique for the (invalid, reported) case of two boxes with one name.
  const names = boxNames(channel.protocols).map((n, j, all) => (all.indexOf(n) === j ? n : `${n}#${j}`));

  return (
    <div className="max-w-2xl space-y-space-4" data-testid="channel-form" data-channel-key={channel.key}>
      {confirmDialog}
      <section aria-labelledby="channel-protocols-heading" className="space-y-space-3">
        <div className="flex flex-wrap items-center gap-space-2">
          <h3 id="channel-protocols-heading" className="text-body font-medium text-foreground">Protocols</h3>
          <ul aria-labelledby="channel-protocols-heading" data-testid="channel-protocols" className="flex flex-wrap items-center gap-space-2">
            {channel.protocols.map((_, j) => {
              const label = boxLabel(channel.protocols, j);
              return (
                <li key={names[j]} data-testid={`channel-protocol-chip-${j}`} className="inline-flex items-center gap-space-1 rounded-full border border-border bg-muted/40 py-0.5 pl-space-3 pr-space-1 text-body-small">
                  {label}
                  <Button
                    type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${label}`} data-testid={`channel-protocol-remove-${j}`}
                    disabled={channel.protocols.length === 1} title={channel.protocols.length === 1 ? "A channel flows on at least one protocol" : undefined}
                    onClick={() => { void removeProtocol(j); }}
                  >
                    <X aria-hidden="true" className="size-3" />
                  </Button>
                </li>
              );
            })}
          </ul>
          <AddPicker
            label="Add protocol" testId="channel-protocol-add" onPick={addProtocol}
            items={BINDING_PROTOCOLS.map((p) => ({ value: p, label: bindingProtocolLabel(p) }))}
            custom={(text) => (!PROTOCOL_NAME.test(text) ? { value: null, problem: NAME_PROBLEM }
              : NUMBERED.test(text) ? { value: null, problem: NUMBERED_PROBLEM } : { value: text.toLowerCase() })}
          />
        </div>
        {protocolsError && <p data-testid="channel-protocols-error" className="text-body-small text-destructive">{protocolsError}</p>}
        {channel.protocols.map((box, j) => (
          <ProtocolBox
            // Keyed by box name, not position: removing a box must not hand its form state to the next one.
            key={names[j]} index={j} label={boxLabel(channel.protocols, j)} box={box} problems={problems} prefix={`${prefix}/protocols/${j}`}
            naming={naming} startEditing={justAdded && j === 0} authoring={authoring} onChange={(change) => patchBox(j, change)}
          />
        ))}
      </section>

      <CheckboxGroup
        id="channel-messages" label="Allowed messages" checked={channel.messageKeys} onToggle={toggleMessage} error={errorAt("/messageKeys")}
        options={[
          ...doc.messages.map((m) => ({ value: m.key, label: messageLabel(m) })),
          // An operation can only use an external message on a channel that allows it.
          ...doc.externalRefs.filter((r) => r.kind === "message").map((r) => ({ value: r.key, label: externalItemLabel(r.key) })),
        ]}
        empty="No messages yet. Add one in Messages, then allow it here."
        hint="Operations on this channel can only use these messages."
      />
      {blocked && <Notice id="channel-messages-blocked">{blocked}</Notice>}

      <OptionalFields
        fields={SHARED_FIELDS} value={sharedValue(channel)} idPrefix="channel" errorPrefix={prefix} errors={problems} context={context}
        onChange={(next) => patch((c) => applyShared(c, next))}
      />

      <AttributesSection
        target="channel" definitions={definitions} extensions={channel.extensions}
        onChange={(next) => patch((c) => withExtensions(c, next))}
      />

      <div className="flex justify-end">
        <Button
          type="button" variant="outline" data-testid="channel-remove" className="gap-space-2 text-muted-foreground hover:text-destructive"
          onClick={() => { void removeChannel(draft, 0, confirm, onSelectItem); }}
        >
          <Trash2 className="size-4" /> Remove channel
        </Button>
      </div>
    </div>
  );
}

/** One protocol box: its address (always), the convention hint, a card per address parameter, and binding fields added on demand. */
function ProtocolBox({ index, label, box, problems, prefix, naming, startEditing, authoring, onChange }: {
  index: number; label: string; box: DocChannelProtocol; problems: DocumentProblem[]; prefix: string; naming?: ChannelNamingContext;
  startEditing?: boolean; authoring?: EventAuthoringConfiguration;
  onChange: (change: (box: DocChannelProtocol) => DocChannelProtocol) => void;
}) {
  const id = `channel-box-${index}`;
  const addressError = problemMessage(problemsByField(problems, `${prefix}/address`));
  const parameterNames = addressParameterNames(box.address);
  const parameterError = problemMessage(problems.filter((p) => p.pointer === `${prefix}/parameters`));
  const bindings = (box.bindings ?? {}) as Record<string, unknown>;
  const fields = bindingFields(box.protocol, bindings);
  // The address is the topic: a binding that names another one is offered only when the tenant allows it.
  const lockedKeys = lockedChannelBindingKeys(box.protocol, authoring);
  const locked = lockedKeys.length > 0
    ? { keys: lockedKeys, reason: "The address is the topic name. Overriding it is off in Tenant → Authoring; remove this value." }
    : undefined;

  function setBindings(next: Record<string, unknown>) {
    onChange((b) => {
      const copy = { ...b };
      if (Object.keys(next).length === 0) delete copy.bindings;
      else copy.bindings = next as JsonObject;
      return copy;
    });
  }

  return (
    <section aria-labelledby={`${id}-heading`} data-testid={id} className="space-y-space-3 rounded-lg border border-border p-space-4">
      <h4 id={`${id}-heading`} className="text-body font-medium text-foreground">{label}</h4>
      <AddressRow id={id} box={box} error={addressError} startEditing={startEditing} onChange={(address) => onChange((b) => withAddress(b, address))} />
      <ConventionHint box={box} naming={naming} testId={`${id}-convention`} onUse={(address) => onChange((b) => withAddress(b, address))} />
      {parameterNames.length > 0 && (
        <div data-testid={`${id}-parameters`} className="space-y-space-3 rounded-md bg-muted/40 p-space-3">
          <p className="text-caption text-muted-foreground">Parameters: one for each {"{name}"} in the address.</p>
          {parameterNames.map((name, i) => (
            <fieldset key={name} data-testid={`${id}-parameter-${i}`} className="space-y-space-3 rounded-md border border-border bg-background p-space-3">
              <legend className="px-space-1 text-caption text-muted-foreground">{`Parameter "${name}"`}</legend>
              <TemplateForm
                template={TEMPLATES.channelParameter} value={(box.parameters?.[name] ?? {}) as Record<string, unknown>} idPrefix={`${id}-parameter-${i}`}
                errors={problems} errorPrefix={`${prefix}/parameters/${pointerSegment(name)}`}
                onChange={(next) => onChange((b) => ({ ...b, parameters: { ...(b.parameters ?? {}), [name]: next as DocChannelParameter } }))}
              />
            </fieldset>
          ))}
          {parameterError && <p data-testid={`${id}-parameters-error`} className="text-body-small text-destructive">{parameterError}</p>}
        </div>
      )}
      {fields ? (
        <OptionalFields
          fields={fields} value={bindings} idPrefix={`${id}-bindings`} errorPrefix={`${prefix}/bindings`} errors={problems} onChange={setBindings}
          locked={locked}
        />
      ) : (
        <OptionalFields
          fields={[{ key: JSON_BINDING_KEY, label: `${label} settings (JSON)`, kind: "json", group: "more", help: `No template for ${box.protocol}: write its binding as JSON.` }]}
          value={Object.keys(bindings).length > 0 ? { [JSON_BINDING_KEY]: bindings } : {}} idPrefix={`${id}-bindings`} errorPrefix={prefix} errors={problems}
          onChange={(next) => setBindings((next[JSON_BINDING_KEY] ?? {}) as Record<string, unknown>)}
        />
      )}
    </section>
  );
}

/**
 * A box's address as a key/value row: "Address" on the left, the address on the right with a pencil to edit it. The input shows while
 * editing, while the address is empty, and while it has a problem; Enter, Escape, Done or leaving the field ends editing.
 */
function AddressRow({ id, box, error, startEditing, onChange }: {
  id: string; box: DocChannelProtocol; error?: string; startEditing?: boolean; onChange: (address: string | null) => void;
}) {
  const [editing, setEditing] = useState(Boolean(startEditing));
  // Focus goes back to the pencil when editing ends from the keyboard or Done, so it is not lost with the input.
  const restoreFocus = useRef(false);
  const inputId = `${id}-address`;
  const showInput = editing || !box.address || Boolean(error);

  function finish(keepFocus: boolean) {
    if (!box.address || error) return;
    restoreFocus.current = keepFocus;
    setEditing(false);
  }

  return (
    <div className="space-y-space-1">
      <div className="grid grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-x-space-3">
        <label htmlFor={showInput ? inputId : undefined} id={`${inputId}-label`} className="text-caption text-muted-foreground">Address</label>
        {showInput ? (
          <Input
            id={inputId} data-testid={inputId} value={box.address ?? ""} autoComplete="off" spellCheck={false} autoFocus={editing}
            placeholder={box.protocol === "pulsar" ? "persistent://tenant/namespace/topic" : "orders.created"}
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${inputId}-error` : undefined}
            onChange={(e) => { setEditing(true); onChange(e.target.value.trim() === "" ? null : e.target.value); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); finish(true); } }}
            onBlur={(e) => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget)) finish(false); }}
          />
        ) : (
          <code data-testid={`${inputId}-value`} aria-labelledby={`${inputId}-label`} className="min-w-0 break-all font-mono text-body-small text-foreground">
            {box.address}
          </code>
        )}
        {showInput ? editing && (
          <Button
            type="button" variant="ghost" size="icon-sm" aria-label="Done editing address" data-testid={`${inputId}-done`}
            disabled={!box.address || Boolean(error)} onClick={() => finish(true)} className="text-muted-foreground"
          >
            <Check aria-hidden="true" className="size-4" />
          </Button>
        ) : (
          <Button
            type="button" variant="ghost" size="icon-sm" aria-label="Edit address" data-testid={`${inputId}-edit`}
            onClick={() => setEditing(true)} className="text-muted-foreground"
            ref={(el) => { if (el && restoreFocus.current) { restoreFocus.current = false; el.focus(); } }}
          >
            <Pencil aria-hidden="true" className="size-4" />
          </Button>
        )}
      </div>
      {error && <p id={`${inputId}-error`} className="pl-[calc(9rem+var(--spacing-space-3))] text-body-small text-destructive">{error}</p>}
    </div>
  );
}

/**
 * Under a box's address, only when it matters: an address that differs from the tenant's channel naming convention (Tenant → Events)
 * is flagged, with the convention's address and a button to use it; nothing is ever rewritten without the user asking. An address
 * that follows the convention shows nothing.
 */
function ConventionHint({ box, naming, testId, onUse }: { box: DocChannelProtocol; naming?: ChannelNamingContext; testId: string; onUse: (address: string) => void }) {
  const state = conventionState(box, naming);
  if (state.kind === "none" || state.kind === "follows") return null;
  if (state.kind === "unavailable") {
    return <p data-testid={testId} data-state="unavailable" className="text-caption text-muted-foreground">{state.message}</p>;
  }
  return (
    <div data-testid={testId} data-state="custom" className="flex flex-wrap items-center gap-space-2 rounded-md border border-warning/40 bg-warning/10 px-space-3 py-space-2 text-caption">
      <span className="rounded bg-warning/20 px-space-1 font-medium text-foreground">Custom</span>
      <span className="text-muted-foreground">
        {box.address ? "Differs from the tenant's naming convention, which gives" : "The tenant's naming convention gives"} <code className="font-mono break-all text-foreground">{state.address}</code>
      </span>
      <Button type="button" variant="ghost" size="xs" data-testid={`${testId}-use`} onClick={() => onUse(state.address)} className="ml-auto gap-space-1">
        <RotateCcw aria-hidden="true" className="size-3.5" /> Use convention
      </Button>
    </div>
  );
}
