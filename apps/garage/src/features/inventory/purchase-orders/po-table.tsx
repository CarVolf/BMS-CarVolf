"use client";

import { useRouter } from "next/navigation";
import { ClipboardList } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { PoStatusBadge } from "./status-badge";
import type { PoRow } from "@bms-carvolf/core/features/inventory/purchase-orders/queries";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import Link from "next/link";
import { Button } from "@bms-carvolf/ui/button";

const col = columnHelper<PoRow>();

const columns: Columns<PoRow> = [
  col.accessor("number", { header: "PO No.", cell: ({ row }) => <span className="font-mono">{row.original.number}</span> }),
  col.accessor("createdAt", { header: "Date", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.createdAt)}</span> }),
  col.accessor("supplierName", { header: "Supplier", cell: ({ row }) => row.original.supplierName ?? <span className="text-muted-foreground">Not chosen</span> }),
  col.accessor("items", { header: "Items" }),
  col.accessor("total", { header: "Total", cell: ({ row }) => formatINR(row.original.total / 100) }),
  col.accessor("status", { header: "Status", cell: ({ row }) => <PoStatusBadge status={row.original.status} /> }),
  col.accessor("expectedDate", {
    header: "Expected",
    cell: ({ row }) => <span className="whitespace-nowrap">{row.original.expectedDate ? formatDate(row.original.expectedDate) : "—"}</span>,
  }),
];

export function PurchaseOrdersTable({ rows, filtered, canCreate }: { rows: PoRow[]; filtered: boolean; canCreate: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/inventory/purchase-orders/${r.id}`)}
      caption="Purchase orders"
      meta={{
        number: { sortKey: "number" },
        createdAt: { sortKey: "created" },
        items: { align: "right" },
        total: { align: "right", sortKey: "total" },
        expectedDate: { sortKey: "expected" },
      }}
      empty={
        filtered ? (
          <EmptyState icon={ClipboardList} title="No purchase orders match" description="Try a PO number, supplier name or part number, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState
            icon={ClipboardList}
            title="No purchase orders yet"
            description={canCreate ? "Create one, or use Reorder on a low-stock part." : "Purchase orders appear here once the store raises them."}
            action={
              canCreate ? (
                <Button variant="outline" asChild><Link href="/inventory/purchase-orders/new">Create PO</Link></Button>
              ) : undefined
            }
          />
        )
      }
    />
  );
}
