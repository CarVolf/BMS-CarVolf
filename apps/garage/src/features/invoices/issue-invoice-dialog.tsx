"use client";

import { useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { FormField } from "@/components/forms/form-field";
import { DatePickerInput } from "@/components/forms/fields";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import { formatINR } from "@bms-carvolf/utils/format";
import { issueSchema, type IssueInput } from "@bms-carvolf/core/features/invoices/schemas";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Total in paise. */
  total: number;
  customerName: string;
  memo?: boolean;
  isJob: boolean;
  dueDate: string | null;
  issue: (values: IssueInput) => Promise<ActionResult<{ number: string }>>;
  onIssued?: () => void;
};

/**
 * Confirm step before a draft gets its INV/PM number: names the amount and customer, warns that
 * it can't be edited afterwards, and takes the Due Date. Used everywhere an invoice is issued
 * (invoice page, Job Cards → Payments, Vehicle Delivery) so the step is never one click.
 */
export function IssueInvoiceDialog({ open, onOpenChange, total, customerName, memo = false, isJob, dueDate, issue, onIssued }: Props) {
  const [pending, startTransition] = useTransition();
  const form = useForm<IssueInput>({ resolver: zodResolver(issueSchema, undefined, { raw: true }) as never, defaultValues: { dueDate: dueDate ?? "" } });
  const { control, handleSubmit, setError, formState } = form;

  function submit(values: IssueInput) {
    startTransition(async () => {
      const r = await issue(values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      onOpenChange(false);
      onIssued?.();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{memo ? "Issue this payment memo?" : "Issue this invoice?"}</DialogTitle>
          <DialogDescription>
            {formatINR(total / 100)} to {customerName}. It gets the next {memo ? "PM" : "INV"} number and can&apos;t be edited afterwards.
            {isJob ? "" : " Parts on this counter sale leave stock at the branch."}
          </DialogDescription>
        </DialogHeader>
        <form id="issue-form" method="post" onSubmit={handleSubmit(submit)} noValidate>
          <FormField label="Due Date" error={formState.errors.dueDate?.message} help="Blank: due today.">
            {(f) => (
              <Controller
                control={control}
                name="dueDate"
                render={({ field }) => <DatePickerInput {...f} value={field.value} onChange={field.onChange} onBlur={field.onBlur} fromYear={new Date().getFullYear()} />}
              />
            )}
          </FormField>
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Not Yet</Button></DialogClose>
          <Button type="submit" form="issue-form" disabled={pending}>
            {pending ? "Issuing…" : memo ? "Issue Payment Memo" : "Issue Invoice"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
