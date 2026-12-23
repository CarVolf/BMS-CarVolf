import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { formatRateBp } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatDuration, formatINR } from "@bms-carvolf/utils/format";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { CHARGE_KIND_LABELS, lineGross } from "@bms-carvolf/core/features/estimates/schemas";
import { bodyWork } from "@bms-carvolf/core/config/body-panels";
import { standingApproval, type DecidedLine } from "@bms-carvolf/core/features/claims/schemas";
import type { EstimateLineRow } from "@bms-carvolf/core/features/estimates/queries";

function approvedText(l: EstimateLineRow, decided: DecidedLine[]) {
  const a = standingApproval(l, decided);
  return a === null ? "Not decided" : formatINR(a / 100);
}

const SECTIONS = [
  { key: "services", title: "Services", match: (k: string) => k === "service" },
  { key: "parts", title: "Parts", match: (k: string) => k === "part" },
  { key: "charges", title: "Service & Other Charges", match: (k: string) => k === "labour" || k === "other" },
] as const;

/**
 * Read-only line tables for the detail page: one block per section, amounts before discount and tax.
 * `decided`: what the insurer approved, for someone who may see it; adds a column, before GST.
 */
export function EstimateLines({ lines, withGst, decided }: { lines: EstimateLineRow[]; withGst: boolean; decided?: DecidedLine[] | null }) {
  return (
    <>
      {SECTIONS.map((s) => {
        const rows = lines.filter((l) => s.match(l.kind));
        if (rows.length === 0) return null;
        const sum = rows.reduce((t, l) => t + lineGross(l), 0);
        return (
          <section key={s.key} className="border-t border-border first:border-t-0">
            <div className="flex items-center justify-between px-4 py-3">
              <h2 className="text-sm font-medium text-foreground">
                {s.title} <span className="text-sm text-muted-foreground">({rows.length})</span>
              </h2>
              <span className="text-sm tabular-nums text-muted-foreground">{formatINR(sum / 100)}</span>
            </div>
            <Table label={s.title}>
                <TableHeader>
                  <TableRow className="border-t">
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right">{s.key === "parts" ? "Qty" : s.key === "services" ? "Time" : "Type"}</TableHead>
                    <TableHead className="text-right">Price</TableHead>
                    {withGst && <TableHead className="text-right">GST</TableHead>}
                    <TableHead className="text-right">Amount</TableHead>
                    {decided && <TableHead className="text-right">Insurer Approved</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell>
                        <div className="text-sm font-medium">{l.description}</div>
                        {bodyWork(l) && <div className="text-xs text-muted-foreground">{bodyWork(l)}</div>}
                        <div className="text-xs text-muted-foreground">
                          {l.partNumber && <span className="font-mono">{l.partNumber}</span>}
                          {l.partNumber && l.hsnSac ? " · " : ""}
                          {l.hsnSac && `${l.kind === "part" ? "HSN" : "SAC"} ${l.hsnSac}`}
                          {!l.partNumber && !l.hsnSac && l.kind === "service" && !l.garageServiceId ? "Custom service" : ""}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        {s.key === "parts"
                          ? formatQty(l.quantity, l.unit)
                          : s.key === "services"
                            ? l.minutes
                              ? formatDuration(l.minutes)
                              : "—"
                            : CHARGE_KIND_LABELS[l.kind as "labour" | "other"]}
                      </TableCell>
                      <TableCell className="text-right tabular-nums whitespace-nowrap">{formatINR(l.unitPrice / 100)}</TableCell>
                      {withGst && <TableCell className="text-right tabular-nums">{formatRateBp(l.taxRate)}</TableCell>}
                      <TableCell className="text-right tabular-nums whitespace-nowrap">{formatINR(lineGross(l) / 100)}</TableCell>
                      {decided && <TableCell className="text-right tabular-nums whitespace-nowrap">{approvedText(l, decided)}</TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
            </Table>
          </section>
        );
      })}
    </>
  );
}
