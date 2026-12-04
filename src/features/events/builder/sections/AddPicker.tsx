"use client";

// src/features/events/builder/sections/AddPicker.tsx
// A quiet "+ Add …" button that opens a searchable list (Popover + Command, like PropertiesChooser). Choosing an item calls `onPick`
// with its value and closes the list. With `custom`, a typed text that matches no item can be chosen as it is (a protocol the list
// does not know). Test ids: the trigger is `testId`; inside, `${testId}-search`, `${testId}-item-<value>`, `${testId}-custom`.
import { useRef, useState } from "react";
import { Plus } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export interface AddPickerItem { value: string; label: string; hint?: string }

export interface AddPickerProps {
  items: AddPickerItem[];
  onPick: (value: string) => void;
  /** The trigger's text after the plus, e.g. "Add field". */
  label: string;
  testId: string;
  /** A typed text that matches no item: the value to add (null = it cannot be added, `problem` says why). */
  custom?: (text: string) => { value: string | null; problem?: string };
  disabled?: boolean;
}

export function AddPicker({ items, onPick, label, testId, custom, disabled }: AddPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((item) => {
    const hay = `${item.label} ${item.value} ${item.hint ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const typed = query.trim();
  const exact = items.some((item) => item.value.toLowerCase() === typed.toLowerCase() || item.label.toLowerCase() === typed.toLowerCase());
  const own = custom && typed !== "" && !exact ? custom(typed) : null;

  function pick(value: string) {
    setOpen(false);
    setQuery("");
    onPick(value);
  }

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) setQuery(""); }}>
      <PopoverTrigger
        type="button" data-testid={testId} disabled={disabled}
        className={buttonVariants({ size: "sm", variant: "ghost", className: "-ml-space-2 gap-1.5 text-muted-foreground" })}
      >
        <Plus aria-hidden="true" className="size-4" /> {label}
      </PopoverTrigger>
      <PopoverContent align="start" initialFocus={searchRef} className="w-[22rem] max-w-[calc(100vw-2rem)] gap-0 p-0">
        <Command shouldFilter={false} aria-label={label}>
          <CommandInput
            ref={searchRef} value={query} onValueChange={setQuery} data-testid={`${testId}-search`} placeholder="Search…" aria-label={`Search: ${label}`}
          />
          <CommandList>
            {shown.length === 0 && !own && <CommandEmpty>Nothing matches.</CommandEmpty>}
            {shown.length > 0 && (
              <CommandGroup>
                {shown.map((item) => (
                  <CommandItem key={item.value} value={item.value} data-testid={`${testId}-item-${item.value}`} onSelect={() => pick(item.value)}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body-small text-foreground">{item.label}</span>
                      {item.hint && <span className="block truncate text-caption text-muted-foreground">{item.hint}</span>}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {own && (
              <CommandGroup>
                <CommandItem
                  value={`custom:${typed}`} data-testid={`${testId}-custom`} disabled={own.value === null}
                  onSelect={() => { if (own.value !== null) pick(own.value); }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body-small text-foreground">{`Use “${typed}”`}</span>
                    {own.problem && <span className="block text-caption text-destructive">{own.problem}</span>}
                  </span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
