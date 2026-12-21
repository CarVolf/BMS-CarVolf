"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { FileCheck2, FileText, Printer, RotateCcw, ScanLine, Ticket, Undo2, Wallet } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { IssueInvoiceDialog } from "@/features/invoices/issue-invoice-dialog";
import { RecordPaymentDialog } from "@/features/payments/record-payment-dialog";
import type { PayableInvoice } from "@bms-carvolf/core/features/payments/schemas";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import { formatDate, formatDateTime, formatINR, formatKm } from "@bms-carvolf/utils/format";
import { cn } from "@bms-carvolf/ui/utils";
import { formatMobile } from "@bms-carvolf/core/lib/validation";
import { issueInvoiceFromDelivery, setAllHandoverChecks, toggleHandoverCheck, verifyOtpAction } from "@bms-carvolf/core/features/delivery/actions";
import { ReopenDialog, RwrDialog } from "./delivery-actions";
import { GatePassForm, type FreshOtp } from "./delivery-panels";
import { GateResult } from "./gate-result";
import { ID_PROOF_LABELS, MANUAL_CHECKS, MAX_OTP_ATTEMPTS, otpSchema, RELATION_LABELS, type OtpInput } from "@bms-carvolf/core/features/delivery/schemas";
import type { GateOutcome } from "@bms-carvolf/core/features/delivery/service";
import type { DeliveryView } from "./view";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

/** The client half of DeliveryView: the timeline stays on the page. */
export type DeliveryWorkspaceData = Omit<DeliveryView, "timeline" | "readyAt">;

function useDeliveryAction() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  function run<T>(action: () => Promise<ActionResult<T>>, onDone?: (r: Extract<ActionResult<T>, { ok: true }>) => void) {
    startTransition(async () => {
      const r = await action();
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      if (r.message) toast.success(r.message);
      onDone?.(r);
      router.refresh();
    });
  }
  return { pending, run };
}

const money = (paise: number) => formatINR(paise / 100);

/**
 * Vehicle delivery for one job: who and what (top left), the bill (top right), the delivery
 * checklist (bottom left) and the gate pass with the exits before it (bottom right). Shown in the
 * dialog over the Vehicle Delivery list and on the /delivery/[jobId] page.
 */
export function DeliveryWorkspace({ data }: { data: DeliveryWorkspaceData }) {
  return (
    <div className="grid md:grid-cols-2">
      <Section className="border-b border-border md:border-r">
        <JobDetails data={data} />
      </Section>
      <Section className="border-b border-border">
        <PaymentSummary data={data} />
      </Section>
      <Section className="border-b border-border md:border-r md:border-b-0">
        <DeliveryChecklist data={data} />
      </Section>
      <Section>
        <GatePassSection data={data} />
      </Section>
    </div>
  );
}

function Section({ className, children }: { className?: string; children: React.ReactNode }) {
  return <section className={cn("flex min-w-0 flex-col gap-5 p-6", className)}>{children}</section>;
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase();
}

// ---------- Customer and vehicle ----------

