"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { FormCombobox, FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { CopyButton } from "@/features/garage-profile/copy-button";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { Textarea } from "@bms-carvolf/ui/textarea";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import { cancelPaymentAction, confirmPaymentAction, rejectPaymentAction, requestPayment } from "@bms-carvolf/core/features/platform/payments/actions";
import { PAYER_TYPE_LABELS, PAYER_TYPES, paymentRequestSchema, type PaymentRequestInput, type PlatformPaymentStatus } from "@bms-carvolf/core/features/platform/payments/schemas";

type GarageOption = { value: string; label: string };

/** Payments → Request Payment: makes a link anyone can pay on. */
export function RequestPaymentButton({ garages }: { garages: GarageOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus />
        Request Payment
      </Button>
      <Presence open={open}>{(o) => <RequestDialog garages={garages} open={o} onClose={() => setOpen(false)} />}</Presence>
    </>
  );
}

function RequestDialog({ garages, open, onClose }: { garages: GarageOption[]; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [made, setMade] = useState<{ url: string; code: string } | null>(null);
  const form = useForm<PaymentRequestInput>({
    resolver: zodResolver(paymentRequestSchema, undefined, { raw: true }) as never,
    defaultValues: { payerType: "garage", garageId: "", payerName: "", payerPhone: "", description: "", amount: "" },
  });
  const payerType = useWatch({ control: form.control, name: "payerType" });
  const e = form.formState.errors;
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{made ? `Payment Link ${made.code}` : "Request Payment"}</DialogTitle>
          <DialogDescription>
            {made ? "Send this link to the payer. CarVolf doesn't send it for you. It shows the amount, the UPI QR code and the bank details." : "Creates a link the payer opens without signing in."}
          </DialogDescription>
        </DialogHeader>
        {made ? (
          <>
            <p className="rounded-md border border-border bg-muted p-3 font-mono text-sm break-all">{made.url}</p>
            <DialogFooter>
              <CopyButton value={made.url} label="Copy Link" />
              <DialogClose asChild>
                <Button size="sm">Done</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <>
            <form
              id="request-payment-form"
              method="post"
              noValidate
              className="flex flex-col gap-4"
              onSubmit={form.handleSubmit((v) =>
                start(async () => {
                  const r = await requestPayment(v);
                  if (!r.ok) {
                    for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) form.setError(field as keyof PaymentRequestInput, { message: messages[0] });
                    toast.error(r.message);
                    return;
                  }
                  setMade(r.data);
                  router.refresh();
                }),
              )}
            >
              <FormField label="Payer" required error={e.payerType?.message}>
                {(p) => <FormSelect {...p} control={form.control} name="payerType" options={PAYER_TYPES.map((t) => ({ value: t, label: PAYER_TYPE_LABELS[t] }))} />}
              </FormField>
              {payerType === "garage" ? (
                <FormField label="Garage" required error={e.garageId?.message}>
                  {(p) => <FormCombobox {...p} control={form.control} name="garageId" options={garages} placeholder="Search garage or code" emptyText="No garage matches." />}
                </FormField>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Payer Name" required error={e.payerName?.message}>
                    {(p) => <Input {...p} {...form.register("payerName")} autoComplete="off" />}
                  </FormField>
                  <FormField label="Mobile" error={e.payerPhone?.message}>
                    {(p) => <Input {...p} {...form.register("payerPhone")} type="tel" inputMode="tel" autoComplete="off" />}
                  </FormField>
                </div>
              )}
              <FormField label="Payment For" required error={e.description?.message} help="The payer sees this.">
                {(p) => <Input {...p} {...form.register("description")} autoComplete="off" placeholder="WhatsApp Business add-on, January 2027" />}
              </FormField>
              <FormField label="Amount (₹)" required error={e.amount?.message} help="The full amount to collect, with any GST.">
                {(p) => <Input {...p} {...form.register("amount")} inputMode="decimal" autoComplete="off" className="tabular-nums" />}
              </FormField>
            </form>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button type="submit" form="request-payment-form" disabled={pending}>
                {pending ? "Creating…" : "Create Payment Link"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

type RowPayment = { id: string; code: string; status: PlatformPaymentStatus; amount: string; payerName: string; reference: string | null; paidTo: string | null; repeated: boolean; url: string };

/** What a Super Admin can do with one payment. */
export function PaymentActions({ payment }: { payment: RowPayment }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<"confirm" | "reject" | "cancel" | null>(null);
  const [pending, start] = useTransition();
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string>();
  const close = () => setDialog(null);

  function run(action: () => Promise<ActionResult>) {
    start(async () => {
      const r = await action();
      if (!r.ok) {
        if (r.fieldErrors?.note) setNoteError(r.fieldErrors.note[0]);
        else toast.error(r.message);
        return;
      }
      toast.success(r.message);
      close();
      router.refresh();
    });
  }

  return (
    <div className="flex items-center justify-end gap-2">
      {payment.status === "submitted" && (
        <>
          <Button size="sm" variant="ghost" aria-label={`Reject payment ${payment.code}`} onClick={() => setDialog("reject")}>
            Reject
          </Button>
          <Button size="sm" variant="outline" aria-label={`Confirm payment ${payment.code}`} onClick={() => setDialog("confirm")}>
            Confirm
          </Button>
        </>
      )}
      {(payment.status === "awaiting" || payment.status === "rejected") && (
        <>
          <Button size="sm" variant="ghost" aria-label={`Cancel payment link ${payment.code}`} onClick={() => setDialog("cancel")}>
            Cancel Link
          </Button>
          <CopyButton value={payment.url} label="Copy Link" />
        </>
      )}

      <Presence open={dialog === "confirm"}>
        {(o) => (
          <Dialog open={o} onOpenChange={(v) => !v && close()}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Confirm {payment.amount} from {payment.payerName}?</DialogTitle>
                <DialogDescription>
                  Confirm only after you see {payment.amount} with reference {payment.reference} in the statement{payment.paidTo ? ` of ${payment.paidTo}` : ""}. This can&apos;t be undone.
                </DialogDescription>
              </DialogHeader>
              {payment.repeated && <p className="rounded-md border border-warning/30 bg-warning-subtle p-3 text-sm text-warning-text">Another payment has the same reference number. One transfer can confirm only one of them.</p>}
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="ghost">Cancel</Button>
                </DialogClose>
                <Button disabled={pending} onClick={() => run(() => confirmPaymentAction(payment.id))}>
                  {pending ? "Confirming…" : "Confirm Payment"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </Presence>

      <Presence open={dialog === "reject"}>
        {(o) => (
          <Dialog open={o} onOpenChange={(v) => !v && close()}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Reject payment {payment.code}?</DialogTitle>
                <DialogDescription>The payer sees your reason on their link and can enter the reference number again.</DialogDescription>
              </DialogHeader>
              <form
                id={`reject-${payment.id}`}
                method="post"
                noValidate
                onSubmit={(ev) => {
                  ev.preventDefault();
                  setNoteError(undefined);
                  run(() => rejectPaymentAction(payment.id, { note }));
                }}
              >
                <FormField label="Reason" required error={noteError}>
                  {(p) => <Textarea {...p} value={note} onChange={(ev) => setNote(ev.target.value)} rows={3} maxLength={300} placeholder="No transfer with this reference number has arrived." />}
                </FormField>
              </form>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="ghost">Cancel</Button>
                </DialogClose>
                <Button type="submit" form={`reject-${payment.id}`} variant="destructive" disabled={pending}>
                  {pending ? "Rejecting…" : "Reject Payment"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </Presence>

      <Presence open={dialog === "cancel"}>
        {(o) => (
          <Dialog open={o} onOpenChange={(v) => !v && close()}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Cancel payment link {payment.code}?</DialogTitle>
                <DialogDescription>{payment.payerName} can no longer pay on it. This can&apos;t be undone.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="ghost">Keep Link</Button>
                </DialogClose>
                <Button variant="destructive" disabled={pending} onClick={() => run(() => cancelPaymentAction(payment.id))}>
                  {pending ? "Cancelling…" : "Cancel Link"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </Presence>
    </div>
  );
}
