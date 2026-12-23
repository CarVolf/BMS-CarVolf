"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Undo2 } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import type { ReturnRow } from "@bms-carvolf/core/features/inventory/supplier-returns/queries";
import { returnReasonLabel } from "@bms-carvolf/core/features/inventory/supplier-returns/schemas";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";

const col = columnHelper<ReturnRow>();

const columns: Columns<ReturnRow> = [
  col.accessor("number", {
    header: "Return No.",
    cell: ({ row }) => (
      <div className="flex flex-col items-start gap-1">
        <Link href={`/inventory/returns/${row.original.id}`} className="font-mono hover:underline">
          {row.original.number}
        </Link>
        {row.original.cancelled && <StatusBadge>Cancelled</StatusBadge>}
      </div>
    ),
  }),
  col.accessor("createdAt", { header: "Date", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.createdAt)}</span> }),
  col.accessor("supplierName", { header: "Supplier" }),
  col.accessor("poNumber", { header: "Received On", cell: ({ row }) => (row.original.poNumber ? <span className="font-mono">{row.original.poNumber}</span> : "Part In") }),
  col.accessor("reason", { header: "Reason", cell: ({ row }) => returnReasonLabel(row.original.reason) }),
  col.accessor("items", { header: "Items" }),
  col.accessor("total", { header: "Credit Due", cell: ({ row }) => (row.original.cancelled ? "—" : formatINR(row.original.total / 100)) }),
];

export function ReturnsTable({ rows, filtered }: { rows: ReturnRow[]; filtered: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/inventory/returns/${r.id}`)}
      caption="Returns to suppliers"
      meta={{ items: { align: "right" }, total: { align: "right" } }}
      empty={
        filtered ? (
          <EmptyState icon={Undo2} title="No returns match" description="Try a return or PO number, a supplier or a part, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState icon={Undo2} title="No returns yet" description="To send goods back, open the purchase order they came on, or find them in Part In, and choose Return." />
        )
      }
    />
  );
}
