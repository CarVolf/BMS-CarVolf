"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Car, FileText, Search, User, Wrench } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Command, CommandDialog, CommandGroup, CommandInput, CommandItem, CommandList } from "@bms-carvolf/ui/command";
import { Kbd } from "@bms-carvolf/ui/kbd";
import { Spinner } from "@bms-carvolf/ui/spinner";
import { cn } from "@bms-carvolf/ui/utils";
import { searchRecords } from "@bms-carvolf/core/features/search/actions";
import { EMPTY_RESULTS, parseQuery, type SearchHit, type SearchResults } from "@bms-carvolf/core/features/search/match";

const DEBOUNCE_MS = 200;

const GROUPS: { key: keyof SearchResults; heading: string; icon: React.ReactNode }[] = [
  { key: "vehicles", heading: "Vehicles", icon: <Car aria-hidden /> },
  { key: "jobs", heading: "Jobs", icon: <Wrench aria-hidden /> },
  { key: "invoices", heading: "Invoices", icon: <FileText aria-hidden /> },
  { key: "customers", heading: "Customers", icon: <User aria-hidden /> },
];

type State = { status: "idle" } | { status: "loading" } | { status: "error" } | { status: "done"; results: SearchResults };

/**
 * Header search (screens.md §1): a registration number, mobile, Job ID or invoice number, from
 * any page. Cmd/Ctrl+K opens it. Results come from the server scoped to the garage and to the
 * pages this person may open, and open in the same tab.
 */
export function GlobalSearch({ tone = "surface" }: { tone?: "surface" | "sidebar" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  // Each search gets a number; a reply that arrives after a newer search started is dropped.
  const seq = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const onQuery = (value: string) => {
    // Registrations, Job IDs and invoice numbers are all upper case; show them that way.
    const next = value.toUpperCase();
    setQuery(next);
    clearTimeout(timer.current);
    const id = ++seq.current;
    if (!parseQuery(next)) {
      setState({ status: "idle" });
      return;
    }
    setState({ status: "loading" });
    timer.current = setTimeout(() => {
      searchRecords(next).then(
        (results) => id === seq.current && setState({ status: "done", results }),
        () => id === seq.current && setState({ status: "error" }),
      );
    }, DEBOUNCE_MS);
  };

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) onQuery("");
  };

  const go = (hit: SearchHit) => {
    onOpenChange(false);
    router.push(hit.href);
  };

  const results = state.status === "done" ? state.results : EMPTY_RESULTS;
  const found = GROUPS.some((g) => results[g.key].length > 0);

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Search"
        aria-keyshortcuts="Meta+K Control+K"
        title="Search (Ctrl K)"
        onClick={() => setOpen(true)}
        className={cn(tone === "sidebar" && "text-sidebar-fg hover:bg-sidebar-hover hover:text-sidebar-fg-strong focus-visible:ring-white")}
      >
        <Search />
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Search"
        description="Find a vehicle, customer, job or invoice."
        className="max-md:top-4 sm:max-w-xl"
      >
        <Command shouldFilter={false} label="Search">
          <CommandInput
            value={query}
            onValueChange={onQuery}
            placeholder="Registration, mobile, Job ID or invoice no."
            aria-label="Search records"
            autoCapitalize="characters"
            maxLength={64}
          />
          <CommandList className="max-h-[min(24rem,60dvh)]">
            <div aria-live="polite" className="contents">
              {state.status === "idle" && (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                  Type a registration number, mobile number, Job ID or invoice number.
                </p>
              )}
              {state.status === "loading" && (
                <p className="flex items-center justify-center gap-2 px-3 py-6 text-sm text-muted-foreground">
                  <Spinner aria-hidden />
                  Searching
                </p>
              )}
              {state.status === "error" && (
                <p className="px-3 py-6 text-center text-sm text-destructive">Search didn&apos;t finish. Check your connection and try again.</p>
              )}
              {state.status === "done" && !found && (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                  Nothing matches <span className="font-mono whitespace-nowrap text-foreground">{query.trim()}</span> in this garage.
                </p>
              )}
            </div>
            {GROUPS.map((g) =>
              results[g.key].length ? (
                <CommandGroup key={g.key} heading={g.heading}>
                  {results[g.key].map((hit) => (
                    <CommandItem key={`${hit.kind}-${hit.id}`} value={`${hit.kind}-${hit.id}`} onSelect={() => go(hit)} className="gap-3 py-2">
                      <span className="text-muted-foreground">{g.icon}</span>
                      <span className="flex min-w-0 flex-col">
                        <span className={cn("truncate text-sm font-medium text-foreground", hit.kind !== "customer" && "font-mono")}>{hit.title}</span>
                        <span className="truncate text-xs text-muted-foreground">{hit.detail}</span>
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null,
            )}
          </CommandList>
          <div className="hidden items-center justify-end gap-3 border-t border-border px-3 pt-2 text-xs text-muted-foreground md:flex">
            <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> Move</span>
            <span className="flex items-center gap-1"><Kbd>Enter</Kbd> Open</span>
            <span className="flex items-center gap-1"><Kbd>Esc</Kbd> Close</span>
          </div>
        </Command>
      </CommandDialog>
    </>
  );
}
