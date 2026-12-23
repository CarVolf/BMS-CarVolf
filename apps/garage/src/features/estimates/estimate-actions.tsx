"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Check, Pencil, Printer, Send, X } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@bms-carvolf/ui/dialog";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { SelectInput } from "@/components/forms/fields";
import { RWR_REASONS } from "@bms-carvolf/core/config/checklists";
import { approveCustomerEstimate, markEstimateSent, rejectCustomerEstimate } from "@bms-carvolf/core/features/estimates/actions";
import { REJECT_REASONS, rejectSchema, type EstimateDisplayStatus, type RejectInput } from "@bms-carvolf/core/features/estimates/schemas";
import { Presence } from "@bms-carvolf/ui/presence";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

/** Header actions. Draft: Print · Edit · Send. Sent, decided or expired: Print · Revise. Older versions: Print only. */
export function EstimateHeaderActions({
  estimateId,
  label,
  status,
  isCurrent,
  jobOpen,
  canEdit,
  validityDays,
}: {
  estimateId: string;
  label: string;
  status: EstimateDisplayStatus;
  isCurrent: boolean;
  jobOpen: boolean;
  canEdit: boolean;
  validityDays: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [sendOpen, setSendOpen] = useState(false);
  const editable = isCurrent && jobOpen && canEdit;

  function send() {
    startTransition(async () => {
      const r = await markEstimateSent(estimateId);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setSendOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button variant="outline" asChild><Link href={`/estimates/${estimateId}/print`} {...NEW_TAB}><Printer />Print</Link></Button>
      {editable && (
        <Button variant="outline" asChild><Link href={`/estimates/${estimateId}/edit`}><Pencil />{status === "draft" ? "Edit" : "Revise"}</Link></Button>
      )}
      {editable && status === "draft" && (
        <Button onClick={() => setSendOpen(true)}>
          <Send />
          Send
        </Button>
      )}

      <Dialog open={sendOpen} onOpenChange={setSendOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark {label} as sent?</DialogTitle>
            <DialogDescription>
              The estimate becomes valid for {validityDays} days and waits for the customer&apos;s decision. Nothing is messaged to the customer yet; print it or save it as a PDF to share.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Not Yet</Button></DialogClose>
            <Button disabled={pending} onClick={send}>
              Mark as Sent
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Approve / Reject on a sent estimate. Reject before any work starts marks the job RWR. */
export function EstimateDecisionButtons({
  estimateId,
  label,
  jobNumber,
  workOrderNumber,
  expired,
  hold,
}: {
  estimateId: string;
  label: string;
  jobNumber: string;
  /** The visit's job card, when work has already started (a revision mid-job). */
  workOrderNumber: string | null;
  expired: boolean;
  /** Why the customer's approval has to wait for the insurer; the vehicle can still go back. */
  hold?: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [approveOpen, setApproveOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);

  function approve() {
    startTransition(async () => {
      const r = await approveCustomerEstimate(estimateId);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setApproveOpen(false);
      // Approved: open the job card it created or updated.
      router.push(`/job-sheets/${r.data.workOrderId}`);
    });
  }

  return (
    <div className="flex flex-wrap gap-2">
      {hold && <p className="basis-full text-muted-foreground">{hold}</p>}
      <Dialog open={approveOpen} onOpenChange={setApproveOpen}>
        {!expired && !hold && (
          <DialogTrigger asChild>
            <Button><Check />Approve</Button>
          </DialogTrigger>
        )}
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve {label}?</DialogTitle>
            <DialogDescription>
              {workOrderNumber
                ? `Job card ${workOrderNumber} is updated to match this estimate and part reservations are adjusted.`
                : `A job card opens with these services and parts, stock is reserved, and ${jobNumber} moves into service.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
            <Button disabled={pending} onClick={approve}>
              {pending ? "Approving…" : "Approve Estimate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogTrigger asChild>
          <Button variant="outline"><X />Reject</Button>
        </DialogTrigger>
        <Presence open={rejectOpen}>
          {() => <RejectDialog estimateId={estimateId} label={label} jobNumber={jobNumber} workOrderNumber={workOrderNumber} onOpenChange={setRejectOpen} />}
        </Presence>
      </Dialog>
    </div>
  );
}

const REASON_OPTIONS = REJECT_REASONS.map((r) => ({ value: r, label: RWR_REASONS[r] }));

function RejectDialog({
  estimateId,
  label,
  jobNumber,
  workOrderNumber,
  onOpenChange,
}: {
  estimateId: string;
  label: string;
  jobNumber: string;
  workOrderNumber: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const form = useForm<RejectInput>({
    resolver: zodResolver(rejectSchema, undefined, { raw: true }) as never,
    defaultValues: { reason: undefined as never, note: "" },
  });
  const { control, register, handleSubmit, setError, formState } = form;
  const errors = formState.errors;

  function submit(values: RejectInput) {
    startTransition(async () => {
      const r = await rejectCustomerEstimate(estimateId, values);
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
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Reject {label}?</DialogTitle>
        <DialogDescription>
          {workOrderNumber
            ? `Work is already under way, so ${jobNumber} continues on job card ${workOrderNumber} as it is.`
            : `No work has started, so ${jobNumber} is marked return without repair.`}
        </DialogDescription>
      </DialogHeader>
      <form id="reject-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
        <FormField label="Reason" required error={errors.reason?.message}>
          {(p) => (
            <Controller
              control={control}
              name="reason"
              render={({ field }) => <SelectInput {...p} value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={REASON_OPTIONS} placeholder="Choose a reason" />}
            />
          )}
        </FormField>
        <FormField label="Note" error={errors.note?.message} help="Required when the reason is Other.">
          {(p) => <Textarea {...p} {...register("note")} rows={3} placeholder="Customer will get the clutch done at the dealer." />}
        </FormField>
      </form>
      <DialogFooter>
        <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
        <Button type="submit" form="reject-form" variant="destructive" disabled={pending}>
          {pending ? "Saving…" : "Reject Estimate"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