function JobDetails({ data }: { data: DeliveryWorkspaceData }) {
  const { job } = data;
  const fields: [string, React.ReactNode][] = [
    ["Vehicle", `${job.vehicle.make} ${job.vehicle.model}`],
    ["Registration", <span key="r" className="font-mono">{job.vehicle.registrationNo}</span>],
    ["Service", data.services.length ? data.services.join(", ") : "—"],
    ["Engineer", data.engineer ?? "—"],
    ["Completed", data.completedAt ? formatDateTime(data.completedAt) : "—"],
    ["Bill Amount", data.invoice ? <span key="b" className="tabular-nums">{money(data.invoice.total)}</span> : "—"],
  ];
  return (
    <>
      <div className="flex items-center gap-4">
        <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-sm font-medium text-foreground/80">
          {initials(job.customer.name)}
        </span>
        <div className="min-w-0">
          <Link href={`/customers/${job.customer.id}`} {...NEW_TAB} className="block truncate text-base font-medium hover:underline">
            {job.customer.name}
          </Link>
          <p className="text-sm tabular-nums text-muted-foreground">{job.customer.phone}</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5">
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-sm break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

// ---------- Payment ----------

function PaymentSummary({ data }: { data: DeliveryWorkspaceData }) {
  const router = useRouter();
  const [payOpen, setPayOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const inv = data.invoice;
  const balance = inv ? Math.max(inv.total - inv.amountPaid, 0) : 0;
  const payable: PayableInvoice[] =
    inv && inv.status === "issued" && inv.number && balance > 0
      ? [{ id: inv.id, number: inv.number, total: inv.total, amountPaid: inv.amountPaid, dueDate: inv.dueDate, payLater: inv.payLater }]
      : [];
  const state = !inv
    ? { text: "No invoice yet", tone: "text-muted-foreground" }
    : inv.status === "draft"
      ? { text: "Draft invoice", tone: "text-muted-foreground" }
      : balance <= 0
        ? { text: "Paid in full", tone: "text-success-text" }
        : inv.payLater
          ? { text: inv.dueDate ? `Pay Later, due ${formatDate(inv.dueDate)}` : "Pay Later", tone: "text-warning-text" }
          : { text: `${money(balance)} due`, tone: "text-error-text" };

  return (
    <>
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-base font-medium">Payment</h3>
        <p className={cn("text-sm font-medium", state.tone)}>{state.text}</p>
      </div>
      {!inv ? (
        <p className="text-sm text-muted-foreground">A draft invoice is created when the vehicle passes QC.</p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-2">
            <Amount label="Bill" value={inv.total} />
            <Amount label="Paid" value={inv.amountPaid} className={inv.amountPaid > 0 ? "text-success-text" : undefined} />
            <Amount label="Pending" value={balance} className={balance > 0 && !inv.payLater ? "text-error-text" : undefined} />
          </dl>
          {data.can.seeInvoice && (
            <Button variant="outline" size="lg" className="w-full" asChild>
              <Link href={`/invoices/${inv.id}`} {...NEW_TAB}>
                <FileText />
                {inv.number ? `View Invoice ${inv.number}` : "View Draft Invoice"}
              </Link>
            </Button>
          )}
          {data.payments.length > 0 && (
            <ul className="flex flex-col divide-y divide-border">
              {data.payments.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-4 py-2 text-sm">
                  <span className="text-muted-foreground">
                    {formatDate(p.receivedAt)} · {p.methodLabel} · <span className="font-mono">{p.receiptNumber}</span>
                  </span>
                  <span className="tabular-nums">{money(p.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          {data.ready && (inv.status === "draft" ? data.can.issueInvoice : payable.length > 0 && data.can.recordPayment) && (
            <div className="flex flex-wrap gap-2">
              {inv.status === "draft" ? (
                <Button onClick={() => setIssueOpen(true)}>
                  <FileCheck2 />
                  Issue Invoice
                </Button>
              ) : (
                <Button variant={inv.payLater ? "outline" : "default"} onClick={() => setPayOpen(true)}>
                  <Wallet />
                  {data.can.payLater && !inv.payLater ? "Record Payment / Pay Later" : "Record Payment"}
                </Button>
              )}
            </div>
          )}
          {inv.status === "draft" && (
            <Presence open={issueOpen}>
              {(o) => (
                <IssueInvoiceDialog
                  open={o}
                  onOpenChange={setIssueOpen}
                  total={inv.total}
                  customerName={data.job.customer.name}
                  isJob
                  dueDate={inv.dueDate}
                  issue={(values) => issueInvoiceFromDelivery(data.job.id, values)}
                  onIssued={() => router.refresh()}
                />
              )}
            </Presence>
          )}
          {payable.length > 0 && (
            <Presence open={payOpen}>
              {(o) => (
                <RecordPaymentDialog
                  open={o}
                  onOpenChange={setPayOpen}
                  customerId={data.job.customer.id}
                  customerName={data.job.customer.name}
                  invoices={payable}
                  preselect={[payable[0]!.id]}
                  canPayLater={data.can.payLater}
                />
              )}
            </Presence>
          )}
        </>
      )}
    </>
  );
}

function Amount({ label, value, className }: { label: string; value: number; className?: string }) {
  return (
    <div className="min-w-0 rounded-lg bg-muted px-2.5 py-3 sm:px-3">
      <dt className="text-xs text-foreground/80">{label}</dt>
      <dd className={cn("mt-1 text-sm font-medium tabular-nums [overflow-wrap:anywhere] sm:text-base", className)}>{money(value)}</dd>
    </div>
  );
}

// ---------- Delivery checklist ----------

function DeliveryChecklist({ data }: { data: DeliveryWorkspaceData }) {
  const { pending, run } = useDeliveryAction();
  const manualDone = MANUAL_CHECKS.filter((c) => data.checklist[c.key]).length;
  const done = manualDone + (data.paymentCleared ? 1 : 0) + (data.qcPassed ? 1 : 0);
  const total = MANUAL_CHECKS.length + 2;
  const allManual = manualDone === MANUAL_CHECKS.length;
  const editable = data.checklistEditable && !pending;
  const auto = [
    { key: "payment", label: "Payment received or Pay Later", ok: data.paymentCleared, hint: "Settle the bill first" },
    { key: "qc", label: "QC passed", ok: data.qcPassed, hint: "Waiting for QC" },
  ];

  return (
    <>
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-base font-medium">Delivery Checklist</h3>
        <p className="text-sm tabular-nums text-muted-foreground">
          {done} of {total}
        </p>
      </div>
      <div className="flex flex-col">
        <CheckRow
          id="check-all"
          label="Select All"
          strong
          checked={allManual ? true : manualDone > 0 ? "indeterminate" : false}
          disabled={!editable}
          onChange={(v) => run(() => setAllHandoverChecks(data.job.id, v))}
        />
        <div className="my-2 border-t border-border" />
        {auto.map((a) => (
          <CheckRow key={a.key} id={`check-${a.key}`} label={a.label} checked={a.ok} disabled hint={a.ok ? "From the system" : a.hint} />
        ))}
        {MANUAL_CHECKS.map((c) => (
          <CheckRow
            key={c.key}
            id={`check-${c.key}`}
            label={c.label}
            checked={!!data.checklist[c.key]}
            disabled={!editable}
            onChange={(v) => run(() => toggleHandoverCheck(data.job.id, c.key, v))}
          />
        ))}
      </div>
      {data.checklistLocked && <p className="text-sm text-muted-foreground">{data.checklistLocked}</p>}
    </>
  );
}

function CheckRow({
  id,
  label,
  checked,
  disabled,
  hint,
  strong,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean | "indeterminate";
  disabled?: boolean;
  hint?: string;
  strong?: boolean;
  onChange?: (value: boolean) => void;
}) {
  return (
    <label htmlFor={id} className={cn("flex min-h-11 items-center gap-3 py-1.5", disabled ? "cursor-default" : "cursor-pointer")}>
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(v) => onChange?.(v === true)} className="size-5 data-checked:disabled:opacity-100" />
      <span className="min-w-0">
        <span className={cn("block text-sm", strong && "font-medium")}>{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

// ---------- Gate pass and exits ----------

function GatePassSection({ data }: { data: DeliveryWorkspaceData }) {
  const [issueOpen, setIssueOpen] = useState(false);
  const [rwrOpen, setRwrOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [fresh, setFresh] = useState<FreshOtp | null>(null);
  const { current } = data;
  const activePass = current && !current.verifiedAt ? current : null;
  const shownOtp = fresh && activePass && fresh.number === activePass.number ? fresh : null;
  const invoiceIssued = data.invoice?.status === "issued" ? (data.invoice.number ?? "the invoice") : null;

  if (data.delivered) {
    return (
      <>
        <GateResult
          released
          title="Delivered"
          detail={`Left the garage ${formatDateTime(data.delivered.at)}${data.delivered.method ? ` (${data.delivered.method === "scan" ? "QR scan" : "OTP"})` : ""}.`}
        />
        {current && (
          <Button variant="outline" size="lg" className="w-full" asChild>
            <Link href={`/delivery/${data.job.id}/gate-pass`} {...NEW_TAB}>
              <Printer />
              Print Gate Pass {current.number}
            </Link>
          </Button>
        )}
      </>
    );
  }

  return (
    <>
      {activePass ? (
        <IssuedPass data={data} pass={activePass} otp={shownOtp} onReissue={() => setIssueOpen(true)} />
      ) : (
        <div className="flex flex-col gap-2">
          <Button size="lg" className="w-full" disabled={!data.can.issuePass || !!data.blocker} onClick={() => setIssueOpen(true)}>
            <Ticket />
            Generate Gate Pass
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            {!data.can.issuePass && !data.blocker ? "You can't issue gate passes." : (data.blocker ?? "All checks done. The gate pass can be issued.")}
          </p>
        </div>
      )}

      {/* Return Without Repair and Reopen end once the gate pass is issued (service.ts enforces it). */}
      {data.ready && !activePass && (data.can.rwr || data.can.reopen) && (
        <div className="flex flex-col gap-3">
          {data.can.rwr && (
            <Button variant="outline" size="lg" className="w-full" onClick={() => setRwrOpen(true)}>
              <Undo2 />
              Return Without Repair
            </Button>
          )}
          {data.can.reopen && (
            <Button variant="outline" size="lg" className="w-full border-error/40 text-error-text hover:bg-error-subtle hover:text-error-text" onClick={() => setReopenOpen(true)}>
              <RotateCcw />
              Reopen Job Card
            </Button>
          )}
        </div>
      )}

      <Presence open={issueOpen}>
        {(o) => (
          <Dialog open={o} onOpenChange={setIssueOpen}>
            <DialogContent className="sm:max-w-xl">
              <DialogHeader>
                <DialogTitle>{activePass ? `Replace ${activePass.number}` : "Generate Gate Pass"}</DialogTitle>
                <DialogDescription>
                  {activePass
                    ? `Issuing a new pass cancels ${activePass.number}; its QR and OTP stop working.`
                    : `Who is collecting ${data.job.vehicle.registrationNo}. The receiver gets a one-time OTP for the gate.`}
                </DialogDescription>
              </DialogHeader>
              <GatePassForm
                jobId={data.job.id}
                disabled={!!data.blocker && !activePass}
                defaults={{ receiverName: data.job.customer.name, receiverPhone: data.job.customer.phone }}
                odometerIn={data.job.odometerIn}
                onIssued={(otp) => {
                  setFresh(otp);
                  setIssueOpen(false);
                }}
                onCancel={activePass ? () => setIssueOpen(false) : undefined}
              />
            </DialogContent>
          </Dialog>
        )}
      </Presence>
      <Presence open={rwrOpen}>{(o) => <RwrDialog jobId={data.job.id} jobNumber={data.job.jobNumber} open={o} onOpenChange={setRwrOpen} />}</Presence>
      <Presence open={reopenOpen}>
        {(o) => <ReopenDialog jobId={data.job.id} jobNumber={data.job.jobNumber} invoiceIssued={invoiceIssued} open={o} onOpenChange={setReopenOpen} />}
      </Presence>
    </>
  );
}

function IssuedPass({
  data,
  pass,
  otp,
  onReissue,
}: {
  data: DeliveryWorkspaceData;
  pass: NonNullable<DeliveryWorkspaceData["current"]>;
  otp: FreshOtp | null;
  onReissue: () => void;
}) {
  const { pending, run } = useDeliveryAction();
  const [outcome, setOutcome] = useState<GateOutcome | null>(null);
  const form = useForm<OtpInput>({ resolver: zodResolver(otpSchema), defaultValues: { otp: "" } });
  const locked = pass.otpAttempts >= MAX_OTP_ATTEMPTS;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-mono text-base font-medium">{pass.number}</h3>
        <p className="text-xs text-muted-foreground">
          Issued {formatDateTime(pass.createdAt)}
          {pass.issuedBy ? ` by ${pass.issuedBy}` : ""}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">Receiver</dt>
          <dd className="mt-1">
            {pass.receiverName} · {RELATION_LABELS[pass.relation]}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Mobile</dt>
          <dd className="mt-1 tabular-nums">{formatMobile(pass.receiverPhone)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">ID</dt>
          <dd className="mt-1">
            {pass.idProofType ? ID_PROOF_LABELS[pass.idProofType] : "Not recorded"}
            {pass.idProofType && pass.idProofLast4 ? (
              <>
                {" "}
                ending <span className="font-mono">{pass.idProofLast4}</span>
              </>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Odometer Out</dt>
          <dd className="mt-1 tabular-nums">{pass.odometerOut != null ? formatKm(pass.odometerOut) : "—"}</dd>
        </div>
      </dl>
      {otp ? (
        <div className="flex flex-col gap-1 rounded-lg bg-muted px-4 py-3">
          <p className="text-xs text-foreground/80">Gate OTP</p>
          <p data-gate-otp className="font-mono text-2xl font-semibold tracking-[0.3em]">
            {otp.otp}
          </p>
          <p className="text-sm text-foreground/80">
            Give this to {pass.receiverName}. Valid until {formatDateTime(otp.otpExpiresAt)}. It isn&apos;t shown again: if it&apos;s lost, issue a new gate pass.
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          OTP valid until {formatDateTime(pass.otpExpiresAt)}. If the receiver doesn&apos;t have it, scan the printed QR or issue a new gate pass.
        </p>
      )}

      {outcome && <GateResult released={outcome.released} detail={outcome.released ? `${outcome.number} verified. ${outcome.jobNumber} is delivered.` : outcome.message} />}
      {data.can.verify &&
        (locked ? (
          <GateResult released={false} detail={`Too many wrong OTPs for ${pass.number}. Issue a new gate pass, or scan the printed QR.`} />
        ) : (
          <form
            method="post"
            noValidate
            autoComplete="off"
            className="flex flex-col gap-3"
            onSubmit={form.handleSubmit((v) => {
              form.reset({ otp: "" });
              run(
                () => verifyOtpAction(pass.id, v),
                (r) => setOutcome(r.data),
              );
            })}
          >
            <FormField label="OTP from Receiver" error={form.formState.errors.otp?.message} help={`${MAX_OTP_ATTEMPTS - pass.otpAttempts} attempts left`}>
              {(p) => <Input {...p} {...form.register("otp")} inputMode="numeric" maxLength={6} autoComplete="one-time-code" className="h-12 font-mono text-base tracking-[0.3em]" placeholder="••••••" />}
            </FormField>
            <Button type="submit" size="lg" className="w-full" disabled={pending}>
              Mark Delivered
            </Button>
          </form>
        ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" asChild>
          <Link href={`/delivery/${data.job.id}/gate-pass`} {...NEW_TAB}>
            <Printer />
            Print Gate Pass
          </Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href={`/delivery/gate?gp=${encodeURIComponent(pass.number)}`} {...NEW_TAB}>
            <ScanLine />
            Open Gate View
          </Link>
        </Button>
        {data.can.issuePass && (
          <Button variant="ghost" onClick={onReissue}>
            Issue New Gate Pass
          </Button>
        )}
      </div>
    </div>
  );
}
