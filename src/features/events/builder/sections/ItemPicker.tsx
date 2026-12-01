"use client";

// src/features/events/builder/sections/ItemPicker.tsx
// The item picker of a list section (Messages, Channels, Operations, Servers): a dropdown that names the item being edited, in place of a
// tab strip. In the tab hierarchy scheme the builder outline is the L3 rail and the parts of an item (PaneRail) are the L4 switch, so the
// item itself is chosen from a menu rather than a second row of tabs. The menu lists every item with its subtitle and a dot for one with
// problems, offers a search from seven items on, and keeps the test id and `aria-current` of the old list row on each entry
// (`${prefix}-row-${key}`). The rename (pencil, F2) and add buttons sit beside the trigger.
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { KeyInput } from "../controls";

export interface PickerItem { key: string; label?: string; subtitle: string; broken: boolean }

/** From this many items on, the menu offers a search. */
const SEARCH_FROM = 7;

const itemName = (item: PickerItem) => item.label || item.key || "(no key)";

/**
 * `label` names the list ("Messages"), `prefix` the test ids (`${prefix}-row-${key}`, `${prefix}-picker`, `${prefix}-picker-search`).
 * Entries are keyed by position: two items can share a (broken) key, and an item's key changes under the user (a key named on leaving the
 * form) without the entry being thrown away. `onAdd` absent hides the add button; `addDisabled` / `addTitle` are for an add that cannot run
 * yet (an operation needs a channel first).
 */
