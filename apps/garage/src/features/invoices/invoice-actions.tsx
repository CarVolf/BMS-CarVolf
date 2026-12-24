"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Ban, IndianRupee, Pencil, Printer, RotateCcw, Send } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Presence } from "@bms-carvolf/ui/presence";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { FormField } from "@/components/forms/form-field";
import { FormReasonSelect } from "@/components/forms/reason-select";
import { REASONS } from "@bms-carvolf/core/config/reasons";
import { IssueInvoiceDialog } from "./issue-invoice-dialog";
import { RecordPaymentDialog } from "@/features/payments/record-payment-dialog";
import type { PayableInvoice } from "@bms-carvolf/core/features/payments/schemas";
import { formatINR } from "@bms-carvolf/utils/format";
import { issueInvoiceAction, reissueInvoiceAction, voidInvoiceAction } from "@bms-carvolf/core/features/invoices/actions";
import { voidSchema, type VoidInput } from "@bms-carvolf/core/features/invoices/schemas";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

type Props = {
  invoiceId: string;
  label: string;
  status: "draft" | "issued" | "void";
  memo: boolean;
  isJob: boolean;
  total: number;
  amountPaid: number;
  dueDate: string | null;
  customer: { id: string; name: string };
  /** The customer's issued invoices with money due (for Record Payment). */
  payables: PayableInvoice[];
  /** A draft or issued invoice that already re-bills this voided job. */
  rebilled: { id: string; number: string | null } | null;
  can: { edit: boolean; void: boolean; pay: boolean; payLater: boolean; reissue: boolean };
};

/**
 * Header actions. Draft: Print · Edit · Issue. Issued: Print · Void · Record Payment.
 * Void job invoice: Print · Reissue. Issued invoices are read-only.
 */
export function InvoiceHeaderActions(p: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [dialog, setDialog] = useState<"issue" | "void" | "pay" | null>(null);
  const balance = p.total - p.amountPaid;

  function reissue() {
    startTransition(async () => {
      const r = await reissueInvoiceAction(p.invoiceId);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.push(`/invoices/${r.data.id}/edit`);
    });
  }

  return (
    <>
      <Button variant="outline" asChild><Link href={`/invoices/${p.invoiceId}/print`} {...NEW_TAB}><Printer />Print</Link></Button>
      {p.status === "draft" && p.can.edit && (
        <>
          <Button variant="outline" asChild><Link href={`/invoices/${p.invoiceId}/edit`}><Pencil />Edit</Link></Button>
          <Button onClick={() => setDialog("issue")}>
            <Send />
            {p.memo ? "Issue Payment Memo" : "Issue Invoice"}
          </Button>
        </>
      )}
      {p.status === "issued" && p.can.void && (
        <Button
          variant="outline"
          onClick={() => {
            if (p.amountPaid > 0) {
              toast.error(`${p.label} has ${formatINR(p.amountPaid / 100)} paid against it, so it can't be voided.`);
              return;
            }
            setDialog("void");
          }}
        >
          <Ban />
          Void
        </Button>
      )}
      {p.status === "issued" && balance > 0 && p.can.pay && (
        <Button onClick={() => setDialog("pay")}>
          <IndianRupee />
          Record Payment
        </Button>
      )}
      {p.status === "void" && p.isJob && p.can.reissue && !p.rebilled && (
        <Button disabled={pending} onClick={reissue}>
          <RotateCcw />
          {pending ? "Creating…" : "Reissue"}
        </Button>
      )}

      <Presence open={dialog === "issue"}>
        {(o) => (
          <IssueInvoiceDialog
            open={o}
            onOpenChange={(next) => setDialog(next ? "issue" : null)}
            total={p.total}
            customerName={p.customer.name}
            memo={p.memo}
            isJob={p.isJob}
            dueDate={p.dueDate}
            issue={(values) => issueInvoiceAction(p.invoiceId, values)}
            onIssued={() => router.refresh()}
          />
        )}
      </Presence>
      <Presence open={dialog === "void"}>{(o) => <VoidDialog {...p} open={o} onOpenChange={(next) => setDialog(next ? "void" : null)} />}</Presence>
      <Presence open={dialog === "pay"}>
        {(o) => (
          <RecordPaymentDialog
            open={o}
            onOpenChange={(next) => setDialog(next ? "pay" : null)}
            customerId={p.customer.id}
            customerName={p.customer.name}
            invoices={p.payables}
            preselect={[p.invoiceId]}
            canPayLater={p.can.payLater}
          />
        )}
      </Presence>
    </>
  );
}

function VoidDialog({ invoiceId, label, isJob, open, onOpenChange }: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<VoidInput>({ resolver: zodResolver(voidSchema, undefined, { raw: true }) as never, defaultValues: { reason: "" } });
  const { handleSubmit, setError, formState } = form;

  function submit(values: VoidInput) {
    startTransition(async () => {
      const r = await voidInvoiceAction(invoiceId, values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Void invoice {label}?</DialogTitle>
          <DialogDescription>
            The number stays on record and is never reused.{" "}
            {isJob ? "Reissue afterwards to bill the job again." : "Parts on this counter sale go back into stock."}
          </DialogDescription>
        </DialogHeader>
        <form id="void-form" method="post" onSubmit={handleSubmit(submit)} noValidate>
          <FormField label="Reason" required error={formState.errors.reason?.message}>
            {(f) => <FormReasonSelect {...f} control={form.control} name="reason" reasons={REASONS.voidInvoice} />}
          </FormField>
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="void-form" variant="destructive" disabled={pending}>
            {pending ? "Voiding…" : "Void Invoice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
