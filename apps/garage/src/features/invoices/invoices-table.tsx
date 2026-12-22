"use client";

import { useRouter } from "next/navigation";
import { ReceiptText } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { InvoiceStatusBadge } from "./status-badge";
import type { InvoiceListRow } from "@bms-carvolf/core/features/invoices/queries";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import Link from "next/link";
import { Button } from "@bms-carvolf/ui/button";

const col = columnHelper<InvoiceListRow>();

const columns: Columns<InvoiceListRow> = [
  col.accessor("number", {
    header: "Invoice No.",
    cell: ({ row }) =>
      row.original.number ? (
        <span className="font-mono whitespace-nowrap">{row.original.number}</span>
      ) : (
        <span className="text-muted-foreground">Draft</span>
      ),
  }),
  col.accessor("jobNumber", {
    header: "Job ID",
    cell: ({ row }) =>
      row.original.jobNumber ? <span className="font-mono whitespace-nowrap">{row.original.jobNumber}</span> : <span className="text-muted-foreground">Counter sale</span>,
  }),
  col.accessor("customerName", {
    header: "Customer & Vehicle",
    cell: ({ row }) => (
      <div className="min-w-0">
        <div>{row.original.customerName}</div>
        {row.original.registrationNo && (
          <div className="text-xs text-muted-foreground">
            {row.original.vehicle} · <span className="font-mono">{row.original.registrationNo}</span>
          </div>
        )}
      </div>
    ),
  }),
  col.accessor("date", { header: "Date", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.date)}</span> }),
  col.accessor("total", { header: "Amount", cell: ({ row }) => formatINR(row.original.total / 100) }),
  col.accessor("amountPaid", { header: "Paid", cell: ({ row }) => (row.original.display === "draft" || row.original.display === "void" ? "—" : formatINR(row.original.amountPaid / 100)) }),
  col.accessor("display", {
    header: "Status",
    cell: ({ row }) => <InvoiceStatusBadge status={row.original.display} overdue={row.original.overdue} payLater={row.original.payLater} />,
  }),
];

/** What the empty list says; a garage without job cards bills only over the counter. */
function emptyText(canCreate: boolean, hasJobs: boolean) {
  if (!hasJobs) return canCreate ? "Create a counter sale for parts sold over the counter." : "Counter sales appear here once they are created.";
  return canCreate ? "A draft appears here when a Job Card is completed. Create a counter sale for parts sold over the counter." : "Invoices appear here once Job Cards are completed.";
}

export function InvoicesTable({ rows, filtered, canCreate, hasJobs }: { rows: InvoiceListRow[]; filtered: boolean; canCreate: boolean; hasJobs: boolean }) {
  const router = useRouter();
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      onRowClick={(r) => router.push(`/invoices/${r.id}`)}
      caption="Invoices"
      meta={{
        number: { sortKey: "number" },
        date: { sortKey: "date" },
        total: { align: "right", sortKey: "total", className: "tabular-nums" },
        amountPaid: { align: "right", className: "tabular-nums" },
      }}
      empty={
        filtered ? (
          <EmptyState icon={ReceiptText} title="No invoices match" description="Try an invoice number, Job ID, customer, mobile or registration, or clear the filters." action={<ClearFiltersButton />} />
        ) : (
          <EmptyState
            icon={ReceiptText}
            title="No invoices yet"
            description={emptyText(canCreate, hasJobs)}
            action={
              canCreate ? (
                <Button variant="outline" asChild><Link href="/invoices/new">Create Counter Sale</Link></Button>
              ) : undefined
            }
          />
        )
      }
    />
  );
}
