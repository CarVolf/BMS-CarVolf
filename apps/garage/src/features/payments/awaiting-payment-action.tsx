"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@bms-carvolf/ui/button";
import { Presence } from "@bms-carvolf/ui/presence";
import { issueInvoiceFromDelivery } from "@bms-carvolf/core/features/delivery/actions";
import { ReopenDialog } from "@/features/delivery/delivery-actions";
import { RotateCcw } from "lucide-react";
import { useNextStep } from "@bms-carvolf/core/features/jobs/use-next-step";
import { IssueInvoiceDialog } from "@/features/invoices/issue-invoice-dialog";
import { RecordPaymentDialog } from "./record-payment-dialog";
import type { AwaitingPaymentRow } from "@bms-carvolf/core/features/payments/queries";
import type { PayableInvoice } from "@bms-carvolf/core/features/payments/schemas";

/**
 * Issue Invoice or Record Payment on a Job Cards → Payments row, right here instead of on the
 * invoice page under Finance. Each finished step opens the next: issuing opens Record Payment,
 * and paying in full opens the vehicle in Ready to Deliver. Arriving with ?pay=<job id> (from QC)
 * opens Record Payment for that vehicle.
 */
export function AwaitingPaymentAction({
  row,
  can,
}: {
  row: AwaitingPaymentRow;
  can: {
    issueInvoice: boolean;
    recordPayment: boolean;
    payLater: boolean;
    reopen: boolean;
  };
}) {
  const router = useRouter();
  const goNext = useNextStep();
  const searchParams = useSearchParams();
  const [payOpen, setPayOpen] = useState(
    () => searchParams.get("pay") === row.jobId,
  );
  const [reopenOpen, setReopenOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const inv = row.invoice;

  // Reopen sends the vehicle back to In Service; an issued invoice has to be voided first (the dialog says so).
  const reopen = can.reopen && (
    <>
      <Button size="sm" variant="ghost" onClick={() => setReopenOpen(true)}>
        <RotateCcw />
        Reopen
      </Button>
      <Presence open={reopenOpen}>
        {(o) => (
          <ReopenDialog
            jobId={row.jobId}
            jobNumber={row.jobNumber}
            invoiceIssued={inv?.status === "issued" ? inv.number : null}
            open={o}
            onOpenChange={setReopenOpen}
          />
        )}
      </Presence>
    </>
  );

  if (!inv) return <div className="flex justify-end gap-2">{reopen}</div>;

  if (inv.status === "draft") {
    if (!can.issueInvoice)
      return <div className="flex justify-end gap-2">{reopen}</div>;
    return (
      <div className="flex justify-end gap-2">
        {reopen}
        <Button size="sm" variant="outline" onClick={() => setIssueOpen(true)}>
          Issue Invoice
        </Button>
        <Presence open={issueOpen}>
          {(o) => (
            <IssueInvoiceDialog
              open={o}
              onOpenChange={setIssueOpen}
              total={inv.total}
              customerName={row.customerName}
              isJob
              dueDate={inv.dueDate}
              issue={(values) => issueInvoiceFromDelivery(row.jobId, values)}
              onIssued={() => {
                if (can.recordPayment) setPayOpen(true);
                router.refresh();
              }}
            />
          )}
        </Presence>
      </div>
    );
  }

  const balance = inv.total - inv.amountPaid;
  if (!can.recordPayment || !inv.number || balance <= 0)
    return <div className="flex justify-end gap-2">{reopen}</div>;
  const payable: PayableInvoice[] = [
    {
      id: inv.id,
      number: inv.number,
      total: inv.total,
      amountPaid: inv.amountPaid,
      dueDate: inv.dueDate,
      payLater: inv.payLater,
    },
  ];
  return (
    <div className="flex justify-end gap-2">
      {reopen}
      <Button size="sm" variant="outline" onClick={() => setPayOpen(true)}>
        Record Payment
      </Button>
      <Presence open={payOpen}>
        {(o) => (
          <RecordPaymentDialog
            open={o}
            onOpenChange={setPayOpen}
            customerId={row.customerId}
            customerName={row.customerName}
            invoices={payable}
            preselect={[inv.id]}
            canPayLater={can.payLater}
            onRecorded={() => void goNext({ jobId: row.jobId })}
          />
        )}
      </Presence>
    </div>
  );
}
