"use client";

import { useState } from "react";
import Link from "next/link";
import { HandCoins } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@bms-carvolf/ui/button";
import { Presence } from "@bms-carvolf/ui/presence";
import { cancelPaymentAction } from "@bms-carvolf/core/features/inventory/supplier-bills/actions";
import type { PaymentRow } from "@bms-carvolf/core/features/inventory/supplier-bills/queries";
import { PAYMENT_METHOD_OPTIONS } from "@bms-carvolf/core/features/payments/schemas";
import { formatDate, formatINR } from "@bms-carvolf/utils/format";
import { ReasonDialog } from "./reason-dialog";

const col = columnHelper<PaymentRow>();
const methodLabel = (m: string) => PAYMENT_METHOD_OPTIONS.find((o) => o.value === m)?.label ?? m;

export function SupplierPaymentsTable({ rows, filtered, canCancel }: { rows: PaymentRow[]; filtered: boolean; canCancel: boolean }) {
  const [cancel, setCancel] = useState<PaymentRow | null>(null);
  // Apart from the payment, which the dialog still names while it closes.
  const [asking, setAsking] = useState(false);
  const columns: Columns<PaymentRow> = [
    col.accessor("number", {
      header: "Payment No.",
      cell: ({ row }) => (
        <div className="flex flex-col items-start gap-1">
          <span className="font-mono whitespace-nowrap">{row.original.number}</span>
          {row.original.cancelled && <StatusBadge>Cancelled</StatusBadge>}
        </div>
      ),
    }),
    col.accessor("paidOn", { header: "Paid On", cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.paidOn)}</span> }),
    col.accessor("supplierName", { header: "Supplier" }),
    col.accessor("method", {
      header: "Paid By",
      cell: ({ row }) => (
        <div className="flex flex-col">
          <span>{methodLabel(row.original.method)}</span>
          {row.original.reference && <span className="font-mono text-xs text-muted-foreground">{row.original.reference}</span>}
          {row.original.cancelReason && <span className="text-xs text-muted-foreground">Cancelled: {row.original.cancelReason}</span>}
        </div>
      ),
    }),
    col.accessor("bills", {
      header: "Bills",
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-x-2">
          {row.original.bills.map((b) => (
            <Link key={b.id} href={`/supplier-bills/${b.id}`} className="font-mono text-primary hover:underline">
              {b.number}
            </Link>
          ))}
        </div>
      ),
    }),
    col.accessor("amount", { header: "Amount", cell: ({ row }) => <span className={row.original.cancelled ? "text-muted-foreground line-through" : undefined}>{formatINR(row.original.amount / 100)}</span> }),
    ...(canCancel
      ? [
          col.display({
            id: "actions",
            header: () => <span className="sr-only">Actions</span>,
            cell: ({ row }) =>
              row.original.cancelled ? null : (
                <Button size="sm" variant="ghost" aria-label={`Cancel ${row.original.number}`} onClick={() => (setCancel(row.original), setAsking(true))}>
                  Cancel
                </Button>
              ),
          }),
        ]
      : []),
  ];
  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption="Payments to suppliers"
        meta={{ amount: { align: "right" }, actions: { align: "right" } }}
        empty={
          filtered ? (
            <EmptyState icon={HandCoins} title="No payments match" description="Try a payment number, a reference or a supplier, or clear the filters." action={<ClearFiltersButton />} />
          ) : (
            <EmptyState icon={HandCoins} title="No payments to suppliers yet" description="Open a bill and choose Record Payment." />
          )
        }
      />
      <Presence open={asking}>
        {(open) => (
          <ReasonDialog
            open={open}
            onOpenChange={setAsking}
            title={`Cancel ${cancel?.number ?? "this payment"}?`}
            description="Use this if the money didn't go through, such as a returned cheque. Its bills are owed again, and the payment stays on record as cancelled."
            keep="Keep Payment"
            go="Cancel Payment"
            placeholder="Cheque returned by the bank"
            action={(reason) => cancelPaymentAction(cancel!.id, reason)}
          />
        )}
      </Presence>
    </>
  );
}