export function ItemPicker({ label, prefix, items, activeIndex, onSelect, onAdd, addLabel = "Add", addTestId, addDisabled, addTitle, focusSignal, rename }: {
  label: string; prefix: string; items: readonly PickerItem[]; activeIndex: number; onSelect: (key: string) => void;
  onAdd?: () => void; addLabel?: string; addTestId?: string; addDisabled?: boolean; addTitle?: string;
  /** A number the host raises to ask for the cursor to go to the picker (after the item the user was in is removed). Not acted on at first render. */
  focusSignal?: number;
  /** Optional editing of the active item's reference key, enabled only by the host that owns its rename operation. */
  rename?: { id: string; label: string; actionLabel: string; taken: string[]; error?: string; warning?: (text: string) => string | null; onCommit: (next: string) => void };
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const active = items[activeIndex];
  const editing = !!rename && editingKey !== null && editingKey === active?.key;

  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) {
      const input = editor.current?.querySelector("input");
      input?.focus();
      input?.select();
    } else if (wasEditing.current) {
      trigger.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);

  // The host asks for the cursor on the picker by raising `focusSignal`.
  const lastSignal = useRef(focusSignal);
  useEffect(() => {
    if (focusSignal === lastSignal.current) return;
    lastSignal.current = focusSignal;
    trigger.current?.focus();
  }, [focusSignal]);

  const searchable = items.length >= SEARCH_FROM;
  const needle = query.trim().toLowerCase();
  // An entry shows a name or a title; the key (what problems and links name) is searchable too.
  const matches = items.map((item, index) => ({ item, index })).filter(({ item }) => needle === "" || `${itemName(item)} ${item.key}`.toLowerCase().includes(needle));

  function setMenu(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }

  function choose(index: number) {
    const item = items[index];
    setMenu(false);
    if (!item) return;
    setEditingKey(null);
    if (index !== activeIndex) onSelect(item.key);
  }

  // Up / down walk the entries (and leave the search for the first one), Home / End jump to the ends.
  function onListKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    const options = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[data-option]") ?? []);
    if (options.length === 0) return;
    const at = options.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = at < 0 ? 0 : Math.min(options.length - 1, at + 1);
    else if (e.key === "ArrowUp") next = at <= 0 ? (searchable && at === 0 ? -1 : 0) : at - 1;
    else if (e.key === "Home" && at >= 0) next = 0;
    else if (e.key === "End" && at >= 0) next = options.length - 1;
    if (next === null) return;
    e.preventDefault();
    if (next < 0) search.current?.focus();
    else options[next].focus();
  }

  return (
    <div className="flex min-w-0 items-center gap-space-1">
      {editing && rename && active ? (
        <div
          ref={editor} className="w-64 max-w-full"
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setEditingKey(null); } }}
        >
          <KeyInput
            id={rename.id} label={rename.label} value={active.key} taken={rename.taken} error={rename.error} warning={rename.warning}
            onCommit={(next) => { rename.onCommit(next); setEditingKey(null); }}
          />
        </div>
      ) : (
        <Popover open={open} onOpenChange={setMenu}>
          <PopoverTrigger
            ref={trigger} type="button" data-testid={`${prefix}-picker`} disabled={items.length === 0}
            aria-label={active ? `${label}: ${itemName(active)}` : label}
            title={active ? `${itemName(active)} — ${active.subtitle}` : undefined}
            onKeyDown={(e) => { if (rename && active && e.key === "F2") { e.preventDefault(); setEditingKey(active.key); } }}
            className="inline-flex h-8 min-w-0 max-w-full items-center gap-space-2 rounded-md border border-border bg-card px-space-3 text-body-small shadow-xs transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
          >
            {active?.broken && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-destructive" />}
            <span data-testid={active && rename ? `${rename.id}-value` : undefined} className="min-w-0 truncate font-medium text-foreground">
              {active ? itemName(active) : `No ${label.toLowerCase()}`}
            </span>
            {items.length > 1 && <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{activeIndex + 1} of {items.length}</span>}
            <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          </PopoverTrigger>
          <PopoverContent
            keepMounted align="start" initialFocus={searchable ? search : activeOption} data-testid={`${prefix}-picker-panel`}
            className="w-80 max-w-[calc(100vw-2rem)] gap-1 p-1" onKeyDown={onListKeyDown}
          >
            {searchable && (
              <Input
                ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Find in ${label.toLowerCase()}…`}
                aria-label={`Find in ${label.toLowerCase()}`} data-testid={`${prefix}-picker-search`} className="h-8"
                onKeyDown={(e) => { if (e.key === "Enter" && matches[0]) { e.preventDefault(); choose(matches[0].index); } }}
              />
            )}
            <ul ref={list} aria-label={label} className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
              {matches.map(({ item, index }) => {
                const isActive = index === activeIndex;
                const name = itemName(item);
                return (
                  <li key={index}>
                    <button
                      type="button" data-option ref={isActive ? activeOption : undefined}
                      data-testid={`${prefix}-row-${item.key}`} aria-current={isActive ? "true" : undefined}
                      title={`${name} — ${item.subtitle}`} onClick={() => choose(index)}
                      className={cn(
                        "flex w-full min-w-0 items-start gap-space-2 rounded-md px-space-2 py-1.5 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted",
                        isActive && "bg-muted/60",
                      )}
                    >
                      <Check aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0 text-foreground", !isActive && "invisible")} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-center gap-space-2">
                          <span className={cn("truncate text-body-small", isActive ? "font-medium text-foreground" : "text-foreground/90")}>{name}</span>
                          {item.key !== "" && name !== item.key && <span className="ml-auto truncate text-caption text-muted-foreground">{item.key}</span>}
                        </span>
                        {item.subtitle && <span className="truncate text-caption text-muted-foreground">{item.subtitle}</span>}
                      </span>
                      {item.broken && (
                        <>
                          <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-destructive" />
                          <span className="sr-only">has problems</span>
                        </>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {matches.length === 0 && <p className="px-space-3 py-space-4 text-center text-body-small text-muted-foreground">No match</p>}
          </PopoverContent>
        </Popover>
      )}

      {rename && active && !editing && (
        <Button
          type="button" size="icon-sm" variant="ghost" onClick={() => setEditingKey(active.key)}
          aria-label={rename.actionLabel} title={`${rename.actionLabel} (F2 on the picker)`}
        >
          <Pencil aria-hidden="true" data-icon="inline-start" />
        </Button>
      )}

      {onAdd && (
        <Button
          type="button" size="icon-sm" variant="ghost" onClick={onAdd} disabled={addDisabled} data-testid={addTestId}
          aria-label={addLabel} title={addTitle ?? addLabel} className="shrink-0"
        >
          <Plus aria-hidden="true" className="size-4" />
        </Button>
      )}
    </div>
  );
}
