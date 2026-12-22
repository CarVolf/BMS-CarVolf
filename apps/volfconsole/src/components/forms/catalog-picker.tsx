"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@bms-carvolf/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@bms-carvolf/ui/popover";
import { cn } from "@bms-carvolf/ui/utils";
import { searchRank } from "@bms-carvolf/utils/search";

/*
 * Catalogue picker for services and parts: a select-style box that opens a list with a search
 * field, items grouped under category headings, and a detail line under each name (price,
 * time, stock). Typing a name that isn't in the list offers Add "…" to keep it as written.
 */

export type CatalogItem = { value: string; label: string; sub?: string; keywords?: string; disabled?: boolean };
export type CatalogGroup = { label: string; items: CatalogItem[] };

/** Between the parts of an option's cmdk value (name, details, id): only the first two are searched. */
const SEP = "\u001f";
const CREATE = "__create__";

/** Only options with every typed word; Add "…" always stays, below them. */
function filterOption(value: string, search: string): number {
  if (value === CREATE) return 0.01;
  const [name = "", details = ""] = value.split(SEP);
  return searchRank(name, details, search);
}

export function CatalogPicker({
  value,
  display,
  groups,
  onChange,
  onCreate,
  placeholder = "Select or type",
  searchPlaceholder = "Search",
  emptyText = "Nothing matches.",
  className,
  onBlur,
  autoOpen = false,
  searchFirst = false,
  footer,
  ...a11y
}: {
  /** Selected item value; "" for none. */
  value: string;
  /** What the box shows: the chosen item, or a typed name. */
  display?: string;
  groups: CatalogGroup[];
  onChange: (value: string) => void;
  onCreate?: (text: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
  onBlur?: () => void;
  /**
   * Open the list, cursor in its search box, as soon as the picker appears: for a line just added
   * with Add Part / Add Service, so the next tap types the name (on a phone, the keyboard opens).
   */
  autoOpen?: boolean;
  /** List nothing until something is typed: for long lists nobody scrolls, like parts. */
  searchFirst?: boolean;
  /** Under the list, inside the popover: e.g. the part pickers' Show All Parts switch. Given the search text when a function. */
  footer?: ReactNode | ((query: string) => ReactNode);
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const text = query.trim();

  // Mount only: a later change of the flag never reopens it. The timeout lets a sheet opening
  // around the picker place its own focus first, so the search box keeps the cursor.
  const autoOpenOnMount = useRef(autoOpen);
  useEffect(() => {
    if (!autoOpenOnMount.current) return;
    const t = setTimeout(() => setOpen(true), 0);
    return () => clearTimeout(t);
  }, []);
  const exact = groups.some((g) => g.items.some((i) => i.label.toLowerCase() === text.toLowerCase()));
  const canCreate = Boolean(onCreate) && text.length > 0 && !exact;
  const waiting = searchFirst && text.length === 0;

  function close(next: boolean) {
    setOpen(next);
    if (!next) {
      setQuery("");
      onBlur?.();
    }
  }

  return (
    <Popover open={open} onOpenChange={close}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={a11y.id}
          aria-label={a11y["aria-label"] ? `${a11y["aria-label"]}: ${display || placeholder}` : undefined}
          aria-describedby={a11y["aria-describedby"]}
          data-invalid={a11y["aria-invalid"] ? "true" : undefined}
          className={cn(
            "flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 text-left text-sm outline-none focus-visible:border-ring focus-visible:ring focus-visible:ring-ring/50 aria-expanded:border-ring data-[invalid=true]:border-destructive",
            className,
          )}
        >
          <span className={cn("truncate", !display && "text-muted-foreground")}>{display || placeholder}</span>
          <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-72 p-0"
        // The search box, not the list, takes the cursor when the picker opens.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <Command loop filter={filterOption}>
          <CommandInput ref={searchRef} placeholder={searchPlaceholder} value={query} onValueChange={setQuery} enterKeyHint="search" />
          <CommandList className="max-h-80">
            {!canCreate && <CommandEmpty>{waiting ? "Type to search." : onCreate ? "Type a name to add it." : emptyText}</CommandEmpty>}
            {(waiting ? [] : groups).map((g) =>
              g.items.length ? (
                <CommandGroup key={g.label} heading={g.label} className="**:[[cmdk-group-heading]]:tracking-wide **:[[cmdk-group-heading]]:uppercase">
                  {g.items.map((i) => (
                    <CommandItem
                      key={i.value}
                      value={[i.label, `${i.sub ?? ""} ${i.keywords ?? ""}`, i.value].join(SEP)}
                      disabled={i.disabled}
                      data-checked={i.value === value}
                      onSelect={() => {
                        onChange(i.value);
                        close(false);
                      }}
                      className="items-start py-2.5"
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-sm text-foreground">{i.label}</span>
                        {i.sub && <span className="text-xs text-muted-foreground">{i.sub}</span>}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null,
            )}
            {canCreate && (
              <CommandGroup heading="Not in the list">
                <CommandItem
                  value={CREATE}
                  onSelect={() => {
                    onCreate?.(text);
                    close(false);
                  }}
                  className="py-2.5"
                >
                  <Plus className="size-4 text-primary" aria-hidden />
                  <span className="text-sm">
                    Add <span className="font-medium">“{text}”</span>
                  </span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
          {footer && !waiting && <div className="border-t border-border">{typeof footer === "function" ? footer(text) : footer}</div>}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
