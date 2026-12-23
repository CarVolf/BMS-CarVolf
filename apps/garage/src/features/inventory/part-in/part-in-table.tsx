"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { PackagePlus } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { EmptyState } from "@/components/layout/empty-state";
import { formatDateTime, formatINR } from "@bms-carvolf/utils/format";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { ReturnButton } from "@/features/inventory/supplier-returns/return-dialog";
import type { PartInRow } from "@bms-carvolf/core/features/inventory/part-in/queries";
import { PART_IN_REASON_LABELS } from "@bms-carvolf/core/features/inventory/part-in/schemas";

const col = columnHelper<PartInRow>();

const columns: Columns<PartInRow> = [
  col.accessor("at", { header: "Date", cell: ({ row }) => <span className="whitespace-nowrap">{formatDateTime(row.original.at)}</span> }),
  col.accessor("partName", {
    header: "Part",
    cell: ({ row }) => (
      <div className="flex min-w-36 flex-col">
        <span className="font-medium text-foreground">{row.original.partName}</span>
        <span className="font-mono text-xs text-muted-foreground">{row.original.partNumber}</span>
      </div>
    ),
  }),
  col.accessor("quantity", { header: "Qty", cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{formatQty(row.original.quantity, row.original.unit)}</span> }),
  col.accessor("unitCost", { header: "Unit Cost", cell: ({ row }) => (row.original.unitCost == null ? "—" : formatINR(row.original.unitCost / 100)) }),
  col.accessor("value", { header: "Value", cell: ({ row }) => (row.original.value == null ? "—" : formatINR(row.original.value / 100)) }),
  col.accessor("reason", {
    header: "Source",
    cell: ({ row }) => {
      const r = row.original;
      return (
        <div className="flex flex-col">
          <span>{PART_IN_REASON_LABELS[r.reason]}</span>
          <span className="text-xs text-muted-foreground">
            {r.poId && (
              <Link href={`/inventory/purchase-orders/${r.poId}`} className="font-mono text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
                {r.poNumber}
              </Link>
            )}
            {(() => {
              const rest = [r.supplierName, r.note].filter(Boolean).join(" · ");
              return rest ? `${r.poId ? " · " : ""}${rest}` : r.poId ? null : "—";
            })()}
          </span>
        </div>
      );
    },
  }),
  col.accessor("by", { header: "By", cell: ({ row }) => row.original.by ?? "—" }),
];

/** For people who can return goods, on entries bought from a named supplier. */
const returnColumn = col.display({
  id: "return",
  header: () => <span className="sr-only">Return</span>,
  cell: ({ row: { original: r } }) =>
    r.returnable === null ? null : toMilli(r.returnable) > 0 ? (
      <ReturnButton
        compact
        source={{ kind: "part_in", id: r.id }}
        supplierName={r.supplierName ?? "Supplier"}
        tracked
        lines={[{ id: r.id, partName: r.partName, partNumber: r.partNumber, unit: r.unit, unitCost: r.unitCost, left: r.returnable }]}
      />
    ) : (
      <span className="text-sm text-muted-foreground">Returned</span>
    ),
});

/** Inventory → Part In: stock received at the branch, newest first. A row opens its part. */
export function PartInTable({ rows, filtered, canReturn }: { rows: PartInRow[]; filtered: boolean; canReturn: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={canReturn && rows.some((r) => r.returnable !== null) ? [...columns, returnColumn] : columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/inventory/parts/${r.partId}`)}
      caption="Parts received into stock"
      meta={{ quantity: { align: "right" }, unitCost: { align: "right" }, value: { align: "right" } }}
      empty={
        filtered ? (
          <EmptyState icon={PackagePlus} title="Nothing matches" description="Try another period, source or part name, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState icon={PackagePlus} title="No parts received yet" description="Receiving a purchase order or recording a part in adds a row here." />
        )
      }
    />
  );
}
