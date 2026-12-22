"use client";

import { useRef, useState } from "react";
import { Check, ClipboardCheck } from "lucide-react";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { EmptyState } from "@/components/layout/empty-state";
import { Input } from "@bms-carvolf/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { cn } from "@bms-carvolf/ui/utils";
import { clearCountAction, enterCountAction } from "@bms-carvolf/core/features/inventory/stock-counts/actions";
import type { CountLineRow } from "@bms-carvolf/core/features/inventory/stock-counts/queries";
import { signedQty } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { formatQty, toMilli, unitName } from "@bms-carvolf/core/lib/quantity";

/**
 * The counting sheet: one box per part, in shelf order. A figure is saved when the person leaves
 * the box; Enter saves it and moves to the next. What the system has shows only after a part is
 * counted, so nobody copies it. The rows stay as loaded while someone works through them, even
 * under Not Counted. An opening count has no figure to compare with, so it only says Counted.
 */
export function CountSheet({ countId, rows, filtered, view, opening }: { countId: string; rows: CountLineRow[]; filtered: boolean; view: string; opening: boolean }) {
  const [kept] = useState(rows);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  if (kept.length === 0) {
    return filtered ? (
      <EmptyState icon={ClipboardCheck} title="No parts match" description="Try another part name, number or rack, or clear the filters." action={<ClearFiltersButton />} />
    ) : (
      <EmptyState
        icon={ClipboardCheck}
        title={view === "counted" ? "Nothing counted yet" : view === "left" ? "Every part is counted" : "No parts to count"}
        description={view === "left" ? "Submit the count for approval." : view === "counted" ? "Parts appear here as they are counted." : "Add parts to the catalogue first."}
      />
    );
  }
  return (
    <Table label="Parts to count">
      <TableHeader>
        <TableRow>
          <TableHead>Part</TableHead>
          <TableHead className="hidden md:table-cell">Rack / Shelf</TableHead>
          <TableHead>On the Shelf</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {kept.map((r, i) => (
          <SheetRow
            key={r.partId}
            countId={countId}
            row={r}
            opening={opening}
            boxRef={(el) => {
              boxes.current[i] = el;
            }}
            onNext={() => boxes.current[i + 1]?.focus()}
          />
        ))}
      </TableBody>
    </Table>
  );
}

type Saved = { counted: string; onHand: string; difference: string };
/** `other`: someone else counted this part. Only Enter, or a new figure, replaces theirs; leaving the box doesn't. */
type State = { kind: "idle" } | { kind: "saving" } | { kind: "error" | "other"; message: string };

function SheetRow({ countId, row, opening, boxRef, onNext }: { countId: string; row: CountLineRow; opening: boolean; boxRef: (el: HTMLInputElement | null) => void; onNext: () => void }) {
  const [value, setValue] = useState(row.entry?.counted ?? "");
  const [saved, setSaved] = useState<Saved | null>(row.entry);
  /** What this person knows is stored: someone else's newer figure isn't replaced until they have seen it. */
  const seen = useRef<string | null>(row.entry?.counted ?? null);
  const busy = useRef(false);
  const [state, setState] = useState<State>({ kind: "idle" });
  const id = `count-${row.partId}`;

  const failed = state.kind === "error" || state.kind === "other";

  async function save() {
    const typed = value.trim();
    if (busy.current) return;
    if (typed === (saved?.counted ?? "") && !failed) return;
    busy.current = true;
    setState({ kind: "saving" });
    try {
      if (typed === "") {
        const r = saved ? await clearCountAction(countId, row.partId) : null;
        if (r && !r.ok) return setState({ kind: "error", message: r.message });
        seen.current = null;
        setSaved(null);
        return setState({ kind: "idle" });
      }
      const r = await enterCountAction(countId, { partId: row.partId, counted: typed, seen: seen.current });
      if (!r.ok) return setState({ kind: "error", message: r.message });
      if ("other" in r.data) {
        seen.current = r.data.other.counted;
        return setState({ kind: "other", message: `${r.data.other.by} counted ${r.data.other.counted}. Press Enter to replace it with yours.` });
      }
      seen.current = r.data.counted;
      setSaved(r.data);
      setValue(r.data.counted);
      setState({ kind: "idle" });
    } catch {
      // The connection dropped: the figure stays in the box, and leaving it again retries.
      setState({ kind: "error", message: "Not saved. Check the connection, then press Enter." });
    } finally {
      busy.current = false;
    }
  }

  const same = saved && toMilli(saved.difference) === 0;
  return (
    <TableRow>
      <TableCell className="min-w-32 whitespace-normal">
        <label htmlFor={id} className="block text-sm font-medium text-foreground">
          {row.name}
        </label>
        <span className="font-mono text-xs break-all text-muted-foreground">{row.partNumber}</span>
        {row.place && <span className="block text-xs text-muted-foreground md:hidden">{row.place}</span>}
      </TableCell>
      <TableCell className="hidden whitespace-nowrap md:table-cell">{row.place ?? <span className="text-muted-foreground">—</span>}</TableCell>
      {/* The result sits beside the box, or under it on a phone: an error must never be off screen. */}
      <TableCell className="whitespace-normal">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <div className="flex items-center gap-2">
            <Input
              id={id}
              ref={boxRef}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (failed) setState({ kind: "idle" });
              }}
              onBlur={() => {
                if (state.kind !== "other") void save();
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                // Saved here, not only on leaving the box: the last part has no next box to move to.
                void save();
                // Asked to confirm replacing someone's figure: stay on this part.
                if (!failed) onNext();
              }}
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={failed || undefined}
              aria-describedby={`${id}-note`}
              className="h-12 w-20 text-right tabular-nums sm:w-28"
            />
            <span className="text-sm text-muted-foreground">{unitName(row.unit).toLowerCase()}</span>
          </div>
          <div id={`${id}-note`} aria-live="polite" className="basis-full text-sm lg:ml-4 lg:basis-auto">
            {state.kind === "error" || state.kind === "other" ? (
              <span className="text-destructive">{state.message}</span>
            ) : state.kind === "saving" ? (
              <span className="text-muted-foreground">Saving…</span>
            ) : saved ? (
              <span className="flex items-center gap-1.5">
                <Check aria-hidden className="size-4 shrink-0 text-success" />
                <span className={cn("tabular-nums", same || opening ? "text-muted-foreground" : "text-foreground")}>
                  {opening ? "Counted" : same ? `Matches: ${formatQty(saved.onHand, row.unit)}` : `${signedQty(saved.difference)} · system has ${formatQty(saved.onHand, row.unit)}`}
                </span>
              </span>
            ) : (
              <span className="text-muted-foreground">Not counted</span>
            )}
          </div>
        </div>
      </TableCell>
    </TableRow>
  );
}
