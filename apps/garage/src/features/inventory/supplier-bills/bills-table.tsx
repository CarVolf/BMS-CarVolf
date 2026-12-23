"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { HandCoins } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@bms-carvolf/ui/button";
import type { BillRow } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { BILL_STATES } from "@bms-carvolf/core/features/inventory/supplier-bills/schemas";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";

const col = columnHelper<BillRow>();

const columns: Columns<BillRow> = [
  col.accessor("supplierBillNo", {
    header: "Bill No.",
    cell: ({ row }) => (
      <div className="flex flex-col">
        <Link href={`/supplier-bills/${row.original.id}`} className="font-mono hover:underline">
          {row.original.supplierBillNo}
        </Link>
        {row.original.number && <span className="font-mono text-xs whitespace-nowrap text-muted-foreground">{row.original.number}</span>}
      </div>
    ),
  }),
  col.accessor("supplierName", { header: "Supplier" }),
  col.accessor("branchName", { header: "Branch" }),
  col.accessor("billDate", { header: "Bill Date", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.billDate)}</span> }),
  col.accessor("dueDate", { header: "Due", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.dueDate)}</span> }),
  col.accessor("total", { header: "Total", cell: ({ row }) => formatINR(row.original.total / 100) }),
  col.accessor("owed", { header: "Owed", cell: ({ row }) => (row.original.owed > 0 ? formatINR(row.original.owed / 100) : "—") }),
  col.accessor("state", { header: "Status", cell: ({ row }) => <StatusBadge tone={BILL_STATES[row.original.state].tone}>{BILL_STATES[row.original.state].label}</StatusBadge> }),
];

export function SupplierBillsTable({ rows, filtered, canCreate }: { rows: BillRow[]; filtered: boolean; canCreate: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/supplier-bills/${r.id}`)}
      caption="Supplier bills"
      meta={{ billDate: { sortKey: "billed" }, dueDate: { sortKey: "due" }, total: { align: "right", sortKey: "total" }, owed: { align: "right" } }}
      empty={
        filtered ? (
          <EmptyState icon={HandCoins} title="No bills match" description="Try a bill number or a supplier, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState
            icon={HandCoins}
            title="No supplier bills yet"
            description="Enter a supplier's bill to track what you owe and when it is due."
            action={canCreate ? <Button variant="outline" asChild><Link href="/supplier-bills/new">Enter Bill</Link></Button> : undefined}
          />
        )
      }
    />
  );
}
