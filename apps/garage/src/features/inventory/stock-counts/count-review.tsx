import { ClipboardCheck } from "lucide-react";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { EmptyState } from "@/components/layout/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { cn } from "@bms-carvolf/ui/utils";
import type { CountLineRow } from "@bms-carvolf/core/features/inventory/stock-counts/queries";
import type { ReviewView } from "@bms-carvolf/core/features/inventory/stock-counts/schemas";
import { signedQty } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { formatDateTime, formatINR } from "@bms-carvolf/utils/format";

const EMPTY: Record<ReviewView, { title: string; description: string }> = {
  differences: { title: "No differences", description: "Every part counted matches the system." },
  counted: { title: "Nothing counted", description: "No part was entered on this count." },
  left: { title: "Every part was counted", description: "Nothing was left out." },
};

/** A submitted or closed count, read only: what was found against what the system had at that moment. */
/** An opening count has nothing to compare with: only what was counted, and its value. */
export function CountReview({ rows, view, filtered, opening }: { rows: CountLineRow[]; view: ReviewView; filtered: boolean; opening: boolean }) {
  if (rows.length === 0) {
    return filtered ? (
      <EmptyState icon={ClipboardCheck} title="No parts match" description="Try another part name, number or rack, or clear the filters." action={<ClearFiltersButton />} />
    ) : (
      <EmptyState icon={ClipboardCheck} {...EMPTY[view]} />
    );
  }
  const counted = view !== "left";
  return (
    <Table label={view === "differences" ? "Differences" : counted ? "Parts counted" : "Parts not counted"}>
      <TableHeader>
        <TableRow>
          <TableHead>Part</TableHead>
          <TableHead>Rack / Shelf</TableHead>
          {counted && (
            <>
              {!opening && <TableHead className="text-right">System</TableHead>}
              <TableHead className="text-right">Counted</TableHead>
              {!opening && <TableHead className="text-right">Difference</TableHead>}
              <TableHead className="text-right">Value</TableHead>
              <TableHead>Counted By</TableHead>
            </>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const d = r.entry ? toMilli(r.entry.difference) : 0;
          return (
            <TableRow key={r.partId}>
              <TableCell className="min-w-44">
                <div className="text-sm font-medium">{r.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{r.partNumber}</div>
              </TableCell>
              <TableCell className="whitespace-nowrap">{r.place ?? <span className="text-muted-foreground">—</span>}</TableCell>
              {counted && r.entry && (
                <>
                  {!opening && <TableCell className="text-right whitespace-nowrap tabular-nums">{formatQty(r.entry.onHand, r.unit)}</TableCell>}
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{formatQty(r.entry.counted, r.unit)}</TableCell>
                  {!opening && <TableCell className={cn("text-right whitespace-nowrap tabular-nums", d < 0 ? "text-destructive" : d === 0 && "text-muted-foreground")}>{d === 0 ? "None" : signedQty(r.entry.difference)}</TableCell>}
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{d === 0 ? "—" : r.value === null ? <span className="text-muted-foreground">No price</span> : formatINR(r.value / 100)}</TableCell>
                  <TableCell>
                    <div className="whitespace-nowrap">{r.entry.by ?? "—"}</div>
                    <div className="text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(r.entry.at)}</div>
                  </TableCell>
                </>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
